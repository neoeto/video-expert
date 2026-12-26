mod commands;
mod state;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,wgpu_core=warn,wgpu_hal=warn".into()),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            commands::get_project_snapshot,
            commands::new_project,
            commands::save_project,
            commands::open_project,
            commands::list_recent_projects,
            commands::autosave_project,
            commands::get_recovery_info,
            commands::restore_autosave,
            commands::discard_autosave,
            commands::relink_asset,
            commands::import_media_files,
            commands::dispatch_edit,
            commands::validate_lut_file,
            commands::undo_edit,
            commands::redo_edit,
            commands::detach_audio,
            commands::get_waveform,
            commands::get_asset_thumbnail,
            commands::render_preview_frame,
            commands::start_playback,
            commands::pause_playback,
            commands::get_playback_status,
            commands::start_video_export,
            commands::start_audio_export,
            commands::cancel_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VideoExpert Tauri application");
}
