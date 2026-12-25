use std::num::NonZeroUsize;
use std::sync::Arc;

use cosmic_text::{Align, Attrs, Buffer, Color, Family, FontSystem, Metrics, Shaping, SwashCache};
use lru::LruCache;
use tiny_skia::{Color as SkiaColor, FillRule, Paint, PathBuilder, Pixmap, Transform};
use ve_core::{TextAlign, TextContent};

use crate::types::RgbaFrame;

/// Rasterizes UTF-8 / CJK stylized text layers into cached RGBA textures for GPU compositing.
pub struct TextRenderer {
    font_system: FontSystem,
    swash_cache: SwashCache,
    cache: LruCache<String, Arc<RgbaFrame>>,
}

impl Default for TextRenderer {
    fn default() -> Self {
        Self::new()
    }
}

impl TextRenderer {
    pub fn new() -> Self {
        Self {
            font_system: FontSystem::new(),
            swash_cache: SwashCache::new(),
            cache: LruCache::new(NonZeroUsize::new(64).unwrap()),
        }
    }

    pub fn render_text(
        &mut self,
        content: &TextContent,
        canvas_w: u32,
        canvas_h: u32,
    ) -> Arc<RgbaFrame> {
        let cache_key = format!(
            "{}x{}:{}",
            canvas_w,
            canvas_h,
            serde_json::to_string(content).unwrap_or_default()
        );
        if let Some(hit) = self.cache.get(&cache_key) {
            return Arc::clone(hit);
        }

        let scale = (canvas_h as f32 / 1080.0).max(0.25);
        let font_size = (content.font_size * scale).clamp(12.0, 260.0);
        let line_height = font_size * 1.3;
        let padding = (content.bg_padding * scale).max(4.0);

        let metrics = Metrics::new(font_size, line_height);
        let mut buffer = Buffer::new(&mut self.font_system, metrics);
        let max_width = (canvas_w as f32 * 0.85).max(100.0);
        buffer.set_size(&mut self.font_system, Some(max_width), Some(canvas_h as f32 * 0.8));

        let family = if content.font_family.trim().is_empty() {
            Family::SansSerif
        } else {
            Family::Name(&content.font_family)
        };
        let attrs = Attrs::new().family(family);
        let align = match content.align {
            TextAlign::Left => Align::Left,
            TextAlign::Center => Align::Center,
            TextAlign::Right => Align::Right,
        };
        buffer.set_text(
            &mut self.font_system,
            &content.text,
            attrs,
            Shaping::Advanced,
        );
        for line in buffer.lines.iter_mut() {
            line.set_align(Some(align));
        }
        buffer.shape_until_scroll(&mut self.font_system, false);

        // Measure tight bounding box of shaped glyphs
        let mut min_x = f32::MAX;
        let mut max_x = f32::MIN;
        let mut min_y = f32::MAX;
        let mut max_y = f32::MIN;
        for run in buffer.layout_runs() {
            min_y = min_y.min(run.line_top);
            max_y = max_y.max(run.line_top + run.line_height);
            for glyph in run.glyphs.iter() {
                min_x = min_x.min(glyph.x);
                max_x = max_x.max(glyph.x + glyph.w);
            }
        }
        if min_x == f32::MAX {
            min_x = 0.0;
            max_x = font_size * 2.0;
            min_y = 0.0;
            max_y = line_height;
        }

        let box_w = (max_x - min_x + padding * 2.0).ceil().max(16.0);
        let box_h = (max_y - min_y + padding * 2.0).ceil().max(16.0);

        let mut pixmap = Pixmap::new(canvas_w.max(1), canvas_h.max(1))
            .unwrap_or_else(|| Pixmap::new(16, 16).unwrap());

        // Position text box near lower-third by default (can be moved via Transform2D)
        let box_left = ((canvas_w as f32 - box_w) * 0.5).max(0.0);
        let box_top = ((canvas_h as f32 * 0.78) - box_h * 0.5).clamp(0.0, (canvas_h as f32 - box_h).max(0.0));

        // Draw optional rounded pill background
        if content.bg_color_rgba[3] > 0.01 {
            let mut paint = Paint::default();
            paint.set_color(SkiaColor::from_rgba(
                content.bg_color_rgba[0],
                content.bg_color_rgba[1],
                content.bg_color_rgba[2],
                content.bg_color_rgba[3],
            ).unwrap_or(SkiaColor::BLACK));
            paint.anti_alias = true;

            let r = (content.bg_radius * scale).min(box_h * 0.5).min(box_w * 0.5);
            if let Some(path) = rounded_rect_path(box_left, box_top, box_w, box_h, r) {
                pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
            }
        }

        let offset_x = box_left + padding - min_x;
        let offset_y = box_top + padding - min_y;

        let fg_color = Color::rgba(
            (content.color_rgba[0] * 255.0) as u8,
            (content.color_rgba[1] * 255.0) as u8,
            (content.color_rgba[2] * 255.0) as u8,
            (content.color_rgba[3] * 255.0) as u8,
        );

        let stroke_r = (content.stroke_width * scale).round() as i32;
        let stroke_rgba = [
            (content.stroke_color_rgba[0] * 255.0) as u8,
            (content.stroke_color_rgba[1] * 255.0) as u8,
            (content.stroke_color_rgba[2] * 255.0) as u8,
            (content.stroke_color_rgba[3] * 255.0) as u8,
        ];

        // Optional simple outline pass before fill pass
        let pw = pixmap.width() as i32;
        let ph = pixmap.height() as i32;
        let data = pixmap.data_mut();

        if stroke_r > 0 && stroke_rgba[3] > 0 {
            let step = (stroke_r / 2).max(1);
            let mut offsets = Vec::new();
            for dy in (-stroke_r..=stroke_r).step_by(step as usize) {
                for dx in (-stroke_r..=stroke_r).step_by(step as usize) {
                    if dx * dx + dy * dy <= stroke_r * stroke_r {
                        offsets.push((dx, dy));
                    }
                }
            }
            buffer.draw(
                &mut self.font_system,
                &mut self.swash_cache,
                fg_color,
                |x, y, _w, _h, color| {
                    let a = color.a();
                    if a == 0 {
                        return;
                    }
                    let eff_a = ((a as u16 * stroke_rgba[3] as u16) / 255) as u8;
                    for &(dx, dy) in &offsets {
                        let px = x + offset_x.round() as i32 + dx;
                        let py = y + offset_y.round() as i32 + dy;
                        blend_pixel(data, pw, ph, px, py, stroke_rgba[0], stroke_rgba[1], stroke_rgba[2], eff_a);
                    }
                },
            );
        }

        // Main glyph fill pass
        buffer.draw(
            &mut self.font_system,
            &mut self.swash_cache,
            fg_color,
            |x, y, _w, _h, color| {
                let a = color.a();
                if a == 0 {
                    return;
                }
                let px = x + offset_x.round() as i32;
                let py = y + offset_y.round() as i32;
                blend_pixel(data, pw, ph, px, py, color.r(), color.g(), color.b(), a);
            },
        );

        // tiny-skia stores premultiplied RGBA; un-premultiply for straight-alpha GPU compositor
        let mut straight = vec![0u8; data.len()];
        for (src, dst) in data.chunks_exact(4).zip(straight.chunks_exact_mut(4)) {
            let a = src[3];
            if a == 0 {
                dst.copy_from_slice(&[0, 0, 0, 0]);
            } else if a == 255 {
                dst.copy_from_slice(src);
            } else {
                let af = a as f32 / 255.0;
                dst[0] = ((src[0] as f32 / af).min(255.0)) as u8;
                dst[1] = ((src[1] as f32 / af).min(255.0)) as u8;
                dst[2] = ((src[2] as f32 / af).min(255.0)) as u8;
                dst[3] = a;
            }
        }

        let frame = Arc::new(RgbaFrame {
            width: canvas_w.max(1),
            height: canvas_h.max(1),
            data: straight,
        });
        self.cache.put(cache_key, Arc::clone(&frame));
        frame
    }
}

