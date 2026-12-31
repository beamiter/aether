# Shared core upgrades

## d509e59 · 2026-12-31

The session, bridge and desktop use the published core revision `d509e59b7ce65097f976fb7180fffb2fb7045609`.
The desktop uploads an explicitly pasted image over SSH when Codex is in
the foreground. Managed SSH views use a matching terminal host to check
the screen generation before and after the transfer.

## 6c1f792 · 2026-12-31

The session, bridge and desktop use `6c1f7928df133afc2b342ca418326286ade2d6d0`.
The shared parser preserves consecutive keycaps and their separators. The
desktop, bridge and session use the same revision for input and rendering.

## 5271d1a · 2026-12-29

The session, bridge and desktop use `5271d1a4016de264b0d998c164e2b954f6a144ab`. The native read-only viewer can wait up to six seconds for Codex to confirm the path and return to the focused reader. External viewers, editing and clipboard actions keep their original deadlines.

## 147ff80 · 2026-12-28

The session, bridge and desktop use `147ff80852e0f980259fd6b7aeeaee34ef7e8389` for paged terminal handoffs, shared search and history improvements. A pair of simultaneous pickers now verifies that both original provider processes survive each handoff.

## a7abb0a · 2026-12-27

The session, bridge and desktop use `a7abb0a518740cd6cc74fc9d46b409c9a41b1fb8` for shared source previews, GTK dialog lifetime and exact search positions. Native desktop checks also cover foreground interrupts and resumed input.

## 4f08793 · 2026-12-27

The session, bridge and desktop use `4f087938b35a458e3f09e122d86df0bd7b5a40fd` for terminal job control, native reader projection and the five-frontend Wayland checks.

## a8184aa · 2026-12-27

The session, bridge and desktop use `a8184aa1274a2749fab1b06729316fbd5d12f073` for local filtering of live terminal lists and numbered reattachment menus.

## 592a714 · 2026-12-27

The session, bridge and desktop use `592a714abc99d4ed0af2bf687ddb613d0217d813` for the shared Codex preview queue, source excerpts and WebKit HTML viewer.

## 3edab78 · 2026-12-27

The session, bridge and desktop use `3edab7895e2767fc4f2129f284c3d3df8fe5d978` for original filename projection, editable keycaps and the shared native grapheme fast path.

## 6a157a4 · 2026-12-27

The session, bridge and desktop use `6a157a40c24f9c3052334b75f84e0ea0cf29ad85` for shared diagnostic locations, artifact URI validation, terminal handoff and history rendering.

## 8c5ae2a · 2026-12-26

The session, bridge and desktop use `8c5ae2ab654ff72df348a1b8ff71dcdf72f7e02f` for stream audio continuity and DMA-BUF negotiation.

## 5288f38 · 2026-12-26

The session, bridge and desktop use `5288f388f6f7984c29dcdf3f96d28688d764d766` for resumable stream audio and playback clock recovery.

## f7b3eb6 · 2026-12-25

The session, bridge and desktop use `f7b3eb60321d3fd0f27f973977cd6ddcc0af9b77` for budgeted stream buffering and overrun diagnostics.

## d93fd46 · 2026-12-25

The session, bridge and desktop use `d93fd4661290e51357520f91fd56450dfdd2d7ca` for event-driven stream playback.

## 34ab04c · 2026-12-25

The session, bridge and desktop use `34ab04c08246ab92b148e731ab9aef6dd240371b`.
The native player recycles an RGBA allocation only after all consumers
release it. Repainting a held frame no longer wakes the waiting decoder.

## 99921f8 · 2026-12-24

The session, bridge and desktop use `99921f853eb3413ff5f9c43ee6e07636b57326c1`.
The bridge enables `jterm_media` for animated images and paced H.264 and
AV1 streams. Foreground playback starts after the terminal acknowledges
the placement. Compatible WebViews can play compressed, muted video.
Streams with enabled audio use the shared FFmpeg and ffplay player.

## 6d6df4f · 2026-12-23

The session, bridge and desktop use `6d6df4f5f53dd9bbe9a2910fd5ad71917f148de8`.
The native palette accepts >callers and >callees, including the Chinese
aliases >调用方 and >被调用方. The new JVide picker supports nested call
hierarchies, multiple sites per symbol and declaration previews. Older
editors continue to receive the existing SimpleCC action IDs.
Vim receives drag-selection events in order even when they arrive in a single burst.

## 2a277cb · 2026-12-23

The session, bridge and desktop use `2a277cb62727998e7701892cdea71cdc9ea30c8d`.
The command palette now offers >resume peek and >继续项目预览 when JVide
has saved a text query in the current project. Vim reruns the search and
restores its filter, focus and excluded matches. The desktop tracks the
checkbox when recognizing a double-click in the result list.

## 02830da · 2026-12-23

