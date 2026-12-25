#ifndef VE_FFMPEG_SHIM_H
#define VE_FFMPEG_SHIM_H

#include <stdint.h>
#include <stddef.h>

typedef struct VeVideoDecoder VeVideoDecoder;

typedef struct VeDecodedRgba {
    uint32_t width;
    uint32_t height;
    int64_t pts_us;
    uint8_t *data;
    size_t data_len;
} VeDecodedRgba;

VeVideoDecoder *ve_video_decoder_open(const char *path, uint32_t max_width, uint32_t max_height);
int ve_video_decoder_decode_at(VeVideoDecoder *dec, int64_t target_pts_us, VeDecodedRgba *out);
void ve_video_decoder_close(VeVideoDecoder *dec);
void ve_decoded_rgba_free(VeDecodedRgba *frame);

/* Decode an audio stream into interleaved stereo f32 PCM at target_sample_rate.
 * Returns 0 on success and populates out_samples / out_num_floats. */
int ve_audio_decode_all_f32(
    const char *path,
    uint32_t target_sample_rate,
    float **out_samples,
    size_t *out_num_floats
);
void ve_audio_free_f32(float *samples);

#endif
