fn main() {
    // current_exe() resolves CARGO_TARGET_DIR symlinks. Capture that path
    // while building so an installed copy never follows a later retargeting
    // of the builder's directory to decide which workflows to offer.
    let physical_out = std::env::var_os("OUT_DIR")
        .and_then(|path| std::fs::canonicalize(path).ok())
        .and_then(|path| path.into_os_string().into_string().ok())
        .filter(|path| !path.contains(['\n', '\r']))
        .unwrap_or_default();
    println!("cargo:rustc-env=AETHER_WORKFLOW_BUILD_OUT={physical_out}");
    tauri_build::build()
}
