use crate::AppState;
use std::path::PathBuf;
use tauri::State;

fn images_dir(_state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let data_dir = crate::dirs_data_dir();
    let dir = PathBuf::from(data_dir).join("images");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Save a settings image (header/signature) to the filesystem.
/// `name` should be "headerImage" or "signature".
/// `bytes` is the raw image bytes (PNG/JPG from canvas toDataURL).
#[tauri::command]
pub fn save_settings_image(
    name: String,
    bytes: Vec<u8>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = images_dir(&state)?;
    let path = dir.join(format!("{}.png", name));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    // Return a file:// URL that the frontend can use as an <img> src
    let url = path.to_string_lossy().to_string();
    Ok(url)
}

/// Load a settings image from the filesystem.
/// Returns the raw PNG bytes, or None if the image doesn't exist.
#[tauri::command]
pub fn load_settings_image(
    name: String,
    state: State<'_, AppState>,
) -> Result<Option<Vec<u8>>, String> {
    let dir = images_dir(&state)?;
    let path = dir.join(format!("{}.png", name));
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(Some(bytes))
}

/// Delete a settings image from the filesystem.
#[tauri::command]
pub fn delete_settings_image(
    name: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let dir = images_dir(&state)?;
    let path = dir.join(format!("{}.png", name));
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Return the filesystem path to the images directory, for the frontend
/// to construct asset:// URLs.
#[tauri::command]
pub fn get_images_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = images_dir(&state)?;
    Ok(dir.to_string_lossy().to_string())
}
