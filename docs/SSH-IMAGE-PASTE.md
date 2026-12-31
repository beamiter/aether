# SSH image paste checks

The original [strict Clippy failure](https://github.com/beamiter/aether/actions/runs/52932244934/job/163877671391)
was the nested local target type. [780aeb0](https://github.com/beamiter/aether/commit/780aeb0b475c135f3e685642c385fdb699c8e21b)
already names that tuple. Keep the alias and run Clippy with warnings denied.

## Aether

Ctrl+V reserves a position in the keyboard queue. The desktop starts reading
the clipboard immediately. A successful upload may finish before older
keystrokes receive their acknowledgements. The generated path carries its
keyboard generation as a decimal string through that wait. The PTY owner
checks the active Codex screen, bracketed paste and generation at submission.
Ordinary text keeps the original wire format. A managed view also compares
its activation, attached writer, host instance, address and port across the
read and transfer. The stdio relay must support guarded paste and the PTY
owner must advertise `codex_image_receipt`. Only a positive receipt permits
a queued Return. A changed screen gives a negative receipt and leaves the
keyboard usable. A missing receipt or transport failure still locks input
because delivery is uncertain.

Use the dependencies from the native WebKitGTK workflow on a disposable
Linux account with OpenSSH client and server, WebKitWebDriver, Xvfb,
xdotool, xclip, Sway, wtype and wl-clipboard. The default uses bubblewrap
to isolate SSH configuration. On a disposable CI runner with no existing
SSH config, append `--runner-ssh-config` to each Python invocation instead.
The test starts two private loopback daemons and uses generated keys and a
private known_hosts file. No external SSH login or Codex account is needed.

```bash
set -eu
export CARGO_TARGET_DIR="$(mktemp -d)"
for crate in session bridge src-tauri; do
    cargo fmt --manifest-path "$crate/Cargo.toml" --check
    cargo clippy --locked --manifest-path "$crate/Cargo.toml" --all-targets -- -D warnings
done
node --test tests/ssh-image-paste.test.js tests/paste.test.js tests/lifecycle.test.js
cargo test --locked --manifest-path bridge/Cargo.toml --lib -- \
    ssh_image_generation plain_paste_wire status_reply_advertises --test-threads=1
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin tauri-terminal-lab -- \
    image_upload_requires image_paste_cannot --test-threads=1
cargo build --locked --manifest-path src-tauri/Cargo.toml --bin tauri-terminal-lab
cargo build --locked --manifest-path bridge/Cargo.toml --bin aether-terminal-host
app="$CARGO_TARGET_DIR/debug/tauri-terminal-lab"
helper="$CARGO_TARGET_DIR/debug/aether-terminal-host"
xvfb-run -a -s "-screen 0 1440x1100x24 -nolisten tcp" dbus-run-session -- \
    python3 -B scripts/test-ssh-image-webkit.py "$app" "$helper" --backend x11
dbus-run-session -- python3 -B scripts/test-ssh-image-webkit.py "$app" "$helper" --backend wayland
```

The remote Python fixture emits the Codex OSC marker and DEC modes on a
raw PTY. It records input bytes without executing them. WebDriver selects
views and observes focus, keydown and painted pixels. Desktop tools issue
the physical chords. An sshd ForceCommand holds only the image receiver
until the test has observed Return. A successful run must establish all
of the following.

- Both PTYs start at epoch 1 with distinct session IDs. The upload reaches
  the selected daemon even when both views use the same alias.
- Before release only the prefix arrives. One bracketed path then precedes
  the typed suffix and Return. The inactive PTY stays byte-for-byte intact.
- A short upload exits unsuccessfully and leaves no directory. Re-entering
  the alternate screen with identical modes invalidates the old operation.
  Neither cancellation inserts a path or the queued Return. A fresh key
  proves the queue has drained.
- A successful image is readable for delayed submission. The test checks
  owner, file type, 0700/0600 and exact contents before deleting only the
  generated file and its directory. It never sweeps shared /tmp.

Successful transfers can outlive a cancelled insertion. The transfer has
no Codex consumption receipt. A failed acknowledgement or interrupted write
is a different case. [Core 792e9011](https://github.com/beamiter/jterm_core/commit/792e901179390c7de5a40a1a5597b32c3b3fbf6d)
adds receiver exit traps and disables configured control sockets on managed
uploads. A frontend must pin that revision or a successor to use those changes.
Strict host key checking verifies the configured SSH endpoint. It cannot prove
that a remapped alias still denotes the server of an already open relay.

## Family review at d509e59b

| Host and inspected revision | Ordering and cancellation in source | Further desktop checks |
| --- | --- | --- |
| Anvil f604ad7 and Forge 069563f | Each registers its own GTK pane callbacks. The shared GTK paste queue reserves the input slot before upload and invalidates it on blur or detach. | Repeat Ctrl+V while the receiver is blocked and change pane focus. |
| Ember 28d5a54 | A pending upload owns a session barrier and compares the session ticket, keyboard state and SSH target. | Exercise blur and focus restoration in a single UI frame. |
| Frost 6c9c922 | Each view owns a FIFO and cancellation token. Successful uploads recheck the SSH target. | Replace foreground SSH while a no-image Ctrl+V fallback is pending. |
| Aether d695bd6 | GTK clipboard reads run separately from queued key delivery. The original upload path became ordinary text after its last network check. | The new native checks exercise two managed SSH views. Repeat with an interactive foreground ssh process and the actual Codex CLI before claiming CLI compatibility. |

These are source observations and test requirements. A passing receiver
test alone does not exercise the host keyboard queue. The Aether fixture
cannot establish a pass for other hosts, a physical desktop or the Codex
attachment UI.
