use base64::Engine as _;
use image::{ImageEncoder as _, ImageFormat, metadata::Orientation};

#[test]
fn thumbnails_apply_all_exif_orientations_before_fitting() {
    let pixels = image::RgbImage::from_fn(24, 12, |x, y| image::Rgb([(x * 10) as u8, (y * 20) as u8, 0]));
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95)
        .write_image(&pixels, 24, 12, image::ExtendedColorType::Rgb8)
        .unwrap();
    for value in 1..=8 {
        // Little-endian TIFF IFD containing the EXIF orientation tag.
        let mut exif = b"Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
        exif.extend_from_slice(&[value, 0, 0, 0, 0, 0, 0, 0]);
        let mut oriented = jpeg[..2].to_vec();
        oriented.extend_from_slice(&[0xff, 0xe1]);
        oriented.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        oriented.extend(exif);
        oriented.extend_from_slice(&jpeg[2..]);
        let mut expected = image::load_from_memory(&jpeg).unwrap();
        expected.apply_orientation(Orientation::from_exif(value).unwrap());
        let encoded = base64::engine::general_purpose::STANDARD.encode(&oriented);
        for (width, height) in [(480, 288), (12, 6)] {
            let thumbnail = catch_source::raster::thumbnail(&encoded, width, height).unwrap();
            let bytes = base64::engine::general_purpose::STANDARD.decode(thumbnail).unwrap();
            let actual = image::load_from_memory_with_format(&bytes, ImageFormat::Png).unwrap().into_rgba8();
            let expected = if expected.width() > width || expected.height() > height {
                image::DynamicImage::ImageRgba8(expected.to_rgba8()).thumbnail(width, height).into_rgba8()
            } else {
                expected.to_rgba8()
            };
            assert_eq!(actual, expected, "EXIF {value}, box {width}x{height}");
        }
    }
}

#[test]
fn accepted_high_bit_depth_original_remains_readable_when_thumbnail_is_too_large() {
    use catch_source::history::{ListDetail, image, image_for};
    let pixels = image::DynamicImage::ImageRgba16(image::ImageBuffer::new(3000, 3000));
    let mut png = std::io::Cursor::new(Vec::new());
    pixels.write_to(&mut png, ImageFormat::Png).unwrap();
    let encoded = base64::engine::general_purpose::STANDARD.encode(png.into_inner());
    let list = image_for::<ListDetail>(
        "image".into(),
        catch_domain::ChatImageSender::User,
        None,
        Some(("image/png", &encoded)),
        0,
    );
    assert_eq!(list.entry.unavailable_bytes, 0);
    assert!(list.entry.detail_bytes > 0);
    assert_eq!(
        catch_source::raster::thumbnail(&encoded, 480, 288),
        Err(catch_source::raster::RasterIssue::TooLarge)
    );
    let original =
        image("image".into(), catch_domain::ChatImageSender::User, None, Some(("image/png", &encoded)), 0);
    assert!(original.detail.is_some());
    assert_eq!(original.entry.unavailable_bytes, 0);
}
