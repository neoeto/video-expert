use std::ffi::CString;
use std::os::raw::{c_char, c_int};
use std::path::Path;

use ve_core::TimeUs;
use ve_render::RgbaFrame;

use crate::error::{MediaError, MediaResult};

#[repr(C)]
struct VeVideoDecoderRaw {
    _private: [u8; 0],
}

#[repr(C)]
struct VeDecodedRgbaRaw {
    width: u32,
    height: u32,
    pts_us: i64,
    data: *mut u8,
    data_len: usize,
}

extern "C" {
    fn ve_video_decoder_open(
        path: *const c_char,
        max_width: u32,
        max_height: u32,
    ) -> *mut VeVideoDecoderRaw;
    fn ve_video_decoder_decode_at(
        dec: *mut VeVideoDecoderRaw,
        target_pts_us: i64,
        out: *mut VeDecodedRgbaRaw,
    ) -> c_int;
    fn ve_video_decoder_close(dec: *mut VeVideoDecoderRaw);
    fn ve_decoded_rgba_free(frame: *mut VeDecodedRgbaRaw);

    fn ve_audio_decode_all_f32(
        path: *const c_char,
        target_sample_rate: u32,
        out_samples: *mut *mut f32,
        out_num_floats: *mut usize,
    ) -> c_int;
    fn ve_audio_free_f32(samples: *mut f32);
}

/// Safe RAII wrapper around our native in-process libavformat/libavcodec/libswscale video decoder.
pub struct NativeVideoDecoder {
    raw: *mut VeVideoDecoderRaw,
}

unsafe impl Send for NativeVideoDecoder {}

impl NativeVideoDecoder {
    pub fn open(path: &Path, max_width: u32, max_height: u32) -> MediaResult<Self> {
        let c_path = CString::new(path.to_string_lossy().as_bytes())
            .map_err(|_| MediaError::DecodeFailed("invalid path string".into()))?;
        let raw = unsafe { ve_video_decoder_open(c_path.as_ptr(), max_width, max_height) };
        if raw.is_null() {
            return Err(MediaError::DecodeFailed(format!(
                "failed to open video decoder for {}",
                path.display()
            )));
        }
        Ok(Self { raw })
    }

    pub fn decode_at(&mut self, target_pts_us: TimeUs) -> MediaResult<(TimeUs, RgbaFrame)> {
        let mut out = VeDecodedRgbaRaw {
            width: 0,
            height: 0,
            pts_us: 0,
            data: std::ptr::null_mut(),
            data_len: 0,
        };
        let rc = unsafe { ve_video_decoder_decode_at(self.raw, target_pts_us, &mut out) };
        if rc != 0 || out.data.is_null() || out.data_len == 0 {
            unsafe { ve_decoded_rgba_free(&mut out) };
            return Err(MediaError::DecodeFailed(format!(
                "failed to decode frame at {}us",
                target_pts_us
            )));
        }
        let slice = unsafe { std::slice::from_raw_parts(out.data, out.data_len) };
        let data = slice.to_vec();
        let frame = RgbaFrame {
            width: out.width,
            height: out.height,
            data,
        };
        let pts = out.pts_us;
        unsafe { ve_decoded_rgba_free(&mut out) };
        Ok((pts, frame))
    }
}

impl Drop for NativeVideoDecoder {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { ve_video_decoder_close(self.raw) };
            self.raw = std::ptr::null_mut();
        }
    }
}

/// Decodes the best audio stream of `path` directly in-process via libavcodec + libswresample
/// into interleaved stereo f32 PCM at `target_sample_rate`.
pub fn decode_audio_all_f32(path: &Path, target_sample_rate: u32) -> MediaResult<Vec<f32>> {
    let c_path = CString::new(path.to_string_lossy().as_bytes())
        .map_err(|_| MediaError::AudioExtractFailed("invalid path string".into()))?;
    let mut ptr: *mut f32 = std::ptr::null_mut();
    let mut len: usize = 0;

    let rc = unsafe {
        ve_audio_decode_all_f32(c_path.as_ptr(), target_sample_rate, &mut ptr, &mut len)
    };
    if rc == -2 {
        return Ok(Vec::new()); // no audio stream
    }
    if rc != 0 {
        unsafe { ve_audio_free_f32(ptr) };
        return Err(MediaError::AudioExtractFailed(format!(
            "libav audio decode failed for {}",
            path.display()
        )));
    }
    if ptr.is_null() || len == 0 {
        unsafe { ve_audio_free_f32(ptr) };
        return Ok(Vec::new());
    }
    let samples = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
    unsafe { ve_audio_free_f32(ptr) };
    Ok(samples)
}
