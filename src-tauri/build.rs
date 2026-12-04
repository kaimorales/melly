use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

fn xcrun(args: &[&str]) -> String {
    let result = Command::new("xcrun")
        .args(args)
        .output()
        .expect("Apple developer tools are required");
    assert!(
        result.status.success(),
        "Cannot locate the active macOS SDK or Swift toolchain"
    );
    String::from_utf8(result.stdout)
        .expect("Invalid developer tools path")
        .trim()
        .to_owned()
}

fn build_speech() {
    let mut native = cc::Build::new();
    native.file("native/lecture.m").flag("-fobjc-arc");
    println!("cargo:rerun-if-changed=native/lecture.m");
    println!("cargo:rerun-if-changed=native/LectureTranscriber.swift");
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");

    let version = xcrun(&["--sdk", "macosx", "--show-sdk-version"]);
    if version
        .split('.')
        .next()
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| major >= 26)
    {
        let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
            Ok("aarch64") => "arm64",
            Ok("x86_64") => "x86_64",
            _ => panic!("Unsupported Mac architecture"),
        };
        let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
        let sdk = xcrun(&["--sdk", "macosx", "--show-sdk-path"]);
        let swift = xcrun(&["--find", "swiftc"]);
        let object = out.join("lecture-speech.o");
        let status = Command::new(&swift)
            .args([
                "-parse-as-library",
                "-O",
                "-emit-object",
                "-module-name",
                "MellySpeech",
                "-sdk",
                &sdk,
                "-target",
                &format!("{arch}-apple-macosx12.0"),
                "-module-cache-path",
            ])
            .arg(out.join("swift-modules"))
            .arg("-emit-objc-header-path")
            .arg(out.join("MellySpeech.h"))
            .arg("native/LectureTranscriber.swift")
            .arg("-o")
            .arg(&object)
            .status()
            .expect("Cannot run swiftc");
        assert!(
            status.success(),
            "Failed to compile on-device speech support"
        );
        let swift_lib = Path::new(&swift)
            .parent()
            .unwrap()
            .join("../lib/swift/macosx");
        println!("cargo:rustc-link-search=native={}", swift_lib.display());
        println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
        // rustc disables Clang's default libraries. Its static runtime supplies
        // the @available check when the release targets an older macOS version.
        let clang_runtime = xcrun(&["clang", "-print-file-name=libclang_rt.osx.a"]);
        println!("cargo:rustc-link-arg={clang_runtime}");
        native
            .define("MELLY_MODERN_SPEECH", None)
            .include(&out)
            .object(object);
    }
    native.compile("melly_lecture");
    for framework in ["AppKit", "AVFoundation", "CoreAudio", "Speech"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_speech();
    }
    tauri_build::build()
}
