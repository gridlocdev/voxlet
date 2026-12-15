fn main() {
    // WebKit gives its page no microphone at all unless the program says what it wants one for. A package says it in its
    // Info.plist; a debug build is a bare program, so it carries the file itself (Tauri adds it to a dev build).
    let mac = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos");
    let debug = std::env::var("PROFILE").is_ok_and(|profile| profile == "debug");
    if mac && debug && !tauri_build::is_dev() {
        let plist = std::path::absolute("Info.plist").expect("a working directory");
        println!("cargo:rerun-if-changed=Info.plist");
        println!("cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{}", plist.display());
    }
    tauri_build::build();
}
