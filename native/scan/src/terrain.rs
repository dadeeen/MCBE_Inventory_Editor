//! Overworld surface samples. Keep one unfinished chunk per worker and
//! resolve only the leading fragment when joining ordered worker results.
use super::{actors, invalid};
use std::io;

// Three channels, each with a chunk value and sixteen 4x4 cells in Z-major order.
pub const SAMPLE_SIZE: usize = 3 * 17;

#[derive(Clone, Copy, PartialEq)]
enum Material {
    Empty,
    Other,
    Water,
    Built,
}

fn material(name: &str) -> Material {
    use Material::*;
    let Some(block) = name.strip_prefix("minecraft:") else {
        return Other;
    };
    match block {
        "air" | "invisible_bedrock" => Empty,
        "water" | "flowing_water" | "seagrass" | "kelp" | "bubble_column" => Water,
        "brick_block" | "stonebrick" | "glass" | "glass_pane" | "planks" | "bookshelf"
        | "crafting_table" | "chest" | "furnace" | "barrel" | "polished_andesite"
        | "polished_diorite" => Built,
        _ if [
            "_planks",
            "_stairs",
            "_slab",
            "_bricks",
            "_concrete",
            "_glass",
            "_tiles",
            "_wall",
        ]
        .iter()
        .any(|suffix| block.ends_with(suffix)) =>
        {
            Built
        }
        _ => Other,
    }
}

// Only the first on-disk layer represents surface blocks. Do not turn
// waterlogged stairs into rivers. Invalid or runtime palettes add no color.
struct Layer<'a> {
    words: &'a [u8],
    bits: usize,
    per_word: usize,
    palette: Vec<Material>,
}
impl<'a> Layer<'a> {
    fn read(raw: &'a [u8], section: i8) -> Option<Self> {
        let header = match raw.first()? {
            8 => 2,
            9 if *raw.get(2)? as i8 == section => 3,
            _ => return None,
        };
        if !(1..=8).contains(raw.get(1)?) {
            return None;
        }
        let flags = *raw.get(header)?;
        let bits = usize::from(flags >> 1);
        if flags & 1 != 0 || !matches!(bits, 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 16) {
            return None;
        }
        let per_word = 32 / bits.max(1);
        let len = if bits == 0 {
            0
        } else {
            4096usize.div_ceil(per_word) * 4
        };
        let (words, mut roots) = raw.get(header + 1..)?.split_at_checked(len)?;
        let count = if bits == 0 && roots.first() == Some(&10) {
            1
        } else {
            super::number(&mut roots).ok()?
        };
        if count == 0 || count > 4096.min(1 << bits) {
            return None;
        }
        let palette = actors::palette_names(roots, count)
            .ok()?
            .into_iter()
            .map(material)
            .collect();
        Some(Self {
            words,
            bits,
            per_word,
            palette,
        })
    }
    fn at(&self, index: usize) -> Material {
        if self.bits == 0 {
            return self.palette[0];
        }
        let start = 4 * (index / self.per_word);
        let word = u32::from_le_bytes(self.words[start..start + 4].try_into().unwrap());
        let index = (word >> (self.bits * (index % self.per_word))) & ((1 << self.bits) - 1);
        self.palette
            .get(index as usize)
            .copied()
            .unwrap_or(Material::Empty)
    }
}

struct Chunk {
    key: [u8; 8],
    start: usize,
    heights: [i16; 256],
    sections: u32,
    surface: [Material; 256],
}
impl Chunk {
    fn new(key: &[u8], raw: &[u8], start: usize) -> Option<Self> {
        let mut heights = [-999; 256];
        let mut sections = 0;
        for (h, pair) in heights.iter_mut().zip(raw.get(..512)?.as_chunks::<2>().0) {
            let v = i16::from_le_bytes(*pair);
            if (1..=384).contains(&v) {
                *h = v - 64;
                sections |= 1 << (v / 16) | 1 << ((v - 1) / 16);
            }
        }
        Some(Self {
            key: key[..8].try_into().unwrap(),
            start,
            heights,
            sections,
            surface: [Material::Empty; 256],
        })
    }
    fn apply(&mut self, key: &[u8], raw: &[u8]) {
        let section = key[9] as i8;
        if self.key != key[..8] || self.sections & (1 << (section + 4)) == 0 {
            return;
        }
        let Some(layer) = Layer::read(raw, section) else {
            return;
        };
        for (i, &height) in self.heights.iter().enumerate() {
            let y = height - i16::from(section) * 16;
            // Thin blocks can be one above the solid surface. Sections use
            // unsigned key order, so either candidate can arrive first at Y=0.
            for local in [y, y - 1] {
                if !(0..16).contains(&local) {
                    continue;
                }
                let block = layer.at((i % 16) * 256 + (i / 16) * 16 + local as usize);
                if block != Material::Empty {
                    if local == y || self.surface[i] == Material::Empty {
                        self.surface[i] = block;
                    }
                    break;
                }
            }
        }
    }
    fn write(self, data: &mut [u8]) {
        let sample = &mut data[self.start..self.start + SAMPLE_SIZE];
        for (i, kind) in self.surface.into_iter().enumerate() {
            let offset = match kind {
                Material::Water => 17,
                Material::Built => 34,
                _ => continue,
            };
            sample[offset] = sample[offset].saturating_add(1);
            sample[offset + 1 + (i / 64) * 4 + i % 16 / 4] += 1;
        }
    }
}