The session, bridge and desktop use `02830da6752ae2a5fefcfbee17b9364929465af1`.
Quick Open recognizes a double bang when JVide advertises the project
text preview. The palette also opens it at the source cursor. Vim owns
the results, unsaved buffer text, location export and multi-selection.

## 6cfa971 · 2026-12-23

The session, bridge and desktop use `6cfa9717aef7e8b80051b2a864ad68dba94d595d`.
Vim9 keeps its existing wire protocol. The WebView follows the displayed
grid for precision input, drag selection and Chinese preedit. It consumes
WebKit scroll events directly without estimating finger lift.

## 62664f0 · 2026-12-23

The session, bridge and desktop use `62664f02c9452357c1c73ebd96d6b259e5f2526f`.
Protocol 9 supports list-bound completion selection and acceptance.
Vim commits edge scrolling before each Visual drag frame. The shared
viewport resolves drag endpoints within the captured split.

## 6907135 · 2026-12-23

The session, bridge and desktop use `690713576ae164ad49042036053a6b44f9f10528`.
Protocol 9 keeps scrolling and filtered completion lists in the native
editor when Vim's visible page can be verified. Selection stays in Vim.

## a6673ff · 2026-12-23

The session, bridge and desktop use `a6673ffb2cf8dfb97abeee0a983ab8816e7c54e7`.
Vim reports indentation guides separately for each split. The canvas
clips them to their own window and paints the active scope without
adding text or changing source hit targets.

## db5e125 · 2026-12-22

The session, bridge and desktop use `db5e125187b37bb2528a692fed000a7510f39638`.
Quick Open binds operations to the displayed JVide result. The WebView sends
only an opaque menu key. Vim rechecks the selected test, diagnostic or Git
hunk before it acts.

## 824117f · 2026-12-22

The session, bridge and desktop use `824117f6f42d5111d31db9a900dd60e6145ab21b`.
Add a typed debugger palette for JVide, binding a command to both the
source and the selected stop. The native provider advertises only its
phase and revision. Local values and output remain in Vim's own panels.

## 92f573f · 2026-12-22

The session, bridge and desktop use `92f573faaa73245e58c8a98e897be20104457e38`.
The five Vim9 workbenches share the file picker, source previews and
session test setup. Quick Open binds preview and jump to separate menu
keys. The WebView never supplies a file item, runner or command string.
The host adapter retains its original source identity.

## 7f107a5 · 2026-12-22

The session, bridge and desktop use `7f107a58efa288da208be5bbed1b0cb6d09112ce`.
Vimrc v17 brings seven testing actions to the command palette. Quick
Open filters local quickfix entries using the list identity and revision
published by Vim. The WebView receives result labels and menu keys. Vim
rechecks the selected entry before jumping. The bundled host adapter
retains its original source identity.

## a14e35d · 2026-12-22

The session, bridge and desktop use `a14e35d19d8206bed588a1bae4b080cd493e6a41`.
Vimrc v16 adds six Quick Open filters for Git refs, commits, changed
files, quickfix entries, recent files and key bindings. The workbench
checks support before showing these filters and retires pending queries
when support changes. The command picker includes the full Simple action
list. The bundled host adapter retains its original source identity.

## dcacfe3 · 2026-12-22

The session, bridge and desktop use `dcacfe34c3b524b5061274b8a9a26dbeff105264`.
Quick Open shows up to eight local buffers for `%name` or current-file
diagnostics for `=text`. Vim verifies the selected target and the original
window, revision and cursor again before jumping. The final row opens the
full Vim picker with the query intact.

## c0a3846 · 2026-12-21

The session, bridge and desktop use `c0a38469a519fb4d11fd28e66373c2ae95b42b8a`.
With Vimrc v14 the project picker passes a prefixed query directly to a
Vim picker. Each query is bound to its original window, buffer, revision
and cursor. Sessions without this capability keep the usual file syntax.

## b3c5fc6 · 2026-12-21

The session, bridge and desktop use `b3c5fc668261345a52f63626534fb6978b169581`.
An unnamed local conversation keeps its ID through retries, refreshes
and switches while it remains listed. A server name or preview takes
precedence. An empty event leaves the draft recoverable. A confirmed
image-only message prevents a later prompt from becoming the title.

## c56ece6 · 2026-12-21

The session, bridge and desktop use `c56ece63776c5842c92a6b4ecca8952233daea0b`.
A new Codex conversation initially shows its ID. The shared client waits
for the server to confirm the first user message before using its text
as a searchable title. A rejected draft stays out of the title list.

## 99d461c · 2026-12-21

The session, bridge and desktop use `99d461ce7a0047b2a03487fea6256b4f19b4ab39`.
The Project menu can launch Quick Open, Actions, Problems, Windows and
Changes in an authenticated Vim session. New commands verify the original
window, buffer, revision and cursor before dispatch.

