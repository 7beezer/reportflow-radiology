---
name: Tauri SQLite additive migrations
description: How to safely add new columns to an existing SQLite DB in Tauri without breaking existing installs.
---

## Rule
`CREATE TABLE IF NOT EXISTS` handles fresh installs. For adding new columns to tables that may already exist on a user's machine, use `ALTER TABLE ... ADD COLUMN` wrapped in `let _ =` to silently ignore the "duplicate column" error SQLite returns when the column already exists.

```rust
// Safe additive migration — ignored if column already present
let _ = conn.execute_batch(
    "ALTER TABLE reports ADD COLUMN template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL;"
);
```

Run these after the main `CREATE TABLE IF NOT EXISTS` block, before seeding. Never use destructive migrations (DROP COLUMN, recreate table) in production paths — they lose user data.

**Why:** SQLite does not support `ADD COLUMN IF NOT EXISTS`, and users may have existing DBs from older versions. Wrapping with `let _ =` is the idiomatic Rust approach to ignore the expected error.
