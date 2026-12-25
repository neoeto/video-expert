fn main() {
    #[cfg(target_os = "macos")]
    {
        // Tauri automatically emits @executable_path/../Frameworks when macOS.frameworks is set;
        // add @loader_path/../Frameworks for library/helper lookup consistency.
        println!("cargo:rustc-link-arg=-Wl,-rpath,@loader_path/../Frameworks");
    }
    #[cfg(target_os = "linux")]
    {
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN/../lib");
    }
    tauri_build::build()
}
