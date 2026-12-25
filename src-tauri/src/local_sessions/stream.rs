//! A single delivery credit for the active local view. The PTY keeps draining
//! while the WebView validates, paints and acknowledges the current envelope.
use super::LocalShellStatus;
use super::{io_retry_delay, worker::TICK};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::ipc::{Channel, InvokeResponseBody, IpcResponse};
pub(crate) use tauri_terminal_frame_bridge::protocol::ObserverTarget;
pub(crate) use tauri_terminal_frame_bridge::protocol_v4::{Counter, Receipt};
use tauri_terminal_frame_bridge::{
    live::{LiveBridge, ObserverFrame},
    protocol_v4,
    semantic::Attachment,
    BinaryChannelParts, EncodedChannelFrame, LiveFrameFormat,
};

type QuotedEvent = protocol_v4::StreamEvent<LocalShellStatus>;
pub(crate) struct StreamEvent(StreamBody);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum FrameDelivery {
    Quoted,
    Structured {
        binary: BinaryChannelParts,
        preview_deltas: bool,
    },
}

impl FrameDelivery {
    pub(super) fn binary(self) -> BinaryChannelParts {
        match self {
            Self::Quoted => BinaryChannelParts::default(),
            Self::Structured { binary, .. } => binary,
        }
    }

    pub(super) fn preview_deltas(self) -> bool {
        matches!(
            self,
            Self::Structured {
                preview_deltas: true,
                ..
            }
        )
    }
}

enum StreamBody {
    Quoted(QuotedEvent),
    Direct(DirectUpdate),
}

struct DirectUpdate {
    owner: Attachment,
    sequence: Counter,
    frame: Option<EncodedChannelFrame>,
    preview: Option<(u32, EncodedChannelFrame)>,
    status: LocalShellStatus,
}

#[derive(Serialize)]
struct DirectHeader<'a> {
    kind: &'static str,
    owner: &'a Attachment,
    sequence: Counter,
    status: &'a LocalShellStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    frame_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cell_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_bytes: Option<usize>,
}

impl DirectUpdate {
    fn write_header_to(&self, writer: impl std::io::Write) -> serde_json::Result<()> {
        serde_json::to_writer(
            writer,
            &DirectHeader {
                kind: "update",
                owner: &self.owner,
                sequence: self.sequence,
                status: &self.status,
                frame_bytes: self.frame.as_ref().map(|frame| frame.as_json().len()),
                cell_bytes: self
                    .frame
                    .as_ref()
                    .map(EncodedChannelFrame::cell_bytes)
                    .filter(|bytes| *bytes != 0),
                image_bytes: self
                    .frame
                    .as_ref()
                    .map(EncodedChannelFrame::image_bytes)
                    .filter(|bytes| *bytes != 0),
            },
        )
    }

    fn header_json(&self) -> serde_json::Result<String> {
        let mut bytes = Vec::with_capacity(256);
        self.write_header_to(&mut bytes)?;
        Ok(String::from_utf8(bytes).expect("serde_json emits valid UTF-8"))
    }

    fn json(&self) -> serde_json::Result<String> {
        let mut json = self.header_json()?;
        json.reserve_exact(
            self.frame.as_ref().map_or(4, |frame| frame.as_json().len())
                + self
                    .preview
                    .as_ref()
                    .map_or(0, |(_, frame)| frame.as_json().len())
                + 128,
        );
        json.pop();
        append_frame_json(
            &mut json,
            self.frame
                .as_ref()
                .map_or("null", EncodedChannelFrame::as_json),
            self.preview.as_ref().map(|(layout, frame)| {
                (
                    *layout,
                    frame.as_json(),
                    frame.cell_bytes(),
                    frame.image_bytes(),
                )
            }),
        );
        Ok(json)
    }

