//! Sidewake Connector: brings one iPhone onto a Sidewake portal from Windows.
//! It is a single file, needs no installation and leaves nothing behind.

#![cfg_attr(not(test), windows_subsystem = "windows")]

mod core;
mod state;
mod ui;

fn main() {
    if ui::run().is_err() {
        std::process::exit(1);
    }
}
