#include "ve_ffmpeg_shim.h"

#include <stdlib.h>
#include <string.h>
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libavutil/avutil.h>
#include <libavutil/imgutils.h>
#include <libavutil/channel_layout.h>
#include <libavutil/opt.h>
#include <libswscale/swscale.h>
#include <libswresample/swresample.h>

struct VeVideoDecoder {
    AVFormatContext *fmt_ctx;
    AVCodecContext *codec_ctx;
    struct SwsContext *sws_ctx;
    AVFrame *frame;
    AVPacket *pkt;
    int stream_index;
    AVRational time_base;
    uint32_t out_width;
    uint32_t out_height;
    int64_t last_pts_us;
    int has_decoded;
};

static int64_t pts_to_us(int64_t pts, AVRational tb) {
    AVRational us_tb = { 1, 1000000 };
    if (pts == AV_NOPTS_VALUE) return 0;
    return av_rescale_q(pts, tb, us_tb);
}

static int64_t us_to_pts(int64_t us, AVRational tb) {
    AVRational us_tb = { 1, 1000000 };
    return av_rescale_q(us, us_tb, tb);
}

VeVideoDecoder *ve_video_decoder_open(const char *path, uint32_t max_width, uint32_t max_height) {
    if (!path) return NULL;

    VeVideoDecoder *dec = (VeVideoDecoder *)calloc(1, sizeof(VeVideoDecoder));
    if (!dec) return NULL;
    dec->stream_index = -1;
    dec->last_pts_us = -1;

    if (avformat_open_input(&dec->fmt_ctx, path, NULL, NULL) < 0) {
        free(dec);
        return NULL;
    }
    if (avformat_find_stream_info(dec->fmt_ctx, NULL) < 0) {
        avformat_close_input(&dec->fmt_ctx);
        free(dec);
        return NULL;
    }

    const AVCodec *codec = NULL;
    int si = av_find_best_stream(dec->fmt_ctx, AVMEDIA_TYPE_VIDEO, -1, -1, &codec, 0);
    if (si < 0 || !codec) {
        avformat_close_input(&dec->fmt_ctx);
        free(dec);
        return NULL;
    }
    dec->stream_index = si;
    AVStream *stream = dec->fmt_ctx->streams[si];
    dec->time_base = stream->time_base;

    dec->codec_ctx = avcodec_alloc_context3(codec);
    if (!dec->codec_ctx) {
        avformat_close_input(&dec->fmt_ctx);
        free(dec);
        return NULL;
    }
    if (avcodec_parameters_to_context(dec->codec_ctx, stream->codecpar) < 0) {
        ve_video_decoder_close(dec);
        return NULL;
    }
    dec->codec_ctx->thread_count = 0; // auto multi-thread decoding
    if (avcodec_open2(dec->codec_ctx, codec, NULL) < 0) {
        ve_video_decoder_close(dec);
        return NULL;
    }

    uint32_t src_w = (uint32_t)dec->codec_ctx->width;
    uint32_t src_h = (uint32_t)dec->codec_ctx->height;
    if (src_w == 0 || src_h == 0) {
        ve_video_decoder_close(dec);
        return NULL;
    }

    uint32_t dst_w = src_w;
    uint32_t dst_h = src_h;
    if (max_width > 0 && max_height > 0 && (src_w > max_width || src_h > max_height)) {
        double scale_w = (double)max_width / (double)src_w;
        double scale_h = (double)max_height / (double)src_h;
        double scale = scale_w < scale_h ? scale_w : scale_h;
        dst_w = (uint32_t)(src_w * scale);
        dst_h = (uint32_t)(src_h * scale);
        if (dst_w < 2) dst_w = 2;
        if (dst_h < 2) dst_h = 2;
        dst_w &= ~1u;
        dst_h &= ~1u;
    }
    dec->out_width = dst_w;
    dec->out_height = dst_h;

    dec->frame = av_frame_alloc();
    dec->pkt = av_packet_alloc();
    if (!dec->frame || !dec->pkt) {
        ve_video_decoder_close(dec);
        return NULL;
    }

    return dec;
}

