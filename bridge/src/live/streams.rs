//! Pull the newest visible frame independently of terminal revisions. Only
//! ACKed foreground placements enter this table, and no URI crosses the IPC.
mod web;
use super::LiveBridge;
use jterm_engine::terminal::InlineRaster;
use std::sync::Mutex;
use std::{sync::Arc, time::Instant};

enum Player {
    Unclaimed,
    Native,
    Web(web::WebStream),
}

pub(super) struct ActiveStream(Arc<InlineRaster>, Mutex<Player>);
impl ActiveStream {
    pub(super) fn new(source: Arc<InlineRaster>) -> Self {
        Self(source, Mutex::new(Player::Unclaimed))
    }
}

impl Drop for ActiveStream {
    fn drop(&mut self) {
        // Tab changes drop the placement. The terminal still owns the raster.
        jterm_media::suspend_stream_audio(&self.0);
    }
}

pub enum StreamPacket {
    Frame {
        pixels: Option<Arc<Vec<u8>>>,
        index: u64,
        delay_us: u32,
    },
    Fragment {
        data: Vec<u8>,
        format: u64,
        delay_us: u32,
    },
}

impl StreamPacket {
    /// The common 16-byte trailer is either [index, delay, JTV1] for CPU
    /// pixels, or [codec | fps << 8, delay, JTM1] for fragmented MP4 bytes.
    pub fn into_bytes(self) -> Vec<u8> {
        let (mut data, index, delay_us, magic) = match self {
            Self::Frame {
                pixels,
                index,
                delay_us,
            } => {
                let mut data = Vec::with_capacity(16 + pixels.as_ref().map_or(0, |p| p.len()));
                if let Some(pixels) = pixels {
                    data.extend_from_slice(&pixels);
                }
                (data, index, delay_us, b"JTV1")
            }
            Self::Fragment {
                data,
                format,
                delay_us,
            } => (data, format, delay_us, b"JTM1"),
        };
        data.extend_from_slice(&index.to_le_bytes());
        data.extend_from_slice(&delay_us.to_le_bytes());
        data.extend_from_slice(magic);
        data
    }
}

impl LiveBridge {
    fn visible_stream(&self, image: u64) -> Result<&ActiveStream, String> {
        self.streams
            .get(&image)
            .ok_or_else(|| "stream is no longer visible".into())
    }

    /// Keep the reader attached while the WebView hides its live canvas.
    pub fn suspend_stream_audio(&self, image: u64) -> Result<(), String> {
        jterm_media::suspend_stream_audio(&self.visible_stream(image)?.0);
        Ok(())
    }

    pub fn sample_stream(&self, image: u64, previous: u64) -> Result<StreamPacket, String> {
        self.pull_stream(image, previous, 0)
    }

    /// Codec mask is zero for the shared CPU player, 1 for AVC and 2 for AV1.
    pub fn pull_stream(
        &self,
        image: u64,
        previous: u64,
        codecs: u8,
    ) -> Result<StreamPacket, String> {
        let stream = self.visible_stream(image)?;
        let mut player = stream.1.lock().map_err(|_| "unavailable stream")?;
        if matches!(*player, Player::Unclaimed) {
            *player = if previous == 0 && codecs != 0 {
                web::WebStream::open(&stream.0, codecs).map_or(Player::Native, Player::Web)
            } else {
                Player::Native
            };
        }
        if let Player::Web(web) = &*player {
            return Ok(web.pull());
        }
        let sample = jterm_media::sample_stream(&stream.0, Instant::now(), true)
            .ok_or("stream is unavailable")?;
        let index = sample.index as u64;
        if sample.rgba.len() != stream.0.rgba().len()
            || sample.rgba.len() > crate::protocol_v4::MAX_IMAGE_BYTES
            || index < previous
        {
            return Err("invalid stream sample".into());
        }
        Ok(StreamPacket::Frame {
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
        header.extend_from_slice(&[0, 0, 0, 0, 0, 4, 0, 4, 24, 1]);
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
        assert!(bridge.suspend_stream_audio(image_id).is_err());
        assert!(bridge.sample_stream(image_id, 0).is_err());
        bridge.accepted = bridge.flight.take();
        bridge.update_soundtracks();
        let sample = bridge.sample_stream(image_id, 0).unwrap();
        assert!(matches!(
            sample,
            StreamPacket::Frame {
                index: 0,
                pixels: None,
                ..
            }
        ));
        assert_eq!(sample.into_bytes().len(), 16);
        bridge.suspend_stream_audio(image_id).unwrap();
        bridge.suspend_stream_audio(image_id).unwrap();
        assert!(bridge.sample_stream(image_id, 0).is_ok());
        assert!(bridge.sample_stream(image_id, 1).is_err());
        terminal.feed(b"\x1b[2J").unwrap();
        bridge.accepted = bridge.reserve_publication(terminal.frame().unwrap());
        bridge.update_soundtracks();
        assert!(bridge.suspend_stream_audio(image_id).is_err());
        assert!(bridge.sample_stream(image_id, 0).is_err());
    }

    #[test]
    fn stream_payload_preserves_full_width_index_and_can_skip_pixels() {
        let packet = |pixels| StreamPacket::Frame {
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