#[derive(Default)]
pub struct Surfaces {
    // A worker's first key can be an older version of the preceding key.
    // In that case its sections belong to the preceding worker's heights.
    first: Option<Box<Chunk>>,
    leading: Vec<([u8; 10], Vec<u8>)>,
    current: Option<Box<Chunk>>,
}
impl Surfaces {
    pub fn begin(&mut self, key: &[u8], raw: &[u8], start: usize, first: bool, data: &mut [u8]) {
        self.finish(data);
        let chunk = Chunk::new(key, raw, start).map(Box::new);
        if first {
            self.first = chunk;
        } else {
            self.current = chunk;
        }
    }
    pub fn section(&mut self, key: &[u8], raw: &[u8], first: &[u8]) -> io::Result<()> {
        if !(-4..=19).contains(&(key[9] as i8)) {
            return Ok(());
        }
        if let Some(chunk) = &mut self.current {
            chunk.apply(key, raw)
        } else if first.starts_with(&key[..8]) {
            if self
                .leading
                .iter()
                .map(|(_, data)| data.len())
                .sum::<usize>()
                + raw.len()
                > super::MAX_BLOCK
            {
                return Err(invalid());
            }
            self.leading.push((key.try_into().unwrap(), raw.to_vec()));
        }
        Ok(())
    }
    pub fn join(
        &mut self,
        next: Self,
        base: usize,
        skip: usize,
        last: Option<&[u8]>,
        data: &mut [u8],
    ) {
        if skip == 0 {
            if let Some(mut head) = next.first {
                self.finish(data);
                head.start += base;
                self.current = Some(head);
            }
        }
        if let Some(chunk) = &mut self.current {
            for (key, raw) in next.leading {
                if Some(key.as_slice()) != last {
                    chunk.apply(&key, &raw);
                }
            }
        }
        if let Some(mut tail) = next.current {
            self.finish(data);
            tail.start = base + (tail.start - skip);
            self.current = Some(tail);
        }
    }
    pub fn finish(&mut self, data: &mut [u8]) {
        if let Some(chunk) = self.current.take() {
            chunk.write(data);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_requires_a_valid_disk_palette_and_the_case_sensitive_vanilla_name() {
        let water = b"\x0a\0\0\x08\x04\0name\x0f\0minecraft:water\0";
        let mut layer = vec![9, 1, 255, 0];
        layer.extend(water);
        for end in 0..layer.len() {
            assert!(Layer::read(&layer[..end], -1).is_none());
        }
        assert!(Layer::read(&layer, 0).is_none());
        assert!(Layer::read(&layer, -1).unwrap().at(4095) == Material::Water);
        layer[3] = 1;
        assert!(Layer::read(&layer, -1).is_none());
        assert!(material("minecraft:water_cauldron") == Material::Other);
        assert!(material("minecraft:Water") == Material::Other);
        assert!(material("custom:oak_planks") == Material::Other);
        assert!(material("minecraft:oak_planks") == Material::Built);
    }

    #[test]
    fn missing_palette_index_is_not_water() {
        let mut raw = vec![8, 1, 2];
        raw.extend([0; 512]);
        raw[3] = 1;
        raw.extend(1u32.to_le_bytes());
        raw.extend(b"\x0a\0\0\x08\x04\0name\x0f\0minecraft:water\0");
        let layer = Layer::read(&raw, 4).unwrap();
        assert!(layer.at(0) == Material::Empty);
        assert!(layer.at(1) == Material::Water);
    }
}
