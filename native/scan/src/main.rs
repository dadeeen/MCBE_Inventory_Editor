#![forbid(unsafe_code)]

//! Optional, stateless SST and actor projections. The only interface is stdin/stdout.
//! Python owns all database handles, CRC checks, WAL merging and NBT writes.
mod actors;
mod terrain;

use miniz_oxide::inflate::{
    core::{decompress, inflate_flags::*, DecompressorOxide},
    TINFLStatus,
};
use std::collections::{HashSet, VecDeque};
use std::io::{self, Read, Write};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Mutex;
use std::thread;

const MAGIC: &[u8; 8] = b"MCBES001";
const STORAGE_MAGIC: &[u8; 8] = b"MCBEB001";
const TERRAIN_MAGIC: &[u8; 8] = b"MCBET002";
const MAX_GROUP: usize = 128 * 1024 + 16 * 4;
const MAX_BLOCK: usize = 1024 * 1024;
const MAX_KEY: usize = 4096;
const MAX_ROWS: u32 = 100_000;
const MAX_TERRAIN_ROWS: u32 = 500_000;
const MAX_RESULT: usize = 48 * 1024 * 1024;
const MAX_THREADS: usize = 12;

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn number(input: &mut impl Read) -> io::Result<usize> {
    let mut word = [0; 4];
    input.read_exact(&mut word)?;
    Ok(u32::from_le_bytes(word) as usize)
}

fn take<'a>(input: &mut &'a [u8], n: usize) -> io::Result<&'a [u8]> {
    let (a, b) = input.split_at_checked(n).ok_or_else(invalid)?;
    *input = b;
    Ok(a)
}

