# Native local-shell WebKitGTK smoke

Run **Desktop WebKitGTK acceptance** manually on Ubuntu 24.04. It also runs
when a push to `master` changes the native workflow, a driver script, local
terminal source, WebView source or any of the three Cargo lockfiles. It builds and hashes the exact
checkout’s Aether desktop binary and verifies that the embedded Aether page,
not MiniBrowser or a mock runtime, is under automation.

The official [Ubuntu WebKitWebDriver](https://manpages.ubuntu.com/manpages/noble/man1/WebKitWebDriver.1.html)
listens only on a temporary loopback port. Its native
[GTK binary capability](https://github.com/WebKit/WebKit/blob/webkitgtk-2.52.6/Source/WebDriver/gtk/WebDriverServiceGtk.cpp)
receives that binary directly. Tauri's first-WebView automation permission is
enabled only in the private test launcher environment. There are no product
config changes, proxies, elevated browser privileges, or sandbox overrides.
Authenticated Xvfb and a private D-Bus session isolate the test, and the app
has an empty HOME, XDG directories and fixed shell fixture paths.

## Native keyboard oracle

After building the desktop, keep the real `jsh` on PATH. The adapter finds
`tests/terminal-family/native_keyboard.py` in the pinned Cargo checkout
using offline metadata. `--core PATH` overrides the checkout for local
development. Each invocation needs a fresh output directory and starts a
private Xvfb or headless Sway. The unmodified witness checks the bytes
delivered through the actual PTY. It records binary, driver and vector
digests along with the completed cases in `report.json`. The adapter uses
a new HOME, state host and clipboard on that private display.

```bash
app="$PWD/target/release/tauri-terminal-lab"
evidence=$(mktemp -d)
python3 -B scripts/test-native-keyboard.py "$app" "$evidence/x11-block"
python3 -B scripts/test-native-keyboard.py "$app" "$evidence/x11-layout" --mode unified --suite layout
python3 -B scripts/test-native-keyboard.py "$app" "$evidence/x11-paste" --mode chat --suite paste
python3 -B scripts/test-native-keyboard.py "$app" "$evidence/x11-refusal" --mode terminal --suite paste-refusal
```

The default suites exercise function keys, system keys and printable key
releases. The layout suite uses X11 `setxkbmap`. The paste suites verify
ordering and the adjacent Return after a clipboard refusal. X11 needs
Xvfb, xdotool, xmodmap, setxkbmap, libXtst and xclip. For Wayland use the
`native-keyboard` and `native-ime-client` built by the **Prepare Wayland
compositor clients** CI step. Set `clients` to their containing directory.

```bash
python3 -B scripts/test-native-keyboard.py "$app" "$evidence/wl-chat" --mode chat \
  --wayland-keyboard "$clients/native-keyboard"
python3 -B scripts/test-native-keyboard.py "$app" "$evidence/wl-ime" --mode unified \
  --wayland-keyboard "$clients/native-keyboard" --wayland-ime "$clients/native-ime-client"
```

## Local workbench and IDE

The [default workbench smoke](../scripts/test-workbench-webkit.py) starts
from the Cargo build directory with a real jsh on PATH. It isolates the
system data search path so an installed workflow cannot hide a missing
example in the source checkout. It checks the grid reported by `stty`
across display modes, workflow preview, foreground interrupt and return
to the original shell. It also checks the sidebar, dock resizing, focus
after switching tools, local draft recovery and an explicit reconnect
after reload. A loopback provider holds a partial reply until the test
cancels it. The sidebar must leave the running state without a manual
refresh. When xclip is available, both message and code copies are checked
against the exact UTF-8 bytes in the isolated X11 clipboard. Private SSH
and Docker stand-ins record the exact argv of a remote shell tab. The smoke
also verifies indexed shortcuts, review cancellation, invalidation of a
changed host, and returning to the same local PID. With no local tab, it
opens and closes the same profile twice in one window and checks that
each launch has a distinct process that exits on close. See the
[workbench test commands](WORKSPACE-PARITY.md#验证).

The custom shell check uses the real Ctrl+Shift+T chord to open one
jsh tab in Chat mode. It checks that Close is available after the last
keyboard receipt and that the original custom shell PID resumes.

The same private provider holds each Shell Agent reply until the test
releases it. The test rejects a proposal with feedback, edits a replacement,
checks that the command stays idle until Enter in jsh, then verifies the
original shell PID. A follow-up checks that local edits stay private. It
also checks cancellation, explicit retry, reset and closing a pending task.
The local output excerpt must reach exactly one opted-in request. A separate
test lets the native dialog cancel by default, then explicitly submits the
edited line once. The same dialog protects single-record replay and edited
corrections. The harness checks a local Git typo, an edited suggestion,
default cancellation and one confirmed delivery. A repeated command is
also compared with its predecessor, including the report on the clipboard.
A reverse drag across four regions exercises selection replacement with
Unicode captures. The test checks the exact copied multiline result, invalid
pattern recovery, a single-line insertion and a further edit before Enter.

The startup case holds a second private jsh behind a gate until WebDriver
has sent 105 keystrokes, including Return, then waits a further 1.25 seconds
before starting the real editor. It requires the complete command card
and exactly one expected line in a new file. A native test separately
detaches the owner while a key is waiting and checks the raw Return byte.

With `--restart-only` the workbench test opens new processes on the same
isolated HOME. It checks theme preview and reset against actual canvas
pixels, ASCII companion placement, tab privacy, opt-in reminders and
volatile replies, manually saved Shell Agent tasks, missing prompt authority on
resume, and consecutive interactive Vim exits on the same jsh PID.
With xdotool it also cancels and then saves the native AI settings dialog.
The mock checks the saved loopback address, model, temperature, token limit
and absence of Authorization on the one explicitly submitted turn. The
test verifies that the metadata is private and the choice survives restart.
`test-two-local-webkit.py --ide-only` covers standalone project and file
launch, canceling close with unsaved edits, WebView reload and saving
through the original Vim. The full `--vim9` path also checks wide glyph
pointer placement, scrolling, search, diagnostics and the native chooser.

The Unified journey selects real outputs across pane switches. It checks
signal outcomes, slow commands, filtering with context, multiple matches
on one Unicode line, a private tab excluded from workspace search,
dragging a range on the timeline, comparing, removing and undoing,
copying across command and output regions, Quick Select, and the original
process identity after a cross-tab drag. The long output journey exercises
the 64-record limit and verifies that frozen exports survive eviction.

The smoke clicks the actual local shell controls, then types fixed commands
through WebDriver. Each owned local shell must show its own structured marker
and a distinct color in the actual WebKit canvas backing store after receiving
its frames over the native Tauri Channel. A subsequent
PTY update changes one row's color without disturbing the original marker or
background, and the change survives reattaching to that shell. The test
checks that an ambiguous roster preselects neither shell and disallows a third
open, switches both attached views from the roster, checks isolated drafts and
disabled input and resize, and verifies that no draft command executed. It
closes both selected local shells and waits for each distinct recorded direct-child
identity to disappear. WebDriver closes the session; the launcher also owns
bounded process-group cleanup.

The writable-tab journey opens two new local shells through the tab controls.
It submits input after switching in each direction and after closing a tab.
Each write comes from the same recorded child, drafts stay with their shell,
and closing the last tab reaps the surviving child.

The split journey checks two side-by-side Canvas surfaces, presents new output
from the inactive PTY, changes only the selected PTY's geometry, and transfers
keyboard focus to the other shell. Frame colors and PTY identities remain
distinct through the focus transfer.

Run the driver with `--shell-chrome-only` to verify the default terminal
layout and its shortcuts. It compares the resized canvas grid with `stty size`
from the live PTY, creates and reorients a split, cycles tabs, searches PTY
history, copies selected terminal cells into the native clipboard, and runs
a command palette action using the keyboard.

The active-drag case holds a physical WebDriver pointer on the primary Canvas
while the owned shell writes DECSET 1049. The test observes the new Canvas
pixel and cleared selection before releasing the pointer, recovers a full
alternate snapshot and verifies the original primary pixel after DECRST 1049.
The normal journey runs this over the native Tauri Channel. The
`--shell-chrome-only` journey also replaces one Channel delivery with an invalid
envelope and uses the real recovery control to repeat the case over v3 polling.

To exercise the application matrix, add
`--family-probe /path/to/jterm_core/tests/terminal-family/alternate/in_window.py /tmp/aether-tui-cases.json`
to the shell chrome command, using a fresh output path and the checkout at
Aether's pinned core revision. Install Vim, Neovim, less, htop and tmux for
the application user. The probe runs in the active Aether PTY and writes
per-case results, including the `less -X` control. The X11 workflow uploads
the JSON receipt as `aether-x11-v3-tui-cases`. It installs the exact terminfo bytes exported
by the built `aether-terminal-host terminfo` at
`/usr/share/terminfo/j/jterm-256color`, matching the Debian package.
The driver also creates a private terminfo directory from the sibling helper
when available. It looks up any missing TUI executables on the caller's PATH
before constructing the private PATH. After the narrow-window gestures it
expands the window and verifies the PTY grid with `stty size` before running
the probe.
Unpackaged and standalone SSH launches fall back to inline terminfo for
ncurses. Neovim also needs a file-backed entry. A private install can place
the helper's bytes at `$dir/j/jterm-256color` and include `$dir` in the
terminal host's `TERMINFO_DIRS`; keeping an empty path component preserves
the system defaults.

The history journey searches text produced by a real PTY and selects the
newest matching text in the native textarea. **Older match** reaches a prior
history window, and searching the same term in the other shell finds no match.
Up and Down recall distinct case and regex settings for the same query and
return to an unfinished Unicode draft without changing the displayed snapshot.
The completed-command fixture checks Alt+Up and Alt+Down for scope and flags,
using the native virtual keyboard on Wayland.

`scripts/test-history-selection-webkit.py` opens a real local PTY. On X11,
it checks that Ctrl+Shift+F leaves the wide inspector docked and keeps the
focused query visible when opening or resizing to a narrow window.
It selects 13 consecutive archive matches with F3, then retraces all 12 steps
with Shift+F3. It checks each selected row number and verifies that the
24 further replies reference the first page. The byte counts measure
`JSON.stringify` of the replies received by WebKit, excluding transport
framing. Ctrl+End and Ctrl+Home must select the oldest and newest archive
rows, report the exact total and skip intermediate projections. The query
shortcuts toggle whole-word matching, case and regex, with exact selection
of the original text. Alt+Enter must expand the correct occurrence of a
repeated word into its surrounding archive and preserve F3 navigation.
The fixture then drags across styled rows, changes the terminal
width while live output continues, pages back and checks the system
clipboard twice. Alt+PageUp and Alt+PageDown must reach the first and
latest retained rows in both views while preserving focus. The raw PTY
accepts only status replies throughout these jumps. Use an unbundled debug
build and a fresh output directory.

```sh
app="$CARGO_TARGET_DIR/debug/tauri-terminal-lab"
xvfb-run -a -s '-screen 0 1600x1200x24 -nolisten tcp' dbus-run-session -- \
  python3 scripts/test-history-selection-webkit.py "$app" \
  --sha256 "$(sha256sum "$app" | cut -d ' ' -f1)" --backend x11 --output history-x11
```

For Wayland, start the command at `dbus-run-session` with `--backend wayland`
and another output directory. The script starts its own headless Sway
session with Xwayland disabled and uses `wtype` for the function keys.

For rapid key presses, add `--sparse-keys` with a fresh output directory.
The PTY writes 65,536 colored lines with one match every 4,096 lines.
After a terminal status reply confirms the output was processed, the driver
presses F3 eight times without waiting between matches, then retraces those
steps with Shift+F3. It checks all 16 trusted key presses, the exact reply
order and the selected line numbers at both ends.

For keyboard browsing, use `--page-keys` with another output directory.
The same 65,536 colored lines seed the archive. Opening History must
focus the grid. The driver holds the first real Page Up reply while it
presses Page Up and Page Down and starts continuous output in the PTY.
It checks the source row after the reversal, the next step without a
second read, and a Page Down past the old window edge after at least
35 terminal status replies. Neither the horizontal scroll position nor
the panel around the grid should move.

For the same archive across a tab switch, add `--parked-zoom` with a
fresh output directory. The test pauses four pixels into a 24-pixel
row, closes History and switches tabs. Output continues in the first
shell while the second increases the font and splits the workspace.
On return, the test holds a real reply at 80 columns while enabling
**Fit terminal to pane**. After the PTY reports its smaller width, it
releases the reply and checks that WebKit reads the archive at the new
width. The first pane must show the same archive source five
pixels into the new 30-pixel row. The terminal must be narrower and the
same row must stay at the top through at least three more status replies.

The workbench restart journey also edits a palette under a new Unicode name.
It checks the 19 colors, invalid hex rejection, cancellation, private file mode,
duplicate refusal and that live Canvas pixels change only on explicit Apply.

`scripts/test-ssh-history-webkit.py` runs the history journey against two
independent SSH PTYs. The archive buttons must jump to the earliest page
and return to the bottom of the newest page with the grid focused.
On the second SSH PTY the fixture clears history, verifies an empty page,
then writes 10,560 numbered rows. The first and last retained row numbers
must differ by exactly 9,999 after the archive rolls over. Page Down
from the first window and Page Up from the last window must each cross
an archive boundary with the expected row number and the grid focused.
The `sparse_search_requests` pair counts the native
search replies needed to find the oldest numbered row and to confirm
an absent query in a 4,200-row log. It verifies acknowledged pages through
the SSH relay, Unicode whole words including combining marks in the native
canvas and both jump buttons. It copies a regex match from its surrounding
rows using **Show context**. It reads
the system clipboard after copying and checks that the
active SSH view retains its own archive when switching through local and SSH
tabs. Pass the desktop executable and its `aether-terminal-host` helper.
For a compatibility run, pass a helper that supports projected history v1
but predates the navigation capability and add `--legacy-navigation`. That
run requires full page replies, disabled jump and whole-word controls, and
working search, copy and tab isolation.

`scripts/test-terminal-preferences-webkit.py` verifies font repaint and input
geometry, then restarts the same private profile to check that a configured
shell and scrollback are applied to new local PTYs. Pass `--binary`,
`--sha256`, and a fresh `--output` directory. Both fixtures support
`--backend wayland` in a private D-Bus session. On X11,
`scripts/test-safe-mode-webkit.py` checks a clean WebKit profile and fresh
plain shell while keeping an existing profile intact. It verifies that the
saved-host controls and native library access are disabled. Pass the desktop
executable and run it under authenticated Xvfb.

`scripts/test-close-marked-tabs-webkit.py` checks grouped running-work review,
Cancel, exact child cleanup and a pinned writable survivor. Pass `--binary`,
`--sha256`, and a fresh `--output` JSON path. The jsh journey in
`scripts/test-clear-command-blocks-webkit.py` checks clear, undo with a newer
completion, and a restart after clear at the same completion cursor. Pass
the desktop, its helper, `--sha256`, `--jsh`, and an `--output` directory.
Both scripts support `--backend wayland` in a private D-Bus session.

`scripts/test-command-block-search-webkit.py` completes commands in a real jsh
PTY and checks multiple hits on one output line, Rust regex, Unicode whole
words, search scopes, and failed and bookmarked filters. It verifies the
selected text and checks that the search retains the same shell and attachment.
Pass the desktop, its helper, `--sha256`, `--jsh`, and `--output`. Use
`--backend wayland` to test the same journey in a private Wayland session.

`scripts/test-command-history-load-webkit.py` uses the same launcher and
arguments. It seeds the disposable profile with 2,000 long commands in
distinct directories, then runs five commands in jsh. Four produce 1,250
lines each. The test opens history with `Ctrl+Shift+H`, checks that both
ends of the page stay visible on keyboard jumps, and narrows the list to
one exact record. It checks the complete command and path in the F4
preview and selects the last directory in the native menu. It then holds
the second native history reply while the user types a query, presses
Down three times and presses F4. The `pending_history` result records
one read, four trusted keys on the empty list and zero insertions.
The preview must show the exact third command and directory, and
Escape must return to the same visible match.

The same session opens completed-command search with `Ctrl+Shift+G`.
It checks the 500-result limit, selects 24 matches, wraps back to the last
one and verifies the output text, line, column and query focus. It also
types a query and three navigation keys in a single WebDriver request.
The `typed_down`, `typed_up` and `typed_f3` samples must reach matches 3,
498 and 3. The shell completion cursor and empty draft must stay unchanged.

The test measures the number of rows per page in Shell and Block. Pressing
`Page Up` and `Page Down` must select the expected occurrence with no new
scan. The test checks the final rows of the compact Block list after
`F5`, reopening the search and returning from a second jsh tab. A separate
output selection must survive the refresh.

Run on an isolated Linux test machine with WebKitWebDriver, a private
loopback interface and the local SSH fixture dependencies. Point `bin` to
the directory containing both built binaries, and put jsh on PATH.

```bash
app="$bin/tauri-terminal-lab"
helper="$bin/aether-terminal-host"
digest=$(sha256sum "$app" | cut -d' ' -f1)
evidence=$(mktemp -d)
args=("$app" "$helper" --sha256 "$digest" --jsh "$(command -v jsh)")
xvfb-run -a -s '-screen 0 1600x1200x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-command-history-load-webkit.py "${args[@]}" --output "$evidence/x11"
dbus-run-session -- python3 -B scripts/test-command-history-load-webkit.py \
  "${args[@]}" --backend wayland --output "$evidence/wayland"
```

In `result.json`, `lastChangeMs` runs from the first trusted key event to the
last list or status mutation. `maxFrameGapMs` measures animation frame gaps.
`scans`, `inserted` and `blockAttributes` count native block searches, list rows
added and attribute changes in the command panel. Compare repeated runs of
the same backend and build profile under similar load. Timings include
WebDriver input pacing and have no pass threshold.

`scripts/test-workspace-block-search-webkit.py` takes the same arguments
and a fresh output directory. It creates five commands in each of two
local jsh tabs. Each match occurs only in output. The test types a query
and three Down keys together, then holds real refresh replies to test
`Ctrl+Down`, an early Enter and two Down keys in the result filter.
The four selections must reach positions 4, 6, 6 and 3. The first three
lists contain ten rows, and the filtered list contains five. Only a
fresh Enter may switch to the other tab and select the exact output.
Both shells must retain their original completion counts.

`scripts/test-command-output-position-webkit.py` takes the same arguments
and uses two local jsh panes. With the command list at its end, Page Up
inside a long output must change the toolbar to History. The test returns
to the final line with Live in Block and Ctrl+End at the prompt in Chat.
The Wayland run uses wtype in the private compositor for the shortcut.
It then scrolls a plain Block output and a colored Chat output with Page
Down, switches panes and checks the pixel positions.
Splitting the window changes the line breaks in both outputs. A mix of
short and long lines lets the test verify which source row is visible
without using Aether's own position calculation. The test also finishes
a command in the background, checks the unread count and returns to Live.

`scripts/test-command-block-navigation-webkit.py` uses two real jsh PTYs to
verify completed command order, failed command boundaries, bookmark wrapping,
and the selected block's output edges. The test checks that each pane keeps
its own retained records, attachment and unsent text. Pass the desktop, its
helper, `--sha256`, `--jsh`, and `--output`, with `--backend wayland` for the
Wayland journey.

`scripts/test-command-batch-review-webkit.py` uses real jsh panes to check
chronological review, complete clipboard bytes, explicit editable insertion,
and stale receipt rejection. It holds both the Aether draft and live editor
draft in separate checks. Pass the desktop, helper, `--sha256`, `--jsh`, and
`--output`. Use `--backend wayland` for the Wayland run.

`scripts/test-pane-groups-webkit.py` checks independent mixed and local
workspace tabs, remembered focus, divider ratios and a parked singleton. It
restarts under the same private profile and opens the saved groups through the
explicit Restore action. The witness verifies fresh local PTYs and the same
retained, read-only SSH PTY. Pass the desktop and helper, `--sha256`, a fresh
`--output` directory, and `--backend wayland` for the Wayland journey.

`scripts/test-ssh-group-reload-webkit.py` interrupts a private SSH session
during IME composition, then uses the native Recover control and one-use
handoff. It checks the retained tab groups, exact PTY identities, draft
placement and denied input on the parked SSH tab. It also checks pruning an
absent parked actor. Pass the same artifact arguments as the pane-groups test.

`scripts/test-workspace-group-actions-webkit.py` exercises tab-owned names,
pinning, marks, ordering and a grouped close across local and SSH PTYs. It
checks the running-work review, cancellation and exact cleanup while a pinned
tab remains writable. Run it with the desktop and helper from the same build.

`scripts/test-title-privacy-webkit.py` checks active and parked title masking,
picker results, the close review and explicit reveal after native restart.
`scripts/test-window-opacity-webkit.py` checks GTK readback, shortcuts and
restart. On supported displays it changes a real compositor background and
compares pixels inside the window at 50% and 100%. Plain Xvfb exercises the
unsupported X11 message. Run `xcompmgr` on the private Xvfb display to exercise
X11 compositing, or use the fixture's Wayland mode with Sway and `grim`.

The restart journey closes the desktop with two writable tabs and the first
selected, waits for both original child identities to disappear, and launches
the same binary in the same private profile. **Restore shell tabs** opens two
fresh writable PTYs, restores the split, and selects the first tab. Both new
child identities are distinct, the old draft stays out of the restored view,
and explicit close reaps both children. With the jsh fixture, both X11 and
Wayland verify that the second tab restores as a jsh with Terminal Chat
selected and Workflows available at its prompt.

`scripts/test-layout-cwd-webkit.py` expands the restart journey to eight mixed
plain and jsh panes, each with its own working directory. It checks the actual
shell directories before and after restart, the saved split tree, and the jsh
history identities. It also removes one saved directory and verifies that
Restore starts zero PTYs and keeps the checkpoint. Put a real jsh on `PATH`,
then pass the desktop executable, its `--sha256`, and a fresh `--output`
directory. Use private Xvfb for the default X11 journey or pass
`--backend wayland` inside a private D-Bus session.

Add `--jsh /absolute/path/to/jsh` to the driver invocation to include the
command-block journey. The isolated application PATH resolves that executable
through the normal Aether launch path. The journey exercises the real jsh OSC
133 markers, plain-text copying, hidden-input isolation, Vim on the alternate
screen, and session-local records while switching split-pane focus. It
requires Vim and uses the same WebKitGTK driver, private display and exact
binary as the rest of the smoke.
It recalls a command into the editable jsh prompt, appends another expression
before submitting, and checks that a foreground process waiting for hidden
input receives only the explicitly typed reply.

The same option activates the Terminal Chat journey. It switches the view
around a partially typed command, checks that Send reaches the existing prompt
once, and verifies the renderer, shell PID and working directory across the
switch. The test also covers automatic completed cards, hidden foreground
input, Vim's alternate screen and writable fallback for an ordinary shell.
The workflow builds a pinned jsh fixture for X11 and Wayland. The Wayland
driver's `--jsh` option additionally verifies that Send stays disabled during
native composition and that the committed Unicode reaches the PTY once on Send.

The jsh fixture also loads its workflow library from private TOML and YAML
files. It verifies that user configuration takes precedence over the additive
override, checks tag search and required and default arguments, and edits the
rendered line in the same PTY before pressing Enter. Switching tabs dismisses
the form for the previous attachment. The X11 and Wayland journeys also search
completed command cards and select the exact text after a non-BMP character
in the captured output. They bookmark that card, switch away from its tab and
back, remove and re-add the bookmark, and verify that retention eviction clears
it from the bookmarked-only view.

Add `--companion-daemon /absolute/path/to/jcompaniond` to the Wayland driver
with `--jsh` to run the Eva journey in a private daemon profile. Run the
driver under `xvfb-run` so Sway can use its X11 output backend and provide
presentation feedback. Sway disables XWayland and Aether itself uses native
Wayland. The driver observes
the native GTK slot through AT-SPI and checks the coordinator's presentation
and retirement records. Aether uses `wp_presentation` feedback for the
exact Wayland surface commit. The journey sends successful and failed commands
through two real jsh PTYs, switches the split, closes the first tab, and
verifies that the surviving tab starts with fresh feedback. Closing the native
window waits for the same body token to be retired. The desktop workflow
uploads the desktop and daemon hashes with the journey result.

To run the same journey on X11, build JWM with `backend-x11rb` and pass the
three fixture executables. The test starts JWM with software GLX compositing
on a private Xvfb and checks its extended frame timing. Repeat with
`--without-frame-feedback` to verify that jsh stays usable while the shared
body remains unplaced. `--peer-forge /absolute/path/to/forge` also verifies
the same Eva identity moves to Forge and back, with both previous tokens
retired before the next host presents it.

Run the X11 journey with `--work-card` to verify native selection review,
offline replies, local task watches, memory approval, draft retention and
layout at 360, 720 and 1280 logical pixels. With a debug coordinator,
`--work-card-handoff` uses its fixture provider and verifies a reviewed
suggestion becomes a saved draft in the native task composer.
`--work-card-code` uses a fixture reply with a code fence and verifies that it
starts collapsed, preserves literal markup and indentation, and copies the
exact code through the native clipboard.
`--work-card-project` adds a saved Mission, verifies its exact native task
link, rejects a fabricated choice and checks that new command facts enter the
selected scope. It verifies the pending-task count, checks that the task is
visible only in its current project, and opens the existing task detail without
acquiring native control. It rejects fabricated and stale navigation tickets.
The same journey selects the current task, current project and global memory
sources independently, waits for Eva to confirm them, then clears the sources.
`--work-card-pending-badge` saves a local native draft and verifies that the
badge updates before the card has been opened. Use `--proactivity` with
`--work-card` to verify both temporary suggestion controls while an explicit
task finish receipt remains available. Use `--gdk-scale 2` for integer scale
and `--gtk-ime` with `--work-card` for GTK
Unicode preedit. `--idle-sample 600` measures the Aether process while its window
is idle. Repeat with `--without-eva` for the paired baseline.

`--work-card-layout` also checks the fitted terminal and the right rail at
1480 logical pixels. A split forces the full-width card when its active pane
would have fewer than 80 columns. The keyboard journey checks both send
shortcuts, a multiline draft, the original terminal focus and scroll position,
and an older conversation entry while a new reply arrives.

Use `--key-to-pixel /path/to/jterm_core/scripts/terminal-performance/terminal-key-to-pixel.py`
with `--input-samples 150` to measure XTEST input to real pixels on a live
120 × 40 Aether terminal. The driver confirms the native canvas dimensions,
then the shared witness checks the actual PTY grid before and after the run.
Repeat in a fresh Xvfb session with `--without-eva` and keep the same executable,
JWM, display size and renderer. Both input and idle measurements disable the
private JWM status bar and use software GLX. Input results retain each interval
and the p95. The observer accepts GTK input focus in a verified child of the
top-level window. Idle results retain the Aether host's PID, executable hash
and raw CPU ticks. Stable descendant CPU readings are reported separately.

```sh
xvfb-run -a -s '-screen 0 1600x1200x24 -nolisten tcp' \
  dbus-run-session -- /usr/bin/python3 -B scripts/test-x11-companion.py "$desktop" \
  --daemon "$jcompaniond" --jwm "$jwm" --jsh "$jsh" --output "$evidence"
```

With Sway installed, the Wayland work-card test checks 360, 720 and 1280 logical
pixels on a 150% output. Its receipt records the compositor scale, WebKit backing
pixel ratio and `wp_presentation` feedback.

```sh
xvfb-run -a -s '-screen 0 2380x1800x24 -nolisten tcp' \
  dbus-run-session -- /usr/bin/python3 -B scripts/test-wayland-ime.py "$desktop" \
  --companion-daemon "$jcompaniond" --jsh "$jsh" --eva-work-card --scale 1.5 \
  --output "$evidence"
```

Add `--eva-two-outputs` to the Wayland command to create a 100% output beside
the scaled output. The fixture moves the same window to the second output and
back, checks the WebKit backing scale and draft each time, then verifies the
exact native retirement receipt. The two outputs run in nested Sway on Xvfb.

Build the native desktop from the Aether checkout using its published core pin.

```sh
python3 scripts/check-core-pin.py
cargo build --locked --manifest-path src-tauri/Cargo.toml --bin tauri-terminal-lab
```

Use `--inline-history-only` for two real PTYs with 4,096 numbered rows each.
The fixture uses a private copy of `/bin/cat` as the foreground agy process
and feeds it from a FIFO. It checks the first visible row in each pane after
background output, switching tabs and resizing. Typing and clearing the
archive must release the reader. No agent account or network is needed.

```sh
xvfb-run -a -s '-screen 0 1600x1200x24 -nolisten tcp' \
  dbus-run-session -- /usr/bin/python3 -B scripts/test-two-local-webkit.py \
  "$desktop" --inline-history-only
```

In a private Wayland compositor use the same Python command with
`--backend wayland`. To cover the Codex CLI too, run
`scripts/test-workbench-webkit.py "$desktop" --jsh "$jsh" --codex-history "$codex"`
in Xvfb with `xclip`. This opens the CLI in an isolated home, switches
away and back, and checks 16 clipboard selections in four views without
submitting a prompt.

Add `--notebook` to select an actual local `.jtnb.md` input through the
WebKit file control and verify its exact SHA-256. Before any cell runs,
the journey tests case-sensitive Find and jumps between matching cells.
It then runs a shell fence, checks separate stdout and stderr and exit code 17,
then stops another fence after partial output arrives. It checks the
stopped process group's child never writes its delayed marker and reopening
the same selected file leaves every cell idle.

Add `--output-review` together with `--jsh` to compare two completed local
PTY blocks, generate enough new commands to evict both original blocks, then
download the frozen Markdown and JSON. The fixture reads both files and
checks the original revisions and diff after eviction.

Add `--vim9` with Vim 9, `xdotool`, ripgrep and the Python AT-SPI bindings installed
to select a real file in the GTK chooser. The fixture verifies the entered
path and activates the dialog's Open button through its accessibility interface.
It checks authenticated Vim9 Canvas painting,
edits that file through the buffer view and the fallback PTY, checks exact
Unicode bytes after native saves, and verifies Vim exits and its view clears.
It then closes the reopened Vim's GUI channel and saves through the same
editor's live terminal to verify the automatic fallback.
The same fixture navigates a project tree and a UTF-8 byte column, splits a
window from Vim's palette, searches into quickfix, observes build output and
exit code 7, and stops a running build. It also selects a text preview, rejects
a different file with the same basename, then opens the matching snapshot in Vim.
It samples distinct plugin popup and completion-menu colors from the native
Canvas, dismisses the popup, and verifies the chosen completion in Vim's buffer.

Use `--vim9` with `scripts/test-wayland-ime.py` to run the workbench on a private
Wayland compositor with XWayland disabled. The fixture checks one native
input-method commit, severs the Vim bridge, and checks the process identity
and PTY before saving from the live terminal. The workflow preserves its
`result.json` with the app binary digest.

Add `--workspace` to include the shared CLI Workspace journey. It starts the
embedded protocol-2 host with an isolated schema-6 SQLite directory, two
synthetic provider-history files with the same native UUID, and a controlled
local provider script in a real PTY. An existing embedded terminal holds the
lease first. Aether sees the conflict, attaches after release, and displays the
same provider output. The journey verifies explicit detach, closing the app
while attached, and reopening that same provider. The fixture splits a wide
cursor-position query across the legacy detach and checks that the Host
answers once before Aether attaches. It also checks the live query and reviewed
bracketed paste byte for byte. The final marker must appear with the exit
receipt.

The source-qualified CLI removal check uses two entries with the same title
and provider UUID. It cancels once, confirms removal of the idle source, and
refreshes the catalog before reattaching the still-running provider. It
compares both fixture transcripts byte for byte and emits
`PRODUCT.CLI.001.NATIVE.001` with the display backend and desktop SHA-256.
`--workspace-only` runs this journey independently. For native Wayland,
use `--workspace-only --backend wayland` with a private compositor, an
active keyboard seat, and its socket in `WAYLAND_DISPLAY`.

Add `--api-chat` to run an API conversation against a private loopback
streaming provider. The real Workspace host acknowledges a multiline draft,
rejects a competing controller, a stale draft save, and a duplicate
submission while the first request streams. Reopening Aether recovers that
same stream and the newer saved draft. The fixture releases the stream,
reads the completed exchange from SQLite, and checks explicit cancellation
and draft restoration on a second submission.

Add `--native-task` for the scoped native Codex approval journey. It requires
a working user systemd manager with delegated cgroup support. It uses a
disposable Git repository, a deterministic local app-server fixture and the
real Workspace native runtime. The test closes Aether during a pending
approval, reopens the same task, verifies one explicit decline passed to the
provider, releases the scope and reads the isolated worktree diff. It starts
the separately authored verification command, reopens during the running
verification without executing it twice, and checks that a worktree change
after inspection blocks acceptance. A fresh verification and inspection lets
the host accept the task. Aether reopens the same completed task.
The fixture then saves and reopens task context, checks shared revision
conflicts and redaction, and previews a Codex handoff. Opening the draft
preserves the source task and waits for separate consent and start. The
second scoped provider receives the reviewed text in its own worktree.
The follow-up has no verification recipe. Its human acceptance rejects edits
made after the first inspection and persists after inspecting and accepting
the changed worktree.
The Mission journey links the exact native worktree and run, rejects a stale
plan edit, inspects real local Git evidence, freezes the observed clean
candidate and retains the older verification as stale. After reopening, the
saved report requires fresh inspection to confirm delivery.
The Tools journey pages through the actual shared index to real verification
output. It rejects an imported record replaced since search, then compares
the opened validation text and exact revision with the host receipt.
The queue journey saves two authored drafts before provider launch, observes
dependency blockage, rejects an older revision, and reopens the saved draft.
An accepted dependency enables an explicit launch of that same task and
worktree. The other draft remains idle.

This scope is real Linux WebKitGTK/X11 under Xvfb, not a physical pointing
device, a compositor screenshot comparison, IME or Wayland coverage. The
normal mock-window PTY pressure regression separately covers detached output
beyond kernel capacity. No SSH host or user shell profile is used.

The smoke sends real SGR and wide text through a local PTY. It checks the exact
two double-underline pixel rows in the native Canvas, changes the explicit
color without changing the glyphs, and copies a line across a soft wrap.
An isolated desktop URI handler records one explicit OSC 8 Ctrl-click. The
test also verifies that hovering and a rejected userinfo target launch nothing.

`scripts/test-wayland-ime.py` exercises the same desktop build in a private
Sway session with XWayland disabled. It checks that preedit appears at the
visible terminal caret, the compositor receives a matching text-input-v3
rectangle, and the PTY receives the committed character exactly once. Its
second stage opens two real PTYs and cancels a pending preedit when switching
tabs. Fresh input reaches the newly selected shell. The input-method fixture
is built from Frost's `scripts/native-ime-client.c`.

Use `--command-search` to check the search field with a real input method.
The test writes 1,200 lines to a disposable jsh session. While composing
`ni`, the old results disappear and the native search count stays at zero.
Committing `你` starts one search. The test holds its reply until WebKit
receives Down twice and `F3` once. The selected text must be `ampneedle 你`
at match 3 of 500, with focus still in the search field.

```sh
dbus-run-session -- /usr/bin/python3 -B scripts/test-wayland-ime.py "$desktop" \
  --command-search --jsh "$jsh" --ime-client "$ime_client" --output "$evidence/command-ime"
```

Use `--command-history` to finish a real history read while composing.
The test presses Down twice and F4 during loading, then starts composing
`ni`. The directory menu must populate while the results stay inactive.
After committing `你`, focus must remain in the query with two matches
and no preview. Fresh keys then preview the second command without
inserting anything.

```sh
dbus-run-session -- /usr/bin/python3 -B scripts/test-wayland-ime.py "$desktop" \
  --command-history --jsh "$jsh" --ime-client "$ime_client" --output "$evidence/history-ime"
```

## Local and SSH Files and remote Workspace

Build the desktop and the `aether-terminal-host` helper. Supply their absolute
paths to the driver. It uses WebKitWebDriver, bubblewrap, an OpenSSH client
and server, and a private D-Bus session. The X11 variant needs Xvfb. The
Wayland variant starts a headless Sway compositor with `wtype` and XWayland
disabled. If using an extracted Sway build, pass its library directory with
`--compositor-libraries`.

```sh
dbus-run-session -- xvfb-run -a -s '-screen 0 1440x1100x24' \
  python3 scripts/test-remote-project-webkit.py "$desktop" "$helper"
dbus-run-session -- python3 scripts/test-remote-project-webkit.py \
  "$desktop" "$helper" --backend wayland
```

The fixture pins an ephemeral loopback host key, creates separate local and
remote Workspace stores, and reads back the actual downloaded bytes. It checks
same-name local and remote files, changed file versions, directory navigation,
binary transfer and no-overwrite upload. The file management journey also
checks creation, rename and delete confirmation, mixed-success copy and cut,
retry after a collision, and copying or moving a directory. Use `--files-only`
to run the file journey separately. Current helpers exercise streamed binary
round trips above 1 MiB, cancellation in each direction, renderer reload,
staging cleanup, the size limit, and empty transfers afterward. Set
`AETHER_TEST_STREAM_BYTES=536870912` for a round trip at the 512 MiB boundary.
With an older helper, `--legacy-files` checks the original browsing and
transfer workflow. `--legacy-managed-files` also checks the management
actions against an earlier helper that predates streaming. `--legacy-stream-files`
checks a v3 helper. The current helper runs folder download and cross-host
copy and cut with two separate OpenSSH servers. Both display backends exercise
the native local project and upload folder pickers, chooser cancellation, local
file operations, transfers between a local project and SSH, and opening a shell
in the selected folder with empty and existing tab layouts. The Wayland chooser
uses its observed Sway client geometry for pointer input, `wtype` for its location
entry, and AT-SPI for confirmation. The shell checks read its actual cwd and PID.

`cargo test --manifest-path bridge/Cargo.toml --test local_files` also drives the
same v4 protocol through real self and helper subprocesses. It verifies the
executed inode, inherited UID/GID, fixed CLI mode, pinned root after a rename,
stale-entry refusal, and staged-data cleanup and process reaping after a dropped
connection.

`scripts/test-docker-files-webkit.py` runs the Docker file panel against a
disposable non-root container. It chooses the saved Docker profile in Files,
checks the transferred bytes, then opens the same container in an interactive
shell. A separate exec checks the marker and UID before the shell exits.
Use a static helper built by
`scripts/build-release.sh` and an Xvfb display. See the script's `--help`
for executable hashes and the output directory.

Use `--interactive-terminal` with the X11 remote project driver to create,
edit, filter and connect a helper profile using the loopback SSH port. Files
must stage the same address without initiating a connection. Deleting the
profile must leave the saved shell and its read-only restart path intact.

The Workspace journey checks the expected host ID, both
kinds of pagination, stale search selections, and the document's exact revision.
Successful output includes the case ID, display backend and both binary hashes.
Use `--mixed-terminal-tabs` to exercise one local shell and two authenticated
SSH hosts under a single desktop window. The two remote hosts each issue epoch
1. The fixture returns to each actual PTY, checks its draft and input receipts,
and verifies targeted close while the other shells keep running.
Use `--ssh-clipboard OUTPUT` to run the clipboard consent journey against
owned SSH terminal sessions. It uses the exact helper and desktop build and
checks actual clipboard round trips, native focus, and parked-session denial.
`scripts/test-mixed-restart-webkit.py` uses the same private SSH fixtures to
restart the desktop and exercise **Restore workspace**. It checks fresh local
PTYs, saved working directories, the mixed split tree, exact retained SSH
output and view-only input after restoration.
The `--missing-remote` case checks the disconnected tab and preserved checkpoint.
`scripts/test-mixed-split-webkit.py` checks local and SSH pane pixels, viewport
sizes, pointer drag and promotion, and draft and PTY identity across focus
and layout changes. `scripts/test-ssh-files-follow-webkit.py` checks observed
SSH directories, manual project isolation, scoped cross-host clipboard
transfers, and focused Files refresh.
`scripts/test-terminal-close-webkit.py` runs foreground jobs in actual local
and SSH PTYs and verifies Cancel, preservation of the draft and checkpoint,
and explicit targeted closure. `scripts/test-window-close-webkit.py` sends
the native window-manager close request while the local work pane is parked.
It checks that Cancel leaves both shells alive and confirms the window close
through the native dialog.
The hosted workflow uses `--runner-ssh-config` on its disposable account when
the fixture cannot depend on a user namespace. The option reserves an empty
`~/.ssh/config` slot for the ephemeral host and removes the link on exit.
It refuses to replace an existing configuration. Local runs use bubblewrap.
The desktop workflow runs both displays against the same build. Its X11 local
journey also exercises Notebook and the Vim9 workbench.

## Workspace upgrade and backup rollback

The layout checks start real old and new WebKit processes with a single
private profile. Use the actual two-tab binary for the legacy case and the
last pre-Unified grouped binary for the other two. The grouped probe verifies
that a parked tab and live split reopen in Block on downgrade and in Unified
on the return trip. The preferences probe checks the previous release can
still launch the selected shell after a workbench setting is enabled.

```sh
candidate="$PWD/target/release/tauri-terminal-lab"
check_layout() {
  previous=$1
  run_dir=$2
  shift 2
  xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- \
    python3 -B scripts/test-layout-storage-rollback.py "$previous" "$candidate" \
    --previous-sha256 "$(sha256sum "$previous" | cut -d' ' -f1)" \
    --candidate-sha256 "$(sha256sum "$candidate" | cut -d' ' -f1)" --output "$run_dir" "$@"
}
out=$(mktemp -d)
check_layout "$two_tab_desktop" "$out/legacy"
check_layout "$grouped_desktop" "$out/grouped" --grouped-jsh "$(command -v jsh)"
xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-terminal-preferences-webkit.py --binary "$candidate" \
  --sha256 "$(sha256sum "$candidate" | cut -d' ' -f1)" --previous "$grouped_desktop" --output "$out/preferences"
```

Add `--backend wayland` to a fresh run for a private headless Sway instance.

Run the two built desktop executables through their embedded Workspace hosts.
The rehearsal creates a disposable state root with the previous build, saves a
draft, and takes an online SQLite backup. The candidate opens the original draft
and saves a new revision. The previous build then opens and edits the backup in
a separate state root. The candidate reopens its own root and verifies its newer
draft. A third copy carries a newer schema version so the rehearsal can check
the candidate's refusal and compare the database bytes before and after.

```sh
python3 -B scripts/test-workspace-rollback.py "$previous_desktop" "$candidate_desktop"
```

The result records both executable hashes and the refused schema version under
`WORKSPACE.ROLLBACK.001`. Use two distinct builds that support protocol 2.
