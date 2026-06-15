pub struct TranscriptStabilizer {
    committed: String,
    tentative: String,
    last_decode: String,
}

impl TranscriptStabilizer {
    pub fn new() -> Self {
        Self {
            committed: String::new(),
            tentative: String::new(),
            last_decode: String::new(),
        }
    }

    pub fn reset(&mut self) {
        self.committed.clear();
        self.tentative.clear();
        self.last_decode.clear();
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
                changed: false,
            };
        }

        let prev_words: Vec<&str> = if self.last_decode.is_empty() {
            vec![]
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

        let stable_text = curr_words[..stable_len].join(" ");
        let new_tentative = curr_words[stable_len..].join(" ");
        let prev_full = self.full();

        if !stable_text.is_empty() {
            self.committed = join_text(&self.committed, &stable_text);
        }
        self.tentative = new_tentative;
        self.last_decode = normalized.to_string();

        let full = self.full();
        StabilizerUpdate {
            full: full.clone(),
            tentative: self.tentative.clone(),
            changed: full != prev_full,
        }
    }

    pub fn full(&self) -> String {
        join_text(&self.committed, &self.tentative)
    }

    pub fn tentative(&self) -> &str {
        &self.tentative
    }
}

pub struct StabilizerUpdate {
    pub full: String,
    pub tentative: String,
    pub changed: bool,
}

fn join_text(a: &str, b: &str) -> String {
    match (a.is_empty(), b.is_empty()) {
        (true, true) => String::new(),
        (true, false) => b.to_string(),
        (false, true) => a.to_string(),
        (false, false) => format!("{} {}", a, b),
    }
}
