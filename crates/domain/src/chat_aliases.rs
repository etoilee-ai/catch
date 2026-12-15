use std::collections::BTreeSet;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// Source-navigation locations with constant-time response-budget accounting.
#[derive(Debug, Clone, Default)]
pub struct ChatSourceAliases {
    single: Option<String>,
    ids: BTreeSet<String>,
    string_bytes: usize,
}

impl ChatSourceAliases {
    pub fn is_empty(&self) -> bool {
        self.single.is_none() && self.ids.is_empty()
    }

    pub fn len(&self) -> usize {
        self.ids.len() + usize::from(self.single.is_some())
    }

    pub fn iter(&self) -> impl Iterator<Item = &String> {
        self.single.iter().chain(self.ids.iter())
    }

    pub fn insert(&mut self, id: String) {
        let bytes = id.len();
        if self.ids.is_empty() {
            match self.single.take() {
                None => self.single = Some(id),
                Some(old) if old == id => {
                    self.single = Some(old);
                    return;
                }
                Some(old) => self.ids.extend([old, id]),
            }
        } else if !self.ids.insert(id) {
            return;
        }
        self.string_bytes += bytes;
    }

    pub fn remove(&mut self, id: &str) {
        let removed = if self.single.as_deref() == Some(id) { self.single.take() } else { self.ids.take(id) };
        if let Some(id) = removed {
            self.string_bytes -= id.len();
        }
        if self.ids.len() == 1 {
            self.single = self.ids.pop_first();
            // Release the empty root when returning to compact single-location storage.
            self.ids = BTreeSet::new();
        }
    }

    pub fn merge(&mut self, other: &mut Self) {
        // Move the larger set and insert the smaller one, avoiding quadratic replay copies.
        if other.len() > self.len() {
            std::mem::swap(self, other);
        }
        for id in other.single.take().into_iter().chain(std::mem::take(&mut other.ids)) {
            self.insert(id);
        }
        other.string_bytes = 0;
    }

    pub fn memory_bytes(&self) -> usize {
        self.node_bytes() + self.string_bytes
    }

    pub fn allocated_bytes(&self) -> usize {
        self.node_bytes() + self.iter().map(String::capacity).sum::<usize>()
    }

    fn node_bytes(&self) -> usize {
        // One leaf owns up to eleven keys; larger trees also need half-full internal nodes.
        match self.ids.len() {
            0 => 0,
            1..=11 => 512,
            count => 512 + 96 * count,
        }
    }
}

impl<'de> Deserialize<'de> for ChatSourceAliases {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut ids = BTreeSet::<String>::deserialize(deserializer)?;
        let string_bytes = ids.iter().map(String::len).sum();
        let single = if ids.len() == 1 { ids.pop_first() } else { None };
        if ids.is_empty() {
            ids = BTreeSet::new();
        }
        Ok(Self { single, ids, string_bytes })
    }
}

impl Serialize for ChatSourceAliases {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.iter())
    }
}
