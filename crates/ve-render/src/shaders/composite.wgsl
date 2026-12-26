struct VertexOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VertexOut {
    var pos = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(3.0, -1.0),
        vec2<f32>(-1.0, 3.0),
    );
    var out: VertexOut;
    let p = pos[idx];
    out.clip_pos = vec4<f32>(p, 0.0, 1.0);
    // Flip Y so UV (0, 0) is top-left
    out.uv = vec2<f32>((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
    return out;
}

struct CompositeUniforms {
    size_info: vec4<f32>,    // canvas_w, canvas_h, src_w, src_h
    transform_a: vec4<f32>,  // pos_x, pos_y, scale_x, scale_y
    transform_b: vec4<f32>,  // rot_rad, opacity, anchor_x, anchor_y
    color_a: vec4<f32>,      // exposure, brightness, contrast, saturation
    color_b: vec4<f32>,      // temperature, tint, vignette, sharpen
    mask_a: vec4<f32>,       // cx, cy, w, h
    mask_b: vec4<f32>,       // rot_rad, feather, inverted, 0.0
    lut_params: vec4<f32>,   // lut_size, lut_intensity, 0.0, 0.0
    crop_rect: vec4<f32>,    // crop_left, crop_right, crop_top, crop_bottom
    flags: vec4<u32>,        // blend_mode, mask_shape, lut_enabled, flip_bits (bit0=H, bit1=V)
};

@group(0) @binding(0) var bg_tex: texture_2d<f32>;
@group(0) @binding(1) var fg_tex: texture_2d<f32>;
@group(0) @binding(2) var tex_sampler: sampler;
@group(0) @binding(3) var<uniform> u: CompositeUniforms;
@group(0) @binding(4) var lut_tex: texture_3d<f32>;

fn apply_color_grading(rgb_in: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    var rgb = rgb_in;
    // Exposure
    rgb = rgb * pow(2.0, u.color_a.x);
    // Brightness
    rgb = rgb + vec3<f32>(u.color_a.y);
    // Contrast
    let contrast = 1.0 + u.color_a.z;
    rgb = (rgb - vec3<f32>(0.5)) * contrast + vec3<f32>(0.5);
    // Temperature & Tint
    let temp = u.color_b.x * 0.15;
    let tint = u.color_b.y * 0.15;
    rgb.r = rgb.r + temp + tint * 0.5;
    rgb.g = rgb.g - tint * 0.5;
    rgb.b = rgb.b - temp + tint * 0.5;
    // Saturation (Rec.709 luminance)
    let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let sat = max(0.0, 1.0 + u.color_a.w);
    rgb = mix(vec3<f32>(luma), rgb, sat);
    // Vignette
    if (u.color_b.z > 0.001) {
        let d = distance(uv, vec2<f32>(0.5, 0.5));
        let vig = smoothstep(0.85, 0.25, d);
        rgb = rgb * mix(1.0, vig, u.color_b.z);
    }
    return clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn eval_mask(src_uv: vec2<f32>) -> f32 {
    let shape = u.flags.y;
    if (shape == 0u) {
        return 1.0;
    }
    let center = vec2<f32>(u.mask_a.x, u.mask_a.y);
    let half_size = max(vec2<f32>(u.mask_a.z, u.mask_a.w) * 0.5, vec2<f32>(0.001));
    let c = cos(-u.mask_b.x);
    let s = sin(-u.mask_b.x);
    let d0 = src_uv - center;
    let p = vec2<f32>(d0.x * c - d0.y * s, d0.x * s + d0.y * c);
    let feather = max(u.mask_b.y, 0.001);

    var alpha = 1.0;
    if (shape == 1u) {
        // Linear half-plane mask
        alpha = smoothstep(-feather, feather, p.y);
    } else if (shape == 2u) {
        // Circle / ellipse mask
        let norm_d = length(p / half_size);
        alpha = 1.0 - smoothstep(1.0 - feather, 1.0 + feather, norm_d);
    } else if (shape == 3u) {
        // Rectangle mask
        let q = abs(p) - half_size;
        let sdf = max(q.x, q.y);
        alpha = 1.0 - smoothstep(-feather, feather, sdf);
    }

    if (u.mask_b.z > 0.5) {
        alpha = 1.0 - alpha;
    }
    return clamp(alpha, 0.0, 1.0);
}

fn apply_blend_mode(bg: vec3<f32>, fg: vec3<f32>, mode: u32) -> vec3<f32> {
    if (mode == 1u) {
        return bg * fg; // Multiply
    } else if (mode == 2u) {
        return 1.0 - (1.0 - bg) * (1.0 - fg); // Screen
    } else if (mode == 3u) {
        let low = 2.0 * bg * fg;
        let high = 1.0 - 2.0 * (1.0 - bg) * (1.0 - fg);
        return select(high, low, bg < vec3<f32>(0.5)); // Overlay
    } else if (mode == 4u) {
        return (1.0 - 2.0 * fg) * bg * bg + 2.0 * fg * bg; // SoftLight
    } else if (mode == 5u) {
        return min(bg + fg, vec3<f32>(1.0)); // Add
    } else if (mode == 6u) {
        return abs(bg - fg); // Difference
    }
    return fg; // Normal
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
    let bg = textureSample(bg_tex, tex_sampler, in.uv);

    let canvas_w = max(u.size_info.x, 1.0);
    let canvas_h = max(u.size_info.y, 1.0);
    let src_w = max(u.size_info.z, 1.0);
    let src_h = max(u.size_info.w, 1.0);

    // Aspect-contain fit inside canvas
    let canvas_aspect = canvas_w / canvas_h;
    let src_aspect = src_w / src_h;
    var fit_w = canvas_w;
    var fit_h = canvas_h;
    if (src_aspect > canvas_aspect) {
        fit_h = canvas_w / src_aspect;
    } else {
        fit_w = canvas_h * src_aspect;
    }

    // Pixel position centered on canvas
    let px = (in.uv.x - 0.5) * canvas_w;
    let py = (in.uv.y - 0.5) * canvas_h;

    // Offset by normalized translation
    let tx = u.transform_a.x * canvas_w * 0.5;
    let ty = u.transform_a.y * canvas_h * 0.5;
    let rel = vec2<f32>(px - tx, py - ty);

    // Inverse rotation
    let rot = -u.transform_b.x;
    let c = cos(rot);
    let s = sin(rot);
    let unrot = vec2<f32>(rel.x * c - rel.y * s, rel.x * s + rel.y * c);

    // Inverse scale
    let sx = select(u.transform_a.z, 0.0001, abs(u.transform_a.z) < 0.0001);
    let sy = select(u.transform_a.w, 0.0001, abs(u.transform_a.w) < 0.0001);
    let src_uv = vec2<f32>(
        (unrot.x / (fit_w * sx)) + 0.5,
        (unrot.y / (fit_h * sy)) + 0.5,
    );

    let in_crop =
        src_uv.x >= u.crop_rect.x &&
        src_uv.x <= (1.0 - u.crop_rect.y) &&
        src_uv.y >= u.crop_rect.z &&
        src_uv.y <= (1.0 - u.crop_rect.w);
    let in_bounds = in_crop && src_uv.x >= 0.0 && src_uv.x <= 1.0 && src_uv.y >= 0.0 && src_uv.y <= 1.0;

    var sample_uv = clamp(src_uv, vec2<f32>(0.0), vec2<f32>(1.0));
    if ((u.flags.w & 1u) != 0u) {
        sample_uv.x = 1.0 - sample_uv.x;
    }
    if ((u.flags.w & 2u) != 0u) {
        sample_uv.y = 1.0 - sample_uv.y;
    }

    // Sample source and 4-neighbor unsharp mask taps in uniform control flow
    let fg_raw = textureSample(fg_tex, tex_sampler, sample_uv);
    let texel = vec2<f32>(1.0 / src_w, 1.0 / src_h);
    let n_left = textureSample(fg_tex, tex_sampler, clamp(sample_uv + vec2<f32>(-texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let n_right = textureSample(fg_tex, tex_sampler, clamp(sample_uv + vec2<f32>(texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let n_up = textureSample(fg_tex, tex_sampler, clamp(sample_uv + vec2<f32>(0.0, -texel.y), vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let n_down = textureSample(fg_tex, tex_sampler, clamp(sample_uv + vec2<f32>(0.0, texel.y), vec2<f32>(0.0), vec2<f32>(1.0))).rgb;

    var fg_rgb = fg_raw.rgb;
    if (u.color_b.w > 0.001) {
        let blur = (n_left + n_right + n_up + n_down) * 0.25;
        let detail = fg_rgb - blur;
        fg_rgb = clamp(fg_rgb + detail * (u.color_b.w * 2.2), vec3<f32>(0.0), vec3<f32>(1.0));
    }

    var graded = apply_color_grading(fg_rgb, clamp(src_uv, vec2<f32>(0.0), vec2<f32>(1.0)));

    // 3D LUT trilinear lookup (half-texel centered) in uniform control flow
    let lut_n = max(u.lut_params.x, 2.0);
    let lut_scale = (lut_n - 1.0) / lut_n;
    let lut_offset = 0.5 / lut_n;
    let lut_coord = clamp(graded, vec3<f32>(0.0), vec3<f32>(1.0)) * lut_scale + vec3<f32>(lut_offset);
    let lut_rgb = textureSample(lut_tex, tex_sampler, lut_coord).rgb;
    if (u.flags.z == 1u && u.lut_params.y > 0.001) {
        graded = mix(graded, lut_rgb, clamp(u.lut_params.y, 0.0, 1.0));
    }

    if (!in_bounds) {
        return bg;
    }

    let mask_a = eval_mask(clamp(src_uv, vec2<f32>(0.0), vec2<f32>(1.0)));
    let src_alpha = clamp(fg_raw.a * u.transform_b.y * mask_a, 0.0, 1.0);

    let blended_rgb = apply_blend_mode(bg.rgb, graded, u.flags.x);
    let out_rgb = mix(bg.rgb, blended_rgb, src_alpha);
    let out_a = clamp(src_alpha + bg.a * (1.0 - src_alpha), 0.0, 1.0);
    return vec4<f32>(out_rgb, out_a);
}
