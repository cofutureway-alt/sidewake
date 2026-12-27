//! What stands beside the phone in every step.

use super::paint::*;
use super::phone::{check, mark};
use super::store_code::APP_STORE;
use crate::state::{Cable, State, Step};

/// Everything that can be clicked or reached with the keyboard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Paste,
    Store,
    Next,
    Back,
    ByHand,
    Scan,
    SaveFile,
    Copy(usize),
    Retry,
    Browser,
    StartOver,
}

pub struct Hit {
    pub target: Target,
    pub area: Rect,
}

/// The parts of the window that are not in `State`.
#[derive(Clone, Default)]
pub struct View {
    /// Which of the three VPN pages is open.
    pub page: u8,
    pub by_hand: bool,
    pub scroll: f32,
    pub copied: Option<usize>,
    pub hover: Option<Target>,
    pub focus: Option<Target>,
}

#[derive(Default)]
pub struct Frame {
    pub hits: Vec<Hit>,
    /// How far the list of values can scroll.
    pub overflow: f32,
}

const HEAD: Style = style(Font::Display, 54.0, 54.0, -0.05);
const LEAD: Style = style(Font::Text, 19.0, 28.0, 0.0);
const BODY: Style = style(Font::Text, 16.0, 23.0, 0.0);
const STRONG: Style = style(Font::Display, 16.0, 23.0, -0.005);
const LABEL: Style = style(Font::Text, 15.0, 20.0, 0.0);

const BUTTON: f32 = 52.0;

struct Words {
    head: String,
    lead: String,
    waiting: Option<String>,
}

fn words(state: &State, view: &View) -> Words {
    let name = &state.device;
    let say = |head: &str, lead: String, waiting: Option<&str>| Words {
        head: head.into(),
        lead,
        waiting: waiting.map(Into::into),
    };
    match state.step {
        Step::Code => say(
            "Connect an iPhone",
            "In Sidewake, choose Add iPhone and copy the code. This window takes it from there.".into(),
            None,
        ),
        Step::Cable => match &state.cable {
            Cable::NoAppleDevices => say(
                "Windows needs one app",
                "Apple Devices lets this computer talk to an iPhone. It is free in the Microsoft Store.".into(),
                Some("Goes on by itself when it is installed"),
            ),
            Cable::NoPhone => say(
                &format!("Plug in {name}"),
                "Use a cable that also carries data, and unlock the phone.".into(),
                Some("Looking for the phone"),
            ),
            Cable::SeveralPhones => say(
                "One phone at a time",
                format!("Unplug the others and leave only {name} connected."),
                Some("Waiting"),
            ),
            Cable::Locked => say(
                &format!("Unlock {name}"),
                "Enter the passcode and keep the screen on.".into(),
                Some("Waiting for the phone"),
            ),
            Cable::NotTrusted => say(
                "Tap Trust",
                format!("{name} asks whether to trust this computer. Tap Trust, then enter the passcode."),
                Some("Waiting for your answer on the phone"),
            ),
            Cable::TooOld(version) => say(
                "This needs iOS 17",
                format!("{name} has iOS {version}. Update it in Settings, General, Software Update, then plug it in again."),
                None,
            ),
            Cable::Pairing => say(
                "Pairing",
                "Keep the phone unlocked and connected.".into(),
                Some("This takes a few seconds"),
            ),
            Cable::Sending => say(
                "Paired",
                "The cable is not needed again after this.".into(),
                Some(&format!("Sending the pairing to {}", state.host)),
            ),
        },
        Step::Network if !state.network.vpn => say(
            "Same Wi\u{2011}Fi",
            format!("Connect {name} to the Wi\u{2011}Fi the server uses, unlock it and unplug the cable. No VPN is needed."),
            Some(&format!("Looking for {name} on the network")),
        ),
        Step::Network => match view.page {
            0 => say(
                "Get AmneziaWG",
                format!("This free VPN app connects {name} to your server, at home and away."),
                None,
            ),
            1 if view.by_hand => say(
                "Type the tunnel",
                "In AmneziaWG choose Create from scratch. Click a line here to copy it.".into(),
                None,
            ),
            1 => say("Add the tunnel", String::new(), None),
            _ => say(
                "Turn it on",
                format!(
                    "Tap the switch next to {} in AmneziaWG and leave it on. Apps renew by themselves while it is connected.",
                    state.network.tunnel
                ),
                Some(&format!("Waiting for {name} to connect")),
            ),
        },
        Step::Check if state.problem.is_some() => say(
            "Not connected yet",
            format!("Unlock {name}, leave it on Wi\u{2011}Fi and try again."),
            None,
        ),
        Step::Check => say(
            "Almost there",
            format!("The server is connecting to {name}. Keep the phone unlocked."),
            Some("This can take a minute"),
        ),
        Step::Ready => say(
            &format!("{name} is connected"),
            if state.account_ready {
                "Unplug the cable. Apps now install and renew without it.".into()
            } else {
                "Unplug the cable. Sign in with an Apple account in the browser, then choose the first app.".into()
            },
            None,
        ),
    }
}

