use thiserror::Error;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("media file not found: {0}")]
    FileNotFound(String),

    #[error("failed to probe media {0}: {1}")]
    ProbeFailed(String, String),

    #[error("video decode error: {0}")]
    DecodeFailed(String),

    #[error("audio extraction failed: {0}")]
    AudioExtractFailed(String),

    #[error("ffmpeg/ffprobe binary not found: {0}")]
    BinaryNotFound(String),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

pub type MediaResult<T> = Result<T, MediaError>;
