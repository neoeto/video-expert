use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=csrc/ve_ffmpeg_shim.c");
    println!("cargo:rerun-if-changed=csrc/ve_ffmpeg_shim.h");
    println!("cargo:rerun-if-env-changed=VE_USE_BUNDLED_FFMPEG");
    println!("cargo:rerun-if-env-changed=VE_FFMPEG_VENDOR_DIR");

    let mut build = cc::Build::new();
    build
        .file("csrc/ve_ffmpeg_shim.c")
        .include("csrc")
        .warnings(false);

    let use_bundled = std::env::var("VE_USE_BUNDLED_FFMPEG")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    let vendor_dir = std::env::var("VE_FFMPEG_VENDOR_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../apps/desktop/src-tauri/vendor/ffmpeg")
        });

    let vendor_lib = vendor_dir.join("lib");
    let vendor_inc = vendor_dir.join("include");

    if use_bundled && vendor_lib.exists() && vendor_inc.exists() {
        build.include(&vendor_inc);
        println!("cargo:rustc-link-search=native={}", vendor_lib.display());
        for lib in ["avformat", "avcodec", "avutil", "swscale", "swresample"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
        build.compile("ve_ffmpeg_shim");
        return;
    }

    // Default development mode: discover system FFmpeg via pkg-config
    if cfg!(target_os = "macos") {
        let existing = std::env::var("PKG_CONFIG_PATH").unwrap_or_default();
        let brew_pc = "/opt/homebrew/lib/pkgconfig:/usr/local/lib/pkgconfig";
        let merged = if existing.is_empty() {
            brew_pc.to_string()
        } else {
            format!("{existing}:{brew_pc}")
        };
        std::env::set_var("PKG_CONFIG_PATH", merged);
    }

    let libs = [
        "libavformat",
        "libavcodec",
        "libavutil",
        "libswscale",
        "libswresample",
    ];

    for lib in libs {
        let probe = pkg_config::Config::new()
            .probe(lib)
            .unwrap_or_else(|e| panic!("Failed to locate {lib} via pkg-config: {e}"));
        for inc in probe.include_paths {
            build.include(inc);
        }
    }

    build.compile("ve_ffmpeg_shim");
}