pub fn draw(p: &Painter, area: Rect, state: &State, view: &View, pulse: f32) -> Frame {
    let mut frame = Frame::default();
    let bottom = area.y + area.h;
    let text = words(state, view);

    if state.step == Step::Code {
        mark(p, area.x - 9.0, area.y - 8.0, 48.0, MINT);
    } else {
        steps(p, area, state);
    }

    let listing = state.step == Step::Network && state.network.vpn && view.page < 2;
    let mut y = area.y + if listing { 52.0 } else { area.h * 0.2 };
    y += p.text(&text.head, &HEAD, CLOUD, area.x - 2.0, y, area.w) + 16.0;
    if !text.lead.is_empty() {
        y += p.text(&text.lead, &LEAD, CLOUD, area.x, y, area.w.min(520.0)) + 24.0;
    } else {
        y += 6.0;
    }

    let buttons = bottom - BUTTON;
    if listing {
        if view.page == 1 && view.by_hand {
            settings(
                p,
                Rect::new(area.x, y, area.w, buttons - 20.0 - y),
                state,
                view,
                &mut frame,
            );
        } else {
            scan(p, area, y, buttons - 24.0, state, view);
        }
    }
    if let Some(problem) = &state.problem {
        y += p.text(problem, &LEAD, AMBER, area.x, y, area.w.min(520.0)) + 20.0;
    }
    if let Some(waiting) = &text.waiting {
        p.dot(
            area.x + 6.0,
            y + 14.0,
            6.0,
            Color {
                a: 1.0 - 0.65 * pulse,
                ..MINT
            },
        );
        y += p.text(
            waiting,
            &STRONG,
            CLOUD,
            area.x + 24.0,
            y + 2.5,
            area.w - 24.0,
        ) + 12.0;
    }
    if state.offline && state.step != Step::Code {
        let note = format!("{} does not answer. Trying again.", state.host);
        p.text(&note, &BODY, AMBER, area.x, y, area.w);
    }

    let mut x = area.x;
    let mut put = |target, label: &str, main| {
        x += button(p, &mut frame, x, buttons, target, label, main, view) + 12.0;
    };
    match state.step {
        Step::Code => put(Target::Paste, "Paste the code", true),
        Step::Cable => match state.cable {
            Cable::NoAppleDevices => put(Target::Store, "Open Microsoft Store", true),
            _ if state.problem.is_some() => put(Target::Retry, "Try again", true),
            _ => {}
        },
        Step::Network if state.network.vpn => match view.page {
            0 => put(Target::Next, "It is installed", true),
            1 => {
                put(Target::Next, "I saved it", true);
                if view.by_hand {
                    put(Target::Scan, "Scan instead", false);
                } else {
                    put(Target::ByHand, "Type it instead", false);
                }
                put(Target::SaveFile, "Save as file", false);
                put(Target::Back, "Back", false);
            }
            _ => put(Target::Back, "Back", false),
        },
        Step::Network => {}
        Step::Check if state.problem.is_some() => {
            put(Target::Retry, "Try again", true);
            if state.network.vpn {
                put(Target::Back, "Show the VPN steps", false);
            }
        }
        Step::Check => {}
        Step::Ready => {
            put(Target::Browser, "Continue in the browser", true);
            put(Target::StartOver, "Connect another", false);
        }
    }
    frame
}

fn steps(p: &Painter, area: Rect, state: &State) {
    let mut x = area.x;
    for (step, label) in [
        (Step::Cable, "Cable"),
        (Step::Network, "Network"),
        (Step::Check, "Connection"),
    ] {
        let done = state.step > step;
        let now = state.step == step;
        let (width, _) = p.measure(label, &LABEL, 400.0);
        let color = if done { MINT } else { CLOUD };
        let alpha = if done || now { 1.0 } else { 0.7 };
        let mut at = x;
        if done {
            check(p, x + 7.0, area.y + 10.0, 1.0, MINT);
            at += 21.0;
        } else {
            p.dot(
                x + 5.0,
                area.y + 10.0,
                if now { 5.0 } else { 3.0 },
                Color { a: alpha, ..color },
            );
            at += 18.0;
        }
        p.text(
            label,
            &LABEL,
            Color { a: alpha, ..color },
            at,
            area.y,
            400.0,
        );
        x = at + width + 28.0;
    }
}

