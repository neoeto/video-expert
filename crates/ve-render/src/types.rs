use std::sync::Arc;

use thiserror::Error;
use ve_core::TimeUs;

#[derive(Debug, Error)]
pub enum RenderError {
    #[error("no suitable GPU adapter found")]
    NoAdapter,
    #[error("GPU device creation failed: {0}")]
    DeviceInit(String),
    #[error("GPU buffer map failed: {0}")]
    BufferMap(String),
    #[error("invalid render dimensions: {0}x{1}")]
    InvalidDimensions(u32, u32),
}

pub type RenderResult<T> = Result<T, RenderError>;

/// CPU-side RGBA8 pixel buffer (4 bytes per pixel, top-left origin, straight alpha).
#[derive(Debug, Clone)]
pub struct RgbaFrame {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbaFrame {
    pub fn solid(width: u32, height: u32, rgba: [u8; 4]) -> Self {
        let mut data = vec![0u8; (width as usize) * (height as usize) * 4];
        for px in data.chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
        Self {
            width,
            height,
            data,
        }
    }
}

/// Supplies decoded RGBA video/image frames to the GPU compositor.
pub trait FrameProvider: Send + Sync {
    fn fetch_rgba_frame(
        &self,
        asset_id: &str,
        source_time_us: TimeUs,
        is_image: bool,
    ) -> Option<Arc<RgbaFrame>>;
}
