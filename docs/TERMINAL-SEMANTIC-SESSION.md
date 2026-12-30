# Terminal semantic session

Aether's Terminal tab uses one renderer for local and SSH terminal sessions.
Rust owns the PTY, parses its output and publishes structured cell updates.
The standalone `aether-terminal-host` owns remote PTYs and serves those same
updates across OpenSSH. Agent Workspace attachment remains integration work.

## Identity and attachment

- `open_shell` creates a random 128-bit session ID and returns it as 32
  lowercase hexadecimal digits. The `epoch` advances when the PTY is replaced.
- The `generation` advances when a view detaches or reattaches. Output ACKs,
  polling, history and terminal input require the current session, epoch and
  generation. `close_shell` targets the session and epoch so a close already
  requested for that PTY can finish if recovery rotates the view first.
- An explicit reconnect attaches from a full snapshot and has read-only authorization.
  Recovery from the current view preserves its input authorization and existing
  frontend safety locks. An uncertain input operation is never retransmitted.
- A lost recovery response can be retried using the previous attachment until
  the new snapshot is acknowledged. That retry returns the same generation and
  snapshot. The session ID identifies the PTY on its owning host.

## Snapshots and deltas

`poll_shell` returns an empty response, a `snapshot` with the full v3 cell frame,
or a `delta` with complete replacements for the changed rows and the current
cursor. A delta carries the exact acknowledged `base_revision`. A missing base,
layout or screen change, or a fully changed grid causes a new snapshot. The
WebView validates the identity, base, revisions, row indices, cell values and
cursor before replacing its current state. It acknowledges a frame after applying
and painting it.

The local desktop requests frame version 5 through `subscribe_local_shell`.
The registry's worker advances the PTY and sends frame and shell status updates
through a Tauri Channel. Each new stream starts with a full snapshot. Versions 4 and 5 carry the screen, wide-cell spans, full underline type and
color, and physical row wrap flags. The visible copy action uses the flags to
keep a soft-wrapped line together. The local Channel preserves bounded
Unicode clusters across PTY reads, including combining marks and wide joined
emoji. Cell spans currently follow the first graphic scalar in the cluster.

Local OSC 8 links use the same validated absolute HTTP(S) target policy as
Ember. Each Channel update carries the targets named by its rows. The WebView keeps
targets only while decoded rows reference them and rejects a changed target for
an existing ID within the same session incarnation. Ctrl-click resolves the
cell in the exact acknowledged frame under the current owner before asking
the desktop's default URI handler to open it. Hyperlink targets and terminal
cell text have independent byte budgets.

Version 5 also carries immutable image resources and per-row image slices. A
full snapshot includes every visible resource. A delta can reference a resource
in the exact acknowledged base. The WebView rejects missing resources and drops
a resource when its last visible slice leaves the current grid. Image IDs use
canonical decimal strings and share the session incarnation with hyperlinks.
The engine admits up to 32 raster resources and 4 MiB of RGBA per local PTY,
including resources referenced by retained history or immutable frames. The
local canvas displays static direct Kitty RGB, RGBA, and PNG transfers on both
screens. An image-capable local shell advertises `TERM_PROGRAM=aether-kitty` so
the Codex CLI can select Kitty graphics for sidebar image previews. The canvas
draws consecutive rows of a single image placement together to prevent
horizontal seams at fractional display scales. Gaps and overlapping images
interrupt the run. Terminal updates alongside an unchanged image redraw only
the image pixels in damaged cells.

The local history request uses the same Channel cell and raster types in a
read-only page. Each paint row carries its original archive anchor and the
UTF-16 copy boundaries of its cells. The history canvas paints the visible
rows plus a small margin. The canvas and copy field select the same text.
Ordinary history pages reflow at the current terminal width. A search result
keeps the original geometry of its immutable search window and selects the
exact match, including a bounded prefix across the next window. The stream
reports the oldest retained source row so clearing history or evicting a page
invalidates its Canvas and selection. SSH retains the text history response.