## ea13726 · 2026-12-21

The session, bridge and desktop use `ea1372605540cc70265c3cb227b2145ad738c50b`.
Starting a new turn clears the previous plan. The client ignores delayed
plans and errors that identify a different turn. If a start request fails
or the connection drops before confirmation, a local status entry keeps
the original text separate from the warning and any local image paths.
Check the conversation before resending.

If the server acknowledges a stop but sends no completion within 45 seconds,
the client disconnects and asks you to reconnect. It never resends the
message automatically.

## b3aaf0a · 2026-12-21

The session, bridge and desktop use `b3aaf0a0e88e9cf3e803813081da07af428db407`.
While Codex is working, the user can explicitly send a text-only
follow-up with `turn/steer`. The request identifies the current
conversation and its expected turn. The client waits for the matching
acknowledgment before clearing the submitted draft. Steering pauses
during approvals and interruption. It never sends attachments.
Each handle accepts one submission. Stopping a turn automatically
declines any late approval requests for that turn.

## 88e5a4a · 2026-12-21

The session, bridge and desktop use `88e5a4a4090b6bb28d70a04432e29ae94f1248ad`.
Each Codex file change has its own message ID, paths, status and diff.
When the App Server sends `item/fileChange/patchUpdated`, the active
record refreshes automatically. If the patch changes, the client
dismisses the old approval card and declines that pending request.
The revision changes even when the edit falls outside the visible
part of a truncated diff.

The preview shows both paths of a move and counts lines in created and
deleted files. Each record covers up to 24 changes, 24 indexed paths
and 24 KiB of diff text. The summary flags these limits when reached.

## c23956e · 2026-12-21

The session, bridge and desktop use `c23956e5ad6a41e1ac7b9c90ff92fd1d9eb31c27`. The IDE supports model-specific reasoning efforts, in-memory clipboard images and per-conversation permissions.

## bd8164a · 2026-12-20

The session, bridge and desktop use `bd8164ac1bb456c8b68ff2a2a098612565d3f797`.
Ctrl+click copies an acknowledged terminal image. The local terminal reads
the desktop clipboard in input order for Ctrl+Shift+V and Shift+Insert,
including when WebKit provides no text for a screenshot.

## 3b432ec · 2026-12-20

The session, bridge and desktop use `3b432ec3aa36520dd083a17336cd077548c7a8e3`.
A plain click on a terminal image opens the system image viewer. The
desktop checks the active local session and acknowledged frame, then
exports the selected pixels to a private PNG.

## da5e74d · 2026-12-20

The session, bridge and desktop use `da5e74da15469f86096ccb936f1f2840cc077b97`.
When a fullscreen application deletes and resends the same PNG at a
different grid size, the engine can share pixels with a still-visible
frame. Each placement keeps its own bounds and identity. The existing
4 MiB retained-image limit still applies to distinct pixel data.

## 0641235 · 2026-12-20

The session, bridge and desktop use `064123578b5b0a16f020e19250f0055b1a7caa7d`.
The client groups consecutive Codex activities in one pass and updates
streaming exports incrementally. Terminal rendering also batches redraws
and keeps inline graphemes aligned in marked letter runs.

## f30e3a2 · 2026-12-19

The session, bridge and desktop use `f30e3a28704bbf0726ab9b374d2f475b056c90b6`.
The Codex IDE client reuses unchanged entries across streaming snapshots and
updates file links as assistant text changes. Derived links no longer count
against the source history budget. The core also batches PTY output and
reduces repeated work when replaying styled text and wide characters.

## 439052a · 2026-12-19

The session, bridge and desktop use `439052ac1ac1863375f0ed37a2331424a689d726`.
The shared Codex IDE client adds `model/list` + model/reasoning-effort selection,
root-confined `localImage` turn attachments, `thread/archive`, live reasoning
summary deltas and direct `poll(2)` wakeups on stdout readiness.

## 2188e91 · 2026-12-18

The session, bridge and desktop use `2188e919faef79d2169802bcae5e27cd7e9bab5c`.
The shared Codex IDE client hardens file-change approvals against literal ellipses,
preserves streamed command output on completion, reports auto-declined approvals
and server stderr tails, formats readable unified diffs, and adds thread refresh,
turn pagination, plan/token summaries and shared `:line:col` path parsing.

## 3840921 · 2026-12-18

The session, bridge and desktop use `38409216d9deb12fffcc985361fd8f810c624121`.
All five hosts share the local Codex App Server client. The Rust frontends
use a common projection for terminal conversations and Aether renders
the corresponding controls in its WebView.

## f8fb9be · 2026-12-18

The session, bridge and desktop now use `f8fb9be9b472da7a385d6d57cc4064a512f63fb6`.
The shared runtime preserves the reading position during live output and
provides fractional canvas motion. The bundled adapter source is unchanged.

