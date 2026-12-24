//! Stream-copy Matroska to fragmented MP4. Only the foreground owner can
//! consume this single reader. The compositor chooses hardware or software
//! decode. No uncompressed video crosses IPC and no process runs on the UI.
use jterm_engine::terminal::InlineRaster;
use std::{
    io::{self, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use super::StreamPacket;

const MAX_CHUNK: usize = 32768;
const MAX_IDLE: Duration = Duration::from_secs(10);
static ACTIVE: AtomicUsize = AtomicUsize::new(0);

struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct State {
    stopped: AtomicBool,
    last_pull: Mutex<Instant>,
}

impl State {
    fn live(&self) -> bool {
        !self.stopped.load(Ordering::Acquire)
            && self
                .last_pull
                .lock()
                .is_ok_and(|at| at.elapsed() < MAX_IDLE)
    }
}

pub(super) struct WebStream {
    state: Arc<State>,
    chunks: mpsc::Receiver<Vec<u8>>,
    format: u64,
}

impl Drop for WebStream {
    fn drop(&mut self) {
        self.state.stopped.store(true, Ordering::Release);
    }
}

fn select(info: jterm_media::StreamInfo, codecs: u8, audio: bool) -> Option<u64> {
    let codec = if info.av1 { 2 } else { 1 };
    // Never divert an audible stream to a muted HTMLVideoElement.
    if codecs & codec == 0 || (info.has_audio && audio) {
        return None;
    }
    Some(u64::from(codec) | (u64::from(info.fps) << 8))
}

impl WebStream {
    pub(super) fn open(source: &InlineRaster, codecs: u8) -> Option<Self> {
        let info = jterm_media::stream_info(source)?;
        let format = select(
            info,
            codecs,
            std::env::var_os("JTERM_MEDIA_AUDIO").is_some_and(|v| v == "1"),
        )?;
        if std::env::var_os("JTERM_MEDIA_HWACCEL").is_some_and(|v| v == "off") {
            return None;
        }
        let dir = std::env::var_os("JTERM_MEDIA_FFMPEG_DIR")
            .map_or_else(|| PathBuf::from("/usr/bin"), PathBuf::from);
        let program = dir.join(if cfg!(windows) {
            "ffmpeg.exe"
        } else {
            "ffmpeg"
        });
        if !program.is_absolute() || !program.is_file() {
            return None;
        }
        let previous = ACTIVE.fetch_add(1, Ordering::Relaxed);
        let slot = Slot;
        if previous >= 4 {
            return None;
        }
        let state = Arc::new(State {
            stopped: AtomicBool::new(false),
            last_pull: Mutex::new(Instant::now()),
        });
        let (tx, chunks) = mpsc::sync_channel(2);
        let (start, input) = mpsc::sync_channel(1);
        let owner = state.clone();
        thread::Builder::new()
            .name("aether-fragment".into())
            .spawn(move || {
                let _slot = slot;
                if let Ok(input) = input.recv() {
                    let _ = remux(&program, input, owner, tx);
                }
            })
            .ok()?;
        start.send(jterm_media::take_stream_input(source)?).ok()?;
        Some(Self {
            state,
            chunks,
            format,
        })
    }

    pub(super) fn pull(&self) -> StreamPacket {
        if let Ok(mut at) = self.state.last_pull.lock() {
            *at = Instant::now();
        }
        let (data, delay_us) = match self.chunks.try_recv() {
            Ok(data) => (data, 0),
            Err(mpsc::TryRecvError::Empty) => (Vec::new(), 16_000),
            Err(mpsc::TryRecvError::Disconnected) => (Vec::new(), u32::MAX),
        };
        StreamPacket::Fragment {
            data,
            format: self.format,
            delay_us,
        }
    }
}

fn remux(
    program: &std::path::Path,
    mut input: jterm_media::StreamInput,
    owner: Arc<State>,
    tx: mpsc::SyncSender<Vec<u8>>,
) -> io::Result<()> {
    // Fixed arguments, no source metadata, external files, audio, or re-encoding.
    let mut process = Process(
        Command::new(program)
            .env_remove("FFREPORT")
            .args([
                "-nostdin",
                "-loglevel",
                "error",
                "-max_alloc",
                "67108864",
                "-protocol_whitelist",
                "pipe",
                "-codec_whitelist",
                "h264,av1,libdav1d,libaom-av1,opus,libopus",
                "-probesize",
                "4096",
                "-analyzeduration",
                "1",
                "-f",
                "matroska",
                "-i",
                "pipe:0",
                "-map",
                "0:v:0",
                "-map_metadata",
                "-1",
                "-map_chapters",
                "-1",
                "-c:v",
                "copy",
                "-movflags",
                "empty_moov+default_base_moof+skip_trailer",
                "-frag_duration",
                "160000",
                "-flush_packets",
                "1",
                "-f",
                "mp4",
                "pipe:1",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?,
    );
    let mut stdin = process.0.stdin.take().unwrap();
    let mut stdout = process.0.stdout.take().unwrap();
    let writer = owner.clone();
    thread::Builder::new().spawn(move || {
        let mut buf = [0; MAX_CHUNK];
        while writer.live() {
            match input.read(&mut buf) {
                Err(e) if e.kind() == io::ErrorKind::TimedOut => continue,
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if stdin.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            }
        }
    })?;
    let reader = owner.clone();
    let output = thread::Builder::new().spawn(move || {
        let mut buf = [0; MAX_CHUNK];
        while reader.live() {
            let Ok(n @ 1..) = stdout.read(&mut buf) else {
                break;
            };
            let mut data = Vec::with_capacity(n + 16);
            data.extend_from_slice(&buf[..n]);
            while reader.live() {
                match tx.try_send(data) {
                    Ok(()) => break,
                    Err(mpsc::TrySendError::Disconnected(_)) => return,
                    Err(mpsc::TrySendError::Full(bytes)) => {
                        data = bytes;
                        thread::sleep(Duration::from_millis(6));
                    }
                }
            }
        }
    })?;
    // Kill blocked pipes if the placement disappears or the view goes away.
    while !output.is_finished() && owner.live() {
        thread::sleep(Duration::from_millis(50));
    }
    owner.stopped.store(true, Ordering::Release);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codec_capability_and_sound_policy_precede_reader_claim() {
        let mut info = jterm_media::StreamInfo {
            av1: false,
            has_audio: true,
            fps: 24,
        };
        assert_eq!(select(info, 3, true), None);
        assert_eq!(select(info, 2, false), None);
        assert_eq!(select(info, 1, false), Some(24 * 256 + 1));
        info.av1 = true;
        info.has_audio = false;
        assert_eq!(select(info, 1, true), None);
        assert_eq!(select(info, 2, true), Some(24 * 256 + 2));
    }
}
