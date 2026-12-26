//! Validate whole actors, including discarded subtrees. Return an offset into
//! the original UniqueID and, for read-only map rows, a smaller named tag.
//! Unsupported records are always decoded from their original bytes by Python.

use super::{invalid, number, take};
use std::collections::HashSet;
use std::io::{self, Read, Write};

pub const MAGIC: &[u8; 8] = b"MCBEA001";
pub const MAP_MAGIC: &[u8; 8] = b"MCBEV002";
const MAX_RECORD: usize = 64 * 1024;
const MAX_INPUT: usize = 32 * 1024 * 1024;
const MAX_ACTORS: usize = 32_768;

// Only project fields consumed by entities.scan_entities and villagers._project.
// Keep slot metadata, tier thresholds and health modifiers intact: extra keys
// and malformed types can make otherwise ordinary records read-only.
#[derive(Clone, Copy, PartialEq)]
enum View {
    Skip,
    Raw,
    Root,
    Attributes,
    Attribute,
    Offers,
    Recipes,
    Recipe,
    Stack,
    StackTag,
}

impl View {
    fn field(self, name: &str, kind: u8) -> Self {
        use View::*;
        match (self, name, kind) {
            (Root, "Attributes", 9) => Attributes,
            (Root, "Offers", 10) => Offers,
            (
                Root,
                "identifier"
                | "Identifier"
                | "EntityIdentifier"
                | "id"
                | "Id"
                | "UniqueID"
                | "Pos"
                | "DimensionId"
                | "dimension_id"
                | "dimension"
                | "internalComponents"
                | "CustomName"
                | "Variant"
                | "IsBaby"
                | "Age"
                | "definitions"
                | "TradeTier"
                | "TradeExperience"
                | "PreferredProfession"
                | "TradeTablePath"
                | "Offers"
                | "Attributes"
                | "AttributeModifiers"
                | "ActiveEffects"
                | "Health"
                | "Dead"
                | "DeathTime"
                | "Armor"
                | "Mainhand"
                | "Offhand"
                | "ChestItems"
                | "Inventory"
                | "Items",
                _,
            ) => Raw,
            (Attribute, _, _) => Raw,
            (Offers, "Recipes", 9) => Recipes,
            (Offers, "Recipes" | "TierExpRequirements", _) => Raw,
            (Recipe, "buyA" | "sell" | "buyB", 10) => Stack,
            (Recipe, "tier" | "uses" | "maxUses" | "traderExp" | "buyA" | "sell" | "buyB", _) => {
                Raw
            }
            (Stack, "Name" | "Count" | "Damage", _) => Raw,
            (Stack, "tag", 10) => StackTag,
            (StackTag, "ench", 9) => Raw,
            _ => Skip,
        }
    }
}

struct Reader<'a> {
    input: &'a [u8],
    remaining: usize,
    uid: Option<usize>,
    output: Vec<u8>,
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

    fn copy_consumed(&mut self, start: &[u8]) {
        self.output
            .extend_from_slice(&start[..start.len() - self.input.len()]);
    }

    fn compound(&mut self, depth: usize, view: View) -> io::Result<()> {
        let start = self.input;
        let before = self.output.len();
        let mut health = false;
        let mut names = HashSet::new();
        loop {
            let header = self.input;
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
            if view == View::Attribute && name == "Name" && child == 8 {
                health = self.input.starts_with(b"\x10\x00minecraft:health");
            }
            match view.field(name, child) {
                View::Skip => self.tag(child, depth + 1, View::Skip)?,
                View::Raw => {
                    self.tag(child, depth + 1, View::Skip)?;
                    self.copy_consumed(header);
                }
                nested => {
                    self.copy_consumed(header);
                    self.tag(child, depth + 1, nested)?;
                }
            }
        }
        if view == View::Attribute && !health {
            self.output.truncate(before);
        } else if view == View::Stack && !names.is_empty() && self.output.len() == before {
            // A malformed buyB with only extra fields is not a valid empty stack.
            self.copy_consumed(start);
        } else if view != View::Skip {
            self.output.push(0);
        }
        Ok(())
    }

    fn list(&mut self, depth: usize, view: View) -> io::Result<()> {
        let element = self.byte()?;
        let count = number(&mut self.input)?;
        if element > 12 || (element == 0 && count != 0) || count > self.remaining {
            return Err(invalid());
        }
        if view == View::Skip {
            for _ in 0..count {
                self.tag(element, depth + 1, View::Skip)?;
            }
            return Ok(());
        }
        if count != 0 && element != 10 {
            return Err(invalid());
        }
        let entry = if view == View::Attributes {
            View::Attribute
        } else {
            View::Recipe
        };
        self.output.push(element);
        let pos = self.output.len();
        self.output.extend_from_slice(&[0; 4]);
        let mut kept = 0u32;
        for _ in 0..count {
            let before = self.output.len();
            self.tag(element, depth + 1, entry)?;
            kept += u32::from(self.output.len() != before);
        }
        self.output[pos..pos + 4].copy_from_slice(&kept.to_le_bytes());
        Ok(())
    }

    fn tag(&mut self, kind: u8, depth: usize, view: View) -> io::Result<()> {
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
            9 => self.list(depth, view)?,
            10 => self.compound(depth, view)?,
            _ => return Err(invalid()),
        }
        Ok(())
    }
}

