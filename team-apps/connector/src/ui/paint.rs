//! Drawing on Direct2D: shapes, text and the blur everything arrives through.

use windows::core::{w, Interface, Result, PCWSTR};
use windows::Win32::Foundation::{HMODULE, HWND};
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows_numerics::{Matrix3x2, Vector2};

static TEXT_FONT: &[u8] = include_bytes!("../../assets/Text.ttf");
static DISPLAY_FONT: &[u8] = include_bytes!("../../assets/Display.ttf");

pub type Color = D2D1_COLOR_F;

pub const fn rgb(hex: u32, alpha: f32) -> Color {
    Color {
        r: ((hex >> 16) & 255) as f32 / 255.0,
        g: ((hex >> 8) & 255) as f32 / 255.0,
        b: (hex & 255) as f32 / 255.0,
        a: alpha,
    }
}

pub const INK: Color = rgb(0x101D24, 1.0);
pub const DEEP: Color = rgb(0x0A1318, 1.0);
pub const CLOUD: Color = rgb(0xF7F9F5, 1.0);
pub const QUIET: Color = rgb(0xF7F9F5, 0.84);
pub const MINT: Color = rgb(0x82F5BF, 1.0);
pub const AMBER: Color = rgb(0xFFD18A, 1.0);
pub const PINE: u32 = 0x087354;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub const fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        Self { x, y, w, h }
    }
    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
    pub fn grow(&self, by: f32) -> Self {
        Self::new(
            self.x - by,
            self.y - by,
            self.w + 2.0 * by,
            self.h + 2.0 * by,
        )
    }
    fn d2d(&self) -> D2D_RECT_F {
        D2D_RECT_F {
            left: self.x,
            top: self.y,
            right: self.x + self.w,
            bottom: self.y + self.h,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Font {
    Text,
    Display,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Align {
    Start,
    Center,
}

pub struct Painter {
    pub dc: ID2D1DeviceContext,
    factory: ID2D1Factory1,
    write: IDWriteFactory5,
    fonts: IDWriteFontCollection1,
    swap: IDXGISwapChain1,
    brush: ID2D1SolidColorBrush,
    round: ID2D1StrokeStyle1,
    blur: ID2D1Effect,
    target: Option<ID2D1Bitmap1>,
    scale: f32,
}

impl Painter {
    pub fn new(window: HWND, width: u32, height: u32, scale: f32) -> Result<Self> {
        unsafe {
            let mut device = None;
            let open = |kind, device: &mut Option<ID3D11Device>| {
                D3D11CreateDevice(
                    None,
                    kind,
                    HMODULE::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    None,
                    D3D11_SDK_VERSION,
                    Some(device),
                    None,
                    None,
                )
            };
            // Without a usable graphics card Windows draws in software.
            open(D3D_DRIVER_TYPE_HARDWARE, &mut device)
                .or_else(|_| open(D3D_DRIVER_TYPE_WARP, &mut device))?;
            let dxgi: IDXGIDevice = device.unwrap().cast()?;
            let factory: ID2D1Factory1 =
                D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let dc = factory
                .CreateDevice(&dxgi)?
                .CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE)?;
            dc.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            let swap = dxgi
                .GetAdapter()?
                .GetParent::<IDXGIFactory2>()?
                .CreateSwapChainForHwnd(
                    &dxgi,
                    window,
                    &DXGI_SWAP_CHAIN_DESC1 {
                        Width: width.max(1),
                        Height: height.max(1),
                        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        SampleDesc: DXGI_SAMPLE_DESC {
                            Count: 1,
                            Quality: 0,
                        },
                        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                        BufferCount: 2,
                        SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                        AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                        ..Default::default()
                    },
                    None,
                    None,
                )?;
            let write: IDWriteFactory5 = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
            let fonts = load_fonts(&write)?;
            let round = factory.CreateStrokeStyle(
                &D2D1_STROKE_STYLE_PROPERTIES1 {
                    startCap: D2D1_CAP_STYLE_ROUND,
                    endCap: D2D1_CAP_STYLE_ROUND,
                    lineJoin: D2D1_LINE_JOIN_ROUND,
                    ..Default::default()
                },
                None,
            )?;
            let brush = dc.CreateSolidColorBrush(&CLOUD, None)?;
            let blur = dc.CreateEffect(&CLSID_D2D1GaussianBlur)?;
            let mut painter = Self {
                dc,
                factory,
                write,
                fonts,
                swap,
                brush,
                round,
                blur,
                target: None,
                scale,
            };
            painter.attach()?;
            Ok(painter)
        }
    }

    fn attach(&mut self) -> Result<()> {
        unsafe {
            let surface: IDXGISurface = self.swap.GetBuffer(0)?;
            let target = self.dc.CreateBitmapFromDxgiSurface(
                &surface,
                Some(&D2D1_BITMAP_PROPERTIES1 {
                    pixelFormat: D2D1_PIXEL_FORMAT {
                        format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        alphaMode: D2D1_ALPHA_MODE_IGNORE,
                    },
                    dpiX: 96.0 * self.scale,
                    dpiY: 96.0 * self.scale,
                    bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
                    ..Default::default()
                }),
            )?;
            self.dc.SetTarget(&target);
            self.dc.SetDpi(96.0 * self.scale, 96.0 * self.scale);
            self.target = Some(target);
            Ok(())
        }
    }

    pub fn resize(&mut self, width: u32, height: u32, scale: f32) -> Result<()> {
        unsafe {
            self.dc.SetTarget(None);
            self.target = None;
            self.scale = scale;
            self.swap.ResizeBuffers(
                0,
                width.max(1),
                height.max(1),
                DXGI_FORMAT_UNKNOWN,
                DXGI_SWAP_CHAIN_FLAG(0),
            )?;
        }
        self.attach()
    }

    pub fn frame(&self, draw: impl FnOnce()) -> Result<()> {
        unsafe {
            self.dc.BeginDraw();
            self.dc.Clear(Some(&INK));
            draw();
            self.dc.EndDraw(None, None)?;
            self.swap.Present(1, DXGI_PRESENT(0)).ok()
        }
    }

    /// Draws out of focus, faded and moved: how every part arrives and leaves.
    pub fn soft(&self, blur: f32, opacity: f32, move_y: f32, draw: impl FnOnce()) {
        if opacity <= 0.004 {
            return;
        }
        if blur < 0.05 && opacity > 0.996 && move_y.abs() < 0.05 {
            return draw();
        }
        let result: Result<()> = (|| unsafe {
            let list = self.dc.CreateCommandList()?;
            let before = self.dc.GetTarget()?;
            self.dc.SetTarget(&list);
            draw();
            self.dc.SetTarget(&before);
            list.Close()?;
            self.dc.PushLayer(
                &D2D1_LAYER_PARAMETERS1 {
                    contentBounds: D2D_RECT_F {
                        left: f32::MIN,
                        top: f32::MIN,
                        right: f32::MAX,
                        bottom: f32::MAX,
                    },
                    maskTransform: Matrix3x2::identity(),
                    opacity,
                    ..Default::default()
                },
                None,
            );
            let at = Vector2 { X: 0.0, Y: move_y };
            if blur < 0.05 {
                self.dc.DrawImage(
                    &list,
                    Some(&at),
                    None,
                    D2D1_INTERPOLATION_MODE_LINEAR,
                    D2D1_COMPOSITE_MODE_SOURCE_OVER,
                );
            } else {
                self.blur.SetInput(0, &list, true);
                self.blur.SetValue(
                    D2D1_GAUSSIANBLUR_PROP_STANDARD_DEVIATION.0 as u32,
                    D2D1_PROPERTY_TYPE_FLOAT,
                    &blur.to_ne_bytes(),
                )?;
                self.dc.DrawImage(
                    &self.blur.GetOutput()?,
                    Some(&at),
                    None,
                    D2D1_INTERPOLATION_MODE_LINEAR,
                    D2D1_COMPOSITE_MODE_SOURCE_OVER,
                );
                self.blur.SetInput(0, None, true);
            }
            self.dc.PopLayer();
            Ok(())
        })();
        debug_assert!(result.is_ok(), "{result:?}");
    }

    pub fn clipped(&self, area: Rect, draw: impl FnOnce()) {
        unsafe {
            self.dc
                .PushAxisAlignedClip(&area.d2d(), D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
            draw();
            self.dc.PopAxisAlignedClip();
        }
    }

    fn with(&self, color: Color) -> &ID2D1SolidColorBrush {
        unsafe { self.brush.SetColor(&color) };
        &self.brush
    }

    pub fn fill(&self, area: Rect, radius: f32, color: Color) {
        let shape = rounded(area, radius);
        unsafe { self.dc.FillRoundedRectangle(&shape, self.with(color)) }
    }

    pub fn outline(&self, area: Rect, radius: f32, width: f32, color: Color) {
        let shape = rounded(area.grow(-width / 2.0), radius - width / 2.0);
        unsafe {
            self.dc
                .DrawRoundedRectangle(&shape, self.with(color), width, None)
        }
    }

    pub fn dot(&self, x: f32, y: f32, radius: f32, color: Color) {
        self.fill(
            Rect::new(x - radius, y - radius, radius * 2.0, radius * 2.0),
            radius,
            color,
        );
    }

    /// A soft round light.
    pub fn glow(&self, x: f32, y: f32, radius_x: f32, radius_y: f32, color: Color) {
        let result: Result<()> = (|| unsafe {
            let clear = Color { a: 0.0, ..color };
            let middle = Color {
                a: color.a * 0.42,
                ..color
            };
            let stop = |position, color| D2D1_GRADIENT_STOP { position, color };
            let stops = self
                .dc
                .cast::<ID2D1RenderTarget>()?
                .CreateGradientStopCollection(
                    &[stop(0.0, color), stop(0.45, middle), stop(1.0, clear)],
                    D2D1_GAMMA_2_2,
                    D2D1_EXTEND_MODE_CLAMP,
                )?;
            let brush = self.dc.CreateRadialGradientBrush(
                &D2D1_RADIAL_GRADIENT_BRUSH_PROPERTIES {
                    center: Vector2 { X: x, Y: y },
                    gradientOriginOffset: Vector2 { X: 0.0, Y: 0.0 },
                    radiusX: radius_x,
                    radiusY: radius_y,
                },
                None,
                &stops,
            )?;
            self.dc.FillEllipse(
                &D2D1_ELLIPSE {
                    point: Vector2 { X: x, Y: y },
                    radiusX: radius_x,
                    radiusY: radius_y,
                },
                &brush,
            );
            Ok(())
        })();
        debug_assert!(result.is_ok(), "{result:?}");
    }

    /// Strokes a small path. Every number is relative to `x`, `y` and multiplied by `size`.
    pub fn path(&self, x: f32, y: f32, size: f32, width: f32, color: Color, parts: &[Part]) {
        let at = |px: f32, py: f32| Vector2 {
            X: x + px * size,
            Y: y + py * size,
        };
        let result: Result<()> = (|| unsafe {
            let geometry = self.factory.CreatePathGeometry()?;
            let sink = geometry.Open()?;
            let mut open = false;
            for part in parts {
                match *part {
                    Part::Move(px, py) => {
                        if open {
                            sink.EndFigure(D2D1_FIGURE_END_OPEN);
                        }
                        sink.BeginFigure(at(px, py), D2D1_FIGURE_BEGIN_HOLLOW);
                        open = true;
                    }
                    Part::Line(px, py) => sink.AddLine(at(px, py)),
                    Part::Curve(cx, cy, px, py) => {
                        sink.AddQuadraticBezier(&D2D1_QUADRATIC_BEZIER_SEGMENT {
                            point1: at(cx, cy),
                            point2: at(px, py),
                        })
                    }
                }
            }
            if open {
                sink.EndFigure(D2D1_FIGURE_END_OPEN);
            }
            sink.Close()?;
            self.dc
                .DrawGeometry(&geometry, self.with(color), width, &self.round);
            Ok(())
        })();
        debug_assert!(result.is_ok(), "{result:?}");
    }

    fn layout(&self, text: &str, style: &Style, width: f32) -> Result<IDWriteTextLayout> {
        let wide: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            let format = self.write.CreateTextFormat(
                family(style.font),
                &self.fonts,
                DWRITE_FONT_WEIGHT_NORMAL,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                style.size,
                w!("en-us"),
            )?;
            format.SetLineSpacing(
                DWRITE_LINE_SPACING_METHOD_UNIFORM,
                style.line,
                style.line * 0.5 + style.size * 0.355,
            )?;
            if style.align == Align::Center {
                format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
            }
            if style.single {
                format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
                let dots = self.write.CreateEllipsisTrimmingSign(&format)?;
                format.SetTrimming(
                    &DWRITE_TRIMMING {
                        granularity: DWRITE_TRIMMING_GRANULARITY_CHARACTER,
                        ..Default::default()
                    },
                    &dots,
                )?;
            }
            let layout = self.write.CreateTextLayout(&wide, &format, width, 4000.0)?;
            if style.tight != 0.0 {
                layout.cast::<IDWriteTextLayout1>()?.SetCharacterSpacing(
                    0.0,
                    style.tight * style.size,
                    0.0,
                    DWRITE_TEXT_RANGE {
                        startPosition: 0,
                        length: wide.len() as u32,
                    },
                )?;
            }
            Ok(layout)
        }
    }

    /// Width and height the text takes.
    pub fn measure(&self, text: &str, style: &Style, width: f32) -> (f32, f32) {
        let mut size = DWRITE_TEXT_METRICS::default();
        if let Ok(layout) = self.layout(text, style, width) {
            let _ = unsafe { layout.GetMetrics(&mut size) };
        }
        (size.widthIncludingTrailingWhitespace, size.height)
    }

    /// Draws text and returns its height.
    pub fn text(&self, text: &str, style: &Style, color: Color, x: f32, y: f32, width: f32) -> f32 {
        let Ok(layout) = self.layout(text, style, width) else {
            return 0.0;
        };
        let mut size = DWRITE_TEXT_METRICS::default();
        unsafe {
            let _ = layout.GetMetrics(&mut size);
            self.dc.DrawTextLayout(
                Vector2 { X: x, Y: y },
                &layout,
                self.with(color),
                D2D1_DRAW_TEXT_OPTIONS_NONE,
            );
        }
        size.height
    }
}

#[derive(Clone, Copy)]
pub enum Part {
    Move(f32, f32),
    Line(f32, f32),
    Curve(f32, f32, f32, f32),
}

#[derive(Clone, Copy)]
pub struct Style {
    pub font: Font,
    pub size: f32,
    pub line: f32,
    /// Letter spacing in em.
    pub tight: f32,
    pub align: Align,
    pub single: bool,
}

pub const fn style(font: Font, size: f32, line: f32, tight: f32) -> Style {
    Style {
        font,
        size,
        line,
        tight,
        align: Align::Start,
        single: false,
    }
}

impl Style {
    pub const fn center(self) -> Self {
        Self {
            align: Align::Center,
            ..self
        }
    }
    pub const fn single(self) -> Self {
        Self {
            single: true,
            ..self
        }
    }
}

fn rounded(area: Rect, radius: f32) -> D2D1_ROUNDED_RECT {
    D2D1_ROUNDED_RECT {
        rect: area.d2d(),
        radiusX: radius,
        radiusY: radius,
    }
}

fn family(font: Font) -> PCWSTR {
    match font {
        Font::Text => w!("Sidewake Text"),
        Font::Display => w!("Sidewake Display"),
    }
}

fn load_fonts(write: &IDWriteFactory5) -> Result<IDWriteFontCollection1> {
    unsafe {
        let loader = write.CreateInMemoryFontFileLoader()?;
        write.RegisterFontFileLoader(&loader)?;
        let set = write.CreateFontSetBuilder()?;
        for font in [TEXT_FONT, DISPLAY_FONT] {
            set.AddFontFile(&loader.CreateInMemoryFontFileReference(
                write,
                font.as_ptr().cast(),
                font.len() as u32,
                None,
            )?)?;
        }
        write.CreateFontCollectionFromFontSet(&set.CreateFontSet()?)
    }
}
