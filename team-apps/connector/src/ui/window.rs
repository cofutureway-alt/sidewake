//! The native window: input, the clock of every movement, and the Windows parts around it.

use super::paint::{rgb, Painter, Rect, PINE};
use super::phone;
use super::scene::{self, Frame, Target, View};
use crate::core::Core;
use crate::state::{Action, Cable, State, Step};
use std::cell::RefCell;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::time::Instant;
use windows::core::{w, Error, Result, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::{InvalidateRect, ValidateRect, HBRUSH};
use windows::Win32::System::DataExchange::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::*;
use windows::Win32::UI::Controls::Dialogs::*;
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::*;

const CHANGED: u32 = WM_APP + 1;
const WIDTH: f32 = 1020.0;
const HEIGHT: f32 = 690.0;
const MIN_WIDTH: f32 = 920.0;
const MIN_HEIGHT: f32 = 640.0;

/// Seconds a page takes to leave and to arrive.
const LEAVE: f32 = 0.2;
const ARRIVE: f32 = 0.65;

/// Microsoft Store page of Apple Devices.
const APPLE_DEVICES: PCWSTR = w!("ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K");

struct App {
    window: HWND,
    painter: Painter,
    core: Core,
    state: State,
    view: View,
    frame: Frame,
    /// The page that is leaving, and when the change began.
    before: Option<(State, View)>,
    turned: Instant,
    started: Instant,
    drawn: Instant,
    blur: f32,
    still: bool,
    active: bool,
    pressed: Option<Target>,
    tracking: bool,
    clipboard: String,
}

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
}

fn with(run: impl FnOnce(&mut App)) {
    APP.with(|app| {
        // A nested message while a dialog is open must not borrow twice.
        if let Ok(mut app) = app.try_borrow_mut() {
            if let Some(app) = app.as_mut() {
                run(app);
            }
        }
    });
}

pub fn run() -> Result<()> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let module: HINSTANCE = GetModuleHandleW(None)?.into();
        let class = w!("SidewakeConnector");
        let icon = LoadIconW(Some(module), PCWSTR(std::ptr::without_provenance(1)))
            .or_else(|_| LoadIconW(None, IDI_APPLICATION))?;
        RegisterClassExW(&WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(on_message),
            hInstance: module,
            hIcon: icon,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            hbrBackground: HBRUSH::default(),
            lpszClassName: class,
            ..Default::default()
        });
        let scale = GetDpiForSystem() as f32 / 96.0;
        let mut outer = RECT {
            right: (WIDTH * scale) as i32,
            bottom: (HEIGHT * scale) as i32,
            ..Default::default()
        };
        AdjustWindowRectExForDpi(
            &mut outer,
            WS_OVERLAPPEDWINDOW,
            false,
            WINDOW_EX_STYLE::default(),
            GetDpiForSystem(),
        )?;
        let window = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            w!("Sidewake Connector"),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            outer.right - outer.left,
            outer.bottom - outer.top,
            None,
            None,
            Some(module),
            None,
        )?;
        dress(window);

        let handle = AtomicIsize::new(window.0 as isize);
        let core = Core::start(move || {
            let window = HWND(handle.load(Ordering::Relaxed) as *mut _);
            let _ = PostMessageW(Some(window), CHANGED, WPARAM(0), LPARAM(0));
        });
        let (width, height) = client(window);
        let painter = Painter::new(window, width, height, GetDpiForWindow(window) as f32 / 96.0)?;
        let state = core.state();
        let mut moves = BOOL(1);
        let _ = SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some((&raw mut moves).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
        let view = View {
            page: preview("SIDEWAKE_PREVIEW_PAGE"),
            by_hand: preview("SIDEWAKE_PREVIEW_BY_HAND") == 1,
            ..Default::default()
        };
        let now = Instant::now();
        APP.set(Some(App {
            window,
            painter,
            core,
            blur: phone::blur(&state),
            state,
            view,
            frame: Frame::default(),
            before: None,
            turned: now,
            started: now,
            drawn: now,
            still: !moves.as_bool(),
            active: true,
            pressed: None,
            tracking: false,
            clipboard: String::new(),
        }));
        if let Some(code) = std::env::args().nth(1) {
            with(|app| app.core.send(Action::UseCode(code)));
        }
        let _ = ShowWindow(window, SW_SHOWDEFAULT);
        with(App::name_window);

        let mut message = MSG::default();
        loop {
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                if message.message == WM_QUIT {
                    return Ok(());
                }
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            let mut pause = INFINITE;
            with(|app| pause = app.tick());
            if pause > 0 {
                MsgWaitForMultipleObjects(None, false, pause, QS_ALLINPUT);
            }
        }
    }
}

