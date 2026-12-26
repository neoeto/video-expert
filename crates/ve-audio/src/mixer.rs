use ve_core::{Project, TimeUs, evaluate_audio_mix};

/// Trait implemented by the media layer to supply decoded interleaved stereo f32 PCM samples.
pub trait AudioSampleSource: Send + Sync {
    /// Returns interleaved stereo f32 samples (length = `num_frames * 2`) starting at `source_time_us`.
    fn read_stereo_f32(
        &self,
        asset_id: &str,
        source_time_us: TimeUs,
        num_frames: usize,
        sample_rate: u32,
        speed: f64,
    ) -> Vec<f32>;
}

/// Mixes all active audio tracks for `[start_time_us, start_time_us + block_duration)` into
/// interleaved stereo f32 samples with equal-power panning and soft clipping.
pub fn mix_audio_block(
    project: &Project,
    source: &dyn AudioSampleSource,
    start_time_us: TimeUs,
    num_frames: usize,
    sample_rate: u32,
) -> Vec<f32> {
    let mut output = vec![0.0_f32; num_frames * 2];
    if num_frames == 0 || sample_rate == 0 {
        return output;
    }

    // Slice into sub-blocks (~10ms) for smooth fade envelopes and exact clip boundaries
    let sub_frames = ((sample_rate as usize) / 100).clamp(64, 512);
    let mut frame_offset = 0;

    while frame_offset < num_frames {
        let chunk_frames = (num_frames - frame_offset).min(sub_frames);
        let chunk_time_us =
            start_time_us + ((frame_offset as i128 * 1_000_000) / sample_rate as i128) as TimeUs;
        let active_layers = evaluate_audio_mix(project, chunk_time_us);

        for layer in active_layers {
            let block_src_us =
                ((chunk_frames as f64 * layer.speed / sample_rate as f64) * 1_000_000.0).round()
                    as TimeUs;
            let read_start_us = if layer.reversed {
                (layer.source_time_us - block_src_us).max(0)
            } else {
                layer.source_time_us
            };
            let samples = source.read_stereo_f32(
                &layer.asset_id,
                read_start_us,
                chunk_frames,
                sample_rate,
                layer.speed,
            );

            // Equal-power stereo pan law
            let pan_angle = (layer.pan.clamp(-1.0, 1.0) + 1.0) * std::f32::consts::FRAC_PI_4;
            let gain_l = layer.gain * pan_angle.cos() * std::f32::consts::SQRT_2;
            let gain_r = layer.gain * pan_angle.sin() * std::f32::consts::SQRT_2;

            let available_frames = (samples.len() / 2).min(chunk_frames);
            for i in 0..available_frames {
                let src_idx = if layer.reversed {
                    available_frames - 1 - i
                } else {
                    i
                };
                let dst = (frame_offset + i) * 2;
                output[dst] += samples[src_idx * 2] * gain_l;
                output[dst + 1] += samples[src_idx * 2 + 1] * gain_r;
            }
        }

        frame_offset += chunk_frames;
    }

    // Soft-clip limiter to avoid digital clipping on multi-track peaks
    for sample in &mut output {
        if sample.abs() > 0.95 {
            *sample = sample.tanh();
        }
    }

    output
}
