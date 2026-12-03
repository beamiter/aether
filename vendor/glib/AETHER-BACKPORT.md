# GLib VariantStrIter soundness backport

This directory starts from the published `glib` 0.18.5 archive. Its SHA-256 is
`233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5`.
The original package metadata, version, API, license, and source files are
preserved. `AETHER-UPSTREAM.json` records the source commit and exact file hashes.

The source correction in `src/variant_iter.rs` is the official GTK-rs fix from
commit `b5a4071e439bef2b5eea76c3aa25e5ae84839e34`, merged through PR 1343 on
2024-03-30. The C function writes a pointer out-argument. The local pointer is now
mutable and passed as `&mut p`, preserving Rust's aliasing requirements when
optimized. The exact upstream diff is retained in
`AETHER-VARIANT-STR-ITER.patch`. [Official fix](https://github.com/gtk-rs/gtk-rs-core/pull/1343)

Aether's GTK3 dependency graph uses the 0.18 API. The official registry index
lists 0.18.5 as the latest published 0.18 release. This source backport preserves
that package version and fixes the affected implementation. The advisory's
version-based patched range begins at 0.20.0. [Advisory](https://rustsec.org/advisories/RUSTSEC-2024-0429.html)

`tests/variant_str_iter_soundness.rs` exercises every affected iterator method,
Unicode strings, mixed forward/backward access, empty and overflowing bounds,
and borrowed strings while the owning Variant stays alive. Optimized test runs
are essential because the reported failure occurs when the compiler eliminates
writes through the original immutable out-pointer. Test receipts are produced by
the release verification work, including an unchanged upstream control build.
