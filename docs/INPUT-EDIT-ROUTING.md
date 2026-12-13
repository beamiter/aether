# Browser editing input routing

The IME textarea accepts typed text. Clipboard input goes through the
canceled `paste` event and review tied to the active attachment. Drop,
replacement, undo, redo, line and paragraph insertion, and unknown input
types clear the field without forwarding their text.

For an ordinary printable key, the adapter can consume a trusted, cancelable
`beforeinput` for `insertText` before WebKit edits the transparent textarea.
The physical key and text must match exactly. The same attachment must
still own typing, no composition may be in progress, and no earlier
handler may have claimed the event. This avoids a redundant edit and
paint. A later duplicate `input` must not send the character twice.

Noncancelable text edits, ordinary Unicode text and null-data textarea
fallback still use `input`. A composition commits at `compositionend`. A
trusted GTK dead-key sequence that omits `compositionstart` must supply
the matching composition input and end event for the same owner.
Preedit, stale events and late duplicates never submit independently.

For a new local interactive jsh, PTY attachment can precede line-editor
initialization. OSC 133;B precedes raw mode, so the first ordinary keyboard
event, paste or **Send line** waits for bracketed paste to turn on. An earlier input, a foreground
command, an alternate screen, exit or five seconds since launch ends the
wait. This bounds the delay if a startup script itself needs terminal input.
An initial control chord can interrupt initialization. Explicit programs,
plain shells and SSH skip this wait.

The blocking worker releases the session lock while waiting for PTY output.
It validates the original reader and attachment generation on every wake.
A retired attachment can never forward a pending key to a replacement.
The ordered queue admits up to 128 actions and reserves another 128 slots
for their release events. A release cannot displace its own press.

Run `node --test tests/ime.test.js tests/paste.test.js tests/lifecycle.test.js`
for the DOM, input queue and ownership tests. The
[native keyboard harness](NATIVE-LOCAL-WEBKIT-SMOKE.md) checks actual
PTY bytes on separate private X11 and Wayland displays.