The WebView checks the 8 MiB encoded frame budget with a separate allowance for
canonical base64 image data. It validates the cluster, total text, grid and
raster budgets before applying the update. Frame revision, layout,
publication sequence and ACK use canonical positive u64 decimal strings. The
WebView compares them at full precision and validates the attachment, sequence,
frame and status. A visible stream can paint its first active frame or an
overdue update in a microtask. Frequent active updates race the next animation
callback against a display deadline. Passive-only updates wait for an
animation callback. The WebView paints before
sending `ack_local_stream` with the channel ID, sequence and frame revision,
when present. An idle healthy session sends a status heartbeat every four
seconds. A slow view holds one envelope in flight, which delays heartbeats
until the ACK is applied.

The visible WebView checks its monotonic clock every 2.5 seconds. It allows
20 seconds for subscription, switching to a 10-second silence limit as soon
as the subscription succeeds or a valid update arrives. A successful ACK
for the latest update also restarts that limit. If the event loop missed a
check, the first overdue timeout yields once to queued Channel callbacks.
Continued silence pauses output and locks input until snapshot recovery.

The worker keeps parsing and draining the PTY, then publishes the latest grid
against the acknowledged base. Local tab activation, attach and recovery can
negotiate Channel full snapshots and acknowledge their decimal revision before
opening the stream. A rejected paint frame recovers a full Channel snapshot
under a new attachment generation. A stalled transport can recover a v3
snapshot and continue polling if its counters fit. SSH retains its polling and
wire contracts.

The publisher keeps one acknowledged base and one in-flight frame. The coherent
recovery snapshot shares the in-flight frame where applicable. A grid permits up
to 128 rows, 256 columns and 32,768 cells. Each delta replaces at most one copy
of each row. The existing input queue is limited to 16 KiB. A detached local desktop PTY
can also drain under the same owner if there is no reader and no outstanding
raw or logical write boundary. Each turn reads at most 64 KiB and may send only
the parser's bounded protocol replies. It does not publish, acknowledge, or
resume input. If the writer is interrupted or its input boundary is uncertain,
the detached owner stops polling rather than sending more bytes; the PTY may
wait for kernel buffer capacity until a view reconnects or it is explicitly
closed. Closing Aether ends the local owner's attachment lifetime. SSH and
standalone helper retain their v3 request and frame contracts.

## Local history search

`search_local_history` uses the current attachment to search the shared engine's
primary-screen archive. It accepts a literal query of up to 128 UTF-8 bytes and
checks at most 64 source rows per step. Matching text uses the engine's copy
projection, including soft wraps and certified wide-character margin gaps. A
matching window returns its immutable text and UTF-16 selection range. A miss
advances the search without transferring the page to the WebView.

The search begins with the newest retained output. A search ID orders requests
within the current attachment, and the first result fixes an engine revision.
If output or geometry changes during navigation, start a new search. The
current selection remains valid in the displayed snapshot. Cancel stops the
next step, and a replacement attachment discards the old search.

## Raw input suffix ownership

The desktop form sends the same UTF-8 bytes (including its appended LF) through
local `write_shell`. The SSH host uses the same boundary for its raw write
request. A zero or short count retains the exact unwritten bytes for that view
attachment. Each retry must send that suffix explicitly. The runtime holds
terminal replies between an accepted prefix and its final byte. A successful
count records bytes accepted by the kernel. The form locks after an uncertain
receipt to prevent replay. Retiring a started prefix revokes input until close
and allows the PTY's output to keep draining.

## Two local shells (desktop only)

**New shell tab** adds a second PTY without a separate detach step. Selecting
an inactive tab uses `activate_local_tab`, which moves the reader under the
local registry mutex and publishes a full snapshot for a fresh generation.
The outgoing input lease is retired. A tab parked with confirmed, idle input
and healthy raw and logical writers may reclaim input after acknowledging its
snapshot. A locked, interrupted, or explicitly detached view cannot gain input
through this path. Only one tab owns input and resize authority at a time.

If the activation reply is lost, the same request retrieves the same pending
snapshot until ACK. If the ACK reply is lost, the WebView retries that exact
ACK. A tab switch never resends shell input from the previous view or starts a
duplicate PTY. After closing one tab, the remaining tab can be selected with
its parked grant. Tab processes and drafts live only in the current desktop
process.

