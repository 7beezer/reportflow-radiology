/// Fixed-size circular PCM buffer (mono f32).
pub struct RingBuffer {
    buffer: Vec<f32>,
    write_pos: usize,
    filled: usize,
}

impl RingBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            buffer: vec![0.0; capacity],
            write_pos: 0,
            filled: 0,
        }
    }

    pub fn push(&mut self, samples: &[f32]) {
        for &sample in samples {
            self.buffer[self.write_pos] = sample;
            self.write_pos = (self.write_pos + 1) % self.buffer.len();
            self.filled = self.filled.saturating_add(1).min(self.buffer.len());
        }
    }

    pub fn len(&self) -> usize {
        self.filled
    }

    /// Copy the last `n` samples into `out`, returning the number of samples written.
    /// Reuses the caller's buffer to avoid per-call allocation.
    pub fn last_n_into(&self, n: usize, out: &mut Vec<f32>) -> usize {
        let take = n.min(self.filled);
        out.clear();
        out.reserve(take.saturating_sub(out.capacity()));
        let mut read_pos = (self.write_pos + self.buffer.len() - take) % self.buffer.len();
        for _ in 0..take {
            out.push(self.buffer[read_pos]);
            read_pos = (read_pos + 1) % self.buffer.len();
        }
        take
    }
}