// A disk block palette is a sequence of named roots, possibly followed by
// another storage layer. Skip state values with the same bounded NBT reader.
pub fn palette_names(data: &[u8], count: usize) -> io::Result<Vec<&str>> {
    let mut reader = Reader {
        input: data,
        remaining: data.len(),
        uid: None,
        output: Vec::new(),
    };
    let mut names = Vec::with_capacity(count);
    for _ in 0..count {
        if reader.byte()? != 10 {
            return Err(invalid());
        }
        reader.name()?;
        let mut block = None;
        loop {
            let tag = reader.byte()?;
            if tag == 0 {
                break;
            }
            if reader.name()? == "name" {
                if tag != 8 || block.is_some() {
                    return Err(invalid());
                }
                block = Some(reader.name()?);
            } else {
                reader.tag(tag, 1, View::Skip)?;
            }
        }
        names.push(block.ok_or_else(invalid)?);
    }
    Ok(names)
}

fn project(data: &[u8], map: bool) -> io::Result<(u32, Vec<u8>)> {
    let mut reader = Reader {
        input: data,
        remaining: 16_384,
        uid: None,
        output: Vec::new(),
    };
    if reader.byte()? != 10 {
        return Err(invalid());
    }
    reader.name()?;
    if map {
        reader.copy_consumed(data);
    }
    reader.tag(10, 0, if map { View::Root } else { View::Skip })?;
    if !reader.input.is_empty() {
        return Err(invalid());
    }
    let offset = data.len() - reader.uid.ok_or_else(invalid)?;
    Ok((offset as u32, reader.output))
}

pub fn scan(mut input: impl Read, mut output: impl Write, magic: &[u8; 8]) -> io::Result<()> {
    let map = magic == MAP_MAGIC;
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
        let (offset, row) = project(data, map).unwrap_or_default();
        result.extend_from_slice(&offset.to_le_bytes());
        if map {
            result.extend_from_slice(&(row.len() as u32).to_le_bytes());
            result.extend_from_slice(&row);
        }
    }
    output.write_all(magic)?;
    output.write_all(&(count as u32).to_le_bytes())?;
    output.write_all(&result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACTOR: &[u8] = b"\x0a\0\0\x04\x08\0UniqueID\x01\0\0\0\0\0\0\0\0";

    #[test]
    fn keep_duplicate_health_evidence_and_validate_discarded_data() {
        let prefix = &ACTOR[..ACTOR.len() - 1];
        let list = &b"\x09\x0a\0Attributes\x0a"[..];
        let health = &b"\x08\x04\0Name\x10\0minecraft:health\0"[..];
        let other = &b"\x08\x04\0Name\x03\0abc\0"[..];
        let input = [prefix, list, b"\x03\0\0\0", health, other, health, b"\0"].concat();
        let expected = [prefix, list, b"\x02\0\0\0", health, health, b"\0"].concat();
        assert_eq!(project(&input, true).unwrap(), (14, expected));
        // Even a duplicate name in an unused attribute invalidates the record.
        let bad = [
            prefix,
            list,
            b"\x01\0\0\0",
            &other[..other.len() - 1],
            other,
            b"\0",
        ]
        .concat();
        assert!(project(&bad, true).is_err());
    }

    #[test]
    fn require_complete_unambiguous_root() {
        assert_eq!(project(ACTOR, false).unwrap(), (14, vec![]));
        assert_eq!(project(ACTOR, true).unwrap(), (14, ACTOR.to_vec()));
        for end in 0..ACTOR.len() {
            assert!(project(&ACTOR[..end], true).is_err());
        }
        let end = ACTOR.len() - 1;
        for suffix in [
            &ACTOR[3..],                      // duplicate
            b"\x09\x01\0x\x0d\0\0\0\0\0",     // invalid list type
            b"\x0c\x01\0x\xff\xff\xff\xff\0", // negative array length
            b"\x08\x01\0\xff\x01\0x\0",       // escaped name
            b"\0\0",                          // trailing byte
        ] {
            for map in [false, true] {
                assert!(project(&[&ACTOR[..end], suffix].concat(), map).is_err());
            }
        }
        let nested = [&b"\x0a\0\0\x0a\x01\0x"[..], &ACTOR[3..], b"\0"].concat();
        assert!(project(&nested, true).is_err());
    }

    #[test]
    fn reject_incomplete_or_unbounded_frames_without_partial_results() {
        for (count, size) in [(MAX_ACTORS + 1, 0), (1, MAX_RECORD + 1), (2, 1)] {
            let mut input = (count as u32).to_le_bytes().to_vec();
            input.extend_from_slice(&(size as u32).to_le_bytes());
            input.push(0);
            let mut out = Vec::new();
            assert!(scan(&input[..], &mut out, MAP_MAGIC).is_err());
            assert!(out.is_empty());
        }
    }
}
