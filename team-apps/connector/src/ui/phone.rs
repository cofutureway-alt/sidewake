//! The phone in the window. Its screen shows what the person sees on the real one,
//! with a ring around the thing to tap.

use super::paint::*;
use crate::state::{Cable, State, Step};

const SCREEN: Color = rgb(0x182A33, 1.0);
const CARD: Color = rgb(0x2A3D47, 1.0);
const LINE: Color = rgb(0xF7F9F5, 0.14);

const BODY: Style = style(Font::Text, 14.0, 19.0, 0.0);
const BOLD: Style = style(Font::Display, 14.5, 19.0, -0.01);
const TITLE: Style = style(Font::Display, 24.0, 28.0, -0.035);

/// How far out of focus the phone is. It gets sharp once the cable finds it.
pub fn blur(state: &State) -> f32 {
    match (state.step, &state.cable) {
        (Step::Code, _) => 26.0,
        (Step::Cable, Cable::NoAppleDevices) => 20.0,
        (Step::Cable, Cable::NoPhone) => 13.0,
        _ => 0.0,
    }
}

pub fn draw(p: &Painter, area: Rect, state: &State, page: u8, manual: bool, pulse: f32) {
    let radius = area.w * 0.165;
    p.fill(area, radius, DEEP);
    p.outline(area, radius, 2.0, rgb(0xF7F9F5, 0.42));
    let screen = area.grow(-10.0);
    p.fill(screen, radius - 10.0, SCREEN);
    p.fill(
        Rect::new(area.x + area.w / 2.0 - 38.0, area.y + 20.0, 76.0, 21.0),
        10.5,
        rgb(0, 1.0),
    );
    p.fill(
        Rect::new(
            area.x + area.w / 2.0 - 48.0,
            area.y + area.h - 20.0,
            96.0,
            4.0,
        ),
        2.0,
        rgb(0xF7F9F5, 0.7),
    );
    let inner = Rect::new(
        screen.x + 16.0,
        screen.y + 58.0,
        screen.w - 32.0,
        screen.h - 90.0,
    );
    match (state.step, &state.cable) {
        (Step::Cable, Cable::Locked) => locked(p, inner, pulse),
        (Step::Cable, Cable::NotTrusted) => trust(p, inner, pulse),
        (Step::Network, _) if !state.network.vpn => wifi(p, inner),
        (Step::Network, _) => match (page, manual) {
            (0, _) => store(p, inner, pulse),
            (1, _) => add_tunnel(p, inner, manual, pulse),
            _ => switch_on(
                p,
                inner,
                &state.network.tunnel,
                state.network.connected,
                pulse,
            ),
        },
        _ => mark_screen(p, inner, state, pulse),
    }
}

/// The ring that says "tap here".
fn ring(p: &Painter, area: Rect, radius: f32, pulse: f32) {
    let out = 3.0 + pulse * 7.0;
    p.outline(area.grow(3.0), radius + 3.0, 2.5, MINT);
    p.outline(
        area.grow(out + 3.0),
        radius + out + 3.0,
        2.0,
        Color {
            a: 0.7 * (1.0 - pulse),
            ..MINT
        },
    );
}

pub fn mark(p: &Painter, x: f32, y: f32, size: f32, color: Color) {
    use Part::*;
    let s = size / 80.0;
    p.path(
        x,
        y,
        s,
        11.0 * s,
        color,
        &[
            Move(65.0, 15.0),
            Line(35.0, 15.0),
            Curve(16.0, 15.0, 16.0, 30.0),
            Curve(16.0, 40.0, 30.0, 40.0),
            Line(50.0, 40.0),
            Curve(64.0, 40.0, 64.0, 51.0),
            Curve(64.0, 65.0, 45.0, 65.0),
            Line(15.0, 65.0),
        ],
    );
    p.path(
        x,
        y,
        s,
        5.0 * s,
        color,
        &[
            Move(46.0, 26.0),
            Line(65.0, 26.0),
            Move(15.0, 54.0),
            Line(34.0, 54.0),
        ],
    );
}

