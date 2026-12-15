# Local shell integration

**Open jsh with Blocks** starts the installed `jsh` from an absolute directory
on Aether's PATH and enables command observation on that PTY. The session's
shared Rust parser recognizes bounded OSC 133 A, B, C and D packets. A completed
record requires the prompt boundary, usable command metadata, and matching
execution IDs on C and D. An absent or ambiguous exit status stays unknown.
The card identifies the source as **PTY-reported OSC 133**. Every field is
display data from the PTY stream.

The shared engine observes eight recent completions. Aether collects
those observations into a live cache of at most 64 immutable records and
1 MiB of serialized record data per observed shell. It never reconstructs
a completion missed between observations. A command may capture up to
256 KiB of parsed UTF-8 text and supported rendition annotations. Larger
captures keep the newest text starting on a UTF-8 boundary. They carry
`output.truncated: true` and omit annotations tied to the original offsets.
Copy and search operate on the retained text, comparisons report partial
results and actions requiring complete captures remain unavailable.
Fullscreen operations, cursor edits and resizes can leave status without
a text capture.
Input with echo disabled is absent unless the child writes it back.

The Blocks snapshot is scoped to the current attachment and generation.
Refresh can supply known sequence and revision pairs. Rust walks the entire
current window and returns matching sequences for reuse, full records for
changed entries, and current duration, restoration and bookmark metadata.
The view removes entries absent from both sets. Copy, export and review
resolve their revisions independently. Durations measure the observed
running interval on a monotonic clock and are omitted for ambiguous spans.

When output persistence is enabled, checkpoints contain up to eight
records per pane, dropping the oldest records first to fit 2 MiB.
Restoring them creates fresh shells and marks historical
records. A cleared or removed record stays hidden until undo or eviction.
The replay dialog accepts a single live revision only. Rust reads the line
and prompt lease before GTK confirmation and checks both again afterwards.
Cancel is the default. One accepted line and Enter share a single queue
admission. Batch insertion continues to leave submission to the user.

**Back to live terminal** focuses the original input surface. The normal
`/bin/sh` launch and SSH terminal use the live terminal surface.
[Native smoke](docs/NATIVE-LOCAL-WEBKIT-SMOKE.md)

**Block**, **Unified** and **Chat** project the shared Rust prompt, running and alternate-screen
state onto the same local PTY renderer. A following view tracks the newest completed record
for the exact attachment. The live terminal still owns all keystrokes and IME
composition. A Send request carries the prompt generation and holds the view's
writable input lease. Rust advances the PTY and checks that the generation and
kernel foreground group still belong to that prompt. A successful request
queues one logical Enter and consumes that generation for Send.

## Plain-shell fallback baseline, 2026-11-13

This is a deliberately fail-closed fallback contract for the fifth terminal, not a command-block feature or authenticated shell integration.

The PTY byte stream does not authenticate the source of OSC 7, OSC 133 or private metadata. This prototype currently ignores completed shell metadata as unsupported. It does not expose cwd, command IDs, trust decisions, or UI actions from these records. Do not reinterpret a successful test as trusted shell provenance.

`session/tests/shell_integration_contract.rs` contains four independent, hand-written fixtures:

- OSC 7, OSC 133 A/B/C/D and a representative private record remain inert at every two-part split.
- CAN/SUB cancellation recovers at chunk sizes 1 through 32, with a printable sentinel *before* any new escape sequence.
- Oversized records recover at BEL and ST terminators for single-byte, small, boundary and whole-feed delivery.
- Unterminated records do not emit a complete unsupported event, and cancellation recovers.

The assertions check visible text, cursor-report bytes, arrow-key encoding, paste encoding and lack of unsolicited replies. They do not prove all hidden state is unchanged or authenticate any metadata. Future command-block support must replace this fallback deliberately with a versioned trust/provenance contract, not promote arbitrary PTY bytes into trusted actions.

Executed: 4 new tests, full session suite (51 unit + 2 query-limit + 4 contract tests), and strict all-targets Clippy pass. This run did not re-run bridge/Node/native/Vim tests; v13 evidence remains unchanged. No production code or lock file changed.

Environment discovery found only this Dot cloud computer. A fresh AF_UNIX socket probe still fails with EPERM. No safe alternative connected GUI host was available, no system security setting was changed, and no unauthorized repository or remote runner was used. GUI/IME/pixel acceptance remains blocked.
