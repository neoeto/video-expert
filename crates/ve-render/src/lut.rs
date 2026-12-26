use std::path::Path;

/// Parsed 3D LUT ready for upload to a wgpu `TextureDimension::D3` (`Rgba8Unorm`) texture.
/// Texels are stored in Adobe `.cube` order: R fastest (X), then G (Y), then B (Z).
#[derive(Debug, Clone)]
pub struct Lut3D {
    pub size: u32,
    pub rgba8: Vec<u8>,
}

/// Returns a minimal 2×2×2 identity 3D LUT used as a fallback binding when no LUT is active.
pub fn identity_lut() -> Lut3D {
    generate_procedural_lut(2, |r, g, b| [r, g, b])
}

/// Loads a 3D LUT either from a built-in preset (`builtin://...`) or an Adobe `.cube` file on disk.
pub fn load_lut_from_spec(spec: &str) -> Result<Lut3D, String> {
    let trimmed = spec.trim();
    if let Some(preset) = trimmed.strip_prefix("builtin://") {
        return builtin_lut_preset(preset)
            .ok_or_else(|| format!("unknown built-in LUT preset: {preset}"));
    }
    let path = Path::new(trimmed);
    let content = std::fs::read_to_string(path)
        .map_err(|e| format!("failed to read LUT file '{}': {e}", path.display()))?;
    parse_cube_str(&content)
}

/// Parses an Adobe `.cube` 3D LUT text file into an RGBA8 3D texture payload.
pub fn parse_cube_str(content: &str) -> Result<Lut3D, String> {
    let mut size: Option<u32> = None;
    let mut domain_min = [0.0_f32; 3];
    let mut domain_max = [1.0_f32; 3];
    let mut entries: Vec<[f32; 3]> = Vec::new();

    for raw_line in content.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else {
            continue;
        };

        match first.to_ascii_uppercase().as_str() {
            "TITLE" | "LUT_1D_SIZE" => {
                if first.eq_ignore_ascii_case("LUT_1D_SIZE") {
                    return Err("1D .cube LUTs are not supported; please provide a 3D LUT".into());
                }
            }
            "LUT_3D_SIZE" => {
                let n: u32 = parts
                    .next()
                    .ok_or("missing LUT_3D_SIZE value")?
                    .parse()
                    .map_err(|_| "invalid LUT_3D_SIZE integer")?;
                if !(2..=65).contains(&n) {
                    return Err(format!("unsupported LUT_3D_SIZE {n} (expected 2..=65)"));
                }
                size = Some(n);
                entries.reserve((n * n * n) as usize);
            }
            "DOMAIN_MIN" => {
                domain_min = parse_vec3(parts, "DOMAIN_MIN")?;
            }
            "DOMAIN_MAX" => {
                domain_max = parse_vec3(parts, "DOMAIN_MAX")?;
            }
            _ => {
                // Data triplet: R G B
                let r: f32 = first
                    .parse()
                    .map_err(|_| format!("unexpected token in .cube file: {first}"))?;
                let g: f32 = parts
                    .next()
                    .ok_or("incomplete RGB triplet in .cube file")?
                    .parse()
                    .map_err(|_| "invalid green channel float in .cube file")?;
                let b: f32 = parts
                    .next()
                    .ok_or("incomplete RGB triplet in .cube file")?
                    .parse()
                    .map_err(|_| "invalid blue channel float in .cube file")?;
                entries.push([r, g, b]);
            }
        }
    }

    let n = size.ok_or("missing LUT_3D_SIZE header in .cube file")?;
    let expected = (n * n * n) as usize;
    if entries.len() != expected {
        return Err(format!(
            "LUT_3D_SIZE {n} expects {expected} entries, found {}",
            entries.len()
        ));
    }

    let span = [
        (domain_max[0] - domain_min[0]).max(1e-5),
        (domain_max[1] - domain_min[1]).max(1e-5),
        (domain_max[2] - domain_min[2]).max(1e-5),
    ];

    let mut rgba8 = Vec::with_capacity(expected * 4);
    for rgb in entries {
        let r = ((rgb[0] - domain_min[0]) / span[0]).clamp(0.0, 1.0);
        let g = ((rgb[1] - domain_min[1]) / span[1]).clamp(0.0, 1.0);
        let b = ((rgb[2] - domain_min[2]) / span[2]).clamp(0.0, 1.0);
        rgba8.push((r * 255.0).round() as u8);
        rgba8.push((g * 255.0).round() as u8);
        rgba8.push((b * 255.0).round() as u8);
        rgba8.push(255);
    }

    Ok(Lut3D { size: n, rgba8 })
}

fn parse_vec3<'a>(mut parts: impl Iterator<Item = &'a str>, name: &str) -> Result<[f32; 3], String> {
    let mut out = [0.0_f32; 3];
    for ch in &mut out {
        *ch = parts
            .next()
            .ok_or_else(|| format!("incomplete {name} values"))?
            .parse()
            .map_err(|_| format!("invalid float in {name}"))?;
    }
    Ok(out)
}

