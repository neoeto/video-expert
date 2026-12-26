use std::collections::HashMap;
use std::io::Cursor;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use lru::LruCache;
use parking_lot::Mutex;
use tracing::{debug, warn};
use ve_audio::AudioSampleSource;
use ve_core::{MediaAsset, MediaKind, TimeUs};
use ve_render::{FrameProvider, RgbaFrame};

use crate::audio_extract::{WaveformData, compute_waveform_from_pcm};
use crate::error::{MediaError, MediaResult};
use crate::ffi::{NativeVideoDecoder, decode_audio_all_f32};

type ThumbnailCacheKey = (String, i64, u32, u32);

struct AssetEntry {
    path: PathBuf,
    kind: MediaKind,
    has_audio: bool,
}

/// Thread-safe central media cache & decoder manager.
/// Implements both `ve_render::FrameProvider` and `ve_audio::AudioSampleSource`.
pub struct MediaManager {
    assets: Mutex<HashMap<String, AssetEntry>>,
    /// Per-asset native libav video decoders (preview resolution capped for smooth scrubbing)
    preview_decoders: Mutex<HashMap<String, Arc<Mutex<NativeVideoDecoder>>>>,
    /// Full-res decoders used during offline export
    export_decoders: Mutex<HashMap<String, Arc<Mutex<NativeVideoDecoder>>>>,
    /// Decoded RGBA frame LRU cache keyed by (asset_id, quantized_pts_bucket, is_export)
    frame_cache: Mutex<LruCache<(String, i64, bool), Arc<RgbaFrame>>>,
    /// Decoded static image frames
    image_cache: Mutex<HashMap<String, Arc<RgbaFrame>>>,
    /// Decoded stereo f32 PCM buffers keyed by (asset_id, sample_rate)
    audio_cache: Mutex<HashMap<(String, u32), Arc<Vec<f32>>>>,
    /// Cached timeline waveform peaks
    waveform_cache: Mutex<HashMap<String, WaveformData>>,
    /// Cached encoded JPEG thumbnails keyed by (asset_id, 250ms bucket, w, h)
    thumbnail_cache: Mutex<LruCache<ThumbnailCacheKey, Vec<u8>>>,
    preview_max_dim: (u32, u32),
}

impl Default for MediaManager {
    fn default() -> Self {
        Self::new(1280, 720, 180)
    }
}

impl MediaManager {
    pub fn new(preview_max_w: u32, preview_max_h: u32, max_cached_frames: usize) -> Self {
        Self {
            assets: Mutex::new(HashMap::new()),
            preview_decoders: Mutex::new(HashMap::new()),
            export_decoders: Mutex::new(HashMap::new()),
            frame_cache: Mutex::new(LruCache::new(
                NonZeroUsize::new(max_cached_frames.max(16)).unwrap(),
            )),
            image_cache: Mutex::new(HashMap::new()),
            audio_cache: Mutex::new(HashMap::new()),
            waveform_cache: Mutex::new(HashMap::new()),
            thumbnail_cache: Mutex::new(LruCache::new(NonZeroUsize::new(256).unwrap())),
            preview_max_dim: (preview_max_w, preview_max_h),
        }
    }

    pub fn register_asset(&self, asset: &MediaAsset) {
        let new_path = PathBuf::from(&asset.path);
        let changed = self
            .assets
            .lock()
            .get(&asset.id)
            .map(|e| e.path != new_path)
            .unwrap_or(false);
        if changed {
            self.unregister_asset(&asset.id);
        }
        self.assets.lock().insert(
            asset.id.clone(),
            AssetEntry {
                path: new_path,
                kind: asset.kind,
                has_audio: asset.has_audio,
            },
        );
    }

    pub fn unregister_asset(&self, asset_id: &str) {
        self.assets.lock().remove(asset_id);
        self.preview_decoders.lock().remove(asset_id);
        self.export_decoders.lock().remove(asset_id);
        self.image_cache.lock().remove(asset_id);
        self.waveform_cache.lock().remove(asset_id);
        self.audio_cache
            .lock()
            .retain(|(id, _), _| id != asset_id);
        // Evict stale thumbnails and frames for this asset
        self.frame_cache.lock().clear();
        self.thumbnail_cache.lock().clear();
    }

