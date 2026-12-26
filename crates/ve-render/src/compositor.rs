use std::collections::HashMap;

use bytemuck::{Pod, Zeroable};
use tracing::{info, warn};
use ve_core::{
    BlendMode, ColorGrading, MaskConfig, MaskShape, RenderLayer, RenderPlan, Transform2D,
    TransitionKind,
};
use wgpu::util::DeviceExt;

use crate::lut::{Lut3D, identity_lut, load_lut_from_spec};
use crate::text::TextRenderer;
use crate::types::{FrameProvider, RenderError, RenderResult, RgbaFrame};

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CompositeUniforms {
    size_info: [f32; 4],
    transform_a: [f32; 4],
    transform_b: [f32; 4],
    color_a: [f32; 4],
    color_b: [f32; 4],
    mask_a: [f32; 4],
    mask_b: [f32; 4],
    lut_params: [f32; 4],
    crop_rect: [f32; 4],
    flags: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct TransitionUniforms {
    params: [f32; 4],
    flags: [u32; 4],
}

/// Cross-platform wgpu (Metal / DX12 / Vulkan) GPU compositor.
/// Runs identical WGSL pipelines for both real-time preview and full-res offline export.
pub struct GpuCompositor {
    device: wgpu::Device,
    queue: wgpu::Queue,
    composite_pipeline: wgpu::RenderPipeline,
    composite_bgl: wgpu::BindGroupLayout,
    transition_pipeline: wgpu::RenderPipeline,
    transition_bgl: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    ping_size: (u32, u32),
    ping_a: Option<wgpu::Texture>,
    ping_b: Option<wgpu::Texture>,
    temp_out: Option<wgpu::Texture>,
    temp_in: Option<wgpu::Texture>,
    identity_lut_tex: wgpu::Texture,
    lut_cache: HashMap<String, Option<(wgpu::Texture, u32)>>,
    text_renderer: TextRenderer,
}

impl GpuCompositor {
    pub fn new() -> RenderResult<Self> {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::all(),
            ..Default::default()
        });

        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: None,
            force_fallback_adapter: false,
        }))
        .ok_or(RenderError::NoAdapter)?;

        let info = adapter.get_info();
        info!(
            gpu = %info.name,
            backend = ?info.backend,
            "Initialized wgpu GPU compositor"
        );

        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("ve-render-device"),
                required_features: wgpu::Features::empty(),
                required_limits: wgpu::Limits::default(),
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .map_err(|e| RenderError::DeviceInit(e.to_string()))?;

        let tex_format = wgpu::TextureFormat::Rgba8Unorm;

        let composite_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("composite-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D3,
                        multisampled: false,
                    },
                    count: None,
                },
            ],
        });

        let transition_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("transition-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });

        let composite_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("composite-wgsl"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shaders/composite.wgsl").into()),
        });
        let transition_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("transition-wgsl"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shaders/transition.wgsl").into()),
        });

        let make_pipeline = |label: &str,
                             bgl: &wgpu::BindGroupLayout,
                             shader: &wgpu::ShaderModule| {
            let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some(label),
                bind_group_layouts: &[bgl],
                push_constant_ranges: &[],
            });
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&layout),
                vertex: wgpu::VertexState {
                    module: shader,
                    entry_point: Some("vs_main"),
                    buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: shader,
                    entry_point: Some("fs_main"),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: tex_format,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                multiview: None,
                cache: None,
            })
        };

        let composite_pipeline =
            make_pipeline("composite-pipeline", &composite_bgl, &composite_shader);
        let transition_pipeline =
            make_pipeline("transition-pipeline", &transition_bgl, &transition_shader);

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("linear-clamp-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Nearest,
            ..Default::default()
        });

        let identity_lut_tex = upload_lut_texture(&device, &queue, &identity_lut());

        Ok(Self {
            device,
            queue,
            composite_pipeline,
            composite_bgl,
            transition_pipeline,
            transition_bgl,
            sampler,
            ping_size: (0, 0),
            ping_a: None,
            ping_b: None,
            temp_out: None,
            temp_in: None,
            identity_lut_tex,
            lut_cache: HashMap::new(),
            text_renderer: TextRenderer::new(),
        })
    }

    fn preload_luts(&mut self, plan: &RenderPlan) {
        let mut specs: Vec<String> = Vec::new();
        for layer in &plan.layers {
            match layer {
                RenderLayer::Video(v) => {
                    if let Some(p) = &v.color.lut_path {
                        if !p.trim().is_empty() {
                            specs.push(p.clone());
                        }
                    }
                }
                RenderLayer::Transition(tr) => {
                    for v in [&tr.outgoing, &tr.incoming] {
                        if let Some(p) = &v.color.lut_path {
                            if !p.trim().is_empty() {
                                specs.push(p.clone());
                            }
                        }
                    }
                }
                RenderLayer::Text(_) => {}
            }
        }
        for spec in specs {
            if self.lut_cache.contains_key(&spec) {
                continue;
            }
            match load_lut_from_spec(&spec) {
                Ok(lut) => {
                    let tex = upload_lut_texture(&self.device, &self.queue, &lut);
                    self.lut_cache.insert(spec, Some((tex, lut.size)));
                }
                Err(err) => {
                    warn!(lut = %spec, error = %err, "Failed to load 3D LUT");
                    self.lut_cache.insert(spec, None);
                }
            }
        }
    }

    fn resolve_lut(&self, lut_path: Option<&str>) -> (&wgpu::Texture, u32, bool) {
        if let Some(spec) = lut_path {
            if !spec.trim().is_empty() {
                if let Some(Some((tex, size))) = self.lut_cache.get(spec) {
                    return (tex, *size, true);
                }
            }
        }
        (&self.identity_lut_tex, 2, false)
    }

    fn ensure_targets(&mut self, width: u32, height: u32) {
        if self.ping_size == (width, height) && self.ping_a.is_some() {
            return;
        }
        let make_rt = |label: &str| {
            self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                    | wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            })
        };
        self.ping_a = Some(make_rt("ping-a"));
        self.ping_b = Some(make_rt("ping-b"));
        self.temp_out = Some(make_rt("tr-out"));
        self.temp_in = Some(make_rt("tr-in"));
        self.ping_size = (width, height);
    }

    fn upload_rgba_texture(&self, frame: &RgbaFrame) -> wgpu::Texture {
        let tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("layer-src"),
            size: wgpu::Extent3d {
                width: frame.width.max(1),
                height: frame.height.max(1),
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &frame.data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(frame.width * 4),
                rows_per_image: Some(frame.height),
            },
            wgpu::Extent3d {
                width: frame.width,
                height: frame.height,
                depth_or_array_layers: 1,
            },
        );
        tex
    }

    #[allow(clippy::too_many_arguments)]
    fn run_composite_pass(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        bg_view: &wgpu::TextureView,
        fg_view: &wgpu::TextureView,
        dst_view: &wgpu::TextureView,
        out_w: u32,
        out_h: u32,
        src_w: u32,
        src_h: u32,
        transform: &Transform2D,
        color: &ColorGrading,
        blend_mode: BlendMode,
        mask: Option<&MaskConfig>,
    ) {
        let (mask_shape, mask_a, mask_b) = match mask {
            Some(m) => {
                let shape = match m.shape {
                    MaskShape::Linear => 1u32,
                    MaskShape::Circle => 2u32,
                    MaskShape::Rectangle => 3u32,
                };
                (
                    shape,
                    [m.center_x, m.center_y, m.width, m.height],
                    [
                        m.rotation_deg.to_radians(),
                        m.feather,
                        if m.inverted { 1.0 } else { 0.0 },
                        0.0,
                    ],
                )
            }
            None => (0u32, [0.5, 0.5, 1.0, 1.0], [0.0, 0.0, 0.0, 0.0]),
        };

        let (lut_tex, lut_size, lut_enabled) = self.resolve_lut(color.lut_path.as_deref());
        let lut_view = lut_tex.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D3),
            ..Default::default()
        });

        let uniforms = CompositeUniforms {
            size_info: [out_w as f32, out_h as f32, src_w as f32, src_h as f32],
            transform_a: [
                transform.x,
                transform.y,
                transform.scale_x,
                transform.scale_y,
            ],
            transform_b: [
                transform.rotation_deg.to_radians(),
                transform.opacity,
                transform.anchor_x,
                transform.anchor_y,
            ],
            color_a: [
                color.exposure,
                color.brightness,
                color.contrast,
                color.saturation,
            ],
            color_b: [
                color.temperature,
                color.tint,
                color.vignette,
                color.sharpen,
            ],
            mask_a,
            mask_b,
            lut_params: [
                lut_size as f32,
                color.lut_intensity.clamp(0.0, 1.0),
                0.0,
                0.0,
            ],
            crop_rect: [
                transform.crop_left.clamp(0.0, 0.95),
                transform.crop_right.clamp(0.0, 0.95),
                transform.crop_top.clamp(0.0, 0.95),
                transform.crop_bottom.clamp(0.0, 0.95),
            ],
            flags: [
                blend_mode as u32,
                mask_shape,
                if lut_enabled { 1u32 } else { 0u32 },
                (if transform.flip_h { 1u32 } else { 0u32 })
                    | (if transform.flip_v { 2u32 } else { 0u32 }),
            ],
        };

        let ubuf = self
            .device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("composite-ubuf"),
                contents: bytemuck::bytes_of(&uniforms),
                usage: wgpu::BufferUsages::UNIFORM,
            });

        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("composite-bg"),
            layout: &self.composite_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(bg_view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(fg_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: ubuf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: wgpu::BindingResource::TextureView(&lut_view),
                },
            ],
        });

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("composite-pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: dst_view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            occlusion_query_set: None,
            timestamp_writes: None,
        });
        pass.set_pipeline(&self.composite_pipeline);
        pass.set_bind_group(0, &bg, &[]);
        pass.draw(0..3, 0..1);
    }

    #[allow(clippy::too_many_arguments)]
    fn run_transition_pass(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        out_view: &wgpu::TextureView,
        in_view: &wgpu::TextureView,
        dst_view: &wgpu::TextureView,
        out_w: u32,
        out_h: u32,
        kind: TransitionKind,
        progress: f32,
    ) {
        let uniforms = TransitionUniforms {
            params: [progress, out_w as f32, out_h as f32, 0.0],
            flags: [kind as u32, 0, 0, 0],
        };
        let ubuf = self
            .device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("transition-ubuf"),
                contents: bytemuck::bytes_of(&uniforms),
                usage: wgpu::BufferUsages::UNIFORM,
            });
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("transition-bg"),
            layout: &self.transition_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(out_view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(in_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: ubuf.as_entire_binding(),
                },
            ],
        });
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("transition-pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: dst_view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            occlusion_query_set: None,
            timestamp_writes: None,
        });
        pass.set_pipeline(&self.transition_pipeline);
        pass.set_bind_group(0, &bg, &[]);
        pass.draw(0..3, 0..1);
    }

    pub fn render_plan(
        &mut self,
        plan: &RenderPlan,
        provider: &dyn FrameProvider,
        out_width: u32,
        out_height: u32,
    ) -> RenderResult<RgbaFrame> {
        if out_width == 0 || out_height == 0 {
            return Err(RenderError::InvalidDimensions(out_width, out_height));
        }
        self.ensure_targets(out_width, out_height);
        self.preload_luts(plan);

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("ve-frame-encoder"),
            });

        let tex_a = self.ping_a.as_ref().unwrap();
        let tex_b = self.ping_b.as_ref().unwrap();
        let view_a = tex_a.create_view(&Default::default());
        let view_b = tex_b.create_view(&Default::default());

        // Clear initial background canvas into ping_a
        {
            let bg = plan.background_rgba;
            let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("clear-bg"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view_a,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: bg[0] as f64,
                            g: bg[1] as f64,
                            b: bg[2] as f64,
                            a: bg[3] as f64,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                occlusion_query_set: None,
                timestamp_writes: None,
            });
        }

        let mut current_is_a = true;
        // Hold temporary layer textures alive until queue submission
        let mut uploaded_textures: Vec<wgpu::Texture> = Vec::new();

        for layer in &plan.layers {
            match layer {
                RenderLayer::Video(v) => {
                    let Some(frame) =
                        provider.fetch_rgba_frame(&v.asset_id, v.source_time_us, v.is_image)
                    else {
                        continue;
                    };
                    let src_tex = self.upload_rgba_texture(&frame);
                    let src_view = src_tex.create_view(&Default::default());
                    let (bg_view, dst_view) = if current_is_a {
                        (&view_a, &view_b)
                    } else {
                        (&view_b, &view_a)
                    };
                    self.run_composite_pass(
                        &mut encoder,
                        bg_view,
                        &src_view,
                        dst_view,
                        out_width,
                        out_height,
                        frame.width,
                        frame.height,
                        &v.transform,
                        &v.color,
                        v.blend_mode,
                        v.mask.as_ref(),
                    );
                    uploaded_textures.push(src_tex);
                    current_is_a = !current_is_a;
                }

                RenderLayer::Text(t) => {
                    let frame = self
                        .text_renderer
                        .render_text(&t.text, out_width, out_height);
                    let src_tex = self.upload_rgba_texture(&frame);
                    let src_view = src_tex.create_view(&Default::default());
                    let (bg_view, dst_view) = if current_is_a {
                        (&view_a, &view_b)
                    } else {
                        (&view_b, &view_a)
                    };
                    self.run_composite_pass(
                        &mut encoder,
                        bg_view,
                        &src_view,
                        dst_view,
                        out_width,
                        out_height,
                        frame.width,
                        frame.height,
                        &t.transform,
                        &ColorGrading::default(),
                        t.blend_mode,
                        None,
                    );
                    uploaded_textures.push(src_tex);
                    current_is_a = !current_is_a;
                }

                RenderLayer::Transition(tr) => {
                    let out_frame = provider.fetch_rgba_frame(
                        &tr.outgoing.asset_id,
                        tr.outgoing.source_time_us,
                        tr.outgoing.is_image,
                    );
                    let in_frame = provider.fetch_rgba_frame(
                        &tr.incoming.asset_id,
                        tr.incoming.source_time_us,
                        tr.incoming.is_image,
                    );
                    let (Some(of), Some(inf)) = (out_frame, in_frame) else {
                        continue;
                    };

                    let out_src = self.upload_rgba_texture(&of);
                    let in_src = self.upload_rgba_texture(&inf);
                    let out_src_view = out_src.create_view(&Default::default());
                    let in_src_view = in_src.create_view(&Default::default());

                    let temp_out_view = self.temp_out.as_ref().unwrap().create_view(&Default::default());
                    let temp_in_view = self.temp_in.as_ref().unwrap().create_view(&Default::default());
                    let (bg_view, dst_view) = if current_is_a {
                        (&view_a, &view_b)
                    } else {
                        (&view_b, &view_a)
                    };

                    // Composite outgoing & incoming onto current background independently, then run GPU transition
                    self.run_composite_pass(
                        &mut encoder,
                        bg_view,
                        &out_src_view,
                        &temp_out_view,
                        out_width,
                        out_height,
                        of.width,
                        of.height,
                        &tr.outgoing.transform,
                        &tr.outgoing.color,
                        tr.outgoing.blend_mode,
                        tr.outgoing.mask.as_ref(),
                    );
                    self.run_composite_pass(
                        &mut encoder,
                        bg_view,
                        &in_src_view,
                        &temp_in_view,
                        out_width,
                        out_height,
                        inf.width,
                        inf.height,
                        &tr.incoming.transform,
                        &tr.incoming.color,
                        tr.incoming.blend_mode,
                        tr.incoming.mask.as_ref(),
                    );
                    self.run_transition_pass(
                        &mut encoder,
                        &temp_out_view,
                        &temp_in_view,
                        dst_view,
                        out_width,
                        out_height,
                        tr.kind,
                        tr.progress,
                    );

                    uploaded_textures.push(out_src);
                    uploaded_textures.push(in_src);
                    current_is_a = !current_is_a;
                }
            }
        }

        // Read back final composited texture to CPU RGBA8 buffer
        let final_tex = if current_is_a { tex_a } else { tex_b };
        let bytes_per_pixel = 4u32;
        let unpadded_bpr = out_width * bytes_per_pixel;
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let padded_bpr = unpadded_bpr.div_ceil(align) * align;
        let buf_size = (padded_bpr * out_height) as u64;

        let readback_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("frame-readback"),
            size: buf_size,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });

        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: final_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &readback_buf,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded_bpr),
                    rows_per_image: Some(out_height),
                },
            },
            wgpu::Extent3d {
                width: out_width,
                height: out_height,
                depth_or_array_layers: 1,
            },
        );

        self.queue.submit(Some(encoder.finish()));

        let slice = readback_buf.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device.poll(wgpu::Maintain::Wait);
        rx.recv()
            .map_err(|e| RenderError::BufferMap(e.to_string()))?
            .map_err(|e| RenderError::BufferMap(format!("{e:?}")))?;

        let mapped = slice.get_mapped_range();
        let mut data = vec![0u8; (unpadded_bpr * out_height) as usize];
        for row in 0..out_height as usize {
            let src_start = row * padded_bpr as usize;
            let dst_start = row * unpadded_bpr as usize;
            data[dst_start..dst_start + unpadded_bpr as usize]
                .copy_from_slice(&mapped[src_start..src_start + unpadded_bpr as usize]);
        }
        drop(mapped);
        readback_buf.unmap();
        drop(uploaded_textures);

        Ok(RgbaFrame {
            width: out_width,
            height: out_height,
            data,
        })
    }
}

