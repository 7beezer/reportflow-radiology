pub struct TranscriptStabilizer {
    committed: String,
    tentative: String,
    last_decode: String,
    /// Reusable buffer for full() to avoid allocation on every call.
    full_buf: String,
}

impl TranscriptStabilizer {
    pub fn new() -> Self {
        Self {
            committed: String::new(),
            tentative: String::new(),
            last_decode: String::new(),
            full_buf: String::new(),
        }
    }

    #[allow(dead_code)]
    pub fn reset(&mut self) {
        self.committed.clear();
        self.tentative.clear();
        self.last_decode.clear();
        self.full_buf.clear();
    }

    pub fn finalize_phrase(&mut self) {
        if !self.tentative.is_empty() {
            self.committed = join_text(&self.committed, &self.tentative);
            self.tentative.clear();
        }
        self.last_decode.clear();
    }

    pub fn update(&mut self, decode: &str) -> StabilizerUpdate {
        let normalized = decode.trim();
        if normalized.is_empty() {
            return StabilizerUpdate {
                full: self.full(),
                tentative: self.tentative.clone(),
            };
        }

        // Find the longest common prefix of words between last and current decode.
        // Use iterators to avoid Vec allocations.
        let prev_words: Vec<&str> = if self.last_decode.is_empty() {
            Vec::new()
        } else {
            self.last_decode.split_whitespace().collect()
        };
        let curr_words: Vec<&str> = normalized.split_whitespace().collect();

        let mut stable_len = 0usize;
        for i in 0..prev_words.len().min(curr_words.len()) {
            if prev_words[i] == curr_words[i] {
                stable_len = i + 1;
            } else {
                break;
            }
        }

        // Build stable text and tentative without intermediate joins
        if stable_len > 0 {
            // Append stable words to committed
            for w in &curr_words[..stable_len] {
                if self.committed.is_empty() {
                    self.committed.push_str(w);
                } else {
                    self.committed.push(' ');
                    self.committed.push_str(w);
                }
            }
        }

        // Build tentative from remaining words
        self.tentative.clear();
        for (i, w) in curr_words[stable_len..].iter().enumerate() {
            if i > 0 {
                self.tentative.push(' ');
            }
            self.tentative.push_str(w);
        }

        self.last_decode = normalized.to_string();

        StabilizerUpdate {
            full: self.full(),
            tentative: self.tentative.clone(),
        }
    }

    pub fn full(&mut self) -> String {
        self.full_buf.clear();
        match (self.committed.is_empty(), self.tentative.is_empty()) {
            (true, true) => {},
            (true, false) => self.full_buf.push_str(&self.tentative),
            (false, true) => self.full_buf.push_str(&self.committed),
            (false, false) => {
                self.full_buf.push_str(&self.committed);
                self.full_buf.push(' ');
                self.full_buf.push_str(&self.tentative);
            }
        }
        self.full_buf.clone()
    }

    pub fn tentative(&self) -> &str {
        &self.tentative
    }
}

pub struct StabilizerUpdate {
    pub full: String,
    pub tentative: String,
}

fn join_text(a: &str, b: &str) -> String {
    match (a.is_empty(), b.is_empty()) {
        (true, true) => String::new(),
        (true, false) => b.to_string(),
        (false, true) => a.to_string(),
        (false, false) => format!("{} {}", a, b),
    }
}