**Split panes** places two local shells side by side in stable tab order. The
inactive shell contributes a read-only frame to the active Channel delivery.
The envelope uses the same single delivery credit for both panes. A dense
Channel with binary cell spans can negotiate preview deltas. Its acknowledgement
identifies each painted preview by layout and revision. A new binding or an
unconfirmed preview starts with a full frame when output changes.
Compatibility polling reads the inactive snapshot separately. Clicking the
inactive pane selects it through the same tab-activation and input lease path.
Only the selected shell accepts input and manual geometry changes.

The WebView profile stores a versioned shell layout with the tab count,
selected position, and split choice. Version one records open in single-pane
tab mode. After a desktop restart, **Restore shell tabs** creates fresh local
PTYs following the saved layout. An unconfirmed launch is discovered through
the live roster. If the second launch fails, the first remains available and
the saved layout survives for a later restart.

With the current view detached, select **Show retained local shells**. If
exactly one local shell exists, **Open second local shell** explicitly starts
one more writable shell without closing the first. Choose a retained local
number through the list for explicit view-only reconnect. Reconnecting
view-only does not grant resize or input authority;
ordinary Open won't start a new shell while any local shell remains. Use
**Close shell** on the view you intend to close. If an open response is lost,
list and choose the exact local shell; the app does not automatically open
another.

The list returns only owner-local epoch numbers, not attachment identifiers,
generations, working directories or history. It does not allocate a shell or
perform IPC against SSH. While a different view is attached, each inactive
write-idle PTY can still advance under the same owner. The two-entry scheduler
uses round-robin choice and at most one bounded detached poll per turn.

## OpenSSH transport

Build the helper on the Linux host with
`cargo build --locked --manifest-path bridge/Cargo.toml --bin aether-terminal-host`.
Run `aether-terminal-host serve` under the account that owns the PTYs. It keeps
the PTYs independently of individual SSH relays. The account's corresponding
relay command is `ssh -T host aether-terminal-host stdio`. OpenSSH supplies the
identity, host-key verification and encrypted transport. The service listens
on `$XDG_RUNTIME_DIR/aether/terminal.sock`, with `/run/user/<uid>` as the
runtime directory fallback. Both helper modes accept an absolute socket path
for a private deployment.

Enter an OpenSSH host alias or `user@host` in **SSH host** on the Terminal tab,
then select **Open SSH shell**. Aether uses the account's existing OpenSSH
configuration, keys and verified host key. **Recover output snapshot** opens
a new relay when needed and paints the recovered snapshot before sending its
ACK. Input resumes after this ACK if the session was writable and the old
input state was certain. **Detach view** closes the relay. **Reconnect view**
opens a read-only attachment, and **Close shell** closes the identified PTY.
Closing Aether closes its relay. The remote PTY remains with the owner until
explicit close or the inactivity timeout. While no relay is attached, the
owner continues bounded PTY reads and ordered protocol replies, retaining the
latest complete paint boundary for recovery. Status and paint ACKs do not
gate this background progress.

**Saved SSH shells** lists remembered PTYs after the entire application
restarts. **Reconnect view-only** authenticates with OpenSSH, checks the
remote owner instance, and displays a fresh snapshot before acknowledging its
new attachment generation. A saved view has no input or resize lease.
Aether keeps host aliases, owner instance IDs, session selectors and creation
times in a private catalog under its application data directory. A lost
connection leaves the catalog entry available for retry. If the matching
owner confirms the PTY has expired or closed, Aether removes the stale entry.
If the owner identity changes, Aether keeps the entry so the user can check
the SSH alias or choose **Forget saved shell**. A restarted remote owner starts
with a fresh session table.

An application launcher can set `AETHER_SSH_TERMINAL_HELPER` and
`AETHER_SSH_TERMINAL_SOCKET` to absolute paths on the SSH host for a private
deployment. Aether quotes these settings as separate remote arguments.

The relay sends one newline-terminated UTF-8 JSON request at a time. The owner
accepts protocol version `1` and a nonzero `request` number. It returns the
same request number and a `result` object with either `Ok` or `Err`.
For example, a client can open a 24×80 PTY with this request.

```json
{"protocol":1,"request":1,"command":{"kind":"open","rows":24,"cols":80}}
```