fn mark_screen(p: &Painter, area: Rect, state: &State, pulse: f32) {
    let ready = state.step == Step::Ready;
    let size = area.w * 0.5;
    let x = area.x + (area.w - size) / 2.0;
    let y = area.y + area.h * 0.27;
    let alpha = if ready { 1.0 } else { 0.55 + 0.45 * pulse };
    mark(p, x, y, size, Color { a: alpha, ..MINT });
    let text = match (state.step, &state.cable) {
        (Step::Ready, _) => "Connected",
        (Step::Check, _) if state.problem.is_none() => "Connecting",
        (Step::Cable, Cable::Pairing | Cable::Sending) => "Pairing",
        _ => return,
    };
    p.text(
        &state.device,
        &style(Font::Display, 19.0, 24.0, -0.02).center(),
        CLOUD,
        area.x,
        y + size + 26.0,
        area.w,
    );
    p.text(
        text,
        &BODY.center(),
        if ready { MINT } else { QUIET },
        area.x,
        y + size + 52.0,
        area.w,
    );
}

fn locked(p: &Painter, area: Rect, pulse: f32) {
    let x = area.x + area.w / 2.0;
    let y = area.y + area.h * 0.24;
    p.path(
        x,
        y,
        1.0,
        3.5,
        CLOUD,
        &[
            Part::Move(-9.0, 0.0),
            Part::Line(-9.0, -8.0),
            Part::Curve(-9.0, -19.0, 0.0, -19.0),
            Part::Curve(9.0, -19.0, 9.0, -8.0),
            Part::Line(9.0, 0.0),
        ],
    );
    p.fill(Rect::new(x - 15.0, y, 30.0, 24.0), 6.0, CLOUD);
    p.text(
        "Enter Passcode",
        &style(Font::Text, 17.0, 22.0, 0.0).center(),
        CLOUD,
        area.x,
        y + 48.0,
        area.w,
    );
    for index in 0..6 {
        let at = x + (index as f32 - 2.5) * 22.0;
        p.dot(at, y + 96.0, 6.0, rgb(0xF7F9F5, 0.24));
        if pulse * 7.0 > index as f32 {
            p.dot(at, y + 96.0, 6.0, MINT);
        }
    }
}

fn trust(p: &Painter, area: Rect, pulse: f32) {
    let card = Rect::new(area.x, area.y + area.h * 0.2, area.w, 224.0);
    p.fill(card, 24.0, CARD);
    let x = card.x + 18.0;
    let w = card.w - 36.0;
    p.text(
        "Trust This Computer?",
        &style(Font::Display, 17.0, 22.0, -0.01),
        CLOUD,
        x,
        card.y + 18.0,
        w,
    );
    p.text(
        "Your settings and data will be accessible from this computer when connected.",
        &BODY,
        QUIET,
        x,
        card.y + 46.0,
        w,
    );
    let half = (w - 10.0) / 2.0;
    let y = card.y + card.h - 64.0;
    p.fill(Rect::new(x, y, half, 44.0), 22.0, rgb(0xF7F9F5, 0.14));
    p.text("Trust", &BOLD.center(), CLOUD, x, y + 12.5, half);
    let no = Rect::new(x + half + 10.0, y, half, 44.0);
    p.fill(no, 22.0, rgb(0xF7F9F5, 0.14));
    p.text(
        "Don\u{2019}t Trust",
        &BOLD.center().single(),
        QUIET,
        no.x,
        y + 12.5,
        half,
    );
    ring(p, Rect::new(x, y, half, 44.0), 22.0, pulse);
}

fn store(p: &Painter, area: Rect, pulse: f32) {
    let y = area.y + 24.0;
    p.fill(Rect::new(area.x, y, 76.0, 76.0), 17.5, CARD);
    p.path(
        area.x + 38.0,
        y + 38.0,
        1.0,
        5.0,
        CLOUD,
        &[
            Part::Move(-17.0, 17.0),
            Part::Line(0.0, -18.0),
            Part::Line(17.0, 17.0),
            Part::Move(-9.0, 5.0),
            Part::Line(9.0, 5.0),
        ],
    );
    p.text(
        "AmneziaWG",
        &style(Font::Display, 18.0, 23.0, -0.02).single(),
        CLOUD,
        area.x + 88.0,
        y + 2.0,
        area.w - 88.0,
    );
    let get = Rect::new(area.x + 88.0, y + 42.0, 68.0, 32.0);
    p.fill(get, 16.0, CLOUD);
    p.text("Get", &BOLD.center(), INK, get.x, get.y + 6.5, get.w);
    ring(p, get, 16.0, pulse);
    for (index, height) in [96.0, 12.0, 12.0].into_iter().enumerate() {
        let top = y + 108.0 + [0.0, 116.0, 138.0][index];
        let width = area.w * [1.0, 0.9, 0.6][index];
        p.fill(
            Rect::new(area.x, top, width, height),
            if index == 0 { 16.0 } else { 6.0 },
            rgb(0xF7F9F5, 0.09),
        );
    }
}

