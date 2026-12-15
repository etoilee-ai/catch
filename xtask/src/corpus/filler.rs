//! Deterministic randomness, filler text and timestamps for the synthetic corpus. Only integer
//! arithmetic decides what is written, so a preset writes the same bytes on every platform.

/// Lorem ipsum, the conventional filler, so nobody takes a generated conversation for a real one.
const LATIN: &str = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor \
    incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco \
    laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse \
    cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia \
    deserunt mollit anim id est laborum";

/// Chinese words that say "synthetic filler text": most prompts Catch indexes are Chinese, and
/// search splits CJK text differently from Latin text.
const CHINESE: &str = "合成 填充 示例 文本 样例 数据 段落 占位 内容 演示 语料";

/// Size of the shared block that tool output, file contents and other stripped strings are cut
/// from; slicing it keeps generating hundreds of megabytes fast.
const POOL: usize = 1 << 20;

/// SplitMix64: small, fast and the same everywhere.
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// A value in `0..n`.
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }

    pub fn one_in(&mut self, n: usize) -> bool {
        self.below(n) == 0
    }

    /// A value in `lo..=hi`, about as likely between 1 and 2 KB as between 1 and 2 MB, as session
    /// and output sizes are.
    pub fn spread(&mut self, lo: usize, hi: usize) -> usize {
        let lo = lo.max(1);
        let doublings = (hi / lo).max(1).ilog2() as usize;
        let base = lo << self.below(doublings + 1);
        (base + self.below(base)).min(hi)
    }

    pub fn uuid(&mut self) -> String {
        let (a, b) = (self.next_u64(), self.next_u64());
        format!(
            "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
            a >> 32,
            (a >> 16) & 0xffff,
            a & 0xfff,
            ((b >> 48) & 0x3fff) | 0x8000,
            b & 0xffff_ffff_ffff
        )
    }

    pub fn hex(&mut self, len: usize) -> String {
        let mut out = String::with_capacity(len + 16);
        while out.len() < len {
            out.push_str(&format!("{:016x}", self.next_u64()));
        }
        out.truncate(len);
        out
    }
}

/// Words for what people and agents say, and a block of lines for what the archive strips.
pub struct Filler {
    latin: Vec<&'static str>,
    chinese: Vec<&'static str>,
    pool: String,
}

impl Filler {
    pub fn new(rng: &mut Rng) -> Self {
        let latin: Vec<&str> = LATIN.split_whitespace().collect();
        let chinese = CHINESE.split_whitespace().collect();
        let mut pool = String::with_capacity(POOL + 128);
        let mut line = 0;
        while pool.len() < POOL {
            let word = latin[rng.below(latin.len())];
            pool.push_str(word);
            line += word.len() + 1;
            if line > 60 + rng.below(40) {
                pool.push('\n');
                line = 0;
            } else {
                pool.push(' ');
            }
        }
        pool.truncate(POOL);
        Self { latin, chinese, pool }
    }

    /// `len` bytes of filler lines, as tool output or file contents.
    pub fn block(&self, rng: &mut Rng, len: usize) -> String {
        let mut out = String::with_capacity(len);
        while out.len() < len {
            let take = (len - out.len()).min(POOL);
            let start = rng.below(POOL - take + 1);
            // The pool is ASCII, so every offset is a character boundary.
            out.push_str(&self.pool[start..start + take]);
        }
        out
    }

    /// A sentence of about `len` bytes, Chinese one time in three.
    pub fn sentence(&self, rng: &mut Rng, len: usize) -> String {
        let chinese = rng.one_in(3);
        let mut out = String::with_capacity(len + 16);
        while out.len() < len {
            if chinese {
                out.push_str(self.chinese[rng.below(self.chinese.len())]);
                if rng.one_in(6) {
                    out.push('，');
                }
            } else {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(self.latin[rng.below(self.latin.len())]);
            }
        }
        out.push(if chinese { '。' } else { '.' });
        out
    }
}

/// `2026-11-19T18:36:28.398Z`, as both agents write times, for milliseconds since the Unix epoch.
pub fn timestamp(ms: u64) -> String {
    let (date, rest) = (ms / 86_400_000, ms % 86_400_000);
    let (hours, minutes, seconds) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    format!("{}T{hours:02}:{minutes:02}:{seconds:02}.{:03}Z", day(date), rest % 1000)
}

/// `2026-11-19` for days since the Unix epoch (Howard Hinnant's civil-from-days algorithm).
pub fn day(days: u64) -> String {
    let z = days + 719_468;
    let (era, doe) = (z / 146_097, z % 146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + u64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_written_as_the_agents_write_them() {
        assert_eq!(timestamp(1_777_593_600_000), "2026-05-01T00:00:00.000Z");
        assert_eq!(timestamp(1_795_163_330_653), "2026-11-20T08:28:50.653Z");
        assert_eq!(day(0), "1970-01-01");
    }
}