const INFINITE: u32 = u32::MAX;

/// Debug builds can open on a given page, to look at it.
fn preview(name: &str) -> u8 {
    if cfg!(debug_assertions) {
        std::env::var(name)
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    } else {
        0
    }
}

/// Colours the frame of the window like its content. Older Windows versions ignore this.
unsafe fn dress(window: HWND) {
    let set = |attribute: DWMWINDOWATTRIBUTE, value: u32| {
        let _ = DwmSetWindowAttribute(window, attribute, (&raw const value).cast(), 4);
    };
    set(DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
    set(DWMWA_CAPTION_COLOR, 0x0024_1D10);
    set(DWMWA_BORDER_COLOR, 0x0024_1D10);
    set(DWMWA_TEXT_COLOR, 0x00F5_F9F7);
}

unsafe fn client(window: HWND) -> (u32, u32) {
    let mut area = RECT::default();
    let _ = GetClientRect(window, &mut area);
    (area.right as u32, area.bottom as u32)
}

impl App {
    fn scale(&self) -> f32 {
        unsafe { GetDpiForWindow(self.window) as f32 / 96.0 }
    }

    fn redraw(&self) {
        unsafe {
            let _ = InvalidateRect(Some(self.window), None, false);
        }
    }

    /// Draws when something moves. Returns how long the loop may sleep, in milliseconds.
    fn tick(&mut self) -> u32 {
        if unsafe { IsIconic(self.window).as_bool() } {
            return INFINITE;
        }
        let turning = !self.still && self.turned.elapsed().as_secs_f32() < LEAVE + ARRIVE;
        let focusing = (self.blur - phone::blur(&self.state)).abs() > 0.05;
        if turning || focusing {
            self.draw();
            0
        } else if self.active && !self.still {
            // Only the slow light and the pulse are left: 30 pictures a second are enough.
            let since = self.drawn.elapsed().as_millis() as u32;
            if since >= 32 {
                self.draw();
                32
            } else {
                32 - since
            }
        } else {
            INFINITE
        }
    }

    fn draw(&mut self) {
        let now = Instant::now();
        let step = (now - self.drawn).as_secs_f32().min(0.05);
        self.drawn = now;
        let want = phone::blur(&self.state);
        self.blur = if self.still {
            want
        } else {
            want + (self.blur - want) * (-step * 4.5).exp()
        };
        let time = if self.still {
            0.0
        } else {
            (now - self.started).as_secs_f32()
        };
        let pulse = if self.still {
            0.0
        } else {
            (time / 1.7).fract()
        };
        let soft_pulse = 0.5 - 0.5 * (pulse * std::f32::consts::TAU).cos();

        let (width, height) = unsafe { client(self.window) };
        let scale = self.scale();
        let (w, h) = (width as f32 / scale, height as f32 / scale);
        let phone_height = (h - 76.0).min(660.0);
        let phone_area = Rect::new(
            64.0,
            (h - phone_height) / 2.0,
            phone_height * 0.486,
            phone_height,
        );
        let left = phone_area.x + phone_area.w + 72.0;
        let side = Rect::new(left, 52.0, w - left - 48.0, h - 104.0);

        let turned = if self.still {
            9.0
        } else {
            (now - self.turned).as_secs_f32()
        };
        let leaving = self.before.is_some() && turned < LEAVE;
        let arrive = ease(
            ((turned - if self.before.is_some() { LEAVE } else { 0.0 }) / ARRIVE).clamp(0.0, 1.0),
        );
        if !leaving && arrive >= 1.0 {
            self.before = None;
        }

        let p = &self.painter;
        let (state, view, blur) = (&self.state, &self.view, self.blur);
        let before = &self.before;
        let mut frame = Frame::default();
        let result = p.frame(|| {
            light(p, w, h, time, state);
            p.soft(blur, 1.0, 0.0, || {
                let shown = if leaving {
                    before.as_ref().unwrap()
                } else {
                    &(state.clone(), view.clone())
                };
                phone::draw(
                    p,
                    phone_area,
                    &shown.0,
                    shown.1.page,
                    shown.1.by_hand,
                    pulse,
                );
            });
            if leaving {
                let (state, view) = before.as_ref().unwrap();
                let gone = turned / LEAVE;
                p.soft(gone * 16.0, 1.0 - gone, 0.0, || {
                    scene::draw(p, side, state, view, soft_pulse);
                });
            } else {
                p.soft((1.0 - arrive) * 22.0, arrive, (1.0 - arrive) * 18.0, || {
                    frame = scene::draw(p, side, state, view, soft_pulse);
                });
            }
        });
        self.frame = frame;
        if result.is_err() {
            // The graphics driver was reset or replaced: start over with a new device.
            if let Ok(painter) = Painter::new(self.window, width, height, scale) {
                self.painter = painter;
            }
        }
    }

    /// Goes to another page through the blur.
    fn turn(&mut self, change: impl FnOnce(&mut Self)) {
        let before = (self.state.clone(), self.view.clone());
        change(self);
        self.before = Some(before);
        self.turned = Instant::now();
        self.view.focus = None;
        self.view.hover = None;
        self.view.scroll = 0.0;
        self.view.copied = None;
        self.redraw();
    }

    fn changed(&mut self) {
        let next = self.core.state();
        let page = |state: &State| {
            (
                state.step,
                std::mem::discriminant(&state.cable),
                state.problem.is_some(),
            )
        };
        if page(&next) != page(&self.state) {
            let ready = next.step == Step::Ready && self.state.step != Step::Ready;
            self.turn(|app| {
                if next.step != app.state.step {
                    app.view.page = 0;
                    app.view.by_hand = false;
                }
                app.state = next;
            });
            self.name_window();
            if ready {
                self.call_back();
            }
        } else {
            self.state = next;
            self.redraw();
        }
    }

    /// The title follows the step, so that the taskbar and screen readers tell it too.
    fn name_window(&mut self) {
        let device = &self.state.device;
        let text = match (self.state.step, &self.state.cable) {
            (Step::Code, _) => "Sidewake Connector".to_string(),
            (Step::Cable, Cable::NotTrusted) => format!("Tap Trust on {device}"),
            (Step::Cable, Cable::Locked) => format!("Unlock {device}"),
            (Step::Cable, _) => format!("Pair {device}"),
            (Step::Network, _) => format!("Connect {device} to the network"),
            (Step::Check, _) => format!("Check {device}"),
            (Step::Ready, _) => format!("{device} is connected"),
        };
        let _ = unsafe { SetWindowTextW(self.window, &HSTRING::from(text)) };
    }

    /// Blinks in the taskbar when the phone got connected while another window is in front.
    fn call_back(&self) {
        if !self.active {
            let _ = unsafe {
                FlashWindowEx(&FLASHWINFO {
                    cbSize: size_of::<FLASHWINFO>() as u32,
                    hwnd: self.window,
                    dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
                    uCount: 3,
                    dwTimeout: 0,
                })
            };
        }
    }

    fn target_at(&self, x: f32, y: f32) -> Option<Target> {
        self.frame
            .hits
            .iter()
            .find(|hit| hit.area.contains(x, y))
            .map(|hit| hit.target)
    }

    fn press(&mut self, target: Target) {
        match target {
            Target::Paste => match read_clipboard(self.window) {
                Some(text) => {
                    self.clipboard = text.clone();
                    self.core.send(Action::UseCode(text));
                }
                None => self.core.send(Action::UseCode(String::new())),
            },
            Target::Store => open(APPLE_DEVICES),
            Target::Browser => {
                let url = self.state.setup_url.clone();
                if url.starts_with("https://") || url.starts_with("http://") {
                    open(PCWSTR(HSTRING::from(url).as_ptr()));
                }
            }
            Target::Next => self.turn(|app| {
                app.view.page += 1;
                app.view.by_hand = false;
            }),
            Target::Back if self.state.step == Step::Check => self.turn(|app| {
                app.state.step = Step::Network;
                app.view.page = 2;
            }),
            Target::Back => self.turn(|app| {
                app.view.page = app.view.page.saturating_sub(1);
                app.view.by_hand = false;
            }),
            Target::ByHand => self.turn(|app| app.view.by_hand = true),
            Target::Scan => self.turn(|app| app.view.by_hand = false),
            Target::Copy(index) => {
                if let Some(item) = self.state.network.settings.get(index) {
                    if write_clipboard(self.window, &item.value) {
                        self.view.copied = Some(index);
                    }
                }
            }
            Target::Retry => self.core.send(Action::Retry),
            Target::StartOver => self.core.send(Action::StartOver),
            Target::SaveFile => {} // handled outside the borrow, see `activate`
        }
        self.redraw();
    }

    fn move_focus(&mut self, back: bool) {
        let list: Vec<Target> = self.frame.hits.iter().map(|hit| hit.target).collect();
        if list.is_empty() {
            return;
        }
        // The first button stands last in the list when values stand above it.
        let first = list
            .iter()
            .position(|target| !matches!(target, Target::Copy(_)))
            .unwrap_or(0);
        let next = match self
            .view
            .focus
            .and_then(|now| list.iter().position(|item| *item == now))
        {
            None => first,
            Some(at) if back => (at + list.len() - 1) % list.len(),
            Some(at) => (at + 1) % list.len(),
        };
        self.view.focus = Some(list[next]);
        self.redraw();
    }

    fn scroll(&mut self, by: f32) {
        self.view.scroll = (self.view.scroll + by).clamp(0.0, self.frame.overflow);
        self.redraw();
    }

    /// A code that was copied while the window waited is used without another click.
    fn look_at_clipboard(&mut self) {
        if self.state.step != Step::Code {
            return;
        }
        let Some(text) = read_clipboard(self.window) else {
            return;
        };
        if text != self.clipboard && text.contains("\"token\"") && text.contains("\"url\"") {
            self.clipboard = text.clone();
            self.core.send(Action::UseCode(text));
        }
    }
}

fn ease(t: f32) -> f32 {
    1.0 - (1.0 - t).powi(4)
}

/// The room. It gets brighter with every step, and warm when something needs attention.
fn light(p: &Painter, w: f32, h: f32, time: f32, state: &State) {
    let far = match state.step {
        Step::Code => 0.5,
        Step::Cable => 0.62,
        Step::Network => 0.78,
        Step::Check => 0.88,
        Step::Ready => 1.0,
    };
    let (sway, drift) = ((time * 0.21).sin(), (time * 0.16).cos());
    p.glow(
        w * (0.24 + 0.03 * sway),
        h * (0.62 + 0.05 * drift),
        w * 0.6,
        h * 0.95,
        rgb(PINE, 0.95 * far),
    );
    p.glow(
        w * (0.13 - 0.03 * drift),
        h * (0.2 + 0.04 * sway),
        w * 0.36,
        h * 0.6,
        rgb(0x82F5BF, 0.34 * far),
    );
    let warm = state.problem.is_some();
    p.glow(
        w * (0.86 + 0.03 * drift),
        h * (1.02 - 0.04 * sway),
        w * 0.5,
        h * 0.62,
        if warm {
            rgb(0xFFD18A, 0.34)
        } else {
            rgb(PINE, 0.55 * far)
        },
    );
}

/// Runs a target. The save dialog has its own message loop, so nothing may be borrowed there.
fn activate(target: Target) {
    if target != Target::SaveFile {
        return with(|app| app.press(target));
    }
    let mut job = None;
    with(|app| {
        job = Some((
            app.window,
            app.state.network.tunnel.clone(),
            app.state.network.profile.clone(),
        ))
    });
    if let Some((window, name, profile)) = job {
        save_profile(window, &name, &profile);
    }
}

fn save_profile(window: HWND, name: &str, profile: &str) {
    let mut path = [0u16; 1024];
    let start: Vec<u16> = format!("{name}.conf").encode_utf16().collect();
    let length = start.len().min(255);
    path[..length].copy_from_slice(&start[..length]);
    let mut dialog = OPENFILENAMEW {
        lStructSize: size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: window,
        lpstrFilter: w!("AmneziaWG profile\0*.conf\0"),
        lpstrDefExt: w!("conf"),
        lpstrFile: PWSTR(path.as_mut_ptr()),
        nMaxFile: path.len() as u32,
        Flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        ..Default::default()
    };
    if unsafe { GetSaveFileNameW(&mut dialog).as_bool() } {
        let end = path
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(path.len());
        let path = String::from_utf16_lossy(&path[..end]);
        if std::fs::write(path, profile).is_err() {
            unsafe {
                MessageBoxW(
                    Some(window),
                    w!("Windows did not allow saving there. Choose another folder."),
                    w!("The profile was not saved"),
                    MB_OK,
                );
            }
        }
    }
}

fn open(address: PCWSTR) {
    unsafe {
        ShellExecuteW(None, w!("open"), address, None, None, SW_SHOWNORMAL);
    }
}

const UNICODE_TEXT: u32 = 13;

fn read_clipboard(window: HWND) -> Option<String> {
    unsafe {
        OpenClipboard(Some(window)).ok()?;
        let text = (|| {
            let memory = HGLOBAL(GetClipboardData(UNICODE_TEXT).ok()?.0);
            let start = GlobalLock(memory) as *const u16;
            if start.is_null() {
                return None;
            }
            // The size of the block bounds the text: a missing end mark must not run on.
            let units = std::slice::from_raw_parts(start, (GlobalSize(memory) / 2).min(4096));
            let end = units
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(units.len());
            let text = String::from_utf16_lossy(&units[..end]);
            let _ = GlobalUnlock(memory);
            Some(text)
        })();
        let _ = CloseClipboard();
        text
    }
}

fn write_clipboard(window: HWND, text: &str) -> bool {
    let units: Vec<u16> = text.encode_utf16().chain([0]).collect();
    unsafe {
        if OpenClipboard(Some(window)).is_err() {
            return false;
        }
        let done = (|| -> Result<()> {
            EmptyClipboard()?;
            let memory = GlobalAlloc(GMEM_MOVEABLE, units.len() * 2)?;
            let start = GlobalLock(memory) as *mut u16;
            if start.is_null() {
                return Err(Error::from_thread());
            }
            std::ptr::copy_nonoverlapping(units.as_ptr(), start, units.len());
            let _ = GlobalUnlock(memory);
            SetClipboardData(UNICODE_TEXT, Some(HANDLE(memory.0)))?;
            Ok(())
        })();
        let _ = CloseClipboard();
        done.is_ok()
    }
}

fn point(value: LPARAM, scale: f32) -> (f32, f32) {
    let x = (value.0 & 0xFFFF) as i16 as f32;
    let y = ((value.0 >> 16) & 0xFFFF) as i16 as f32;
    (x / scale, y / scale)
}

extern "system" fn on_message(window: HWND, message: u32, wide: WPARAM, long: LPARAM) -> LRESULT {
    unsafe {
        match message {
            CHANGED => with(App::changed),
            WM_PAINT => {
                let _ = ValidateRect(Some(window), None);
                with(App::draw);
            }
            WM_ERASEBKGND => return LRESULT(1),
            WM_SIZE => with(|app| {
                if wide.0 as u32 != SIZE_MINIMIZED {
                    let (width, height) = client(window);
                    let scale = app.scale();
                    let _ = app.painter.resize(width, height, scale);
                    app.draw();
                }
            }),
            WM_DPICHANGED => {
                let area = *(long.0 as *const RECT);
                let _ = SetWindowPos(
                    window,
                    None,
                    area.left,
                    area.top,
                    area.right - area.left,
                    area.bottom - area.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            WM_GETMINMAXINFO => {
                let scale = GetDpiForWindow(window).max(96) as f32 / 96.0;
                let limits = &mut *(long.0 as *mut MINMAXINFO);
                limits.ptMinTrackSize = POINT {
                    x: (MIN_WIDTH * scale) as i32,
                    y: (MIN_HEIGHT * scale) as i32,
                };
            }
            WM_ACTIVATE => with(|app| {
                app.active = wide.0 & 0xFFFF != WA_INACTIVE as usize;
                if app.active {
                    app.look_at_clipboard();
                }
            }),
            WM_MOUSEMOVE => with(|app| {
                let (x, y) = point(long, app.scale());
                let over = app.target_at(x, y);
                if !app.tracking {
                    app.tracking = TrackMouseEvent(&mut TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: window,
                        dwHoverTime: 0,
                    })
                    .is_ok();
                }
                if over != app.view.hover {
                    app.view.hover = over;
                    app.redraw();
                }
            }),
            WM_MOUSELEAVE => with(|app| {
                app.tracking = false;
                app.view.hover = None;
                app.redraw();
            }),
            WM_SETCURSOR if (long.0 & 0xFFFF) as u32 == HTCLIENT => {
                let mut hand = false;
                with(|app| hand = app.view.hover.is_some());
                if let Ok(cursor) = LoadCursorW(None, if hand { IDC_HAND } else { IDC_ARROW }) {
                    SetCursor(Some(cursor));
                }
                return LRESULT(1);
            }
            WM_LBUTTONDOWN => with(|app| {
                let (x, y) = point(long, app.scale());
                app.pressed = app.target_at(x, y);
                app.view.focus = None;
            }),
            WM_LBUTTONUP => {
                let mut chosen = None;
                with(|app| {
                    let (x, y) = point(long, app.scale());
                    let over = app.target_at(x, y);
                    chosen = app.pressed.take().filter(|pressed| Some(*pressed) == over);
                });
                if let Some(target) = chosen {
                    activate(target);
                }
            }
            WM_MOUSEWHEEL => {
                with(|app| app.scroll(-(((wide.0 >> 16) & 0xFFFF) as i16 as f32) * 0.6))
            }
            WM_KEYDOWN => {
                let key = VIRTUAL_KEY(wide.0 as u16);
                let held = |key: VIRTUAL_KEY| GetKeyState(key.0 as i32) < 0;
                match key {
                    VK_TAB => with(|app| app.move_focus(held(VK_SHIFT))),
                    VK_RETURN | VK_SPACE => {
                        let mut chosen = None;
                        with(|app| {
                            chosen = app.view.focus.or_else(|| {
                                // Return without a focus runs the main button.
                                app.frame.hits.iter().map(|hit| hit.target).find(|target| {
                                    key == VK_RETURN && !matches!(target, Target::Copy(_))
                                })
                            })
                        });
                        if let Some(target) = chosen {
                            activate(target);
                        }
                    }
                    VK_V if held(VK_CONTROL) => with(|app| {
                        if app.state.step == Step::Code {
                            app.press(Target::Paste);
                        }
                    }),
                    VK_DOWN => with(|app| app.scroll(48.0)),
                    VK_UP => with(|app| app.scroll(-48.0)),
                    VK_ESCAPE => with(|app| {
                        if app.state.step == Step::Network && app.view.page > 0 {
                            app.press(Target::Back);
                        }
                    }),
                    _ => return DefWindowProcW(window, message, wide, long),
                }
            }
            WM_DESTROY => PostQuitMessage(0),
            _ => return DefWindowProcW(window, message, wide, long),
        }
    }
    LRESULT(0)
}