    fn into_body(self) -> tauri::Result<InvokeResponseBody> {
        // Keep the JSON-only path unchanged and retain exact header lengths
        // before consuming any of the frame's owned binary parts.
        let has_binary = self
            .frame
            .as_ref()
            .is_some_and(|f| f.cell_bytes() != 0 || f.image_bytes() != 0)
            || self
                .preview
                .as_ref()
                .is_some_and(|(_, f)| f.cell_bytes() != 0 || f.image_bytes() != 0);
        if !has_binary {
            return Ok(InvokeResponseBody::Json(self.json()?));
        }
        let header_frame_bytes = self.frame.as_ref().map(|frame| frame.as_json().len());
        let header_cell_bytes = self
            .frame
            .as_ref()
            .map(EncodedChannelFrame::cell_bytes)
            .filter(|bytes| *bytes != 0);
        let header_image_bytes = self
            .frame
            .as_ref()
            .map(EncodedChannelFrame::image_bytes)
            .filter(|bytes| *bytes != 0);
        let header_owner = self.owner;
        let header_sequence = self.sequence;
        let header_status = self.status;
        let (active_json, active_cells, active_images) = self
            .frame
            .map(EncodedChannelFrame::into_parts)
            .unwrap_or_default();
        let peer = self
            .preview
            .map(|(layout, frame)| (layout, frame.into_parts()));
        let preview = peer.as_ref().map(|(layout, (json, cells, images))| {
            (*layout, json.as_str(), cells.len(), images.len())
        });
        let preview_lengths = preview.map(|(layout, _, cells, images)| (layout, cells, images));
        let active_json = if active_json.is_empty() {
            "null"
        } else {
            &active_json
        };
        let (peer_json, peer_cells, peer_images) = peer.map(|(_, parts)| parts).unwrap_or_default();
        let has_cells = !(active_cells.is_empty() && peer_cells.is_empty());
        let parts = [active_cells, active_images, peer_cells, peer_images];
        let total = parts.iter().map(Vec::len).sum::<usize>();
        let mut parts = parts.into_iter().filter(|part| !part.is_empty());
        let mut bytes = parts.next().expect("binary presence checked above");
        let json_capacity = 384 + active_json.len() + peer_json.len();
        bytes.reserve(total - bytes.len() + json_capacity + 8);
        for part in parts {
            bytes.extend_from_slice(&part);
        }
        let metadata_start = bytes.len();
        serde_json::to_writer(
            &mut bytes,
            &DirectHeader {
                kind: "update",
                owner: &header_owner,
                sequence: header_sequence,
                status: &header_status,
                frame_bytes: header_frame_bytes,
                cell_bytes: header_cell_bytes,
                image_bytes: header_image_bytes,
            },
        )?;
        bytes.pop();
        append_frame_json(
            &mut JsonBytes(&mut bytes),
            active_json,
            preview_lengths
                .map(|(layout, cells, images)| (layout, peer_json.as_str(), cells, images)),
        );
        let metadata_len = u32::try_from(bytes.len() - metadata_start)
            .map_err(|_| std::io::Error::other("binary Channel metadata too large"))?;
        bytes.extend_from_slice(&metadata_len.to_le_bytes());
        bytes.extend_from_slice(if has_cells { b"JTR2" } else { b"JTR1" });
        Ok(InvokeResponseBody::Raw(bytes))
    }
}

// The bounded frame JSON is already encoded; use the same suffix formatter
// for String envelopes and metadata appended directly to binary delivery.
fn append_frame_json(
    json: &mut impl std::fmt::Write,
    active: &str,
    preview: Option<(u32, &str, usize, usize)>,
) {
    json.write_str(",\"frame\":").unwrap();
    json.write_str(active).unwrap();
    if let Some((layout, frame, cells, images)) = preview {
        write!(
            json,
            ",\"preview\":{{\"layout\":{layout},\"frame_bytes\":{}",
            frame.len()
        )
        .unwrap();
        if cells != 0 {
            write!(json, ",\"cell_bytes\":{cells}").unwrap();
        }
        if images != 0 {
            write!(json, ",\"image_bytes\":{images}").unwrap();
        }
        json.write_str(",\"frame\":").unwrap();
        json.write_str(frame).unwrap();
        json.write_char('}').unwrap();
    }
    json.write_char('}').unwrap();
}

struct JsonBytes<'a>(&'a mut Vec<u8>);
impl std::fmt::Write for JsonBytes<'_> {
    fn write_str(&mut self, text: &str) -> std::fmt::Result {
        self.0.extend_from_slice(text.as_bytes());
        Ok(())
    }
}

impl IpcResponse for StreamEvent {
    fn body(self) -> tauri::Result<InvokeResponseBody> {
        match self.0 {
            StreamBody::Quoted(event) => event.body(),
            StreamBody::Direct(update) => update.into_body(),
        }
    }
}

const HEARTBEAT: Duration = Duration::from_secs(4);
pub(super) const MAX_OBSERVERS: usize = 7;

type ObserverCursor = (ObserverTarget, Option<Counter>);
pub(super) type Preview = (
    ObserverTarget,
    Counter,
    EncodedChannelFrame,
    Option<ObserverFrame>,
);

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
pub(crate) struct PreviewAcknowledgement {
    pub layout: u32,
    pub revision: Counter,
}

struct PendingPreview {
    target: ObserverTarget,
    revision: Counter,
    frame: Option<ObserverFrame>,
}

#[derive(Default)]
struct Observers {
    cursors: Vec<ObserverCursor>,
    frames: Vec<(ObserverTarget, ObserverFrame)>,
    next: usize,
}

impl Observers {
    fn set(&mut self, targets: &[ObserverTarget]) {
        if self.cursors.iter().map(|(target, _)| target).eq(targets) {
            return;
        }
        self.cursors = targets
            .iter()
            .map(|target| {
                let revision = self
                    .cursors
                    .iter()
                    .find(|(old, _)| old == target)
                    .and_then(|(_, revision)| *revision);
                (*target, revision)
            })
            .collect();
        self.frames.retain(|(target, _)| targets.contains(target));
        self.next = 0;
    }

    fn base(&self, target: ObserverTarget) -> Option<&ObserverFrame> {
        self.frames
            .iter()
            .find_map(|(entry, frame)| (*entry == target).then_some(frame))
    }

    fn confirm(&mut self, pending: PendingPreview, rendered: bool) {
        let target = pending.target;
        // A skipped paint clears the base while keeping idle revision suppression.
        self.frames.retain(|(entry, _)| *entry != target);
        if let Some(frame) = pending
            .frame
            .filter(|_| rendered && self.cursors.iter().any(|(entry, _)| *entry == target))
        {
            self.frames.push((target, frame));
        }
    }

