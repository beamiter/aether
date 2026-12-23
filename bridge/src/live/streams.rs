//! Pull the newest visible frame independently of terminal revisions. Only
//! ACKed foreground placements enter this table, and no URI crosses the IPC.
use super::LiveBridge;
use jterm_engine::terminal::InlineRaster;
use std::{sync::Arc, time::Instant};

pub(super) struct ActiveStream(pub(super) Arc<InlineRaster>);

impl Drop for ActiveStream {
    fn drop(&mut self) {
        jterm_media::stop_stream_audio(&self.0);
    }
}

pub struct StreamPacket {
    pixels: Option<Arc<Vec<u8>>>,
    index: u64,
    delay_us: u32,
}

impl StreamPacket {
    /// RGBA8 followed by a little-endian index, delay and magic. When the
    /// player is still on the requested index the reply is just 16 bytes.
    pub fn into_bytes(self) -> Vec<u8> {
        let mut data = Vec::with_capacity(16 + self.pixels.as_ref().map_or(0, |p| p.len()));
        if let Some(pixels) = self.pixels {
            data.extend_from_slice(&pixels);
        }
        data.extend_from_slice(&self.index.to_le_bytes());
        data.extend_from_slice(&self.delay_us.to_le_bytes());
        data.extend_from_slice(b"JTV1");
        data
    }
}

impl LiveBridge {
    pub fn sample_stream(&self, image: u64, previous: u64) -> Result<StreamPacket, String> {
        let stream = self
            .streams
            .get(&image)
            .ok_or("stream is no longer visible")?;
        let sample = jterm_media::sample_stream(&stream.0, Instant::now(), true)
            .ok_or("stream is unavailable")?;
        let index = sample.index as u64;
        if sample.rgba.len() != stream.0.rgba().len()
            || sample.rgba.len() > crate::protocol_v4::MAX_IMAGE_BYTES
            || index < previous
        {
            return Err("invalid stream sample".into());
        }
        Ok(StreamPacket {
            pixels: (previous != index).then_some(sample.rgba),
            index,
            // Refresh the audio lease during a long still frame.
            delay_us: sample
                .next_in
                .map_or(u32::MAX, |d| d.as_micros().min(250_000) as u32),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_pull_requires_an_acknowledged_placement() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use jterm_engine::terminal::{Terminal, STREAM_MAGIC};
        let mut bridge = LiveBridge::local_desktop();
        let mut terminal = Terminal::new(8, 12).unwrap();
        terminal.enable_inline_media((12, 24), jterm_media::decode_extended);
        let mut header = STREAM_MAGIC.to_vec();
        header.extend_from_slice(&17u64.to_be_bytes());
        header.extend_from_slice(&[0, 0, 0, 0, 0, 4, 0, 4, 24, 0]);
        let body = STANDARD.encode(&header);
        terminal
            .feed(format!("\x1b]1337;File=inline=1;width=3;height=2:{body}\x07").as_bytes())
            .unwrap();
        let frame = terminal.frame().unwrap();
        let (_, image, _) = frame.inline_images(0).next().unwrap();
        let image_id = image.id().get();
        // Claim the compressed input here so the test needs no external tools.
        let _input = jterm_media::take_stream_input(image.raster().unwrap()).unwrap();
        bridge.publish(bridge.reserve_publication(frame).unwrap());
        assert!(bridge.sample_stream(image_id, 0).is_err());
        bridge.accepted = bridge.flight.take();
        bridge.update_soundtracks();
        let sample = bridge.sample_stream(image_id, 0).unwrap();
        assert_eq!(sample.index, 0);
        assert_eq!(sample.into_bytes().len(), 16);
        assert!(bridge.sample_stream(image_id, 1).is_err());
        terminal.feed(b"\x1b[2J").unwrap();
        bridge.accepted = bridge.reserve_publication(terminal.frame().unwrap());
        bridge.update_soundtracks();
        assert!(bridge.sample_stream(image_id, 0).is_err());
    }

    #[test]
    fn stream_payload_preserves_full_width_index_and_can_skip_pixels() {
        let packet = |pixels| StreamPacket {
            pixels,
            index: u64::MAX,
            delay_us: 250_000,
        };
        let sample = packet(Some(Arc::new(vec![1, 2, 3, 4]))).into_bytes();
        let retry = packet(None).into_bytes();
        assert_eq!(sample.len(), 20);
        assert_eq!(&sample[..4], &[1, 2, 3, 4]);
        assert_eq!(&sample[4..], retry);
        assert_eq!(&retry[..8], &u64::MAX.to_le_bytes());
        assert_eq!(&retry[8..12], &250_000u32.to_le_bytes());
        assert_eq!(&retry[12..], b"JTV1");
    }
}