The open reply supplies the first attachment. Use `poll` and `ack` with that
attachment to apply the existing v3 snapshot and delta records. After a lost
connection, `recover` on a new SSH relay takes the old attachment and returns
the current full snapshot and a new generation. The same recovery can be
retried until its first snapshot ACK. Once the generation advances, the owner
refuses input, ACKs and close requests from the old generation. Explicit
`detach` followed by `attach_read_only` takes the stable session ID and epoch
and opens a read-only view. Terminal input and creation requests go to the
owner once per request. The caller treats an interrupted input or open as
uncertain and can recover an already identified session.

`identify` returns the owner instance's random identifier. A modern client
checks that identifier before sending a retained session selector and includes
it as `host` on later requests. The owner validates `host` before handling
the command so that a socket replacement cannot inherit a request tied to a
previous owner. Aether can still open a shell through older helpers for the
current desktop process.

The owner limits an account's service to four live PTYs and expires a session
after ten minutes without a successful request or PTY output. Each request is
bounded to 128 KiB and each reply to 16 MiB. The existing grid and input limits apply.
The socket directory and socket are private to the account. A lock serializes
owner startup, and a live endpoint keeps its socket during a competing start.

The cross-machine test starts a private owner on the designated host and
checks grid reconstruction, two lost SSH connections, stale generation
rejection, read-only attachment and PTY cleanup.

```sh
python3 scripts/test-ssh-terminal-session.py host /absolute/path/aether-terminal-host
```

The native Xvfb/WebKitGTK check drives the actual Terminal tab. It recovers
after a relay disconnect, exits and restarts the Aether process, verifies
output produced by the same remote PTY while Aether was closed, and checks
that a replaced remote owner cannot accept the saved session. It also checks
read-only attachment, clipboard output and remote cleanup.

```sh
python3 scripts/test-ssh-terminal-webview.py /absolute/path/tauri-terminal-lab host /absolute/path/aether-terminal-host
```

### Inline Codex history precision scrolling

The inline reader retains fractional row positions instead of accumulating wheel
pixels until a whole terminal row is available. A fractional viewport paints one
extra row, translates the history canvas and its selection overlay together, and
clips them to the original terminal surface. Pointer selection and reference
lookup use the transformed canvas rectangle. Reversing a gesture moves the
viewport immediately, including movements smaller than one pixel. Discrete wheel
steps use a critically damped spring based on elapsed frame time. The
first step immediately requests the retained page and advances up to
8.333 ms. A queued earlier browser frame cannot repeat that interval. Reversal replaces its pending
direction, while precision input, pointer selection and PageUp/PageDown cancel
the remaining animation. Hidden readers retain no frame callbacks.

History remains attached to its frozen frame while new PTY output arrives.
PageUp/PageDown continue to use the existing source-anchored history requests,
including retained-prefix rebasing. Leaving the reader restores the terminal
surface overflow and removes the history transforms.

`node --test tests/inline-history.test.js` covers fractional motion, reversal,
exact selection text, reference hit coordinates, clipping, streaming isolation,
paging, eviction and stale replies. Hardware touchpad pacing still requires a
physical desktop acceptance run.

The existing command toolbar shows the short command being read when its heading
has scrolled above the viewport and its output still covers the viewport top.
This button occupies the command-count slot and returns to the command start
through the normal revision-bound navigation. Its accessible name and tooltip
identify the command, and the other toolbar controls remain available. Showing
the heading again or switching panes clears the reading context.

Inline history wheel animation settles directly when the desktop requests
reduced motion. Hiding the document cancels pending animation, and showing it
again does not replay that movement.

### Local streaming critical path

The first visible Channel base is painted from a microtask following the IPC
callback, without an extra animation-frame wait. Subsequent bursts retain the
existing display/input pacing. Once active and passive frames are validated and
painted, the ACK is dispatched before status and toolbar updates, allowing the
backend to resume PTY drainage while those updates run. Each next envelope still
requires its native acknowledgement and a new Channel delivery. There is no
self-scheduling microtask stream or new repaint timer.

Repeated statuses with unchanged owner, presentation, transcript visibility and
newest completed command reuse the existing transcript presentation. Input state,
running controls, prompt restoration and mode transitions continue to update.
Reading context reuses the currently measured card, then binary-searches cards
in transcript order on a boundary crossing. Geometry is always read afresh, so
reflow and retention do not reuse stale coordinates.