    fn candidates(&self) -> impl Iterator<Item = ObserverCursor> + '_ {
        let count = self.cursors.len();
        (0..count).map(move |offset| self.cursors[(self.next + offset) % count])
    }

    fn published(&mut self, target: ObserverTarget, revision: Counter) {
        if let Some((index, (_, cursor))) = self
            .cursors
            .iter_mut()
            .enumerate()
            .find(|(_, (old, _))| *old == target)
        {
            *cursor = Some(revision);
            self.next = (index + 1) % self.cursors.len();
        }
    }
}

pub(super) struct Delivery {
    sink: Channel<StreamEvent>,
    failed: Arc<AtomicBool>,
    event: StreamEvent,
}

impl Delivery {
    pub(super) fn send(self) {
        // Never invoke a WebView callback under the registry mutex.
        if self.sink.send(self.event).is_err() {
            self.failed.store(true, Ordering::Relaxed);
        }
    }
}

pub(super) struct LocalStream {
    pub(super) owner: Attachment,
    pub(super) format: LiveFrameFormat,
    pub(super) frame_delivery: FrameDelivery,
    sink: Channel<StreamEvent>,
    failed: Arc<AtomicBool>,
    sequence: u64,
    pending: Option<Receipt>,
    pending_preview: Option<PendingPreview>,
    acknowledged: Option<Receipt>,
    last_status: Option<LocalShellStatus>,
    last_sent: Instant,
    foreground_check: Option<Instant>,
    error: Option<String>,
    stopped: bool,
    observers: Observers,
}

impl LocalStream {
    pub(super) fn new(
        owner: Attachment,
        sink: Channel<StreamEvent>,
        format: LiveFrameFormat,
        frame_delivery: FrameDelivery,
    ) -> Self {
        Self {
            owner,
            format,
            frame_delivery,
            sink,
            failed: Arc::new(AtomicBool::new(false)),
            sequence: 0,
            pending: None,
            pending_preview: None,
            acknowledged: None,
            last_status: None,
            last_sent: Instant::now(),
            foreground_check: None,
            error: None,
            stopped: false,
            observers: Observers::default(),
        }
    }

    pub(super) fn id(&self) -> u32 {
        self.sink.id()
    }

    pub(super) fn set_observers(&mut self, targets: &[ObserverTarget]) {
        self.observers.set(targets);
    }

    pub(super) fn observes(&self, target: ObserverTarget) -> bool {
        !self.stopped
            && self.error.is_none()
            && !self.failed.load(Ordering::Relaxed)
            && self
                .observers
                .cursors
                .iter()
                .any(|(entry, _)| *entry == target)
    }

