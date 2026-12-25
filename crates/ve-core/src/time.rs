use serde::{Deserialize, Serialize};

/// Microseconds (1 second = 1_000_000).
pub type TimeUs = i64;

pub const US_PER_SEC: TimeUs = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRate {
    pub num: u32,
    pub den: u32,
}

impl FrameRate {
    pub const FPS_24: Self = Self { num: 24, den: 1 };
    pub const FPS_25: Self = Self { num: 25, den: 1 };
    pub const FPS_30: Self = Self { num: 30, den: 1 };
    pub const FPS_60: Self = Self { num: 60, den: 1 };

    pub fn new(num: u32, den: u32) -> Self {
        Self {
            num: num.max(1),
            den: den.max(1),
        }
    }

    pub fn as_f64(self) -> f64 {
        self.num as f64 / self.den as f64
    }

    pub fn frame_duration_us(self) -> TimeUs {
        ((US_PER_SEC as i128 * self.den as i128) / self.num as i128) as TimeUs
    }

    pub fn frame_to_time_us(self, frame: i64) -> TimeUs {
        ((frame as i128 * US_PER_SEC as i128 * self.den as i128) / self.num as i128) as TimeUs
    }

    pub fn time_us_to_frame(self, time_us: TimeUs) -> i64 {
        ((time_us as i128 * self.num as i128) / (US_PER_SEC as i128 * self.den as i128)) as i64
    }

    pub fn snap_time_us(self, time_us: TimeUs) -> TimeUs {
        let frame = self.time_us_to_frame(time_us);
        self.frame_to_time_us(frame)
    }
}

impl Default for FrameRate {
    fn default() -> Self {
        Self::FPS_30
    }
}

pub fn seconds_to_us(secs: f64) -> TimeUs {
    (secs * US_PER_SEC as f64).round() as TimeUs
}

pub fn us_to_seconds(us: TimeUs) -> f64 {
    us as f64 / US_PER_SEC as f64
}

pub fn format_timecode(time_us: TimeUs, fps: FrameRate) -> String {
    let clamped = time_us.max(0);
    let total_frames = fps.time_us_to_frame(clamped);
    let nominal_fps = fps.as_f64().round().max(1.0) as i64;
    let frames = total_frames % nominal_fps;
    let total_secs = total_frames / nominal_fps;
    let secs = total_secs % 60;
    let total_mins = total_secs / 60;
    let mins = total_mins % 60;
    let hours = total_mins / 60;
    format!("{hours:02}:{mins:02}:{secs:02}:{frames:02}")
}
