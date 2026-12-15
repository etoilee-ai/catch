//! Validation of bounded raster bytes; file authorization belongs to the caller.
use base64::Engine as _;
use image::metadata::Orientation;
use image::{ImageDecoder as _, ImageEncoder as _, ImageFormat, ImageReader, Limits};
use std::{io::Cursor, sync::Mutex};

// Full-raster conversion can briefly hold both input and RGBA buffers. Share one admission
// across thumbnails and attachment previews, without serializing ordinary history reads.
static RASTER: Mutex<()> = Mutex::new(());

pub const IMAGE_LIMIT: usize = 8 * 1024 * 1024;
// A history image's decoded bytes: its base64 in the source is bounded at 16 MiB.
const THUMBNAIL_SOURCE_LIMIT: usize = 12 * 1024 * 1024;
pub(crate) const MAX_IMAGE_SIDE: u32 = 8192;
const MAX_IMAGE_PIXELS: u64 = 16 * 1024 * 1024;
const MAX_RASTER_ALLOCATION: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RasterIssue {
    #[error("image exceeds preview limits")]
    TooLarge,
    #[error("unsupported raster image")]
    Unsupported,
    #[error("malformed raster image")]
    Malformed,
}

pub(crate) fn dimensions(width: u32, height: u32) -> Result<(), RasterIssue> {
    if width == 0 || height == 0 {
        return Err(RasterIssue::Malformed);
    }
    if width > MAX_IMAGE_SIDE
        || height > MAX_IMAGE_SIDE
        || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS
    {
        return Err(RasterIssue::TooLarge);
    }
    Ok(())
}

pub fn data_url(bytes: &[u8]) -> Result<String, RasterIssue> {
    let _admission = RASTER.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let (pixels, orientation) = decode(bytes, IMAGE_LIMIT)?;
    let mut pixels = image::DynamicImage::ImageRgba8(pixels);
    pixels.apply_orientation(orientation);
    let pixels = pixels.into_rgba8();
    let (width, height) = pixels.dimensions();
    let data = base64::engine::general_purpose::STANDARD.encode(encode_png(&pixels, width, height)?);
    Ok(format!("data:image/png;base64,{data}"))
}

/// The standard-base64 image `encoded` as a static PNG that fits `width` × `height`, also in
/// standard base64. A smaller image keeps its pixels.
pub fn thumbnail(encoded: &str, width: u32, height: u32) -> Result<String, RasterIssue> {
    let _admission = RASTER.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if encoded.len() > THUMBNAIL_SOURCE_LIMIT / 3 * 4 + 4 {
        return Err(RasterIssue::TooLarge);
    }
    let bytes =
        base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_| RasterIssue::Malformed)?;
    let (pixels, orientation) = decode(&bytes, THUMBNAIL_SOURCE_LIMIT)?;
    let (original_width, original_height) = pixels.dimensions();
    let (width, height) = match orientation {
        Orientation::Rotate90
        | Orientation::Rotate270
        | Orientation::Rotate90FlipH
        | Orientation::Rotate270FlipH => (height, width),
        _ => (width, height),
    };
    let pixels = if original_width > width || original_height > height {
        image::DynamicImage::ImageRgba8(pixels).thumbnail(width, height).into_rgba8()
    } else {
        pixels
    };
    // Rotate only the fitted pixels so quarter turns do not allocate another full raster.
    let mut pixels = image::DynamicImage::ImageRgba8(pixels);
    pixels.apply_orientation(orientation);
    let pixels = pixels.into_rgba8();
    let (width, height) = pixels.dimensions();
    Ok(base64::engine::general_purpose::STANDARD.encode(encode_png(&pixels, width, height)?))
}

fn decode(bytes: &[u8], limit: usize) -> Result<(image::RgbaImage, Orientation), RasterIssue> {
    if bytes.len() > limit {
        return Err(RasterIssue::TooLarge);
    }
    match image::guess_format(bytes) {
        Ok(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif) => {}
        _ => return Err(RasterIssue::Unsupported),
    }
    let mut reader =
        ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| RasterIssue::Malformed)?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    limits.max_alloc = Some(MAX_RASTER_ALLOCATION);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|error| image_error(&error))?;
    let (width, height) = decoder.dimensions();
    dimensions(width, height)?;
    // from_decoder allocates its pixel buffer independently of the decoder's own allocation.
    if decoder.total_bytes() > MAX_RASTER_ALLOCATION {
        return Err(RasterIssue::TooLarge);
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let pixels =
        image::DynamicImage::from_decoder(decoder).map_err(|error| image_error(&error))?.into_rgba8();
    Ok((pixels, orientation))
}

