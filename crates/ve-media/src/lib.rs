pub mod audio_extract;
pub mod error;
pub mod ffi;
pub mod manager;
pub mod probe;

pub use audio_extract::{
    AudioExportFormat, AudioExtractOptions, WaveformData, compute_waveform_from_pcm,
    extract_audio_file,
};
pub use error::{MediaError, MediaResult};
pub use ffi::{NativeVideoDecoder, decode_audio_all_f32};
pub use manager::MediaManager;
pub use probe::{find_ffmpeg_binary, find_ffprobe_binary, new_hidden_command, probe_media};