    pub fn get_asset_path(&self, asset_id: &str) -> Option<PathBuf> {
        self.assets.lock().get(asset_id).map(|e| e.path.clone())
    }

    fn load_image_frame(&self, asset_id: &str, path: &Path) -> Option<Arc<RgbaFrame>> {
        if let Some(hit) = self.image_cache.lock().get(asset_id) {
            return Some(Arc::clone(hit));
        }
        let img = image::open(path).ok()?.to_rgba8();
        let frame = Arc::new(RgbaFrame {
            width: img.width(),
            height: img.height(),
            data: img.into_raw(),
        });
        self.image_cache
            .lock()
            .insert(asset_id.to_string(), Arc::clone(&frame));
        Some(frame)
    }

    pub fn decode_frame(
        &self,
        asset_id: &str,
        source_time_us: TimeUs,
        is_image: bool,
        full_resolution: bool,
    ) -> Option<Arc<RgbaFrame>> {
        let entry = {
            let map = self.assets.lock();
            let e = map.get(asset_id)?;
            (e.path.clone(), e.kind)
        };

        if is_image || entry.1 == MediaKind::Image {
            return self.load_image_frame(asset_id, &entry.0);
        }

        // Quantize to ~16.6ms buckets (60fps grid) for effective LRU cache hits during scrubbing
        let bucket = (source_time_us.max(0)) / 16_666;
        let cache_key = (asset_id.to_string(), bucket, full_resolution);
        if let Some(hit) = self.frame_cache.lock().get(&cache_key) {
            return Some(Arc::clone(hit));
        }

        let decoder_arc = {
            let mut pool = if full_resolution {
                self.export_decoders.lock()
            } else {
                self.preview_decoders.lock()
            };
            if let Some(d) = pool.get(asset_id) {
                Arc::clone(d)
            } else {
                let (mw, mh) = if full_resolution {
                    (0, 0)
                } else {
                    self.preview_max_dim
                };
                match NativeVideoDecoder::open(&entry.0, mw, mh) {
                    Ok(dec) => {
                        let arc = Arc::new(Mutex::new(dec));
                        pool.insert(asset_id.to_string(), Arc::clone(&arc));
                        arc
                    }
                    Err(err) => {
                        warn!("Failed to open decoder for {asset_id}: {err}");
                        return None;
                    }
                }
            }
        };

        let mut dec = decoder_arc.lock();
        match dec.decode_at(source_time_us.max(0)) {
            Ok((_pts, frame)) => {
                let arc = Arc::new(frame);
                self.frame_cache.lock().put(cache_key, Arc::clone(&arc));
                Some(arc)
            }
            Err(err) => {
                debug!("Decode miss for {asset_id} @ {source_time_us}us: {err}");
                None
            }
        }
    }

    pub fn get_or_decode_audio(&self, asset_id: &str, sample_rate: u32) -> Option<Arc<Vec<f32>>> {
        let key = (asset_id.to_string(), sample_rate);
        if let Some(hit) = self.audio_cache.lock().get(&key) {
            return Some(Arc::clone(hit));
        }

        let (path, has_audio) = {
            let map = self.assets.lock();
            let e = map.get(asset_id)?;
            (e.path.clone(), e.has_audio)
        };
        if !has_audio {
            return None;
        }

        match decode_audio_all_f32(&path, sample_rate) {
            Ok(pcm) => {
                let arc = Arc::new(pcm);
                self.audio_cache.lock().insert(key, Arc::clone(&arc));
                Some(arc)
            }
            Err(err) => {
                warn!("Audio decode failed for {asset_id}: {err}");
                None
            }
        }
    }

    pub fn get_waveform(&self, asset_id: &str, buckets_per_sec: u32) -> MediaResult<WaveformData> {
        if let Some(hit) = self.waveform_cache.lock().get(asset_id) {
            return Ok(hit.clone());
        }
        let pcm = self
            .get_or_decode_audio(asset_id, 48_000)
            .ok_or_else(|| MediaError::AudioExtractFailed(format!("no audio for {asset_id}")))?;
        let wf = compute_waveform_from_pcm(asset_id, &pcm, 48_000, buckets_per_sec);
        self.waveform_cache
            .lock()
            .insert(asset_id.to_string(), wf.clone());
        Ok(wf)
    }

