use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("track not found: {0}")]
    TrackNotFound(String),

    #[error("clip not found: {0}")]
    ClipNotFound(String),

    #[error("asset not found: {0}")]
    AssetNotFound(String),

    #[error("marker not found: {0}")]
    MarkerNotFound(String),

    #[error("track is locked: {0}")]
    TrackLocked(String),

    #[error("invalid split time {split_time_us} for clip range [{start_us}, {end_us}]")]
    InvalidSplitTime {
        split_time_us: i64,
        start_us: i64,
        end_us: i64,
    },

    #[error("invalid clip parameters: {0}")]
    InvalidParams(String),

    #[error("audio cannot be detached from clip {0}: {1}")]
    CannotDetachAudio(String, String),

    #[error("nothing to undo")]
    NothingToUndo,

    #[error("nothing to redo")]
    NothingToRedo,

    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
}

pub type CoreResult<T> = Result<T, CoreError>;
