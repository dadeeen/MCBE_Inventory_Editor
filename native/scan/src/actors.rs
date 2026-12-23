//! Validate ordinary non-villager actor records for the read-only map.
//! Return only the byte offset of a top-level TAG_Long UniqueID. Anything
//! outside this deliberately strict subset goes through Python's full codec.

use super::{invalid, number, take};
use std::collections::HashSet;
use std::io::{self, Read, Write};

pub const MAGIC: &[u8; 8] = b"MCBEA001";
const MAX_RECORD: usize = 64 * 1024;
const MAX_INPUT: usize = 32 * 1024 * 1024;
const MAX_ACTORS: usize = 32_768;

struct Reader<'a> {
    input: &'a [u8],
    remaining: usize,
    uid: Option<usize>,
}

impl<'a> Reader<'a> {
    fn byte(&mut self) -> io::Result<u8> {
        Ok(take(&mut self.input, 1)?[0])
    }

    fn string_bytes(&mut self) -> io::Result<&'a [u8]> {
        let length = take(&mut self.input, 2)?;
        let size = u16::from_le_bytes([length[0], length[1]]);
        take(&mut self.input, size.into())
    }

    fn name(&mut self) -> io::Result<&'a str> {
        // Decoded names must be unique. Defer any escaped names to Python.
        std::str::from_utf8(self.string_bytes()?).map_err(|_| invalid())
    }

    fn tag(&mut self, kind: u8, depth: usize) -> io::Result<()> {
        if depth > 64 || self.remaining == 0 {
            return Err(invalid());
        }
        self.remaining -= 1;
        match kind {
            1..=6 => {
                let width = [0, 1, 2, 4, 8, 4, 8][kind as usize];
                take(&mut self.input, width)?;
            }
            7 | 11 | 12 => {
                let count = number(&mut self.input)?;
                self.remaining = self.remaining.checked_sub(count).ok_or_else(invalid)?;
                let width = match kind {
                    7 => 1,
                    11 => 4,
                    _ => 8,
                };
                take(&mut self.input, count * width)?;
            }
            8 => {
                // Bedrock strings (e.g. StorageKey) may contain binary bytes.
                // The escape decoder accepts every payload of a valid length.
                self.string_bytes()?;
            }
            9 => {
                let element = self.byte()?;
                let count = number(&mut self.input)?;
                if element > 12 || (element == 0 && count != 0) || count > self.remaining {
                    return Err(invalid());
                }
                for _ in 0..count {
                    self.tag(element, depth + 1)?;
                }
            }
            10 => {
                let mut names = HashSet::new();
                loop {
                    let child = self.byte()?;
                    if child == 0 {
                        break;
                    }
                    let name = self.name()?;
                    if !names.insert(name) {
                        return Err(invalid());
                    }
                    if depth == 0 && name == "UniqueID" && child == 4 {
                        self.uid = Some(self.input.len());
                    }
                    self.tag(child, depth + 1)?;
                }
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }
}

fn offset(data: &[u8]) -> io::Result<u32> {
    let mut reader = Reader {
        input: data,
        remaining: 16_384,
        uid: None,
    };
    if reader.byte()? != 10 {
        return Err(invalid());
    }
    reader.name()?;
    reader.tag(10, 0)?;
    if !reader.input.is_empty() {
        return Err(invalid());
    }
    Ok((data.len() - reader.uid.ok_or_else(invalid)?) as u32)
}

pub fn scan(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let count = number(&mut input)?;
    if count > MAX_ACTORS {
        return Err(invalid());
    }
    let mut result = Vec::with_capacity(count * 4);
    let mut remaining = MAX_INPUT;
    let mut buffer = vec![0; MAX_RECORD];
    for _ in 0..count {
        let size = number(&mut input)?;
        remaining = remaining.checked_sub(size).ok_or_else(invalid)?;
        let data = buffer.get_mut(..size).ok_or_else(invalid)?;
        input.read_exact(data)?;
        result.extend_from_slice(&offset(data).unwrap_or(0).to_le_bytes());
    }
    output.write_all(MAGIC)?;
    output.write_all(&(count as u32).to_le_bytes())?;
    output.write_all(&result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACTOR: &[u8] = b"\x0a\0\0\x04\x08\0UniqueID\x01\0\0\0\0\0\0\0\0";

    #[test]
    fn require_complete_unambiguous_root() {
        assert_eq!(offset(ACTOR).unwrap(), 14);
        for end in 0..ACTOR.len() {
            assert!(offset(&ACTOR[..end]).is_err());
        }
        let end = ACTOR.len() - 1;
        for suffix in [
            &ACTOR[3..],                      // duplicate
            b"\x09\x01\0x\x0d\0\0\0\0\0",     // invalid list type
            b"\x0c\x01\0x\xff\xff\xff\xff\0", // negative array length
            b"\x08\x01\0\xff\x01\0x\0",       // escaped name
            b"\0\0",                          // trailing byte
        ] {
            assert!(offset(&[&ACTOR[..end], suffix].concat()).is_err());
        }
        let nested = [&b"\x0a\0\0\x0a\x01\0x"[..], &ACTOR[3..], b"\0"].concat();
        assert!(offset(&nested).is_err());
    }

    #[test]
    fn reject_incomplete_or_unbounded_frames_without_partial_results() {
        for (count, size) in [(MAX_ACTORS + 1, 0), (1, MAX_RECORD + 1), (2, 1)] {
            let mut input = (count as u32).to_le_bytes().to_vec();
            input.extend_from_slice(&(size as u32).to_le_bytes());
            input.push(0);
            let mut out = Vec::new();
            assert!(scan(&input[..], &mut out).is_err());
            assert!(out.is_empty());
        }
    }
}