    /// Generates a compact JPEG thumbnail (bytes) for an asset at `time_us`.
    pub fn generate_thumbnail_jpeg(
        &self,
        asset_id: &str,
        time_us: TimeUs,
        thumb_w: u32,
        thumb_h: u32,
    ) -> MediaResult<Vec<u8>> {
        let w = thumb_w.max(16);
        let h = thumb_h.max(9);
        let bucket = time_us.max(0) / 250_000;
        let cache_key = (asset_id.to_string(), bucket, w, h);
        if let Some(hit) = self.thumbnail_cache.lock().get(&cache_key) {
            return Ok(hit.clone());
        }

        let is_image = self
            .assets
            .lock()
            .get(asset_id)
            .map(|e| e.kind == MediaKind::Image)
            .unwrap_or(false);
        let frame = self
            .decode_frame(asset_id, time_us, is_image, false)
            .ok_or_else(|| MediaError::DecodeFailed(format!("cannot decode thumbnail for {asset_id}")))?;

        let img = image::RgbaImage::from_raw(frame.width, frame.height, frame.data.clone())
            .ok_or_else(|| MediaError::DecodeFailed("invalid RGBA frame dimensions".into()))?;
        let resized = image::imageops::resize(
            &img,
            w,
            h,
            image::imageops::FilterType::Triangle,
        );
        let rgb = image::DynamicImage::ImageRgba8(resized).to_rgb8();
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(rgb)
            .write_to(&mut buf, image::ImageFormat::Jpeg)
            .map_err(|e| MediaError::DecodeFailed(e.to_string()))?;
        let bytes = buf.into_inner();
        self.thumbnail_cache.lock().put(cache_key, bytes.clone());
        Ok(bytes)
    }

    /// Adapter returning full-resolution decoded frames for offline export.
    pub fn as_export_frame_provider(&self) -> ExportFrameProvider<'_> {
        ExportFrameProvider { manager: self }
    }
}

impl FrameProvider for MediaManager {
    fn fetch_rgba_frame(
        &self,
        asset_id: &str,
        source_time_us: TimeUs,
        is_image: bool,
    ) -> Option<Arc<RgbaFrame>> {
        self.decode_frame(asset_id, source_time_us, is_image, false)
    }
}

pub struct ExportFrameProvider<'a> {
    manager: &'a MediaManager,
}

impl FrameProvider for ExportFrameProvider<'_> {
    fn fetch_rgba_frame(
        &self,
        asset_id: &str,
        source_time_us: TimeUs,
        is_image: bool,
    ) -> Option<Arc<RgbaFrame>> {
        self.manager
            .decode_frame(asset_id, source_time_us, is_image, true)
    }
}

impl AudioSampleSource for MediaManager {
    fn read_stereo_f32(
        &self,
        asset_id: &str,
        source_time_us: TimeUs,
        num_frames: usize,
        sample_rate: u32,
        speed: f64,
    ) -> Vec<f32> {
        let mut out = vec![0.0_f32; num_frames * 2];
        let Some(pcm) = self.get_or_decode_audio(asset_id, sample_rate) else {
            return out;
        };
        let total_src_frames = pcm.len() / 2;
        if total_src_frames == 0 {
            return out;
        }

        let start_frame = ((source_time_us.max(0) as f64) * (sample_rate as f64)) / 1_000_000.0;
        let step = speed.clamp(0.1, 16.0);

        for i in 0..num_frames {
            let pos = start_frame + (i as f64) * step;
            let idx0 = pos.floor() as usize;
            if idx0 >= total_src_frames {
                break;
            }
            let idx1 = (idx0 + 1).min(total_src_frames - 1);
            let frac = (pos - idx0 as f64) as f32;

            let l0 = pcm[idx0 * 2];
            let r0 = pcm[idx0 * 2 + 1];
            let l1 = pcm[idx1 * 2];
            let r1 = pcm[idx1 * 2 + 1];

            out[i * 2] = l0 + (l1 - l0) * frac;
            out[i * 2 + 1] = r0 + (r1 - r0) * frac;
        }
        out
    }
}