The load regression delivers 64 acknowledged frames through separate event-loop
tasks, injects a key during the stream, checks exact paint-before-ACK ordering,
and confirms hidden output remains unpainted. A 4,096-card algorithm stress test
checks at most 14 card measurements at a boundary and one during steady reading.
The production retained command window remains bounded by its existing budget.

`scripts/terminal-stage-timing.js` can observe existing animation callback wait
and timestamp alongside Channel and Canvas events without requesting extra
frames. These timestamps distinguish JS scheduling from compositor submission.
Neither unit tests nor Xvfb establish physical GPU latency or high-refresh pacing.

### Visible local Channel pacing

A WebKitGTK 2.50.4 headless Wayland control reproduced approximately 32 ms
surface submissions while the GPU compositor was configured for 144 Hz. The
existing animation callbacks waited approximately 21–23 ms after Channel
arrival. Bypassing only the active Channel animation wait in a temporary
injection reduced observed submission intervals to approximately 7.2 ms, while
disabling WebKit's near-60-FPS preference did not improve the result. These are
software headless measurements and include tracing overhead.

Production keeps one acknowledged envelope and one optional active deadline.
It races that deadline with the existing animation callback, rather than waiting
indefinitely for WebKit's callback on visible output. A credible native GDK
monitor refresh rate supplies the interval, capped at 120 Hz. Unknown rates retain
the existing 16 ms budget. On slow displays input echo retains at most that 16 ms
interactive budget. Hidden output has no deadline and continues to wait for the
browser's animation callback. Either successful paint cancels the other path;
retiring the attachment cancels both. No timer recurs without new output.

Refresh metadata comes through the existing appearance receipt. GTK monitor
rate notifications, monitor geometry and topology changes, and Tauri window
events share one deferred inspection. Native getters run after window-event
dispatch. Only a changed value is sent to the main terminal window.

On Wayland a move between same-scale outputs may have no configure event.
With multiple monitors attached, the GTK frame clock checks after an existing
paint at most once every 250 ms. It requests no frames and runs no timer on
an idle window. A silent move while idle is reconciled when painting resumes.
The frame callback is invalidated when the window is unrealized. Destruction
also disconnects display and monitor subscription handlers.

### Wayland finger units

On the Linux GTK 3 WebKit host a smooth Wayland axis unit arrives at the
inline reader as four CSS pixels. Match this delivery only for trusted pixel
events on the native Wayland backend with the corresponding rounded legacy
axis value. This keeps precise scroll distances and does not divide discrete
mouse notches or line/page units. At scale one, ten finger pixels and one
mouse notch can both report an absolute legacy magnitude of 120. The real
motion test in jterm_core checks both and reverses each movement.

### Inline Codex conversation reader

When the local primary-screen session reports `inline_codex_history`, a
bounded recent-output reader can appear above the live terminal. English
and Chinese tool headings such as `• Explored`, `• Ran`, `• 已编辑` and
`• 已调用` form collapsed groups. Each summary counts commands, edits and
other activities by type. Expand it to read the original output. Branches
and diff lines stay with their heading. Ordinary paragraphs, questions
and fenced examples remain visible. Earlier groups and text selections
stay in place while the last answer grows.

This is a reading projection of actual history and grid text. It does not
send terminal input, acknowledge frames or replace the terminal canvas. The
original terminal and its native input stay below it, including approval
controls and full-screen interfaces. A detected approval, slash menu,
`@` completion list, `/model` picker or Ctrl+R history search gives the full
area back to the live terminal. Esc returns to the previous reading mode
even if the menu query remains in the composer.
The reader checks the whole live grid before clipping recent text and
checks again when an asynchronous history request finishes. It reads one
bounded history page, joins soft wraps, and retains the latest 160,000
UTF-16 units. Older output remains available in terminal history.

Relative file references and Markdown image destinations offer the existing
local file preview. The same folder authorization, explicit local-file
confirmation and attachment checks apply. The reader renders text through
DOM text nodes, never HTML from terminal output. It does not read arbitrary
absolute paths, fetch remote URLs or automatically open files. The reader
retires when the attachment changes or the session uses an alternate screen.