/// A QR code with numbered steps beside it.
fn scan(p: &Painter, area: Rect, y: f32, bottom: f32, state: &State, view: &View) {
    let side = (bottom - y).min(area.w * 0.46).min(264.0);
    let card = Rect::new(area.x, y, side, side);
    p.fill(card, 22.0, CLOUD);
    let rows: Vec<Vec<bool>> = if view.page == 0 {
        APP_STORE
            .iter()
            .map(|row| row.bytes().map(|b| b == b'1').collect())
            .collect()
    } else {
        state.network.qr.clone()
    };
    let count = rows.len().max(1) as f32;
    let inner = card.grow(-side * 0.065);
    let unit = inner.w / count;
    for (index, row) in rows.iter().enumerate() {
        let mut start = 0;
        while start < row.len() {
            if !row[start] {
                start += 1;
                continue;
            }
            let end = (start..row.len()).find(|&i| !row[i]).unwrap_or(row.len());
            // Runs overlap by a hair so that no light line shows between modules.
            p.fill(
                Rect::new(
                    inner.x + start as f32 * unit,
                    inner.y + index as f32 * unit,
                    (end - start) as f32 * unit + 0.2,
                    unit + 0.2,
                ),
                0.0,
                INK,
            );
            start = end;
        }
    }
    let name = &state.device;
    let tunnel = &state.network.tunnel;
    let list = if view.page == 0 {
        vec![
            format!("Open the Camera on {name}"),
            "Point it at this code and open the App Store".into(),
            "Tap Get and wait until it is installed".into(),
        ]
    } else {
        vec![
            "Open AmneziaWG and tap the plus".into(),
            "Tap Create from QR code and scan this one".into(),
            format!("Name it {tunnel} and tap Save"),
            "Tap Allow and enter the passcode of the phone".into(),
        ]
    };
    let x = card.x + side + 32.0;
    let width = area.x + area.w - x;
    let mut top = y + 2.0;
    for (index, line) in list.iter().enumerate() {
        p.text(&format!("{}", index + 1), &STRONG, MINT, x, top, 20.0);
        top += p.text(line, &BODY, CLOUD, x + 26.0, top, width - 26.0) + 14.0;
    }
}

fn settings(p: &Painter, area: Rect, state: &State, view: &View, frame: &mut Frame) {
    p.fill(area, 18.0, rgb(0x0A1318, 0.6));
    let inner = area.grow(-8.0);
    let list = &state.network.settings;
    let row = 34.0;
    let groups = list
        .windows(2)
        .filter(|pair| pair[0].group != pair[1].group)
        .count()
        + 1;
    let total = list.len() as f32 * row + groups as f32 * 40.0;
    frame.overflow = (total - inner.h).max(0.0);
    let scroll = view.scroll.clamp(0.0, frame.overflow);
    p.clipped(inner, || {
        let mut y = inner.y - scroll;
        let mut group = "";
        for (index, item) in list.iter().enumerate() {
            if item.group != group {
                group = &item.group;
                p.text(group, &STRONG, MINT, inner.x + 10.0, y + 12.0, 200.0);
                y += 40.0;
            }
            let line = Rect::new(inner.x, y, inner.w, row);
            if view.hover == Some(Target::Copy(index)) {
                p.fill(line, 10.0, rgb(0xF7F9F5, 0.1));
            }
            if view.focus == Some(Target::Copy(index)) {
                p.outline(line, 10.0, 2.0, MINT);
            }
            p.text(&item.name, &LABEL, QUIET, line.x + 10.0, y + 7.0, 150.0);
            let copied = view.copied == Some(index);
            p.text(
                if copied { "Copied" } else { &item.value },
                &LABEL.single(),
                if copied { MINT } else { CLOUD },
                line.x + 164.0,
                y + 7.0,
                line.w - 174.0,
            );
            let visible = Rect::new(
                line.x,
                y.max(inner.y),
                line.w,
                (y + row).min(inner.y + inner.h) - y.max(inner.y),
            );
            if visible.h > 8.0 {
                frame.hits.push(Hit {
                    target: Target::Copy(index),
                    area: visible,
                });
            }
            y += row;
        }
    });
    if frame.overflow > 0.0 {
        let track = inner.h - 8.0;
        let size = (inner.h / total * track).max(28.0);
        p.fill(
            Rect::new(
                area.x + area.w - 7.0,
                inner.y + 4.0 + scroll / frame.overflow * (track - size),
                3.0,
                size,
            ),
            1.5,
            rgb(0xF7F9F5, 0.5),
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn button(
    p: &Painter,
    frame: &mut Frame,
    x: f32,
    y: f32,
    target: Target,
    label: &str,
    main: bool,
    view: &View,
) -> f32 {
    let (width, _) = p.measure(label, &STRONG, 600.0);
    let pad = if main { 26.0 } else { 18.0 };
    let hover = view.hover == Some(target);
    let lift = if hover && main { 1.5 } else { 0.0 };
    let area = Rect::new(x, y, width + pad * 2.0, BUTTON);
    let shape = Rect {
        y: y - lift,
        ..area
    };
    let color = match (main, hover) {
        (true, _) => CLOUD,
        (false, false) => rgb(0xF7F9F5, 0.13),
        (false, true) => rgb(0xF7F9F5, 0.24),
    };
    p.fill(shape, 12.0, color);
    if view.focus == Some(target) {
        p.outline(shape.grow(5.0), 17.0, 2.5, MINT);
    }
    p.text(
        label,
        &STRONG.center(),
        if main { INK } else { CLOUD },
        shape.x,
        shape.y + (BUTTON - 23.0) / 2.0,
        shape.w,
    );
    frame.hits.push(Hit { target, area });
    area.w
}
