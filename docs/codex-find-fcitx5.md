# Codex Find and Fcitx5

Run from the Aether root on Linux as an ordinary user. Ubuntu 24.04 dependencies are
`python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 dbus-daemon fcitx5 fcitx5-frontend-gtk3 fcitx5-pinyin libime-data fonts-noto-cjk xvfb xauth xdotool sway wtype`.

```sh
npm ci --ignore-scripts
node --test tests/codex-ide.test.js
dbus-run-session -- xvfb-run -a /usr/bin/python3 scripts/test-codex-ide-webkit.py
/usr/bin/python3 scripts/test-codex-find-fcitx5.py x11
/usr/bin/python3 scripts/test-codex-find-fcitx5.py wayland
```

The first two tests cover deterministic event order and WebKit editing commands.
The last two launch a private D-Bus session, clean Fcitx5 Pinyin profile and an
ephemeral WebKitGTK view. X11 uses Xvfb and xdotool. Wayland uses headless Sway
with Xwayland disabled and a wtype keyboard. Both use the Fcitx5 GTK3 module.
The fixture loads Aether's actual HTML and IDE code with local snapshots.
It drives thread, project and lease changes through the IDE API and activates
Clear and Close in the DOM. The keyboard sends Latin keys, Space and shortcuts.
No Codex account, Tauri process, real PTY or desktop session is needed.

A passing run requires trusted preedit, Chinese commits, native history input
events, intact draft text and correct search results. It checks streaming during
preedit, a switch with unfinished Pinyin, the jump dialog, and typing again after
Clear and session reopening. Clear must receive native late input and
compositionend on the retired field. A switch may discard preedit entirely.
Missing events cannot be substituted by a timer. Only fixture text is logged.

To diagnose legacy XIM on X11, install `x11-utils` and run
`/usr/bin/python3 scripts/test-codex-find-fcitx5.py x11-xim`. This optional
probe uses on-the-spot XIM and the same assertions. WebKitGTK can keep reporting
composition after the original field has gone away on this path. Record it
separately from the GTK module. These tests do not exercise a compositor's
text-input protocol or a physical keyboard.
