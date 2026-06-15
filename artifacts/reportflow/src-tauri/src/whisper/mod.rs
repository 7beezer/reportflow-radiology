#[cfg(not(windows))]
mod rs_backend;
#[cfg(windows)]
pub mod cli_backend;

#[cfg(not(windows))]
pub use rs_backend::{ensure_worker, transcribe};

#[cfg(windows)]
pub use cli_backend::{ensure_worker, transcribe};
