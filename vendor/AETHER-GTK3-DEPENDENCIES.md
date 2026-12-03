# Aether desktop dependency patches

The Linux desktop uses GTK 3 through WebKitGTK. The application resolves the following published crate versions from this directory through its Cargo manifest. The checksums identify the original crates.io archives. Each directory retains its upstream license and Git provenance.

| Crate | Published version | SHA-256 of .crate archive | Local change |
| --- | --- | --- | --- |
| glib | 0.18.5 | 233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5 | Backport the upstream string iterator fix for RUSTSEC-2024-0429. See [the backport record](glib/AETHER-BACKPORT.md). |
| glib-macros | 0.18.5 | 0bb0228f477c0900c880fd78c8759b95c7636dbd7842707f49e132378aa2acdc | Return spanned syn errors as compile errors from the macro entry points. |
| gtk3-macros | 0.18.2 | 52ff3c5b21f14f0736fed6dcfc0bfb4225ebf5725f3c0209edeec181e4d73e9d | Return composite-template parsing errors through syn. |
| tauri-utils | 2.10.2 | 362ab21cd4cc713f2a02b1a9b5688198b1541cfb6907c4281e9190e0f0ef4aa3 | Import skip_serializing_none directly from serde_with_macros in both configuration formats. |

Both GTK macro crates already use syn. Reporting diagnostics through it removes the dependency on proc-macro-error covered by RUSTSEC-2024-0370. Tauri's configuration serializers use the same attribute implementation previously re-exported by serde_with. Depending directly on its macro crate removes the optional chrono dependency covered by RUSTSEC-2026-0543 from the application lockfile.

The application dependency set is locked in src-tauri/Cargo.lock. The upstream tauri-utils development lockfile is excluded. When upgrading GTK or Tauri, resolve and audit the new application lockfile and recheck the GLib iterator, macro diagnostics, and both serializers.
