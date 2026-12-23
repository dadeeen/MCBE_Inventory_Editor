#![forbid(unsafe_code)]

//! Optional, stateless SST and actor projections. The only interface is stdin/stdout.
//! Python owns all database handles, CRC checks, WAL merging and NBT parsing.
mod actors;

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
const MAX_GROUP: usize = 128 * 1024 + 16 * 4;
const MAX_BLOCK: usize = 1024 * 1024;
const MAX_KEY: usize = 4096;
const MAX_ROWS: usize = 100_000;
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

// Superset of the Python discovery filters. Python still decides membership.
fn candidate(key: &[u8], value: &[u8]) -> bool {
    key.starts_with(b"actorprefix")
        || key.starts_with(b"digp")
        || key.starts_with(b"VILLAGE_")
        || (matches!(key.len(), 9 | 13) && key.last() == Some(&0x32))
        || key.windows(6).any(|s| s.eq_ignore_ascii_case(b"player"))
        || (value.first() == Some(&10)
            && value.contains(&b'v')
            && value.windows(9).any(|s| s == b"Inventory"))
}

#[derive(Default)]
struct Batch {
    first: Option<Vec<u8>>,
    last: Option<Vec<u8>>,
    blocks: u64,
    live: u64,
    rows: u32,
    data: Vec<u8>,
}

impl Batch {
    fn block(&mut self, data: &[u8], overlay: &HashSet<Vec<u8>>) -> io::Result<()> {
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
            let kind = tail[0];
            if kind > 1 {
                return Err(invalid());
            }
            // The first version wins inside a stream, including tombstones.
            if let Some(last) = self.last.as_mut() {
                match last.as_slice().cmp(user) {
                    std::cmp::Ordering::Greater => return Err(invalid()),
                    std::cmp::Ordering::Equal => continue,
                    std::cmp::Ordering::Less => {
                        last.clear();
                        last.extend_from_slice(user);
                    }
                }
            } else {
                self.first = Some(user.to_vec());
                self.last = self.first.clone();
            }
            self.live += u64::from(kind);
            // An uninteresting newer value can hide an older player in the overlay.
            if overlay.contains(user) || (kind == 1 && candidate(user, value)) {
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
            }
        }
        Ok(())
    }

    fn append(&mut self, batch: Self) -> io::Result<()> {
        // A split version chain or bad ordering across jobs is handled by Python.
        if matches!((&self.last, &batch.first), (Some(a), Some(b)) if a >= b)
            || self.data.len() + batch.data.len() > MAX_RESULT
            || (self.rows + batch.rows) as usize > MAX_ROWS
        {
            return Err(invalid());
        }
        if batch.last.is_some() {
            self.last = batch.last;
        }
        self.blocks += batch.blocks;
        self.live += batch.live;
        self.rows += batch.rows;
        self.data.extend_from_slice(&batch.data);
        Ok(())
    }
}

fn project(mut group: &[u8], overlay: &HashSet<Vec<u8>>, output: &mut [u8]) -> io::Result<Batch> {
    let mut batch = Batch::default();
    while !group.is_empty() {
        let length = number(&mut group)?;
        let raw = take(&mut group, length)?;
        let (stored, trailer) = raw.split_at(length.checked_sub(5).ok_or_else(invalid)?);
        match trailer[0] {
            0 => batch.block(stored, overlay)?,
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
                batch.block(&output[..written], overlay)?;
            }
            _ => return Err(invalid()),
        }
    }
    Ok(batch)
}

fn collect(receiver: Receiver<io::Result<Batch>>, out: &mut Batch) -> io::Result<()> {
    out.append(receiver.recv().map_err(|_| invalid())??)
}

fn scan(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut magic = [0; 8];
    input.read_exact(&mut magic)?;
    if &magic == actors::MAGIC {
        return actors::scan(input, output);
    }
    let workers = number(&mut input)?;
    let count = number(&mut input)?;
    if &magic != MAGIC || !(1..=MAX_THREADS).contains(&workers) || count > 32768 {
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
                    if done.send(project(&data, overlay, &mut buffer)).is_err() {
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
                collect(pending.pop_front().ok_or_else(invalid)?, &mut out)?;
            }
            let (done, results) = sync_channel(1);
            send.send((group, done)).map_err(|_| invalid())?;
            pending.push_back(results);
        }
        for result in pending {
            collect(result, &mut out)?;
        }
        Ok(())
    })?;
    output.write_all(MAGIC)?;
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
            assert!(candidate(key, b""));
        }
        assert!(candidate(b"unknown", b"\x0a\x00\x00EnderChestInventory"));
        assert!(!candidate(b"terrain", b"\x0a\x00\x00values"));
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
    fn deflate_streams_must_finish_exactly() {
        // Empty block (four zero bytes), with and without the zlib wrapper.
        let zlib = [0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0, 0, 0, 4, 0, 1];
        let keys = HashSet::new();
        let mut buf = [0; 32];
        for (codec, bytes) in [(2, &zlib[..]), (4, &zlib[2..8])] {
            let check = |data: &[u8], out: &mut [u8]| project(&group(data, codec), &keys, out);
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
            assert!(Batch::default().block(bytes, &HashSet::new()).is_err());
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
            rows: MAX_ROWS as u32,
            ..Batch::default()
        };
        assert!(out
            .append(Batch {
                rows: 1,
                ..Batch::default()
            })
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