fn varint(input: &mut &[u8]) -> io::Result<usize> {
    let mut n = 0u64;
    for shift in (0..64).step_by(7) {
        let b = take(input, 1)?[0];
        if shift == 63 && b > 1 {
            return Err(invalid());
        }
        n |= u64::from(b & 0x7f) << shift;
        if b < 128 {
            return usize::try_from(n).map_err(|_| invalid());
        }
    }
    Err(invalid())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Projection {
    Discovery,
    Storage,
    Terrain,
}

// Superset of the Python discovery filters. Python still decides membership.
fn candidate(key: &[u8], value: &[u8], mode: Projection) -> bool {
    if mode == Projection::Terrain {
        return key.len() == 9 && key.last() == Some(&0x2b);
    }
    if mode == Projection::Storage {
        return matches!(key.len(), 9 | 13) && key.last() == Some(&0x31);
    }
    key.starts_with(b"actorprefix")
        || key.starts_with(b"digp")
        || key.starts_with(b"VILLAGE_")
        || (matches!(key.len(), 9 | 13) && key.last() == Some(&0x32))
        || key.windows(6).any(|s| s.eq_ignore_ascii_case(b"player"))
        || (value.first() == Some(&10)
            && value.contains(&b'v')
            && value.windows(9).any(|s| s == b"Inventory"))
}

// Data3D stores Z-major heights relative to -64. Keep one mean for the
// entire chunk, then sixteen 4x4 means. Zero means no readable column.
fn terrain_sample(value: &[u8]) -> [u8; 17] {
    let mut sample = [0; 17];
    let Some(heights) = value.get(..512) else {
        return sample;
    };
    let mut sums = [0u32; 17];
    let mut counts = [0u32; 17];
    for (i, &pair) in heights.as_chunks::<2>().0.iter().enumerate() {
        let height = u32::from(u16::from_le_bytes(pair));
        if (1..=384).contains(&height) {
            for j in [0, 1 + (i / 64) * 4 + (i % 16) / 4] {
                sums[j] += height;
                counts[j] += 1;
            }
        }
    }
    for j in 0..17 {
        let mean = (sums[j] + counts[j] / 2)
            .checked_div(counts[j])
            .unwrap_or(0);
        sample[j] = mean.min(255) as u8;
    }
    sample
}

#[derive(Default)]
struct Batch {
    terrain: terrain::Surfaces,
    // Keep the first internal tag and projected row length even when a
    // version chain continues in another worker's group.
    first: Option<(Vec<u8>, u64)>,
    first_row_bytes: usize,
    last: Option<(Vec<u8>, u64)>,
    blocks: u64,
    live: u64,
    rows: u32,
    data: Vec<u8>,
}

impl Batch {
    fn block(
        &mut self,
        data: &[u8],
        overlay: &HashSet<Vec<u8>>,
        mode: Projection,
    ) -> io::Result<()> {
        let end = data.len().checked_sub(4).ok_or_else(invalid)?;
        let restarts = number(&mut &data[end..])?;
        let size = restarts.checked_mul(4).ok_or_else(invalid)?;
        let mut input = data
            .get(..end.checked_sub(size).ok_or_else(invalid)?)
            .ok_or_else(invalid)?;
        self.blocks += 1;
        let mut key = Vec::new();
        while !input.is_empty() {
            let shared = varint(&mut input)?;
            let suffix = varint(&mut input)?;
            let length = varint(&mut input)?;
            if shared > key.len() || shared > MAX_KEY || suffix > MAX_KEY - shared {
                return Err(invalid());
            }
            key.truncate(shared);
            key.extend_from_slice(take(&mut input, suffix)?);
            let value = take(&mut input, length)?;
            let (user, tail) = key.split_at(key.len().checked_sub(8).ok_or_else(invalid)?);
            let tag = u64::from_le_bytes(tail.try_into().map_err(|_| invalid())?);
            let kind = tail[0];
            if kind > 1 {
                return Err(invalid());
            }
            // The first version wins inside a stream, including tombstones.
            let first = self.last.is_none();
            if let Some((last, previous)) = self.last.as_mut() {
                let old = std::mem::replace(previous, tag);
                match last.as_slice().cmp(user) {
                    std::cmp::Ordering::Greater => return Err(invalid()),
                    std::cmp::Ordering::Equal if old >> 8 <= tag >> 8 => return Err(invalid()),
                    std::cmp::Ordering::Equal => continue,
                    std::cmp::Ordering::Less => {
                        last.clear();
                        last.extend_from_slice(user);
                    }
                }
            } else {
                self.first = Some((user.to_vec(), tag));
                self.last = self.first.clone();
            }
            self.live += u64::from(kind);
            // Even non-candidates can shadow an overlay row or change its live count.
            let selected = kind == 1 && candidate(user, value, mode);
            if mode == Projection::Terrain && kind == 1 && user.len() == 10 && user[8] == b'/' {
                self.terrain
                    .section(user, value, self.first.as_ref().unwrap().0.as_slice())?;
            }
            if selected || overlay.contains(user) {
                let mut sample;
                let value = match mode {
                    Projection::Terrain if selected => {
                        let start = self.data.len() + 16 + user.len();
                        self.terrain
                            .begin(user, value, start, first, &mut self.data);
                        sample = [0; terrain::SAMPLE_SIZE];
                        sample[..17].copy_from_slice(&terrain_sample(value));
                        &sample[..]
                    }
                    Projection::Terrain => &[][..],
                    _ => value,
                };
                let length = value.len();
                if self.data.len() + 8 + key.len() + length > 4 * 1024 * 1024 {
                    return Err(invalid());
                }
                self.rows += 1;
                self.data
                    .extend_from_slice(&(user.len() as u32).to_le_bytes());
                self.data.extend_from_slice(&(length as u32).to_le_bytes());
                self.data.extend_from_slice(tail);
                self.data.extend_from_slice(user);
                self.data.extend_from_slice(value);
                if first {
                    self.first_row_bytes = self.data.len();
                }
            }
        }
        Ok(())
    }

    fn append(&mut self, mut batch: Self, max_rows: u32) -> io::Result<()> {
        let mut skip = 0;
        if let (Some((last, old)), Some((first, tag))) = (&self.last, &batch.first) {
            if last > first || (last == first && old >> 8 <= tag >> 8) {
                return Err(invalid());
            }
            if last == first {
                // Only the first key can overlap. Its newest version (possibly a
                // deletion or a filtered value) was counted by a previous job.
                batch.live -= tag & 1;
                skip = batch.first_row_bytes;
                batch.rows -= u32::from(skip != 0);
            }
        }
        let rows = &batch.data[skip..];
        if self.data.len() + rows.len() > MAX_RESULT || self.rows + batch.rows > max_rows {
            return Err(invalid());
        }
        let base = self.data.len();
        self.data.extend_from_slice(rows);
        self.terrain.join(
            batch.terrain,
            base,
            skip,
            self.last.as_ref().map(|p| p.0.as_slice()),
            &mut self.data,
        );
        if batch.last.is_some() {
            self.last = batch.last;
        }
        self.blocks += batch.blocks;
        self.live += batch.live;
        self.rows += batch.rows;
        Ok(())
    }
}

fn project(
    mut group: &[u8],
    overlay: &HashSet<Vec<u8>>,
    output: &mut [u8],
    mode: Projection,
) -> io::Result<Batch> {
    let mut batch = Batch::default();
    while !group.is_empty() {
        let length = number(&mut group)?;
        let raw = take(&mut group, length)?;
        let (stored, trailer) = raw.split_at(length.checked_sub(5).ok_or_else(invalid)?);
        match trailer[0] {
            0 => batch.block(stored, overlay, mode)?,
            2 | 4 => {
                let mut flags = TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
                if trailer[0] == 2 {
                    flags |= TINFL_FLAG_PARSE_ZLIB_HEADER;
                }
                let (status, used, written) =
                    decompress(&mut DecompressorOxide::new(), stored, output, 0, flags);
                if status != TINFLStatus::Done || used != stored.len() || written > MAX_BLOCK {
                    return Err(invalid());
                }
                batch.block(&output[..written], overlay, mode)?;
            }
            _ => return Err(invalid()),
        }
    }
    Ok(batch)
}

fn scan(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut magic = [0; 8];
    input.read_exact(&mut magic)?;
    if &magic == actors::MAGIC || &magic == actors::MAP_MAGIC {
        return actors::scan(input, output, &magic);
    }
    let workers = number(&mut input)?;
    let count = number(&mut input)?;
    let (mode, max_rows) = match &magic {
        MAGIC => (Projection::Discovery, MAX_ROWS),
        STORAGE_MAGIC => (Projection::Storage, MAX_ROWS),
        TERRAIN_MAGIC => (Projection::Terrain, MAX_TERRAIN_ROWS),
        _ => return Err(invalid()),
    };
    if !(1..=MAX_THREADS).contains(&workers) || count > 32768 {
        return Err(invalid());
    }
    let mut keys = HashSet::with_capacity(count);
    let mut remaining = 2 * 1024 * 1024;
    for _ in 0..count {
        let length = number(&mut input)?;
        if length > MAX_KEY || length > remaining {
            return Err(invalid());
        }
        remaining -= length;
        let mut key = vec![0; length];
        input.read_exact(&mut key)?;
        keys.insert(key);
    }
    let overlay = &keys;
    let mut out = Batch::default();
    let mut collect = |receiver: Receiver<io::Result<Batch>>| {
        out.append(receiver.recv().map_err(|_| invalid())??, max_rows)
    };
    // Blocks of similar compressed size can have very different decode costs.
    // Workers take the next free job, but the consumer always merges in order.
    let (sender, jobs) = sync_channel::<(Vec<u8>, SyncSender<io::Result<Batch>>)>(workers);
    let queue = Mutex::new(jobs);
    thread::scope(|scope| -> io::Result<()> {
        // Drop the sender before the scoped joins, including on early errors.
        let send = sender;
        let jobs = &queue;
        for _ in 0..workers {
            scope.spawn(move || {
                let mut buffer = vec![0; MAX_BLOCK + 1];
                loop {
                    let job = jobs.lock().expect("queue poisoned").recv();
                    let Ok((data, done)) = job else { break };
                    if done
                        .send(project(&data, overlay, &mut buffer, mode))
                        .is_err()
                    {
                        break;
                    }
                }
            });
        }
        let mut pending = VecDeque::new();
        loop {
            let size = number(&mut input)?;
            if size == 0 {
                break;
            }
            if size > MAX_GROUP {
                return Err(invalid());
            }
            let mut group = vec![0; size];
            input.read_exact(&mut group)?;
            if pending.len() == workers * 2 {
                collect(pending.pop_front().ok_or_else(invalid)?)?;
            }
            let (done, results) = sync_channel(1);
            send.send((group, done)).map_err(|_| invalid())?;
            pending.push_back(results);
        }
        for result in pending {
            collect(result)?;
        }
        Ok(())
    })?;
    out.terrain.finish(&mut out.data);
    output.write_all(&magic)?;
    output.write_all(&out.blocks.to_le_bytes())?;
    output.write_all(&out.live.to_le_bytes())?;
    output.write_all(&out.rows.to_le_bytes())?;
    output.write_all(&(out.data.len() as u32).to_le_bytes())?;
    output.write_all(&out.data)
}

fn main() -> io::Result<()> {
    scan(io::stdin().lock(), io::stdout().lock())
}

#[cfg(test)]
mod tests {
    use super::*;
    use Projection::{Discovery, Storage, Terrain};

    fn frame(bytes: &[u8]) -> Vec<u8> {
        let mut data = (bytes.len() as u32).to_le_bytes().to_vec();
        data.extend_from_slice(bytes);
        data
    }

    fn group(stored: &[u8], compression: u8) -> Vec<u8> {
        // The parent has already checked the four checksum bytes.
        frame(&[stored, &[compression, 0, 0, 0, 0]].concat())
    }

    fn header(workers: u32, keys: u32) -> Vec<u8> {
        let mut data = MAGIC.to_vec();
        data.extend(workers.to_le_bytes());
        data.extend(keys.to_le_bytes());
        data
    }

    fn reject(data: &[u8]) {
        let mut output = Vec::new();
        assert!(scan(data, &mut output).is_err());
        assert!(output.is_empty());
    }

    #[test]
    fn projection_keeps_all_discovery_families() {
        for key in [
            &b"prefixPLAYER"[..],
            b"~local_player",
            b"actorprefix",
            b"digp",
            b"VILLAGE_",
            b"abcdefgh\x32",
            b"abcdefghijkl\x32",
        ] {
            assert!(candidate(key, b"", Discovery));
            assert!(!candidate(key, b"", Storage));
        }
        assert!(candidate(
            b"unknown",
            b"\x0a\x00\x00EnderChestInventory",
            Discovery
        ));
        assert!(!candidate(b"terrain", b"\x0a\x00\x00values", Discovery));
    }

    #[test]
    fn storage_uses_only_block_entity_keys() {
        for key in [&b"abcdefgh\x31"[..], b"abcdefghijkl\x31"] {
            assert!(candidate(key, b"", Storage));
            assert!(!candidate(key, b"", Discovery));
        }
        for key in [&b"abcdefgh\x31\x00"[..], b"abcd\x31", b"abcdefghi\x32"] {
            assert!(!candidate(key, b"\x0aInventory", Storage));
        }
    }

    #[test]
    fn terrain_only_samples_overworld_data3d_heights() {
        assert!(candidate(b"abcdefgh+", b"", Terrain));
        for key in [&b"abcdefghijkl+"[..], b"abcd+", b"abcdefgh1"] {
            assert!(!candidate(key, b"", Terrain));
        }
        let mut data = [0; 512];
        for (i, h) in [(0, 1u16), (1, 2), (4, 385), (64, 384), (255, 13)] {
            data[i * 2..i * 2 + 2].copy_from_slice(&h.to_le_bytes());
        }
        let mut expected = [0; 17];
        expected[0] = 100;
        expected[1] = 2;
        expected[5] = 255;
        expected[16] = 13;
        assert_eq!(terrain_sample(&data), expected);
        assert_eq!(terrain_sample(&data[..511]), [0; 17]);
    }

    #[test]
    fn overlay_includes_deletions_and_non_candidates_but_skips_hidden_versions() {
        let mut data = header(2, 2);
        data.extend(frame(b"a"));
        data.extend(frame(b"b"));
        // Prefix-compressed keys, including an older version of the deleted 'a'.
        let mut block = Vec::new();
        for (shared, suffix, tag) in [
            (0, &b"a"[..], 0x300u64),
            (1, b"", 0x201),
            (0, b"b", 0x401),
            (0, b"c", 0x501),
            (0, b"player_x", 0x601),
            (7, b"y", 0x700),
        ] {
            block.extend([shared, suffix.len() as u8 + 8, 0]);
            block.extend(suffix);
            block.extend(tag.to_le_bytes());
        }
        block.extend([0, 0, 0, 0, 1, 0, 0, 0]);
        data.extend(frame(&group(&block, 0)));
        data.extend(0u32.to_le_bytes());
        let mut expected = Vec::new();
        for (key, tag) in [(&b"a"[..], 0x300u64), (b"b", 0x401), (b"player_x", 0x601)] {
            expected.extend((key.len() as u32).to_le_bytes());
            expected.extend(0u32.to_le_bytes());
            expected.extend(tag.to_le_bytes());
            expected.extend(key);
        }
        let mut output = Vec::new();
        scan(&data[..], &mut output).unwrap();
        assert_eq!(&output[..8], MAGIC);
        assert_eq!(&output[8..16], &1u64.to_le_bytes());
        assert_eq!(&output[16..24], &3u64.to_le_bytes());
        assert_eq!(&output[24..28], &3u32.to_le_bytes());
        assert_eq!(output[28..], frame(&expected));
    }

    #[test]
    fn split_versions_match_a_single_group() {
        let entry = |key: &[u8], tag: u64, value: &[u8]| {
            let mut block = vec![0, (key.len() + 8) as u8, value.len() as u8];
            block.extend(key);
            block.extend(tag.to_le_bytes());
            block.extend(value);
            block.extend([0; 4]);
            group(&block, 0)
        };
        let mut blocks = vec![
            entry(b"actorprefix", 0x300, b""),
            entry(b"actorprefix", 0x201, b"deleted"),
            entry(b"actorprefix", 0x101, b"older"),
            entry(b"other", 0x401, b"terrain"),
            entry(b"other", 0x201, b"\x0aInventory"),
            entry(b"player", 0x501, b"new"),
            entry(b"player", 0x400, b""),
            entry(b"player_b", 0x101, b"last"),
        ];
        let run = |groups: &[Vec<u8>]| {
            let mut data = header(2, 0);
            for block in groups {
                data.extend(frame(block));
            }
            data.extend(0u32.to_le_bytes());
            let mut output = Vec::new();
            scan(&data[..], &mut output).map(|()| output)
        };
        let expected = run(&[blocks.concat()]).unwrap();
        assert_eq!(&expected[16..24], &3u64.to_le_bytes());
        assert_eq!(&expected[24..28], &2u32.to_le_bytes());
        assert_eq!(run(&blocks).unwrap(), expected);
        blocks.swap(1, 2);
        assert!(run(&blocks).is_err());
        assert!(run(&[blocks.concat()]).is_err());
    }

    #[test]
    fn deflate_streams_must_finish_exactly() {
        // Empty block (four zero bytes), with and without the zlib wrapper.
        let zlib = [0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0, 0, 0, 4, 0, 1];
        let keys = HashSet::new();
        let mut buf = [0; 32];
        for (codec, bytes) in [(2, &zlib[..]), (4, &zlib[2..8])] {
            let check =
                |data: &[u8], out: &mut [u8]| project(&group(data, codec), &keys, out, Discovery);
            assert_eq!(check(bytes, &mut buf).unwrap().blocks, 1);
            assert!(check(&bytes[..bytes.len() - 1], &mut buf).is_err());
            assert!(check(&[bytes, &[0]].concat(), &mut buf).is_err());
            assert!(check(bytes, &mut buf[..3]).is_err());
        }
    }

    #[test]
    fn reject_bad_entries_and_overflowing_varints() {
        assert_eq!(varint(&mut &[0x81, 1][..]).unwrap(), 129);
        assert!(varint(&mut &[0x80; 10][..]).is_err());
        for bytes in [
            &[0xff; 4][..],                                 // invalid restart count
            &[1, 0, 0, 0, 0, 0, 0],                         // no shared prefix yet
            &[0, 1, 0, 0, 0, 0, 0, 0],                      // missing internal tag
            &[0, 8, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // unknown kind
        ] {
            assert!(Batch::default()
                .block(bytes, &HashSet::new(), Discovery)
                .is_err());
        }
    }

    #[test]
    fn protocol_limits_precede_allocation() {
        for (workers, keys, size) in [
            (0, 0, 0),
            (MAX_THREADS + 1, 0, 0),
            (1, 32769, 0),
            (1, 1, MAX_KEY + 1),
            (1, 0, MAX_GROUP + 1),
        ] {
            let mut input = header(workers as u32, keys);
            input.extend((size as u32).to_le_bytes());
            assert_eq!(
                scan(&input[..], io::sink()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
        let mut out = Batch {
            rows: MAX_ROWS,
            ..Batch::default()
        };
        assert!(out
            .append(
                Batch {
                    rows: 1,
                    ..Batch::default()
                },
                MAX_ROWS
            )
            .is_err());
    }

    #[test]
    fn incomplete_or_ambiguous_jobs_never_emit_partial_results() {
        let job = |key| {
            let mut block = vec![0, 9, 0, key, 1];
            block.extend([0; 11]); // sequence and empty restart array
            frame(&group(&block, 0))
        };
        let mut data = header(2, 0);
        for key in b"abcdef" {
            data.extend(job(*key));
        }
        reject(&data); // missing end marker after more jobs than queue slots
        for key in b"af" {
            let mut extra = data.clone();
            extra.extend(job(*key));
            extra.extend(0u32.to_le_bytes());
            reject(&extra);
        }
        data.extend(0u32.to_le_bytes());
        scan(&data[..], io::sink()).unwrap();
    }
}