fn upload_lut_texture(device: &wgpu::Device, queue: &wgpu::Queue, lut: &Lut3D) -> wgpu::Texture {
    let size = lut.size.max(2);
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("lut-3d-tex"),
        size: wgpu::Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: size,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D3,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::TexelCopyTextureInfo {
            texture: &tex,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        &lut.rgba8,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(size * 4),
            rows_per_image: Some(size),
        },
        wgpu::Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: size,
        },
    );
    tex
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use ve_core::{
        BlendMode, ColorGrading, RenderLayer, RenderPlan, TextContent, TextLayerPlan, Transform2D,
        TransitionEval, TransitionKind, VideoLayerPlan,
    };

    use super::*;

    struct SolidProvider;
    impl FrameProvider for SolidProvider {
        fn fetch_rgba_frame(
            &self,
            asset_id: &str,
            _source_time_us: i64,
            _is_image: bool,
        ) -> Option<Arc<RgbaFrame>> {
            let color = match asset_id {
                "red" => [220, 40, 40, 255],
                "blue" => [40, 80, 240, 255],
                _ => [255, 255, 255, 255],
            };
            Some(Arc::new(RgbaFrame::solid(160, 90, color)))
        }
    }

    #[test]
    fn gpu_compositor_renders_transition_and_text() {
        let mut compositor = GpuCompositor::new().expect("wgpu Metal/GPU compositor init");
        let plan = RenderPlan {
            time_us: 500_000,
            width: 320,
            height: 180,
            background_rgba: [0.0, 0.0, 0.0, 1.0],
            layers: vec![
                RenderLayer::Transition(TransitionEval {
                    kind: TransitionKind::CrossDissolve,
                    progress: 0.5,
                    outgoing: VideoLayerPlan {
                        clip_id: "c1".into(),
                        asset_id: "red".into(),
                        source_time_us: 0,
                        is_image: false,
                        transform: Transform2D::default(),
                        color: ColorGrading::default(),
                        blend_mode: BlendMode::Normal,
                        mask: None,
                    },
                    incoming: VideoLayerPlan {
                        clip_id: "c2".into(),
                        asset_id: "blue".into(),
                        source_time_us: 0,
                        is_image: false,
                        transform: Transform2D::default(),
                        color: ColorGrading::default(),
                        blend_mode: BlendMode::Normal,
                        mask: None,
                    },
                }),
                RenderLayer::Text(TextLayerPlan {
                    clip_id: "t1".into(),
                    text: TextContent {
                        text: "VideoExpert GPU".into(),
                        ..Default::default()
                    },
                    transform: Transform2D::default(),
                    blend_mode: BlendMode::Normal,
                }),
            ],
            audio_layers: vec![],
        };

        let frame = compositor
            .render_plan(&plan, &SolidProvider, 320, 180)
            .expect("render frame");
        assert_eq!(frame.width, 320);
        assert_eq!(frame.height, 180);
        assert_eq!(frame.data.len(), 320 * 180 * 4);

        // Top-left pixel should be ~50% blend of red (220,40,40) and blue (40,80,240) -> (~130, ~60, ~140)
        let r = frame.data[0];
        let g = frame.data[1];
        let b = frame.data[2];
        assert!((r as i32 - 130).abs() < 15, "unexpected r={r}");
        assert!((g as i32 - 60).abs() < 15, "unexpected g={g}");
        assert!((b as i32 - 140).abs() < 15, "unexpected b={b}");
    }

    #[test]
    fn gpu_compositor_applies_3d_lut_and_sharpen() {
        let mut compositor = GpuCompositor::new().expect("wgpu Metal/GPU compositor init");
        let plan = RenderPlan {
            time_us: 0,
            width: 160,
            height: 90,
            background_rgba: [0.0, 0.0, 0.0, 1.0],
            layers: vec![RenderLayer::Video(VideoLayerPlan {
                clip_id: "c1".into(),
                asset_id: "red".into(),
                source_time_us: 0,
                is_image: false,
                transform: Transform2D::default(),
                color: ColorGrading {
                    sharpen: 0.6,
                    lut_path: Some("builtin://noir-cinema".into()),
                    lut_intensity: 1.0,
                    ..Default::default()
                },
                blend_mode: BlendMode::Normal,
                mask: None,
            })],
            audio_layers: vec![],
        };

        let frame = compositor
            .render_plan(&plan, &SolidProvider, 160, 90)
            .expect("render LUT frame");
        // Noir cinema LUT converts red (220, 40, 40) to monochrome where R == G == B
        let r = frame.data[0] as i32;
        let g = frame.data[1] as i32;
        let b = frame.data[2] as i32;
        assert!((r - g).abs() <= 3 && (g - b).abs() <= 3, "expected grayscale, got ({r},{g},{b})");
    }

    #[test]
    fn gpu_compositor_applies_crop_and_flip() {
        let mut compositor = GpuCompositor::new().expect("wgpu Metal/GPU compositor init");
        let plan = RenderPlan {
            time_us: 0,
            width: 160,
            height: 90,
            background_rgba: [0.0, 0.0, 0.0, 1.0],
            layers: vec![RenderLayer::Video(VideoLayerPlan {
                clip_id: "c1".into(),
                asset_id: "red".into(),
                source_time_us: 0,
                is_image: false,
                transform: Transform2D {
                    crop_left: 0.5,
                    flip_h: true,
                    ..Default::default()
                },
                color: ColorGrading::default(),
                blend_mode: BlendMode::Normal,
                mask: None,
            })],
            audio_layers: vec![],
        };

        let frame = compositor
            .render_plan(&plan, &SolidProvider, 160, 90)
            .expect("render cropped frame");
        // Left half (x=10) is cropped away -> background black (0,0,0)
        let left_idx = (45 * 160 + 10) * 4;
        assert_eq!(frame.data[left_idx], 0);
        // Right half (x=120) remains red (~220,40,40)
        let right_idx = (45 * 160 + 120) * 4;
        assert!(frame.data[right_idx] > 200);
    }
}
