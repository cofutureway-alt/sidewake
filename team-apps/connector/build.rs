//! Puts the icon and the version into the program.

fn main() {
    println!("cargo:rerun-if-changed=assets/app.ico");
    let mut resource = winresource::WindowsResource::new();
    resource
        .set_icon_with_id("assets/app.ico", "1")
        .set("FileDescription", "Sidewake Connector")
        .set("ProductName", "Sidewake")
        .set(
            "LegalCopyright",
            "Copyright (c) 2026 Moamen Mohamed. MIT License.",
        );
    resource
        .compile()
        .expect("the Windows SDK resource compiler");
}