// Only decoded pixels reach the WebView: extra animation frames, metadata and polyglot tails
// cannot ask its decoder to do work that the bounded first-frame validation did not cover.
fn encode_png(pixels: &[u8], width: u32, height: u32) -> Result<Vec<u8>, RasterIssue> {
    let mut output = BoundedPng(Vec::new());
    image::codecs::png::PngEncoder::new(&mut output)
        .write_image(pixels, width, height, image::ExtendedColorType::Rgba8)
        .map_err(|error| image_error(&error))?;
    Ok(output.0)
}

struct BoundedPng(Vec<u8>);

impl std::io::Write for BoundedPng {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > IMAGE_LIMIT.saturating_sub(self.0.len()) {
            return Err(std::io::ErrorKind::FileTooLarge.into());
        }
        self.0.write_all(bytes)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn image_error(error: &image::ImageError) -> RasterIssue {
    match error {
        image::ImageError::Limits(_) => RasterIssue::TooLarge,
        image::ImageError::Unsupported(_) => RasterIssue::Unsupported,
        image::ImageError::IoError(error) if error.kind() == std::io::ErrorKind::FileTooLarge => {
            RasterIssue::TooLarge
        }
        _ => RasterIssue::Malformed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn encoded(width: u32, height: u32, format: ImageFormat) -> Vec<u8> {
        let pixels = image::DynamicImage::ImageRgb8(image::RgbImage::new(width, height));
        let mut output = Cursor::new(Vec::new());
        pixels.write_to(&mut output, format).unwrap();
        output.into_inner()
    }

    #[test]
    fn supported_rasters_return_a_static_png_of_decoded_pixels() {
        for format in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::WebP, ImageFormat::Gif] {
            let bytes = encoded(2, 1, format);
            let result = data_url(&bytes).unwrap();
            let payload = result.strip_prefix("data:image/png;base64,").unwrap();
            let png = base64::engine::general_purpose::STANDARD.decode(payload).unwrap();
            let image = image::load_from_memory(&png).unwrap();
            assert_eq!((image.width(), image.height()), (2, 1));
        }
    }

    #[test]
    fn byte_canvas_and_pixel_budgets_are_enforced_before_returning_an_image() {
        assert_eq!(data_url(&vec![0; IMAGE_LIMIT + 1]), Err(RasterIssue::TooLarge));
        assert_eq!(data_url(&encoded(8193, 1, ImageFormat::Png)), Err(RasterIssue::TooLarge));
        assert_eq!(data_url(&encoded(4097, 4097, ImageFormat::Png)), Err(RasterIssue::TooLarge));
        let mut output = BoundedPng(vec![0; IMAGE_LIMIT]);
        assert_eq!(output.write(&[1]).unwrap_err().kind(), std::io::ErrorKind::FileTooLarge);
    }

    #[test]
    fn svg_text_and_truncated_pixels_never_reach_the_webview() {
        assert_eq!(data_url(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), Err(RasterIssue::Unsupported));
        assert_eq!(data_url(b"private text"), Err(RasterIssue::Unsupported));
        let png = encoded(2, 1, ImageFormat::Png);
        assert_eq!(data_url(&png[..png.len() / 2]), Err(RasterIssue::Malformed));
    }

    #[test]
    fn thumbnails_fit_the_box_keep_small_images_and_report_bad_input() {
        let encode = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
        let size = |encoded: &str| {
            let png = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap();
            let image = image::load_from_memory_with_format(&png, ImageFormat::Png).unwrap();
            (image.width(), image.height())
        };
        let wide = thumbnail(&encode(&encoded(2000, 1000, ImageFormat::Jpeg)), 480, 288).unwrap();
        assert_eq!(size(&wide), (480, 240));
        let tall = thumbnail(&encode(&encoded(300, 900, ImageFormat::Png)), 480, 288).unwrap();
        assert_eq!(size(&tall), (96, 288));
        let small = thumbnail(&encode(&encoded(2, 1, ImageFormat::Gif)), 480, 288).unwrap();
        assert_eq!(size(&small), (2, 1));
        assert_eq!(thumbnail("not base64!", 480, 288), Err(RasterIssue::Malformed));
        assert_eq!(thumbnail(&encode(b"<svg/>"), 480, 288), Err(RasterIssue::Unsupported));
        assert_eq!(
            thumbnail(&"A".repeat(THUMBNAIL_SOURCE_LIMIT / 3 * 4 + 8), 480, 288),
            Err(RasterIssue::TooLarge)
        );
    }
}
