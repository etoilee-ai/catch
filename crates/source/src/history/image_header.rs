//! List-time image checks read the canvas from the header; pixels stay encoded until a detail read.

use std::io::Cursor;

use base64::Engine as _;
use image::{ImageDecoder as _, ImageError, ImageFormat, ImageReader, Limits};

use crate::raster::MAX_IMAGE_SIDE;

// The encoded content and JSON framing both travel through the source detail command.
pub(super) const MAX_IMAGE_DATA: usize = 16 * 1024 * 1024;
/// Encoded bytes decoded to read a PNG header. Ancillary chunks before IDAT (ICC profiles, text)
/// rarely exceed this; when they do the header read fails and the whole payload is decoded.
const PNG_HEADER_PREFIX: usize = 64 * 1024;

pub(super) fn validate_image(mime: &str, data: &str) -> Result<(), &'static str> {
    if data.len() > MAX_IMAGE_DATA {
        return Err("too_large");
    }
    let format = match mime {
        "image/png" => ImageFormat::Png,
        "image/jpeg" => ImageFormat::Jpeg,
        "image/webp" => ImageFormat::WebP,
        "image/gif" => ImageFormat::Gif,
        _ => return Err("unsupported_image"),
    };
    // PNG reads its chunks in order up to the first IDAT header and fails at a premature end, so a
    // canvas read from a prefix is the whole image's. Limit failures are definitive too;
    // other prefix errors can be caused by truncation and need the whole payload.
    if format == ImageFormat::Png
        && let Some(prefix) = valid_base64_prefix(data)
        && let result @ (Ok(()) | Err("too_large")) = canvas(prefix, format)
    {
        return result;
    }
    let decoded = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "malformed_image")?;
    canvas(decoded, format)
}

/// Primitive operators and indices only, since debug builds call every iterator and integer method.
/// The inner loop never exits early so that release builds vectorize it.
#[expect(clippy::manual_range_contains, reason = "`contains` is a call per byte in debug builds")]
fn standard_alphabet(bytes: &[u8]) -> bool {
    let mut valid = true;
    let mut start = 0;
    while valid && start < bytes.len() {
        let end = bytes.len().min(start + 4096);
        let mut index = start;
        while index < end {
            let byte = bytes[index];
            valid &= (byte >= b'A') & (byte <= b'Z')
                | (byte >= b'a') & (byte <= b'z')
                | (byte >= b'0') & (byte <= b'9')
                | (byte == b'+')
                | (byte == b'/');
            index += 1;
        }
        start = end;
    }
    valid
}

/// The decoded header prefix when the whole payload decodes as standard base64, without decoding
/// the rest. Full four-character groups of alphabet bytes always decode, so only the final group
/// (padding, trailing bits, length) needs the engine.
fn valid_base64_prefix(data: &str) -> Option<Vec<u8>> {
    const _: () = assert!(PNG_HEADER_PREFIX.is_multiple_of(4));
    let split = data.len().saturating_sub(4) / 4 * 4;
    if split <= PNG_HEADER_PREFIX {
        return None;
    }
    let (body, tail) = data.as_bytes().split_at(split);
    let engine = base64::engine::general_purpose::STANDARD;
    (standard_alphabet(body) && engine.decode(tail).is_ok())
        .then(|| engine.decode(&body[..PNG_HEADER_PREFIX]).ok())
        .flatten()
}

fn canvas(bytes: Vec<u8>, format: ImageFormat) -> Result<(), &'static str> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_IMAGE_SIDE);
    limits.max_alloc = Some(MAX_IMAGE_DATA as u64);
    reader.limits(limits);
    // Read image metadata without decompressing pixels. Bound the canvas even when a very
    // short compressed file claims a large decoded image.
    let decoder = reader.into_decoder().map_err(|err| match err {
        ImageError::Limits(_) => "too_large",
        ImageError::Unsupported(_) => "unsupported_image",
        _ => "malformed_image",
    })?;
    let (width, height) = decoder.dimensions();
    crate::raster::dimensions(width, height).map_err(|issue| match issue {
        crate::raster::RasterIssue::TooLarge => "too_large",
        _ => "malformed_image",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        // Noise keeps the encoded image far larger than the header prefix.
        let mut seed = 0x2545_f491_u32;
        let pixels = image::RgbImage::from_fn(width, height, |_, _| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let [r, g, b, _] = seed.to_le_bytes();
            image::Rgb([r, g, b])
        });
        let mut output = Cursor::new(Vec::new());
        pixels.write_to(&mut output, ImageFormat::Png).unwrap();
        output.into_inner()
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = !0u32;
        for byte in bytes {
            crc ^= u32::from(*byte);
            for _ in 0..8 {
                crc = (crc >> 1) ^ (0xedb8_8320 & (crc & 1).wrapping_neg());
            }
        }
        !crc
    }

    /// Insert an ancillary text chunk right after IHDR, before any pixel data.
    fn with_text(png: &[u8], len: usize) -> Vec<u8> {
        let mut chunk = b"tEXt".to_vec();
        chunk.extend(b"Comment\0");
        chunk.resize(4 + len, b'x');
        // The 8-byte signature and the 25-byte IHDR chunk come first.
        let after_ihdr = 8 + 25;
        let mut output = png[..after_ihdr].to_vec();
        output.extend(u32::try_from(len).unwrap().to_be_bytes());
        output.extend(&chunk);
        output.extend(crc32(&chunk).to_be_bytes());
        output.extend(&png[after_ihdr..]);
        output
    }

    fn encode(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn large_png_headers_are_read_from_a_prefix_with_the_whole_payload_checked() {
        let png = png(400, 300);
        let data = encode(&png);
        assert!(data.len() > 4 * PNG_HEADER_PREFIX);
        assert!(canvas(valid_base64_prefix(&data).unwrap(), ImageFormat::Png).is_ok());
        assert_eq!(validate_image("image/png", &data), Ok(()));
        // Pixel data is never decoded here, as before: a truncated stream keeps a valid header.
        assert_eq!(validate_image("image/png", &encode(&png[..png.len() / 2])), Ok(()));
        let last = data.len() - 3;
        for broken in [
            format!("{}*{}", &data[..last - 1], &data[last..]),
            format!("{}=={}", &data[..data.len() / 2], &data[data.len() / 2 + 2..]),
            format!("{data}A"),
            data.trim_end_matches('=').to_owned() + "===",
        ] {
            assert!(valid_base64_prefix(&broken).is_none());
            assert_eq!(validate_image("image/png", &broken), Err("malformed_image"));
        }
    }

    #[test]
    fn a_png_header_beyond_the_prefix_falls_back_to_the_whole_payload() {
        let late = with_text(&png(400, 300), 2 * PNG_HEADER_PREFIX);
        let prefix = valid_base64_prefix(&encode(&late)).unwrap();
        assert_eq!(canvas(prefix, ImageFormat::Png), Err("malformed_image"));
        assert_eq!(validate_image("image/png", &encode(&late)), Ok(()));
        let oversized = with_text(&png(9000, 1), 2 * PNG_HEADER_PREFIX);
        assert_eq!(validate_image("image/png", &encode(&oversized)), Err("too_large"));
    }
}