fn add_tunnel(p: &Painter, area: Rect, by_hand: bool, pulse: f32) {
    p.text("AmneziaWG", &TITLE, CLOUD, area.x, area.y + 10.0, area.w);
    let plus = area.x + area.w - 12.0;
    p.path(
        plus,
        area.y + 24.0,
        1.0,
        2.5,
        MINT,
        &[
            Part::Move(-8.0, 0.0),
            Part::Line(8.0, 0.0),
            Part::Move(0.0, -8.0),
            Part::Line(0.0, 8.0),
        ],
    );
    let rows = [
        "Create from file or archive",
        "Create from QR code",
        "Create from scratch",
    ];
    let sheet = Rect::new(
        area.x - 6.0,
        area.y + area.h - 178.0,
        area.w + 12.0,
        3.0 * 52.0,
    );
    p.fill(sheet, 20.0, CARD);
    let pick = if by_hand { 2 } else { 1 };
    for (index, row) in rows.into_iter().enumerate() {
        let y = sheet.y + index as f32 * 52.0;
        if index > 0 {
            p.fill(Rect::new(sheet.x + 14.0, y, sheet.w - 28.0, 1.0), 0.0, LINE);
        }
        p.text(
            row,
            &BODY.center().single(),
            if index == pick { CLOUD } else { QUIET },
            sheet.x,
            y + 16.5,
            sheet.w,
        );
        if index == pick {
            ring(
                p,
                Rect::new(sheet.x + 12.0, y + 8.0, sheet.w - 24.0, 36.0),
                12.0,
                pulse,
            );
        }
    }
}

fn switch_on(p: &Painter, area: Rect, tunnel: &str, connected: bool, pulse: f32) {
    p.text("AmneziaWG", &TITLE, CLOUD, area.x, area.y + 10.0, area.w);
    let row = Rect::new(area.x - 4.0, area.y + 60.0, area.w + 8.0, 62.0);
    p.fill(row, 16.0, CARD);
    p.text(
        tunnel,
        &style(Font::Text, 17.0, 22.0, 0.0).single(),
        CLOUD,
        row.x + 16.0,
        row.y + 20.0,
        row.w - 90.0,
    );
    let on = if connected {
        1.0
    } else {
        ((pulse - 0.35) * 5.0).clamp(0.0, 1.0)
    };
    let switch = Rect::new(row.x + row.w - 64.0, row.y + 16.0, 50.0, 30.0);
    p.fill(switch, 15.0, rgb(0xF7F9F5, 0.24));
    p.fill(switch, 15.0, Color { a: on, ..MINT });
    p.dot(switch.x + 15.0 + 20.0 * on, switch.y + 15.0, 12.5, CLOUD);
    if !connected {
        ring(p, switch, 15.0, pulse);
    }
}

fn wifi(p: &Painter, area: Rect) {
    p.text("Wi-Fi", &TITLE, CLOUD, area.x, area.y + 10.0, area.w);
    let row = Rect::new(area.x - 4.0, area.y + 60.0, area.w + 8.0, 62.0);
    p.fill(row, 16.0, CARD);
    check(p, row.x + 24.0, row.y + 31.0, 1.0, MINT);
    p.text(
        "Same as the server",
        &BODY.single(),
        CLOUD,
        row.x + 46.0,
        row.y + 21.5,
        row.w - 60.0,
    );
    for index in 0..3 {
        p.fill(
            Rect::new(row.x, row.y + 74.0 + index as f32 * 58.0, row.w, 50.0),
            16.0,
            rgb(0xF7F9F5, 0.06),
        );
    }
}

pub fn check(p: &Painter, x: f32, y: f32, size: f32, color: Color) {
    p.path(
        x,
        y,
        size,
        2.4 * size,
        color,
        &[
            Part::Move(-6.0, 0.5),
            Part::Line(-1.8, 4.6),
            Part::Line(6.2, -4.6),
        ],
    );
}
