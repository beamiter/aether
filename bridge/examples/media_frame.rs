//! Feed one of the shared color fixtures to a real desktop shell PTY and
//! write its acknowledged dense Channel frame for scripts/test-media-canvas.py.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::{self, Read, Write},
    path::Path,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{live::LiveBridge, BinaryChannelParts, LiveFrameFormat};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let name = std::env::args().nth(1).ok_or("missing fixture name")?;
    let bytes = match name.as_str() {
        "colors.gif" | "colors.webp" | "colors.png" | "colors.webm" | "colors.ivf"
        | "colors.mp4" | "colors.h264" | "colors-av1.ivf" | "colors-av1.webm" | "hd.mp4" => {
            std::fs::read(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../jterm_core/crates/jterm_media/tests/data")
                    .join(&name),
            )?
        }
        "tone.wav" => {
            let mut data = Vec::new();
            io::stdin().take(32 * 1024).read_to_end(&mut data)?;
            data
        }
        _ => return Err("unknown fixture".into()),
    };
    let has_audio = matches!(name.as_str(), "colors.mp4" | "colors-av1.webm" | "tone.wav");
    let payload = STANDARD.encode(bytes);
    let mut bridge = LiveBridge::local_desktop();
    bridge.enable_inline_graphics(LiveFrameFormat::Dense);
    let argv = [
        "/bin/sh".into(),
        "-c".into(),
        r#"printf '%s' "$1"; IFS= read -r _"#.into(),
        "aether-media".into(),
        format!(
            "\x1b[?25l\x1b[H👩🏽‍💻界\x1b[2;1H\x1b]1337;File=inline=1;width=4;height=2;preserveAspectRatio=0:{payload}\x07"
        )
        .into(),
    ];
    let epoch = bridge.open_prepared_editor(6, 20, &argv, &std::env::current_dir()?, &[])?;
    let until = Instant::now() + Duration::from_secs(12);
    let parts = BinaryChannelParts {
        cells: true,
        rasters: true,
        cell_spans: true,
    };
    let frame = loop {
        if let Some((revision, frame)) =
            bridge.poll_encoded_channel_frame(epoch, true, LiveFrameFormat::Dense, parts)?
        {
            bridge.acknowledge_publication(epoch, revision.get())?;
            if frame.image_bytes() > 0 {
                let raster = bridge.acknowledged_image(revision.get(), 1, 0)?;
                assert_eq!(raster.frame_count() == 1, name == "tone.wav");
                if has_audio {
                    assert!(raster
                        .audio()
                        .is_some_and(|pcm| pcm.iter().any(|&v| v != 0)));
                }
                break frame;
            }
        }
        if Instant::now() > until {
            return Err("no decoded clip in the desktop Channel".into());
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let (json, cells, pixels) = frame.into_parts();
    // Same little-endian trailer and payload order as DirectUpdate::into_body.
    let mut header = serde_json::json!({
        "kind":"update", "frame":serde_json::from_str::<serde_json::Value>(&json)?,
        "frame_bytes":json.len(), "image_bytes":pixels.len()
    });
    if !cells.is_empty() {
        header["cell_bytes"] = cells.len().into();
    }
    let header = serde_json::to_vec(&header)?;
    let mut out = io::stdout().lock();
    out.write_all(&cells)?;
    out.write_all(&pixels)?;
    out.write_all(&header)?;
    out.write_all(&(header.len() as u32).to_le_bytes())?;
    out.write_all(if cells.is_empty() { b"JTR1" } else { b"JTR2" })?;
    out.flush()?;
    // Keep the foreground attachment alive until SDL has drained the clip.
    if std::env::var_os("JTERM_MEDIA_AUDIO").as_deref() == Some("1".as_ref()) && has_audio {
        let deadline = Instant::now() + Duration::from_secs(8);
        while bridge.is_playing_audio() {
            if Instant::now() >= deadline {
                return Err("audio playback did not finish".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    bridge.close(epoch)?;
    Ok(())
}
