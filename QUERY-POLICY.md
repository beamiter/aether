# Terminal query policy

## Hosted profile · 2026-12-18

Aether, Anvil and Forge share the Hosted parser in `jterm_core@f8fb9be9`. Aether keeps its own title, clipboard permission and input ownership rules.

- A primary DA query receives VT220 with color text (62, 22). Secondary DA reports model 1 with zero firmware and cartridge fields. DA3 returns the anonymous unit ID `00000000`. Query parameters must be empty or zero and contain no intermediate bytes.
- [Session tests](session/tests/archive_margin_copy.rs) check exact reply bytes across every input partition, malformed requests, response order and screen preservation. A reset on its own still sends no identity.
- XTGETTCAP answers the supported Hosted terminal name, color and keyboard queries in order. Unsupported leading requests receive a negative response. The shared reducer bounds query names to 1024 bytes total, 32 names, 64 hex bytes per name and 4096 reply bytes.
- [Clipboard policy](README.md#terminal-session-synchronization) applies independently to OSC 52. Both directions start disabled.

## Historical spike

The notes below describe the earlier core and its original probe results.

This experimental host does not inherit Ember's identity or advertise its unimplemented capabilities.

- Existing shared DECRQSS is reused.
- XTGETTCAP (`DCS +q`) receives the fixed negative response `ESC P 0+r ESC \\`, only for payloads no longer than 4096 bytes. No query payload is reflected and no capability table is advertised. The reply counts both as a negative response and as an unsupported capability request.
- DA1 and DA2 remain unsupported. The shared legacy reducer answers for Ember, but Aether explicitly keeps CSI `c` out of that reducer rather than reporting another terminal's identity. ESC `c` (RIS) is not part of this guard.
- Vim's `DCS zz` is deliberately an unknown-sequence compatibility probe, not a query requiring a reply. It must not move the cursor or print text. The following `CSI 0 % m` must not reset SGR. A local adapter guard fixes that behavior for the pinned shared core; this does not mean the shared core upstream has been patched.
- Unknown DCS/OSC remain opaque. No clipboard/OSC52, filesystem, process execution or network operations are triggered by output.
- Fixed structural diagnostics omit arbitrary DCS/OSC payloads. Temporary probe byte logging was removed.

Sources inspected:
- Vim's `check_terminal_behavior`, version 9.1.1451: https://raw.githubusercontent.com/vim/vim/v9.1.1451/src/term.c (around lines 3947–3966).
- XTerm XTGETTCAP negative-response semantics: https://invisible-mirror.net/xterm/ctlseqs/ctlseqs.html
- Pinned `jterm_core@57ed89a` semantics and the previously recovered Ember/Frost host dispatch implementations.

Tests include actual fixed-shell PTY query/response roundtrip (exact seven reply bytes), repeated-query reply-budget exhaustion, canceled and oversized DCS, fragmentation, and preserving style/cursor through Vim's compatibility probe. Real Vim still passes full editing/UTF-8 smoke; its unsupported count rises from 13 to 14 because the formerly misinterpreted intermediate SGR is now correctly recorded as unsupported.