fn smooth_s_curve(x: f32, strength: f32) -> f32 {
    let s = x * x * (3.0 - 2.0 * x);
    (x + (s - x) * strength).clamp(0.0, 1.0)
}

fn generate_procedural_lut<F>(size: u32, f: F) -> Lut3D
where
    F: Fn(f32, f32, f32) -> [f32; 3],
{
    let n = size.max(2);
    let denom = (n - 1) as f32;
    let mut rgba8 = Vec::with_capacity((n * n * n * 4) as usize);
    for bi in 0..n {
        let b = bi as f32 / denom;
        for gi in 0..n {
            let g = gi as f32 / denom;
            for ri in 0..n {
                let r = ri as f32 / denom;
                let out = f(r, g, b);
                rgba8.push((out[0].clamp(0.0, 1.0) * 255.0).round() as u8);
                rgba8.push((out[1].clamp(0.0, 1.0) * 255.0).round() as u8);
                rgba8.push((out[2].clamp(0.0, 1.0) * 255.0).round() as u8);
                rgba8.push(255);
            }
        }
    }
    Lut3D { size: n, rgba8 }
}

/// Built-in 17×17×17 cinema LUT presets so users can apply filmic 3D LUT looks out of the box.
pub fn builtin_lut_preset(name: &str) -> Option<Lut3D> {
    const N: u32 = 17;
    match name {
        "cinematic-teal-orange" => Some(generate_procedural_lut(N, |r, g, b| {
            let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            let shadow = (1.0 - luma).powf(1.6);
            let hi = luma.powf(1.4);
            let nr = smooth_s_curve(r + hi * 0.14 - shadow * 0.06, 0.35);
            let ng = smooth_s_curve(g + hi * 0.03 + shadow * 0.02, 0.30);
            let nb = smooth_s_curve(b + shadow * 0.15 - hi * 0.10, 0.35);
            [nr, ng, nb]
        })),
        "kodak-2383" => Some(generate_procedural_lut(N, |r, g, b| {
            let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            let nr = smooth_s_curve(r * 1.04 + 0.015 * luma, 0.48);
            let ng = smooth_s_curve(g * 0.99, 0.45);
            let nb = smooth_s_curve(b * 0.93 + 0.04 * (1.0 - luma), 0.48);
            [nr, ng, nb]
        })),
        "fuji-velvia" => Some(generate_procedural_lut(N, |r, g, b| {
            let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            let sat = 1.28;
            let sr = luma + (r - luma) * sat;
            let sg = luma + (g - luma) * (sat + 0.08);
            let sb = luma + (b - luma) * (sat + 0.05);
            [
                smooth_s_curve(sr, 0.35),
                smooth_s_curve(sg, 0.32),
                smooth_s_curve(sb, 0.35),
            ]
        })),
        "vintage-matte" => Some(generate_procedural_lut(N, |r, g, b| {
            let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            let nr = (0.06 + (luma + (r - luma) * 0.82) * 0.88 + 0.03).clamp(0.0, 1.0);
            let ng = (0.05 + (luma + (g - luma) * 0.82) * 0.86 + 0.015).clamp(0.0, 1.0);
            let nb = (0.04 + (luma + (b - luma) * 0.78) * 0.82).clamp(0.0, 1.0);
            [nr, ng, nb]
        })),
        "noir-cinema" => Some(generate_procedural_lut(N, |r, g, b| {
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            let c = smooth_s_curve(luma, 0.65);
            [c, c, c]
        })),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_2x2x2_cube_lut() {
        let cube = r#"
            # Test invert LUT
            TITLE "Invert 2x2x2"
            LUT_3D_SIZE 2
            DOMAIN_MIN 0.0 0.0 0.0
            DOMAIN_MAX 1.0 1.0 1.0
            1.0 1.0 1.0
            0.0 1.0 1.0
            1.0 0.0 1.0
            0.0 0.0 1.0
            1.0 1.0 0.0
            0.0 1.0 0.0
            1.0 0.0 0.0
            0.0 0.0 0.0
        "#;
        let lut = parse_cube_str(cube).expect("valid 2x2x2 .cube");
        assert_eq!(lut.size, 2);
        assert_eq!(lut.rgba8.len(), 2 * 2 * 2 * 4);
        // Entry (0,0,0) -> (255,255,255,255)
        assert_eq!(&lut.rgba8[0..4], &[255, 255, 255, 255]);
        // Entry (1,1,1) -> (0,0,0,255)
        assert_eq!(&lut.rgba8[28..32], &[0, 0, 0, 255]);
    }

    #[test]
    fn loads_builtin_lut_presets() {
        for preset in [
            "builtin://cinematic-teal-orange",
            "builtin://kodak-2383",
            "builtin://fuji-velvia",
            "builtin://vintage-matte",
            "builtin://noir-cinema",
        ] {
            let lut = load_lut_from_spec(preset).expect(preset);
            assert_eq!(lut.size, 17);
            assert_eq!(lut.rgba8.len(), (17 * 17 * 17 * 4) as usize);
        }
    }
}
