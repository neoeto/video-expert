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
    out.uv = vec2<f32>((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
    return out;
}

struct TransitionUniforms {
    params: vec4<f32>, // progress, canvas_w, canvas_h, 0.0
    flags: vec4<u32>,  // transition_kind, 0, 0, 0
};

@group(0) @binding(0) var outgoing_tex: texture_2d<f32>;
@group(0) @binding(1) var incoming_tex: texture_2d<f32>;
@group(0) @binding(2) var tex_sampler: sampler;
@group(0) @binding(3) var<uniform> u: TransitionUniforms;

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
    let p = clamp(u.params.x, 0.0, 1.0);
    let kind = u.flags.x;
    let uv = in.uv;

    if (kind == 1u) {
        // WipeLeft
        let edge = 1.0 - p;
        let m = smoothstep(edge - 0.02, edge + 0.02, uv.x);
        return mix(
            textureSample(outgoing_tex, tex_sampler, uv),
            textureSample(incoming_tex, tex_sampler, uv),
            m,
        );
    } else if (kind == 2u) {
        // WipeRight
        let m = 1.0 - smoothstep(p - 0.02, p + 0.02, uv.x);
        return mix(
            textureSample(outgoing_tex, tex_sampler, uv),
            textureSample(incoming_tex, tex_sampler, uv),
            m,
        );
    } else if (kind == 3u) {
        // SlideLeft
        if (uv.x < 1.0 - p) {
            return textureSample(outgoing_tex, tex_sampler, vec2<f32>(uv.x + p, uv.y));
        }
        return textureSample(incoming_tex, tex_sampler, vec2<f32>(uv.x - (1.0 - p), uv.y));
    } else if (kind == 4u) {
        // SlideRight
        if (uv.x < p) {
            return textureSample(incoming_tex, tex_sampler, vec2<f32>(uv.x + (1.0 - p), uv.y));
        }
        return textureSample(outgoing_tex, tex_sampler, vec2<f32>(uv.x - p, uv.y));
    } else if (kind == 5u) {
        // ZoomIn cross-zoom
        let z_out = 1.0 + p * 0.35;
        let z_in = 1.35 - p * 0.35;
        let uv_out = (uv - vec2<f32>(0.5)) / z_out + vec2<f32>(0.5);
        let uv_in = (uv - vec2<f32>(0.5)) / z_in + vec2<f32>(0.5);
        let a = textureSample(outgoing_tex, tex_sampler, clamp(uv_out, vec2<f32>(0.0), vec2<f32>(1.0)));
        let b = textureSample(incoming_tex, tex_sampler, clamp(uv_in, vec2<f32>(0.0), vec2<f32>(1.0)));
        return mix(a, b, p);
    }

    // Default: CrossDissolve (0)
    let a = textureSample(outgoing_tex, tex_sampler, uv);
    let b = textureSample(incoming_tex, tex_sampler, uv);
    return mix(a, b, p);
}
