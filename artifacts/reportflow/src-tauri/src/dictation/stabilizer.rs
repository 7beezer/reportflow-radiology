pub struct TranscriptStabilizer {
    /// Finalized text from earlier phrases (survives VAD pauses).
    session: String,
    /// Stable prefix within the current phrase decode.
    phrase_stable: String,
    tentative: String,
    last_decode: String,
    full_buf: String,
}

impl TranscriptStabilizer {
    pub fn new() -> Self {
        Self {
            session: String::new(),
            phrase_stable: String::new(),
            tentative: String::new(),
            last_decode: String::new(),
            full_buf: String::new(),
        }
    }

    #[allow(dead_code)]
    pub fn reset(&mut self) {
        self.session.clear();
        self.phrase_stable.clear();
        self.tentative.clear();
        self.last_decode.clear();
        self.full_buf.clear();
    }

    pub fn finalize_phrase(&mut self) {
        let phrase = join_text(&self.phrase_stable, &self.tentative);
        self.session = join_text(&self.session, &phrase);
        self.phrase_stable.clear();
        self.tentative.clear();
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

        self.phrase_stable.clear();
        for (i, w) in curr_words[..stable_len].iter().enumerate() {
            if i > 0 {
                self.phrase_stable.push(' ');
            }
            self.phrase_stable.push_str(w);
        }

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
        let current = join_text(&self.phrase_stable, &self.tentative);
        let combined = join_text(&self.session, &current);
        self.full_buf.push_str(&combined);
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

#[cfg(test)]
mod tests {
    use super::TranscriptStabilizer;

    #[test]
    fn preserves_finalized_phrase_across_updates() {
        let mut s = TranscriptStabilizer::new();
        s.update("hello world");
        s.finalize_phrase();
        s.update("next phrase");
        assert!(s.full().starts_with("hello world"));
        assert!(s.full().contains("next"));
    }

    #[test]
    fn does_not_emit_bracket_garbage_on_empty_decode() {
        let mut s = TranscriptStabilizer::new();
        s.update("[[ [[");
        let first = s.full();
        s.update("");
        assert_eq!(first, "[[ [[");
        assert_eq!(s.full(), "[[ [[");
    }
}