## 91ce608 · 2026-12-17

The session, bridge and desktop use `91ce608389d699d0e922c08f05ccce138a4c40d6`.
The shared engine updates VT parsing, history capture and row reuse
during scrolling. The bundled host adapter keeps its original source
identity.

## ce0c8ad · 2026-12-15

The session, bridge and desktop use `ce0c8ad26a669ae86df76bb951d412e61f2c582f`.
Observed commands retain up to 256 KiB of parsed output. The engine counts
omitted UTF-8 bytes so Aether can label partial output and preserve the
original byte count in the execution journal.

## 6608099 · 2026-12-14

The session, bridge and desktop use `66080996d42cf3ef9ea005e9aa93e4ba47185434`.
This revision accelerates wide scrolling and numbered screen redraws and
preserves word boundaries across soft wraps. The bundled host adapter
retains its original source identity.

## fa340b2 · 2026-12-14

The session, bridge and desktop now use `fa340b281c4f09a49c36a3c3d8b0debb060f4b3b`. This revision aligns the
default dark palette with the terminal wire colors and updates word
selection for paths, punctuation and wide glyphs. The bundled host adapter
retains its historical source identity.

## 7012bef · 2026-12-12

The session, bridge and desktop manifests and lockfiles move together from
`1d427da` to `7012bef0a4ec66827f62b1167c6b5c3a9b8c0a60`. The pinned checkout
also supplies the native keyboard witness. No sibling repository is required
for the normal build. Run `python3 tools/check-host-bundle.py` and the Rust
tests for all three manifests. The bundle check runs `scripts/check-core-pin.py`
and compares the frontend revision with the desktop dependency. The adapter's
historical source revision stays unchanged.

The hosted terminal contract now answers the primary, secondary and anonymous
tertiary device attribute queries. `session/tests/archive_margin_copy.rs`
checks each possible input split and rejects malformed forms. The local and
helper keyboard adapters use shared report encoders for extended functions,
system keys, lock state and printable releases. See the [native checks](NATIVE-LOCAL-WEBKIT-SMOKE.md)
for byte-level verification. The sections below describe prior upgrades.

## Historical verification for 8d0c0aa

Validated against Aether import `49963b4da6b99ab49a410c25a7451bcce7888491` on
2026-11-14 UTC. The exact new engine revision is
`8d0c0aafa06468b3935712fa477a971bc3cd8eae` (formerly `2b37583`).

The two Git dependency declarations and three lockfile source identities change
together. No other dependency versions or adapter APIs change. Relative paths
remain src-tauri → ../bridge → ../session and frontendDist → ../web.
`scripts/check-core-pin.py` checks the core and crate path invariant in CI.

## Local repository verification

Executed in the actual Aether checkout with official Rust 1.100.0, using existing
workspace-extracted official Debian GTK/WebKit libraries for native compilation.
No system packages or sandbox settings were changed in this verification.

| Check | Result |
| --- | --- |
| Node contract tests | 60 passed |
| session tests | 57 passed (51 unit, 2 query/PTY, 4 shell contract) |
| bridge tests | 8 passed |
| Tauri command tests | 2 passed; mock window runtime with real PTYs |
| All three crates: fmt and Clippy, all targets, warnings denied | passed |
| Linux desktop debug build, locked dependencies | passed |
| Actual Vim PTY smoke | passed; 15 unsupported events remain |
| Shared pin/path guard and workflow YAML parsing | passed |

The Vim smoke checks alternate screen, rendering state after insert, bracketed
paste, application arrows, Chinese committed text, resize, scrolling/edit/undo,
exact saved content, quit and primary restoration. It is not a platform IME test.

The independent core candidate had also passed its 192 engine tests (including
seven documentation tests) before promotion. Those are separate from Aether's
127 tests; Aether CI runs its consumer tests, not the entire upstream core suite.

## CI and limits

The new workflow installs official Ubuntu dependencies on ubuntu-24.04, uses a
pinned Rust toolchain and commit-pinned official checkout/setup-node actions,
then runs the consumer tests, strict lint, real Vim PTY smoke and native build.
It grants only contents:read and does not publish artifacts or deploy anything.
The remote workflow run for each exact commit is the CI result; local success
must not be described as GitHub CI success before that run completes.

No native window, WebKit transport, pixels, Wayland, native clipboard or platform
IME acceptance is included. The local launch blocker remains the release WebKit's
compiled absolute subprocess paths, plus an independently observed read-only uid
map failure in a minimal bubblewrap probe. No attempt was made to bypass either.
A normal installed desktop with working sandbox facilities is still required for
GUI acceptance. Mouse encoding and delta budget fixes in the core do not imply
Aether implements mouse forwarding or delta-frame delivery.