static int convert_frame_to_rgba(VeVideoDecoder *dec, AVFrame *src, VeDecodedRgba *out) {
    if (!dec->sws_ctx) {
        dec->sws_ctx = sws_getContext(
            src->width,
            src->height,
            (enum AVPixelFormat)src->format,
            (int)dec->out_width,
            (int)dec->out_height,
            AV_PIX_FMT_RGBA,
            SWS_BILINEAR,
            NULL,
            NULL,
            NULL
        );
        if (!dec->sws_ctx) return -1;
    }

    size_t buf_len = (size_t)dec->out_width * (size_t)dec->out_height * 4;
    uint8_t *buf = (uint8_t *)malloc(buf_len);
    if (!buf) return -1;

    uint8_t *dst_data[4] = { buf, NULL, NULL, NULL };
    int dst_linesize[4] = { (int)(dec->out_width * 4), 0, 0, 0 };

    sws_scale(
        dec->sws_ctx,
        (const uint8_t *const *)src->data,
        src->linesize,
        0,
        src->height,
        dst_data,
        dst_linesize
    );

    out->width = dec->out_width;
    out->height = dec->out_height;
    out->pts_us = pts_to_us(src->best_effort_timestamp, dec->time_base);
    out->data = buf;
    out->data_len = buf_len;
    return 0;
}

int ve_video_decoder_decode_at(VeVideoDecoder *dec, int64_t target_pts_us, VeDecodedRgba *out) {
    if (!dec || !out) return -1;
    memset(out, 0, sizeof(*out));
    if (target_pts_us < 0) target_pts_us = 0;

    // GOP-aware seek: only seek if jumping backward or far forward (> 1.5s)
    int need_seek = !dec->has_decoded
        || target_pts_us < dec->last_pts_us
        || (target_pts_us - dec->last_pts_us) > 1500000;

    if (need_seek) {
        int64_t target_ts = us_to_pts(target_pts_us, dec->time_base);
        av_seek_frame(dec->fmt_ctx, dec->stream_index, target_ts, AVSEEK_FLAG_BACKWARD);
        avcodec_flush_buffers(dec->codec_ctx);
        dec->has_decoded = 0;
        dec->last_pts_us = -1;
    }

    AVFrame *best_frame = av_frame_alloc();
    if (!best_frame) return -1;
    int has_best = 0;

    // If current decoded frame already covers target (within 15ms), return immediately
    if (dec->has_decoded && llabs(dec->last_pts_us - target_pts_us) <= 15000) {
        int rc = convert_frame_to_rgba(dec, dec->frame, out);
        av_frame_free(&best_frame);
        return rc;
    }

    int eof = 0;
    while (!eof) {
        int read_ret = av_read_frame(dec->fmt_ctx, dec->pkt);
        if (read_ret < 0) {
            eof = 1;
            avcodec_send_packet(dec->codec_ctx, NULL);
        } else {
            if (dec->pkt->stream_index != dec->stream_index) {
                av_packet_unref(dec->pkt);
                continue;
            }
            int send_ret = avcodec_send_packet(dec->codec_ctx, dec->pkt);
            av_packet_unref(dec->pkt);
            if (send_ret < 0 && send_ret != AVERROR(EAGAIN)) {
                break;
            }
        }

        while (1) {
            int recv_ret = avcodec_receive_frame(dec->codec_ctx, dec->frame);
            if (recv_ret == AVERROR(EAGAIN) || recv_ret == AVERROR_EOF) {
                break;
            }
            if (recv_ret < 0) {
                eof = 1;
                break;
            }

            int64_t f_pts_us = pts_to_us(dec->frame->best_effort_timestamp, dec->time_base);
            dec->last_pts_us = f_pts_us;
            dec->has_decoded = 1;

            av_frame_unref(best_frame);
            if (av_frame_ref(best_frame, dec->frame) == 0) {
                has_best = 1;
            }

            if (f_pts_us >= target_pts_us - 12000) {
                int rc = convert_frame_to_rgba(dec, best_frame, out);
                av_frame_free(&best_frame);
                return rc;
            }
        }
    }

    int rc = -1;
    if (has_best) {
        rc = convert_frame_to_rgba(dec, best_frame, out);
    }
    av_frame_free(&best_frame);
    return rc;
}

void ve_video_decoder_close(VeVideoDecoder *dec) {
    if (!dec) return;
    if (dec->sws_ctx) sws_freeContext(dec->sws_ctx);
    if (dec->frame) av_frame_free(&dec->frame);
    if (dec->pkt) av_packet_free(&dec->pkt);
    if (dec->codec_ctx) avcodec_free_context(&dec->codec_ctx);
    if (dec->fmt_ctx) avformat_close_input(&dec->fmt_ctx);
    free(dec);
}

void ve_decoded_rgba_free(VeDecodedRgba *frame) {
    if (frame && frame->data) {
        free(frame->data);
        frame->data = NULL;
        frame->data_len = 0;
    }
}

