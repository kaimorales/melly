fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/lecture.m");
        cc::Build::new()
            .file("native/lecture.m")
            .flag("-fobjc-arc")
            .compile("melly_lecture");
        for framework in ["AppKit", "AVFoundation", "CoreAudio", "Speech"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
