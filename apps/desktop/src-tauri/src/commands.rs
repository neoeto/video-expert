use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;
use ve_core::{EditCommand, FrameRate, Project, TimeUs, evaluate_timeline};
use ve_export::{
    AudioTimelineExportConfig, ExportProgress, VideoExportConfig, export_audio_timeline,
    export_video,
};
use ve_media::{
    AudioExportFormat, AudioExtractOptions, WaveformData, extract_audio_file, probe_media,
};
use ve_render::{GpuCompositor, load_lut_from_spec};

use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshot {
    pub project: Project,
    pub can_undo: bool,
    pub can_redo: bool,
    pub duration_us: TimeUs,
    pub current_project_path: Option<String>,
    pub dirty: bool,
    pub missing_asset_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProjectEntry {
    pub path: String,
    pub name: String,
    pub last_opened_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryInfo {
    pub project_name: String,
    pub original_path: Option<String>,
    pub saved_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelinkResult {
    pub snapshot: ProjectSnapshot,
    pub relinked_count: usize,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn app_storage_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn autosave_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let dir = app_storage_dir(app)?;
    Ok((
        dir.join("autosave.veproj.json"),
        dir.join("autosave_meta.json"),
    ))
}

fn recent_projects_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_storage_dir(app)?.join("recent_projects.json"))
}

fn record_recent_project(app: &AppHandle, path: &str, name: &str) {
    let Ok(store_path) = recent_projects_path(app) else {
        return;
    };
    let mut entries: Vec<RecentProjectEntry> = std::fs::read_to_string(&store_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    entries.retain(|e| e.path != path);
    entries.insert(
        0,
        RecentProjectEntry {
            path: path.to_string(),
            name: name.to_string(),
            last_opened_ms: now_epoch_ms(),
        },
    );
    entries.truncate(10);
    if let Ok(json) = serde_json::to_string_pretty(&entries) {
        let _ = std::fs::write(store_path, json);
    }
}

fn clear_autosave_files(app: &AppHandle) {
    if let Ok((proj_p, meta_p)) = autosave_paths(app) {
        let _ = std::fs::remove_file(proj_p);
        let _ = std::fs::remove_file(meta_p);
    }
}

fn make_snapshot(state: &AppState) -> ProjectSnapshot {
    let project = state.project.lock().clone();
    let history = state.history.lock();
    let duration_us = project.duration_us();
    let current_project_path = state.current_project_path.lock().clone();
    let dirty = state.dirty.load(Ordering::Acquire);
    let mut missing_asset_ids: Vec<String> = project
        .assets
        .values()
        .filter(|a| !Path::new(&a.path).exists())
        .map(|a| a.id.clone())
        .collect();
    missing_asset_ids.sort();

    ProjectSnapshot {
        project,
        can_undo: history.can_undo(),
        can_redo: history.can_redo(),
        duration_us,
        current_project_path,
        dirty,
        missing_asset_ids,
    }
}

#[tauri::command]
pub fn get_project_snapshot(state: State<'_, AppState>) -> ProjectSnapshot {
    make_snapshot(&state)
}

#[tauri::command]
pub fn new_project(app: AppHandle, state: State<'_, AppState>, name: String) -> ProjectSnapshot {
    state.stop_playback();
    *state.project.lock() = Project::new(name);
    state.history.lock().clear();
    *state.current_project_path.lock() = None;
    state.dirty.store(false, Ordering::Release);
    clear_autosave_files(&app);
    make_snapshot(&state)
}

#[tauri::command]
pub fn save_project(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<ProjectSnapshot, String> {
    let (json, proj_name) = {
        let proj = state.project.lock();
        let j = proj.to_json_pretty().map_err(|e| e.to_string())?;
        (j, proj.name.clone())
    };
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    *state.current_project_path.lock() = Some(path.clone());
    state.dirty.store(false, Ordering::Release);
    clear_autosave_files(&app);
    record_recent_project(&app, &path, &proj_name);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn open_project(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<ProjectSnapshot, String> {
    state.stop_playback();
    let json = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let proj = Project::from_json(&json).map_err(|e| e.to_string())?;
    let proj_name = proj.name.clone();
    for asset in proj.assets.values() {
        state.media.register_asset(asset);
    }
    *state.project.lock() = proj;
    state.history.lock().clear();
    *state.current_project_path.lock() = Some(path.clone());
    state.dirty.store(false, Ordering::Release);
    record_recent_project(&app, &path, &proj_name);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn list_recent_projects(app: AppHandle) -> Vec<RecentProjectEntry> {
    let Ok(store_path) = recent_projects_path(&app) else {
        return Vec::new();
    };
    std::fs::read_to_string(store_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<RecentProjectEntry>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|e| Path::new(&e.path).exists())
        .collect()
}

#[tauri::command]
pub fn autosave_project(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if !state.dirty.load(Ordering::Acquire) {
        return Ok(());
    }
    let (proj_path, meta_path) = autosave_paths(&app)?;
    let (json, project_name) = {
        let proj = state.project.lock();
        let j = proj.to_json_pretty().map_err(|e| e.to_string())?;
        (j, proj.name.clone())
    };
    let meta = RecoveryInfo {
        project_name,
        original_path: state.current_project_path.lock().clone(),
        saved_at_ms: now_epoch_ms(),
    };
    std::fs::write(&proj_path, json).map_err(|e| e.to_string())?;
    let meta_json = serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?;
    std::fs::write(&meta_path, meta_json).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_recovery_info(app: AppHandle) -> Option<RecoveryInfo> {
    let (proj_path, meta_path) = autosave_paths(&app).ok()?;
    if !proj_path.exists() || !meta_path.exists() {
        return None;
    }
    let meta_str = std::fs::read_to_string(meta_path).ok()?;
    serde_json::from_str::<RecoveryInfo>(&meta_str).ok()
}

#[tauri::command]
pub fn restore_autosave(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    state.stop_playback();
    let (proj_path, meta_path) = autosave_paths(&app)?;
    let json = std::fs::read_to_string(&proj_path).map_err(|e| e.to_string())?;
    let proj = Project::from_json(&json).map_err(|e| e.to_string())?;
    let original_path = std::fs::read_to_string(&meta_path)
        .ok()
        .and_then(|s| serde_json::from_str::<RecoveryInfo>(&s).ok())
        .and_then(|m| m.original_path);

    for asset in proj.assets.values() {
        state.media.register_asset(asset);
    }
    *state.project.lock() = proj;
    state.history.lock().clear();
    *state.current_project_path.lock() = original_path;
    state.dirty.store(true, Ordering::Release);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn discard_autosave(app: AppHandle) -> Result<(), String> {
    clear_autosave_files(&app);
    Ok(())
}

#[tauri::command]
pub fn relink_asset(
    state: State<'_, AppState>,
    asset_id: String,
    new_path: String,
) -> Result<RelinkResult, String> {
    let target = PathBuf::from(&new_path);
    if !target.exists() {
        return Err(format!("选择的文件不存在: {new_path}"));
    }

    let mut relinked_count = 0usize;
    let coalesce = format!("relink:{asset_id}:{}", now_epoch_ms());

    {
        let mut proj = state.project.lock();
        let mut hist = state.history.lock();

        hist.execute_with_coalesce(
            &mut proj,
            EditCommand::RelinkAsset {
                asset_id: asset_id.clone(),
                new_path: new_path.clone(),
            },
            Some(&coalesce),
        )
        .map_err(|e| e.to_string())?;
        if let Some(a) = proj.assets.get(&asset_id) {
            state.media.register_asset(a);
        }
        relinked_count += 1;

        // Auto-relink any other missing assets found in the same directory by filename
        if let Some(parent_dir) = target.parent() {
            let candidates: Vec<(String, PathBuf)> = proj
                .assets
                .values()
                .filter(|a| a.id != asset_id && !Path::new(&a.path).exists())
                .filter_map(|a| {
                    let fname = Path::new(&a.path)
                        .file_name()
                        .or_else(|| Some(std::ffi::OsStr::new(&a.name)))?;
                    let cand = parent_dir.join(fname);
                    if cand.exists() {
                        Some((a.id.clone(), cand))
                    } else {
                        None
                    }
                })
                .collect();

            for (cid, cpath) in candidates {
                let cpath_str = cpath.to_string_lossy().to_string();
                if hist
                    .execute_with_coalesce(
                        &mut proj,
                        EditCommand::RelinkAsset {
                            asset_id: cid.clone(),
                            new_path: cpath_str,
                        },
                        Some(&coalesce),
                    )
                    .is_ok()
                {
                    if let Some(a) = proj.assets.get(&cid) {
                        state.media.register_asset(a);
                    }
                    relinked_count += 1;
                }
            }
        }
    }

    state.dirty.store(true, Ordering::Release);
    Ok(RelinkResult {
        snapshot: make_snapshot(&state),
        relinked_count,
    })
}

#[tauri::command]
pub fn import_media_files(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<ProjectSnapshot, String> {
    for raw in paths {
        let path = PathBuf::from(&raw);
        let asset = probe_media(&path).map_err(|e| e.to_string())?;
        state.media.register_asset(&asset);
        let mut proj = state.project.lock();
        let mut hist = state.history.lock();
        hist.execute(&mut proj, EditCommand::ImportAsset { asset })
            .map_err(|e| e.to_string())?;
    }
    state.dirty.store(true, Ordering::Release);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn dispatch_edit(
    state: State<'_, AppState>,
    command: EditCommand,
    coalesce_key: Option<String>,
) -> Result<ProjectSnapshot, String> {
    let mut proj = state.project.lock();
    let mut hist = state.history.lock();
    hist.execute_with_coalesce(&mut proj, command, coalesce_key.as_deref())
        .map_err(|e| e.to_string())?;
    drop(hist);
    drop(proj);
    state.dirty.store(true, Ordering::Release);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn validate_lut_file(path: String) -> Result<u32, String> {
    let lut = load_lut_from_spec(&path)?;
    Ok(lut.size)
}

#[tauri::command]
pub fn undo_edit(state: State<'_, AppState>) -> Result<ProjectSnapshot, String> {
    let mut proj = state.project.lock();
    let mut hist = state.history.lock();
    hist.undo(&mut proj).map_err(|e| e.to_string())?;
    drop(hist);
    drop(proj);
    state.dirty.store(true, Ordering::Release);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn redo_edit(state: State<'_, AppState>) -> Result<ProjectSnapshot, String> {
    let mut proj = state.project.lock();
    let mut hist = state.history.lock();
    hist.redo(&mut proj).map_err(|e| e.to_string())?;
    drop(hist);
    drop(proj);
    state.dirty.store(true, Ordering::Release);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn detach_audio(
    state: State<'_, AppState>,
    clip_id: String,
) -> Result<ProjectSnapshot, String> {
    let mut proj = state.project.lock();
    let mut hist = state.history.lock();
    hist.execute(&mut proj, EditCommand::DetachAudio { clip_id })
        .map_err(|e| e.to_string())?;
    drop(hist);
    drop(proj);
    state.dirty.store(true, Ordering::Release);
    Ok(make_snapshot(&state))
}

#[tauri::command]
pub fn get_waveform(
    state: State<'_, AppState>,
    asset_id: String,
    buckets_per_sec: Option<u32>,
) -> Result<WaveformData, String> {
    state
        .media
        .get_waveform(&asset_id, buckets_per_sec.unwrap_or(60))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_asset_thumbnail(
    state: State<'_, AppState>,
    asset_id: String,
    time_us: TimeUs,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    let jpeg = state
        .media
        .generate_thumbnail_jpeg(&asset_id, time_us, width.clamp(32, 480), height.clamp(18, 270))
        .map_err(|e| e.to_string())?;
    Ok(Response::new(jpeg))
}

/// Renders the timeline at `time_us` using the wgpu GPU compositor and returns a compact binary
/// response `[width: u32 LE, height: u32 LE, rgba_pixels...]` with zero Base64/JSON overhead.
#[tauri::command]
pub fn render_preview_frame(
    state: State<'_, AppState>,
    time_us: TimeUs,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    let w = width.clamp(64, 1920) & !1;
    let h = height.clamp(36, 1080) & !1;
    let plan = {
        let proj = state.project.lock();
        evaluate_timeline(&proj, time_us.max(0))
    };

    let mut comp_guard = state.compositor.lock();
    if comp_guard.is_none() {
        *comp_guard = Some(GpuCompositor::new().map_err(|e| e.to_string())?);
    }
    let compositor = comp_guard.as_mut().unwrap();
    let frame = compositor
        .render_plan(&plan, state.media.as_ref(), w, h)
        .map_err(|e| e.to_string())?;

    let mut payload = Vec::with_capacity(8 + frame.data.len());
    payload.extend_from_slice(&frame.width.to_le_bytes());
    payload.extend_from_slice(&frame.height.to_le_bytes());
    payload.extend_from_slice(&frame.data);
    Ok(Response::new(payload))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackStatus {
    pub playing: bool,
    pub time_us: TimeUs,
}

#[tauri::command]
pub fn start_playback(state: State<'_, AppState>, start_time_us: TimeUs) {
    state.start_playback(start_time_us);
}

#[tauri::command]
pub fn pause_playback(state: State<'_, AppState>) -> PlaybackStatus {
    let (_, t) = state.current_playback_time_us();
    state.stop_playback();
    state.audio.seek(t);
    PlaybackStatus {
        playing: false,
        time_us: t,
    }
}

#[tauri::command]
pub fn get_playback_status(state: State<'_, AppState>) -> PlaybackStatus {
    let (mut playing, time_us) = state.current_playback_time_us();
    let dur = state.project.lock().duration_us();
    if playing && dur > 0 && time_us >= dur {
        state.stop_playback();
        playing = false;
        return PlaybackStatus {
            playing,
            time_us: dur,
        };
    }
    PlaybackStatus { playing, time_us }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoExportRequest {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps_num: u32,
    pub fps_den: u32,
    pub video_bitrate_kbps: u32,
    pub audio_bitrate_kbps: u32,
    pub prefer_hardware_encoder: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioExportRequest {
    pub output_path: String,
    pub format: AudioExportFormat,
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
    pub asset_id: Option<String>,
    pub start_us: Option<TimeUs>,
    pub duration_us: Option<TimeUs>,
    pub stream_copy_if_possible: Option<bool>,
}

#[tauri::command]
pub fn start_video_export(
    state: State<'_, AppState>,
    request: VideoExportRequest,
    on_progress: Channel<ExportProgress>,
) -> Result<String, String> {
    let job_id = Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .export_cancels
        .lock()
        .insert(job_id.clone(), Arc::clone(&cancel));

    let project = state.project.lock().clone();
    let media = Arc::clone(&state.media);
    let job_id_thread = job_id.clone();

    std::thread::spawn(move || {
        let mut compositor = match GpuCompositor::new() {
            Ok(c) => c,
            Err(e) => {
                let _ = on_progress.send(ExportProgress {
                    job_id: job_id_thread,
                    percent: 0.0,
                    current_frame: 0,
                    total_frames: 0,
                    fps: 0.0,
                    eta_seconds: 0.0,
                    stage: "GPU 初始化失败".into(),
                    done: true,
                    error: Some(e.to_string()),
                });
                return;
            }
        };

        let config = VideoExportConfig {
            output_path: PathBuf::from(&request.output_path),
            width: request.width,
            height: request.height,
            fps: FrameRate::new(request.fps_num, request.fps_den),
            video_bitrate_kbps: request.video_bitrate_kbps,
            audio_bitrate_kbps: request.audio_bitrate_kbps,
            prefer_hardware_encoder: request.prefer_hardware_encoder,
        };

        let res = export_video(
            &job_id_thread,
            &project,
            media.as_ref(),
            &mut compositor,
            &config,
            &cancel,
            |progress| {
                let _ = on_progress.send(progress);
            },
        );

        if let Err(err) = res {
            let _ = on_progress.send(ExportProgress {
                job_id: job_id_thread,
                percent: 0.0,
                current_frame: 0,
                total_frames: 0,
                fps: 0.0,
                eta_seconds: 0.0,
                stage: "导出失败".into(),
                done: true,
                error: Some(err.to_string()),
            });
        }
    });

    Ok(job_id)
}

#[tauri::command]
pub fn start_audio_export(
    state: State<'_, AppState>,
    request: AudioExportRequest,
    on_progress: Channel<ExportProgress>,
) -> Result<String, String> {
    let job_id = Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .export_cancels
        .lock()
        .insert(job_id.clone(), Arc::clone(&cancel));

    let project = state.project.lock().clone();
    let media = Arc::clone(&state.media);
    let job_id_thread = job_id.clone();

    std::thread::spawn(move || {
        // Mode A: Single asset / range direct audio extraction
        if let Some(asset_id) = request.asset_id.as_ref() {
            let Some(input_path) = media.get_asset_path(asset_id) else {
                let _ = on_progress.send(ExportProgress {
                    job_id: job_id_thread,
                    percent: 0.0,
                    current_frame: 0,
                    total_frames: 0,
                    fps: 0.0,
                    eta_seconds: 0.0,
                    stage: "找不到素材文件".into(),
                    done: true,
                    error: Some(format!("asset not found: {asset_id}")),
                });
                return;
            };

            let _ = on_progress.send(ExportProgress {
                job_id: job_id_thread.clone(),
                percent: 25.0,
                current_frame: 0,
                total_frames: 1,
                fps: 0.0,
                eta_seconds: 0.0,
                stage: "正在直接提取素材音轨...".into(),
                done: false,
                error: None,
            });

            let res = extract_audio_file(&AudioExtractOptions {
                input_path,
                output_path: PathBuf::from(&request.output_path),
                format: request.format,
                bitrate_kbps: request.bitrate_kbps,
                sample_rate: request.sample_rate,
                start_us: request.start_us,
                duration_us: request.duration_us,
                stream_copy_if_possible: request.stream_copy_if_possible.unwrap_or(false),
            });

            match res {
                Ok(()) => {
                    let _ = on_progress.send(ExportProgress {
                        job_id: job_id_thread,
                        percent: 100.0,
                        current_frame: 1,
                        total_frames: 1,
                        fps: 0.0,
                        eta_seconds: 0.0,
                        stage: "音频提取完成".into(),
                        done: true,
                        error: None,
                    });
                }
                Err(err) => {
                    let _ = on_progress.send(ExportProgress {
                        job_id: job_id_thread,
                        percent: 0.0,
                        current_frame: 0,
                        total_frames: 1,
                        fps: 0.0,
                        eta_seconds: 0.0,
                        stage: "音频提取失败".into(),
                        done: true,
                        error: Some(err.to_string()),
                    });
                }
            }
            return;
        }

        // Mode B: Full timeline audio mix export
        let config = AudioTimelineExportConfig {
            output_path: PathBuf::from(&request.output_path),
            format: request.format,
            bitrate_kbps: request.bitrate_kbps,
            sample_rate: request.sample_rate,
        };
        let res = export_audio_timeline(
            &job_id_thread,
            &project,
            media.as_ref(),
            &config,
            &cancel,
            |progress| {
                let _ = on_progress.send(progress);
            },
        );
        if let Err(err) = res {
            let _ = on_progress.send(ExportProgress {
                job_id: job_id_thread,
                percent: 0.0,
                current_frame: 0,
                total_frames: 0,
                fps: 0.0,
                eta_seconds: 0.0,
                stage: "音频导出失败".into(),
                done: true,
                error: Some(err.to_string()),
            });
        }
    });

    Ok(job_id)
}

#[tauri::command]
pub fn cancel_export(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    if let Some(flag) = state.export_cancels.lock().remove(&job_id) {
        flag.store(true, Ordering::Release);
    }
    Ok(())
}