int ve_audio_decode_all_f32(
    const char *path,
    uint32_t target_sample_rate,
    float **out_samples,
    size_t *out_num_floats
) {
    if (!path || !out_samples || !out_num_floats || target_sample_rate == 0) return -1;
    *out_samples = NULL;
    *out_num_floats = 0;

    AVFormatContext *fmt = NULL;
    if (avformat_open_input(&fmt, path, NULL, NULL) < 0) return -1;
    if (avformat_find_stream_info(fmt, NULL) < 0) {
        avformat_close_input(&fmt);
        return -1;
    }

    const AVCodec *codec = NULL;
    int si = av_find_best_stream(fmt, AVMEDIA_TYPE_AUDIO, -1, -1, &codec, 0);
    if (si < 0 || !codec) {
        avformat_close_input(&fmt);
        return -2;
    }

    AVCodecContext *cctx = avcodec_alloc_context3(codec);
    if (!cctx) {
        avformat_close_input(&fmt);
        return -1;
    }
    if (avcodec_parameters_to_context(cctx, fmt->streams[si]->codecpar) < 0 ||
        avcodec_open2(cctx, codec, NULL) < 0) {
        avcodec_free_context(&cctx);
        avformat_close_input(&fmt);
        return -1;
    }

    AVChannelLayout out_layout;
    av_channel_layout_default(&out_layout, 2);

    SwrContext *swr = NULL;
    if (swr_alloc_set_opts2(
            &swr,
            &out_layout,
            AV_SAMPLE_FMT_FLT,
            (int)target_sample_rate,
            &cctx->ch_layout,
            cctx->sample_fmt,
            cctx->sample_rate,
            0,
            NULL
        ) < 0 || swr_init(swr) < 0) {
        av_channel_layout_uninit(&out_layout);
        if (swr) swr_free(&swr);
        avcodec_free_context(&cctx);
        avformat_close_input(&fmt);
        return -1;
    }
    av_channel_layout_uninit(&out_layout);

    size_t cap = (size_t)target_sample_rate * 2 * 4; // initial 4 seconds
    size_t len = 0;
    float *buf = (float *)malloc(cap * sizeof(float));
    if (!buf) {
        swr_free(&swr);
        avcodec_free_context(&cctx);
        avformat_close_input(&fmt);
        return -1;
    }

    AVPacket *pkt = av_packet_alloc();
    AVFrame *frame = av_frame_alloc();
    int eof = 0;

    while (!eof) {
        int r = av_read_frame(fmt, pkt);
        if (r < 0) {
            eof = 1;
            avcodec_send_packet(cctx, NULL);
        } else {
            if (pkt->stream_index != si) {
                av_packet_unref(pkt);
                continue;
            }
            avcodec_send_packet(cctx, pkt);
            av_packet_unref(pkt);
        }

        while (1) {
            int rr = avcodec_receive_frame(cctx, frame);
            if (rr == AVERROR(EAGAIN) || rr == AVERROR_EOF || rr < 0) break;

            int max_out = swr_get_out_samples(swr, frame->nb_samples) + 64;
            size_t needed_floats = (size_t)max_out * 2;
            if (len + needed_floats > cap) {
                while (len + needed_floats > cap) cap *= 2;
                float *nbuf = (float *)realloc(buf, cap * sizeof(float));
                if (!nbuf) {
                    free(buf);
                    av_frame_free(&frame);
                    av_packet_free(&pkt);
                    swr_free(&swr);
                    avcodec_free_context(&cctx);
                    avformat_close_input(&fmt);
                    return -1;
                }
                buf = nbuf;
            }

            uint8_t *out_ptr[1] = { (uint8_t *)(buf + len) };
            int converted = swr_convert(
                swr,
                out_ptr,
                max_out,
                (const uint8_t **)frame->extended_data,
                frame->nb_samples
            );
            if (converted > 0) {
                len += (size_t)converted * 2;
            }
        }
    }

    // Flush swr delay buffer
    int delayed = swr_get_out_samples(swr, 0);
    if (delayed > 0) {
        size_t needed_floats = (size_t)delayed * 2;
        if (len + needed_floats > cap) {
            cap = len + needed_floats;
            float *nbuf = (float *)realloc(buf, cap * sizeof(float));
            if (nbuf) buf = nbuf;
        }
        uint8_t *out_ptr[1] = { (uint8_t *)(buf + len) };
        int flushed = swr_convert(swr, out_ptr, delayed, NULL, 0);
        if (flushed > 0) len += (size_t)flushed * 2;
    }

    av_frame_free(&frame);
    av_packet_free(&pkt);
    swr_free(&swr);
    avcodec_free_context(&cctx);
    avformat_close_input(&fmt);

    *out_samples = buf;
    *out_num_floats = len;
    return 0;
}

void ve_audio_free_f32(float *samples) {
    if (samples) free(samples);
}
