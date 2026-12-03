//! One raster page and its selectable line geometry, extracted locally by PDFKit.
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageImage {
    pub data_url: String,
    pub width: f64,
    pub height: f64,
    pub lines: Vec<PageLine>,
}

#[derive(Serialize)]
pub struct PageLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(target_os = "macos")]
#[allow(deprecated, unexpected_cfgs)]
mod mac {
    use super::*;
    use anyhow::{Result, ensure};
    use cocoa::{
        base::{id, nil},
        foundation::{NSAutoreleasePool, NSRange, NSRect, NSSize},
    };
    use objc::{class, msg_send, sel, sel_impl};
    use std::ffi::CStr;

    const CROP_BOX: usize = 1;
    const MAX_RASTER_EDGE: f64 = 1600.;

    unsafe fn string(value: id) -> String {
        if value == nil {
            return String::new();
        }
        let ptr: *const std::ffi::c_char = unsafe { msg_send![value, UTF8String] };
        if ptr.is_null() {
            return String::new();
        }
        unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned()
    }

    // PDFKit coordinates start at the lower left of the unrotated crop box.
    // Convert each selection rectangle to the top-left origin of the displayed page.
    pub(super) fn screen_rect(crop: NSRect, rect: NSRect, rotation: i64) -> [f64; 4] {
        let x = (rect.origin.x - crop.origin.x) / crop.size.width;
        let y = (rect.origin.y - crop.origin.y) / crop.size.height;
        let w = rect.size.width / crop.size.width;
        let h = rect.size.height / crop.size.height;
        match rotation.rem_euclid(360) {
            90 => [y, x, h, w],
            180 => [1. - x - w, y, w, h],
            270 => [1. - y - h, 1. - x - w, h, w],
            _ => [x, 1. - y - h, w, h],
        }
    }

    unsafe fn lines(page: id, crop: NSRect, rotation: i64) -> Vec<PageLine> {
        unsafe {
            let count: usize = msg_send![page, numberOfCharacters];
            if count == 0 || count > 1_000_000 {
                return vec![];
            }
            let selection: id = msg_send![page, selectionForRange:NSRange::new(0, count as u64)];
            let lines: id = msg_send![selection, selectionsByLine];
            if lines == nil {
                return vec![];
            }
            let count: usize = msg_send![lines, count];
            let mut result = Vec::new();
            for index in 0..count.min(2_000) {
                let line: id = msg_send![lines, objectAtIndex:index];
                let text = string(msg_send![line, string]);
                if text.trim().is_empty() {
                    continue;
                }
                let rect: NSRect = msg_send![line, boundsForPage:page];
                let [x, y, w, h] = screen_rect(crop, rect, rotation);
                if ![x, y, w, h].iter().all(|v| v.is_finite()) || w <= 0. || h <= 0. {
                    continue;
                }
                let right = (x + w).clamp(0., 1.);
                let bottom = (y + h).clamp(0., 1.);
                let x = x.clamp(0., 1.);
                let y = y.clamp(0., 1.);
                if right > x && bottom > y {
                    result.push(PageLine {
                        text,
                        x,
                        y,
                        width: right - x,
                        height: bottom - y,
                    });
                }
            }
            result
        }
    }

    pub fn render(bytes: &[u8], number: u32) -> Result<(u32, PageImage)> {
        unsafe {
            let pool = NSAutoreleasePool::new(nil);
            let data: id =
                msg_send![class!(NSData), dataWithBytes:bytes.as_ptr() length:bytes.len()];
            let obj: id = msg_send![class!(PDFDocument), alloc];
            let doc: id = msg_send![obj, initWithData:data];
            let result = (|| {
                ensure!(doc != nil, "Could not read this PDF");
                let locked: bool = msg_send![doc, isLocked];
                let count: usize = msg_send![doc, pageCount];
                ensure!(
                    !locked && (1..=500).contains(&count),
                    "Choose an unlocked PDF with 1–500 pages"
                );
                ensure!(
                    (1..=count).contains(&(number as usize)),
                    "This PDF page is unavailable"
                );
                let page: id = msg_send![doc,pageAtIndex:(number as usize - 1)];
                let rect: NSRect = msg_send![page,boundsForBox:CROP_BOX];
                let rotation: i64 = msg_send![page, rotation];
                let (w, h) = if rotation.rem_euclid(180) == 90 {
                    (rect.size.height, rect.size.width)
                } else {
                    (rect.size.width, rect.size.height)
                };
                ensure!(
                    [w, h].iter().all(|v| v.is_finite() && *v > 0.),
                    "This PDF page has invalid dimensions"
                );
                let scale = MAX_RASTER_EDGE / w.max(h);
                let size = NSSize::new((w * scale).round().max(1.), (h * scale).round().max(1.));
                let thumb: id = msg_send![page, thumbnailOfSize:size forBox:CROP_BOX];
                ensure!(thumb != nil, "Could not render this PDF page");
                let tiff: id = msg_send![thumb, TIFFRepresentation];
                ensure!(tiff != nil, "Could not read the rendered page");
                let bitmap: id = msg_send![class!(NSBitmapImageRep), imageRepWithData:tiff];
                ensure!(bitmap != nil, "Could not encode the rendered page");
                let properties: id = msg_send![class!(NSDictionary), dictionary];
                let jpeg: id =
                    msg_send![bitmap,representationUsingType:3usize properties:properties];
                ensure!(jpeg != nil, "Could not encode this PDF page");
                let n: usize = msg_send![jpeg, length];
                ensure!(
                    n > 0 && n <= 8 * 1024 * 1024,
                    "Rendered PDF page exceeds the display limit"
                );
                let encoded = string(msg_send![jpeg,base64EncodedStringWithOptions:0usize]);
                Ok((
                    count as u32,
                    PageImage {
                        data_url: format!("data:image/jpeg;base64,{encoded}"),
                        width: size.width,
                        height: size.height,
                        lines: lines(page, rect, rotation),
                    },
                ))
            })();
            if doc != nil {
                let _: () = msg_send![doc, release];
            }
            pool.drain();
            result
        }
    }
}
#[cfg(target_os = "macos")]
pub use mac::render;
#[cfg(not(target_os = "macos"))]
pub fn render(_: &[u8], _: u32) -> anyhow::Result<(u32, PageImage)> {
    anyhow::bail!("PDF reading requires macOS")
}