    pub(super) fn observations(&self) -> impl Iterator<Item = ObserverCursor> + '_ {
        let can_send = !self.stopped
            && self.pending.is_none()
            && self.error.is_none()
            && !self.failed.load(Ordering::Relaxed);
        self.observers
            .candidates()
            .take(if can_send { MAX_OBSERVERS } else { 0 })
    }

    pub(super) fn observer_base(&self, target: ObserverTarget) -> Option<&ObserverFrame> {
        self.observers.base(target)
    }

    #[cfg(test)]
    pub(super) fn acknowledge(
        &mut self,
        bridge: &mut LiveBridge,
        receipt: Receipt,
    ) -> Result<(), String> {
        self.acknowledge_with_preview(bridge, receipt, None)
    }

    pub(super) fn acknowledge_with_preview(
        &mut self,
        bridge: &mut LiveBridge,
        receipt: Receipt,
        preview: Option<PreviewAcknowledgement>,
    ) -> Result<(), String> {
        if self.acknowledged == Some(receipt) {
            return Ok(());
        }
        if self.pending != Some(receipt) {
            return Err("wrong local stream acknowledgement".into());
        }
        if self.frame_delivery.preview_deltas()
            && preview.is_some_and(|preview| {
                !self.pending_preview.as_ref().is_some_and(|pending| {
                    preview.layout == pending.target.layout && preview.revision == pending.revision
                })
            })
        {
            return Err("wrong local stream preview acknowledgement".into());
        }
        if let Some(revision) = receipt.revision {
            bridge.acknowledge_publication(self.owner.epoch, revision.get())?;
        }
        if let Some(pending) = self.pending_preview.take() {
            self.observers.confirm(pending, preview.is_some());
        }
        self.pending = None;
        self.acknowledged = Some(receipt);
        Ok(())
    }

    pub(super) fn pump(
        &mut self,
        bridge: &mut LiveBridge,
        preview: Option<Preview>,
    ) -> (Option<Duration>, Option<Delivery>) {
        let epoch = self.owner.epoch;
        if self.stopped || self.failed.load(Ordering::Relaxed) {
            return (
                bridge
                    .pump_attached_retry(epoch)
                    .ok()
                    .and_then(|retry| io_retry_delay(bridge, retry)),
                None,
            );
        }
        if self.pending.is_some() {
            if self.error.is_some() {
                return (None, None);
            }
            return match bridge.pump_attached_retry(epoch) {
                Ok(retry) => (io_retry_delay(bridge, retry), None),
                Err(error) => {
                    self.error = Some(error);
                    (None, None)
                }
            };
        }
        if let Some(error) = self.error.take() {
            return self.stop(error);
        }

        match self.poll(bridge, preview) {
            Ok(result) => result,
            Err(error) => self.stop(error),
        }
    }

    fn poll(
        &mut self,
        bridge: &mut LiveBridge,
        preview: Option<Preview>,
    ) -> Result<(Option<Duration>, Option<Delivery>), String> {
        let scheduled = bridge.poll_encoded_channel_frame_scheduled(
            self.owner.epoch,
            self.sequence == 0,
            self.format,
            self.frame_delivery.binary(),
        )?;
        let publication = scheduled.publication;
        let frame = publication.frame;
        let retry = if publication.retry && scheduled.timed_publication_retry {
            Some(if bridge.needs_immediate_read_retry() {
                Duration::ZERO
            } else {
                TICK
            })
        } else {
            io_retry_delay(bridge, publication.retry)
        };
        // An initial publication can be deferred under encoder pressure. Do
        // not let a status-only update consume the sequence for the full base.
        if self.sequence == 0 && frame.is_none() {
            return Ok((retry.or(Some(TICK)), None));
        }
        let status = LocalShellStatus::read(bridge, self.owner.epoch)?;
        let now = Instant::now();
        // The shell can publish its start marker just before giving the TTY
        // to a child that never prints. Recheck once after the probe cache
        // expires, without turning a quiet foreground job into a busy poll.
        if !status.awaiting_foreground() || self.foreground_check.is_some_and(|at| at <= now) {
            self.foreground_check = None;
        } else if !self
            .last_status
            .as_ref()
            .is_some_and(LocalShellStatus::awaiting_foreground)
        {
            self.foreground_check = Some(now + Duration::from_millis(250));
        }
        let retry = retry
            .into_iter()
            .chain(
                self.foreground_check
                    .map(|at| at.saturating_duration_since(now)),
            )
            .min();
        let heartbeat = (!status.drained())
            .then(|| HEARTBEAT.saturating_sub(now.duration_since(self.last_sent)));
        if frame.is_none()
            && preview.is_none()
            && self.last_status.as_ref() == Some(&status)
            && heartbeat != Some(Duration::ZERO)
        {
            return Ok((retry.into_iter().chain(heartbeat).min(), None));
        }
        let sequence = self
            .sequence
            .checked_add(1)
            .and_then(Counter::new)
            .ok_or("local stream revision exhausted")?;
        self.sequence = sequence.get();
        self.pending = Some(Receipt {
            sequence,
            revision: frame.as_ref().map(|(revision, _)| *revision),
        });
        self.last_status = Some(status.clone());
        self.last_sent = now;
        let owner = self.owner.clone();
        let frame = frame.map(|(_, frame)| frame);
        let preview = preview.map(|(target, revision, encoded, frame)| {
            self.observers.published(target, revision);
            if self.frame_delivery.preview_deltas() {
                self.pending_preview = Some(PendingPreview {
                    target,
                    revision,
                    frame,
                });
            }
            (target.layout, encoded)
        });
        let body = if self.frame_delivery != FrameDelivery::Quoted {
            StreamBody::Direct(DirectUpdate {
                owner,
                sequence,
                frame,
                preview,
                status,
            })
        } else {
            StreamBody::Quoted(QuotedEvent::Update {
                owner,
                sequence,
                frame: frame.map(EncodedChannelFrame::into_json),
                preview: preview.map(|(layout, frame)| {
                    Box::new(protocol_v4::PeerUpdate {
                        layout,
                        frame: frame.into_json(),
                    })
                }),
                status,
            })
        };
        Ok((retry, Some(self.delivery(StreamEvent(body)))))
    }

    fn stop(&mut self, message: String) -> (Option<Duration>, Option<Delivery>) {
        self.stopped = true;
        (
            Some(TICK),
            Some(
                self.delivery(StreamEvent(StreamBody::Quoted(QuotedEvent::Stopped {
                    owner: self.owner.clone(),
                    message,
                }))),
            ),
        )
    }

    fn delivery(&self, event: StreamEvent) -> Delivery {
        Delivery {
            sink: self.sink.clone(),
            failed: self.failed.clone(),
            event,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_sessions::{LocalSessions, TabActivation};
    use serde_json::Value;
    use std::{
        ffi::OsString,
        fmt::Write as _,
        sync::{mpsc, Mutex},
    };
    use tauri_terminal_frame_bridge::SnapshotFormat;

    #[test]
    fn quiet_channel_waits_for_acknowledgement_or_heartbeat() {
        let fixture = tempfile::tempdir().unwrap();
        let gate = fixture.path().join("release");
        let argv = [
            OsString::from("/bin/sh"),
            OsString::from("-c"),
            OsString::from(
                r#"while [ ! -e "$1" ]; do sleep 0.01; done; printf QUEUED; read -r held"#,
            ),
            OsString::from("queued-output-fixture"),
            gate.as_os_str().to_owned(),
        ];
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 40, &argv, fixture.path(), &[])
            .unwrap();
        let mut stream = LocalStream::new(
            bridge.attachment(epoch).unwrap(),
            Channel::new(|_| Ok(())),
            SnapshotFormat::Channel.into(),
            FrameDelivery::Quoted,
        );
        assert!(stream.pump(&mut bridge, None).1.is_some());
        let (delay, delivery) = stream.pump(&mut bridge, None);
        assert!(delay.is_none() && delivery.is_none());

        stream
            .acknowledge(&mut bridge, stream.pending.unwrap())
            .unwrap();
        let (delay, delivery) = stream.pump(&mut bridge, None);
        assert!(delivery.is_none());
        assert!(delay.is_some_and(|delay| delay > TICK && delay <= HEARTBEAT));

        stream.last_sent -= HEARTBEAT;
        let (delay, delivery) = stream.pump(&mut bridge, None);
        assert!(delay.is_none() && delivery.is_some());
        assert!(stream
            .pending
            .is_some_and(|receipt| receipt.revision.is_none()));

        let pending = stream.pending;
        std::fs::write(gate, b"").unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !bridge.needs_immediate_read_retry() {
            assert!(Instant::now() < deadline, "PTY output was not queued");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(io_retry_delay(&bridge, true), Some(Duration::ZERO));
        let (delay, delivery) = stream.pump(&mut bridge, None);
        assert_eq!(
            delay, None,
            "the final read must not arm an empty timed turn"
        );
        assert!(delivery.is_none());
        assert_eq!(
            stream.pending, pending,
            "drainage must not spend the pending receipt"
        );
        assert!(!bridge.needs_immediate_read_retry());
        let frame = bridge.observe_frame(epoch, None).unwrap().unwrap();
        let row: String = frame.rows[0]
            .iter()
            .map(|cell| cell.text.as_str())
            .collect();
        assert!(row.starts_with("QUEUED"));
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn binary_delivery_places_active_pixels_before_preview_pixels() {
        exercise_binary_delivery(false);
    }

    #[test]
    fn binary_delivery_orders_cells_and_pixels_for_each_pane() {
        exercise_binary_delivery(true);
    }

    fn exercise_binary_delivery(cells: bool) {
        fn image_frame(
            rgb: &str,
            cells: bool,
        ) -> (Attachment, EncodedChannelFrame, LocalShellStatus) {
            let mut bridge = LiveBridge::local_desktop();
            bridge.enable_inline_graphics(LiveFrameFormat::Dense);
            let mut output = String::from(r"\033[2J");
            if cells {
                output.push_str(r"\033[2;1H");
                for column in 0..32 {
                    write!(output, r"\033[38;2;17;{column};23mX").unwrap();
                }
            }
            // The shell fixture leaves TTY echo enabled. A Kitty reply could
            // echo into the image anchor before the binary frame is observed.
            write!(
                output,
                r"\033[H\033_Ga=T,i=3,f=24,s=1,v=1,c=1,r=1,C=1,q=2;{rgb}\033\\"
            )
            .unwrap();
            let argv = [
                "/bin/sh".into(),
                "-c".into(),
                r#"printf '%b' "$1"; IFS= read -r _"#.into(),
                "aether-image-fixture".into(),
                output.into(),
            ];
            let epoch = bridge
                .open_prepared_editor(8, 32, &argv, &std::env::current_dir().unwrap(), &[])
                .unwrap();
            let owner = bridge.attachment(epoch).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                bridge.pump_attached_io(epoch).unwrap();
                if let Some((_, frame)) = bridge
                    .observe_encoded_channel_frame(
                        epoch,
                        None,
                        LiveFrameFormat::Dense,
                        BinaryChannelParts {
                            rasters: true,
                            cells,
                            ..BinaryChannelParts::default()
                        },
                    )
                    .unwrap()
                {
                    if frame.image_bytes() == 4 {
                        let status = LocalShellStatus::read(&bridge, epoch).unwrap();
                        bridge.close(epoch).unwrap();
                        return (owner, frame, status);
                    }
                }
                assert!(
                    Instant::now() < deadline,
                    "inline image never reached the Channel"
                );
                std::thread::sleep(Duration::from_millis(5));
            }
        }

        let (owner, active, status) = image_frame("/wAA", cells);
        let (_, preview, _) = image_frame("AAD/", cells);
        let update = DirectUpdate {
            owner,
            sequence: Counter::new(1).unwrap(),
            frame: Some(active),
            preview: Some((7, preview)),
            status,
        };
        let expected_json = update.json().unwrap();
        let body = update.into_body().unwrap();
        let InvokeResponseBody::Raw(body) = body else {
            panic!("an image-bearing delivery must be binary");
        };
        let trailer = body.len() - 8;
        assert_eq!(&body[trailer + 4..], if cells { b"JTR2" } else { b"JTR1" });
        let metadata_size =
            u32::from_le_bytes(body[trailer..trailer + 4].try_into().unwrap()) as usize;
        assert_eq!(metadata_size, expected_json.len());
        assert_eq!(
            &body[trailer - metadata_size..trailer],
            expected_json.as_bytes()
        );
        let cell_bytes = if cells { 32 * 9 } else { 0 };
        let pane_bytes = cell_bytes + 4;
        assert_eq!(trailer - metadata_size, 2 * pane_bytes);
        assert_eq!(&body[cell_bytes..pane_bytes], &[255, 0, 0, 255]);
        assert_eq!(
            &body[pane_bytes + cell_bytes..2 * pane_bytes],
            &[0, 0, 255, 255]
        );
        let metadata: Value = serde_json::from_slice(&body[2 * pane_bytes..trailer]).unwrap();
        assert_eq!(metadata["image_bytes"], 4);
        assert_eq!(metadata["preview"]["image_bytes"], 4);
        assert_eq!(metadata["preview"]["layout"], 7);
        if cells {
            assert_eq!(metadata["cell_bytes"], cell_bytes);
            assert_eq!(metadata["preview"]["cell_bytes"], cell_bytes);
            assert_eq!(&body[..3], &[17, 0, 23]);
            assert_eq!(&body[pane_bytes..pane_bytes + 3], &[17, 0, 23]);
        }
        assert!(metadata["frame"]["images"][0].get("rgba").is_none());
        assert!(metadata["preview"]["frame"]["images"][0]
            .get("rgba")
            .is_none());
    }

    #[test]
    fn observers_rotate_fairly_and_keep_independent_publication_revisions() {
        let first = ObserverTarget {
            epoch: 1,
            layout: 20,
        };
        let second = ObserverTarget {
            epoch: 2,
            layout: 21,
        };
        let new_surface = ObserverTarget {
            epoch: 2,
            layout: 22,
        };
        let high = Counter::new(999).unwrap();
        let low = Counter::new(3).unwrap();
        let order = |set: &Observers| {
            set.candidates()
                .map(|(target, revision)| (target.epoch, target.layout, revision))
                .collect::<Vec<_>>()
        };
        let mut set = Observers::default();
        assert!(order(&set).is_empty());
        set.set(&[first, second]);
        assert_eq!(order(&set), [(1, 20, None), (2, 21, None)]);
        set.published(first, high);
        assert_eq!(order(&set), [(2, 21, None), (1, 20, Some(high))]);
        set.published(second, low);
        assert_eq!(order(&set), [(1, 20, Some(high)), (2, 21, Some(low))]);
        set.published(first, high);
        set.set(&[first, second]);
        assert_eq!(order(&set)[0], (2, 21, Some(low)));
        set.set(&[new_surface, first]);
        assert_eq!(order(&set), [(2, 22, None), (1, 20, Some(high))]);
    }

    #[test]
    fn seven_observers_rotate_fairly_without_losing_revisions() {
        let targets: Vec<_> = (1..=MAX_OBSERVERS as u32)
            .map(|epoch| ObserverTarget {
                epoch,
                layout: epoch + 10,
            })
            .collect();
        let mut observers = Observers::default();
        observers.set(&targets);
        for target in &targets {
            assert!(observers.candidates().next().unwrap().0 == *target);
            observers.published(*target, Counter::new(1).unwrap());
        }
        assert!(observers.candidates().next().unwrap().0 == targets[0]);
        assert!(observers
            .candidates()
            .all(|(_, revision)| revision == Counter::new(1)));
        observers.set(&targets[1..]);
        assert_eq!(observers.candidates().count(), 6);
    }

    #[test]
    fn skipped_preview_keeps_its_publication_cursor() {
        let argv = ["/bin/sh", "-c", "read -r ignored"].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 40, &argv, &std::env::temp_dir(), &[])
            .unwrap();
        let mut stream = LocalStream::new(
            bridge.attachment(epoch).unwrap(),
            Channel::new(|_| Ok(())),
            LiveFrameFormat::Dense,
            FrameDelivery::Structured {
                binary: BinaryChannelParts::default(),
                preview_deltas: true,
            },
        );
        let target = ObserverTarget {
            epoch: 8,
            layout: 20,
        };
        let revision = Counter::new(3).unwrap();
        let receipt = Receipt {
            sequence: Counter::new(1).unwrap(),
            revision: None,
        };
        stream.observers.set(&[target]);
        stream.observers.published(target, revision);
        stream.pending = Some(receipt);
        stream.pending_preview = Some(PendingPreview {
            target,
            revision,
            frame: None,
        });

        let wrong = PreviewAcknowledgement {
            layout: 21,
            revision,
        };
        assert!(stream
            .acknowledge_with_preview(&mut bridge, receipt, Some(wrong))
            .is_err());
        assert_eq!(stream.pending, Some(receipt));
        stream
            .acknowledge_with_preview(&mut bridge, receipt, None)
            .unwrap();
        assert_eq!(
            stream
                .observers
                .candidates()
                .next()
                .map(|(target, revision)| (target.epoch, target.layout, revision)),
            Some((target.epoch, target.layout, Some(revision)))
        );
        assert!(stream.observer_base(target).is_none());
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn two_retained_ptys_share_one_delivery_credit_and_never_gain_input() {
        exercise_retained_ptys(false);
    }

    #[test]
    fn structured_frames_share_one_delivery_credit_for_active_and_passive_ptys() {
        exercise_retained_ptys(true);
    }

    fn exercise_retained_ptys(direct_frames: bool) {
        let format = if direct_frames {
            LiveFrameFormat::Dense
        } else {
            SnapshotFormat::Channel.into()
        };
        let decode = |packet: &Value| -> Value {
            if direct_frames {
                let frame = &packet["frame"];
                assert!(frame.is_object());
                assert_eq!(
                    packet["frame_bytes"],
                    serde_json::to_string(frame).unwrap().len()
                );
                frame.clone()
            } else {
                assert!(packet.get("frame_bytes").is_none());
                serde_json::from_str(packet["frame"].as_str().unwrap()).unwrap()
            }
        };
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        let first = sessions
            .open(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                shared.clone(),
            )
            .unwrap()
            .owner;
        let mut add_tab = |owner: &Attachment| {
            let attached = sessions
                .activate_tab(
                    Some(owner),
                    None,
                    TabActivation {
                        initial_directory_grant: false,
                        remote_host: None,
                        agent_cli: None,
                        directory: None,
                        preserve_input: true,
                        integrated: false,
                        format: SnapshotFormat::Channel.into(),
                        history: None,
                        window_pixels: None,
                    },
                    shared.clone(),
                )
                .unwrap()
                .view;
            let tauri_terminal_frame_bridge::LocalSnapshot::Channel(frame) = attached.frame else {
                panic!("v4 tab activation did not return a snapshot");
            };
            let frame: protocol_v4::Update = serde_json::from_str(&frame).unwrap();
            sessions
                .acknowledge_frame(&attached.owner, frame.revision().get())
                .unwrap();
            attached.owner
        };
        let second = add_tab(&first);
        let active = add_tab(&second);
        let first_target = ObserverTarget {
            epoch: first.epoch,
            layout: 71,
        };
        let second_target = ObserverTarget {
            epoch: second.epoch,
            layout: 72,
        };
        let (send, receive) = mpsc::channel();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                send.send(serde_json::from_str::<Value>(&json).unwrap())
                    .unwrap();
            }
            Ok(())
        });
        let id = channel.id();
        sessions
            .subscribe(
                active.clone(),
                channel,
                None,
                format,
                if direct_frames {
                    FrameDelivery::Structured {
                        binary: BinaryChannelParts::default(),
                        preview_deltas: false,
                    }
                } else {
                    FrameDelivery::Quoted
                },
                shared,
            )
            .unwrap();
        sessions
            .set_observers(&active, id, &[first_target, second_target])
            .unwrap();
        assert!(sessions
            .set_observers(&active, id, &[first_target, first_target])
            .is_err());
        assert!(sessions
            .set_observers(&active, id, &[first_target, second_target, first_target])
            .is_err());
        assert!(sessions
            .set_observers(
                &active,
                id,
                &[ObserverTarget {
                    epoch: active.epoch,
                    layout: 73
                }]
            )
            .is_err());
        assert!(sessions
            .set_observers(&first, id, &[second_target])
            .is_err());
        assert!(sessions.input(&first, |_, _| Ok(())).is_err());
        assert!(sessions.input(&second, |_, _| Ok(())).is_err());
        assert!(sessions.input(&active, |_, _| Ok(())).is_ok());
        drop(sessions);

        let mut seen = Vec::new();
        for sequence in 1..=6 {
            let event = receive.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(event["owner"]["epoch"], active.epoch);
            assert_eq!(event["sequence"], sequence.to_string());
            if event["preview"].is_object() {
                let preview = &event["preview"];
                let layout = preview["layout"].as_u64().unwrap();
                let frame = decode(preview);
                let expected = if layout == 71 {
                    &first
                } else {
                    assert_eq!(layout, 72);
                    &second
                };
                assert_eq!(frame["stamp"]["epoch"], expected.epoch.to_string());
                assert_eq!(frame["stamp"]["session"], expected.session);
                assert_eq!(frame["stamp"]["version"], format.channel_version().unwrap());
                if !seen.contains(&layout) {
                    seen.push(layout);
                }
            }
            assert!(
                receive.recv_timeout(Duration::from_millis(35)).is_err(),
                "second envelope before acknowledgement"
            );
            let revision = if event["frame"].is_null() {
                assert!(event.get("frame_bytes").is_none());
                None
            } else {
                let frame = decode(&event);
                assert_eq!(frame["stamp"]["version"], format.channel_version().unwrap());
                Some(serde_json::from_value(frame["stamp"]["revision"].clone()).unwrap())
            };
            local
                .lock()
                .unwrap()
                .acknowledge_stream(&active, id, Counter::new(sequence).unwrap(), revision)
                .unwrap();
            if seen.len() == 2 {
                break;
            }
        }

        assert_eq!(
            seen,
            [71, 72],
            "both retained PTYs must publish a preview in order"
        );

        let mut sessions = local.lock().unwrap();
        let pixels = tauri_terminal_frame_bridge::live::ViewportPixels {
            width: 600,
            height: 432,
        };
        let stale_layout = ObserverTarget {
            layout: first_target.layout + 9,
            ..first_target
        };
        sessions
            .set_observers(&active, id, &[first_target])
            .unwrap();
        for (owner, stream, target) in [
            (&first, id, first_target),
            (&active, id.wrapping_add(1), first_target),
            (&active, id, stale_layout),
            (&active, id, second_target),
        ] {
            assert!(sessions
                .resize_observed_pane(owner, stream, target, 18, 50, pixels)
                .is_err());
        }
        sessions
            .resize_observed_pane(&active, id, first_target, 18, 50, pixels)
            .unwrap();
        assert!(sessions.input(&first, |_, _| Ok(())).is_err());
        drop(sessions);

        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let sessions = local.lock().unwrap();
            let frame = sessions
                .observe_snapshot(first.epoch, None)
                .unwrap()
                .unwrap();
            if (frame.rows.len(), frame.cols) == (18, 50) {
                let other = sessions
                    .observe_snapshot(second.epoch, None)
                    .unwrap()
                    .unwrap();
                assert_eq!((other.rows.len(), other.cols), (24, 80));
                break;
            }
            assert!(Instant::now() < deadline, "parked PTY resize never settled");
            drop(sessions);
            std::thread::sleep(Duration::from_millis(10));
        }
        let mut sessions = local.lock().unwrap();
        for owner in [&first, &second, &active] {
            sessions.close(owner).unwrap();
        }
    }

    #[test]
    fn a_slow_channel_holds_one_issued_frame_while_a_real_pty_drains() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let owner = local
            .lock()
            .unwrap()
            .open(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                Arc::downgrade(&local),
            )
            .unwrap()
            .owner;
        let (send, receive) = mpsc::channel();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                send.send(serde_json::from_str::<Value>(&json).unwrap())
                    .unwrap();
            }
            Ok(())
        });
        let channel_id = channel.id();
        local
            .lock()
            .unwrap()
            .subscribe(
                owner.clone(),
                channel,
                None,
                SnapshotFormat::Channel.into(),
                FrameDelivery::Quoted,
                Arc::downgrade(&local),
            )
            .unwrap();
        let first = receive.recv_timeout(Duration::from_secs(5)).unwrap();
        let first_frame: Value = serde_json::from_str(first["frame"].as_str().unwrap()).unwrap();
        let first_revision: Counter =
            serde_json::from_value(first_frame["stamp"]["revision"].clone()).unwrap();
        let first_sequence = Counter::new(1).unwrap();
        assert_eq!(first["sequence"], "1");
        assert_eq!(first_frame["stamp"]["version"], 4);
        assert_eq!(first_frame["kind"], "snapshot");
        assert_eq!(first["owner"]["session"], owner.session);
        {
            let mut local = local.lock().unwrap();
            assert!(
                local.poll(&owner).is_err(),
                "poll cannot steal a subscribed frame"
            );
            assert!(local
                .acknowledge_frame(&owner, first_revision.get())
                .is_err());
            assert!(local
                .acknowledge_stream(
                    &owner,
                    channel_id.wrapping_add(1),
                    first_sequence,
                    Some(first_revision)
                )
                .is_err());
            assert!(local
                .acknowledge_stream(&owner, channel_id, first_sequence, None)
                .is_err());
        }

        // Much more than the Linux PTY buffer, so exit + EOF is evidence
        // the independent worker continued reading without a frame ACK.
        let command = b"stty -echo; head -c 262144 /dev/zero | tr '\\000' x; printf '\\r\\nAETHER_CHANNEL_TAIL\\r\\n'; exit\n";
        assert_eq!(
            local
                .lock()
                .unwrap()
                .write_raw(owner.clone(), command.to_vec())
                .unwrap(),
            command.len()
        );
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let status = local
                .lock()
                .unwrap()
                .attached(&owner, |bridge, epoch| bridge.status(epoch))
                .unwrap();
            assert!(
                receive.try_recv().is_err(),
                "the channel exceeded its single delivery credit"
            );
            if status.drained {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the unacknowledged frame blocked PTY I/O"
            );
            std::thread::sleep(Duration::from_millis(5));
        }

        local
            .lock()
            .unwrap()
            .acknowledge_stream(&owner, channel_id, first_sequence, Some(first_revision))
            .unwrap();
        let final_event = receive.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(final_event["sequence"], "2");
        assert_eq!(final_event["status"]["drained"], true);
        let final_frame: Value =
            serde_json::from_str(final_event["frame"].as_str().unwrap()).unwrap();
        let rows = final_frame["rows"].as_array().unwrap();
        assert!(rows.iter().any(|row| {
            let cells = row["row"]["cells"]
                .as_array()
                .or_else(|| row["cells"].as_array())
                .unwrap();
            cells
                .iter()
                .filter_map(|cell| cell["text"].as_str())
                .collect::<String>()
                .contains("AETHER_CHANNEL_TAIL")
        }));
        let mut local = local.lock().unwrap();
        let recovered = local
            .recover(
                &owner,
                tauri_terminal_frame_bridge::SnapshotFormat::Channel.into(),
            )
            .unwrap();
        let target = recovered.view.owner;
        assert_ne!(target.generation, owner.generation);
        assert!(local
            .acknowledge_stream(&owner, channel_id, Counter::new(2).unwrap(), None)
            .is_err());
        let tauri_terminal_frame_bridge::LocalSnapshot::Channel(frame) = recovered.view.frame
        else {
            panic!("expected v4 recovery snapshot");
        };
        let frame: tauri_terminal_frame_bridge::protocol_v4::Update =
            serde_json::from_str(&frame).unwrap();
        local
            .acknowledge_frame(&target, frame.revision().get())
            .unwrap();
        local.close(&target).unwrap();
    }
}
