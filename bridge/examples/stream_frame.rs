//! Synchronous test adapter for scripts/test-stream-canvas.py. Drain a real
//! PTY even while Chromium is busy presenting a previous video frame.
use std::{
    io::{self, BufRead, Write},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{live::LiveBridge, BinaryChannelParts, LiveFrameFormat};

fn send(bytes: &[u8]) -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    stdout.write_all(&(bytes.len() as u32).to_le_bytes())?;
    stdout.write_all(bytes)?;
    stdout.flush()
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let file = std::env::args_os().nth(1).ok_or("missing video")?;
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jterm_core/scripts/stream_media.py");
    let mut bridge = LiveBridge::local_desktop();
    bridge.enable_inline_graphics(LiveFrameFormat::Dense);
    let mut command = vec![
        "/bin/sh".into(),
        "-c".into(),
        r#"python3 -B "$@"; IFS= read -r _"#.into(),
        "aether-stream".into(),
        script.into(),
        file,
        "--mute".into(),
        "--max-width".into(),
        "128".into(),
        "--fps".into(),
        "12".into(),
        "--width".into(),
        "8".into(),
        "--height".into(),
        "3".into(),
        "--stretch".into(),
    ];
    if std::env::args().any(|arg| arg == "--av1") {
        command.push("--av1".into());
    }
    let epoch = bridge.open_prepared_editor(6, 20, &command, &std::env::current_dir()?, &[])?;
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let parts = BinaryChannelParts {
        cells: false,
        rasters: true,
        cell_spans: false,
    };
    let deadline = Instant::now() + Duration::from_secs(100);
    let mut stream = None;
    loop {
        if Instant::now() >= deadline {
            return Err("stream test timed out".into());
        }
        if let Some((revision, frame)) = bridge.poll_encoded_channel_frame(
            epoch,
            stream.is_none(),
            LiveFrameFormat::Dense,
            parts,
        )? {
            bridge.acknowledge_publication(epoch, revision.get())?;
            if stream.is_none() && frame.image_bytes() > 0 {
                let (json, cells, mut pixels) = frame.into_parts();
                assert!(cells.is_empty());
                let snapshot: serde_json::Value = serde_json::from_str(&json)?;
                let image = &snapshot["images"][0];
                assert_eq!(image["stream"], true);
                stream = Some(
                    image["id"]
                        .as_str()
                        .ok_or("missing stream id")?
                        .parse::<u64>()?,
                );
                let header = serde_json::to_vec(&serde_json::json!({
                    "kind":"update","frame":snapshot,"frame_bytes":json.len(),"image_bytes":pixels.len()
                }))?;
                pixels.extend_from_slice(&header);
                pixels.extend_from_slice(&(header.len() as u32).to_le_bytes());
                pixels.extend_from_slice(b"JTR1");
                send(&pixels)?;
            }
        }
        match rx.recv_timeout(Duration::from_millis(10)) {
            Ok(previous) => {
                let (previous, codecs) = previous.split_once(',').unwrap_or((&previous, "0"));
                let sample = bridge.pull_stream(
                    stream.ok_or("not acknowledged")?,
                    previous.parse()?,
                    codecs.parse()?,
                )?;
                send(&sample.into_bytes())?;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    bridge.close(epoch)?;
    Ok(())
}
