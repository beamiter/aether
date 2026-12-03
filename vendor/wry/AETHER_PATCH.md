# Aether GTK ephemeral automation

This is Wry 0.57.2 from crates.io. The upstream crate archive has SHA-256
`a490119196d02a51d0871df7b9119a1f3e46d75b7e90053a801454d5c6b3491c`.

Aether safe mode uses a WebKitGTK ephemeral context. When Wry discards a
supplied context during ephemeral view creation, the two GTK changes carry
an explicitly enabled automation grant to the new context only if the
supplied context has never registered an automatable view. WebKitGTK allows
one automatable context. Active contexts retain their existing grants.

The patch is limited to `src/webkitgtk/mod.rs` and
`src/webkitgtk/web_context.rs`. Upstream licensing is retained. Review the
patch when upgrading Wry.