fn blend_pixel(data: &mut [u8], w: i32, h: i32, x: i32, y: i32, r: u8, g: u8, b: u8, a: u8) {
    if x < 0 || y < 0 || x >= w || y >= h || a == 0 {
        return;
    }
    let idx = ((y * w + x) * 4) as usize;
    let sa = a as f32 / 255.0;
    let inv = 1.0 - sa;
    // tiny-skia premultiplied format
    let sr = r as f32 * sa;
    let sg = g as f32 * sa;
    let sb = b as f32 * sa;
    data[idx] = (sr + data[idx] as f32 * inv).min(255.0) as u8;
    data[idx + 1] = (sg + data[idx + 1] as f32 * inv).min(255.0) as u8;
    data[idx + 2] = (sb + data[idx + 2] as f32 * inv).min(255.0) as u8;
    data[idx + 3] = ((sa + (data[idx + 3] as f32 / 255.0) * inv) * 255.0).min(255.0) as u8;
}

fn rounded_rect_path(x: f32, y: f32, w: f32, h: f32, r: f32) -> Option<tiny_skia::Path> {
    let mut pb = PathBuilder::new();
    let r = r.max(0.0);
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.quad_to(x + w, y, x + w, y + r);
    pb.line_to(x + w, y + h - r);
    pb.quad_to(x + w, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.quad_to(x, y + h, x, y + h - r);
    pb.line_to(x, y + r);
    pb.quad_to(x, y, x + r, y);
    pb.close();
    pb.finish()
}
