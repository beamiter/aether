#!/usr/bin/env bash
set -euo pipefail

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
local_sources=0
dry_run=0

die() {
    printf 'aether build: %s\n' "$*" >&2
    exit 1
}

run() {
    printf ' '
    printf ' %q' "$@"
    printf '\n'
    if ((dry_run == 0)); then
        "$@"
    fi
}

for option in "$@"; do
    case "$option" in
        --local-sources) local_sources=1 ;;
        --dry-run) dry_run=1 ;;
        -h|--help)
            printf 'Usage: %s [--local-sources] [--dry-run]\n' "$0"
            exit 0 ;;
        *) die "unknown option: $option" ;;
    esac
done

cd -- "$repo"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$repo/target}"
if [[ "$CARGO_TARGET_DIR" != /* ]]; then
    CARGO_TARGET_DIR="$repo/$CARGO_TARGET_DIR"
fi
printf 'Building Aether release in %s\n' "$CARGO_TARGET_DIR"

if ((dry_run == 0)); then
    if ! command -v cargo >/dev/null 2>&1 && [[ -f "${HOME:-}/.cargo/env" ]]; then
        # shellcheck source=/dev/null
        source "$HOME/.cargo/env"
    fi
    command -v cargo >/dev/null 2>&1 || die "cargo is required"
    command -v node >/dev/null 2>&1 || die "Node.js is required to bundle the desktop frontend"
    [[ -f "$repo/node_modules/esbuild/package.json" ]] \
        || die "install the locked frontend dependencies with npm ci --ignore-scripts"
fi

build_desktop() {
    local bundle_script="$repo/scripts/bundle-frontend.mjs"
    local bundle_dir="$CARGO_TARGET_DIR/aether-frontend"
    if ((dry_run == 1)); then
        run node "$bundle_script" "$bundle_dir"
        run "$@"
    else
        local frontend_config
        frontend_config="$(node "$bundle_script" "$bundle_dir")" || die "cannot bundle the desktop frontend"
        run env "TAURI_CONFIG=$frontend_config" "$@"
    fi
}

build_file_helper() {
    # The same self-contained ELF serves SSH and can be started temporarily
    # inside a Docker container whose userspace differs from this host.
    local triple
    triple=$(rustc --print host-tuple) || die "cannot determine the Rust host target"
    run env "RUSTFLAGS=${RUSTFLAGS:+$RUSTFLAGS }-C target-feature=+crt-static" \
        "$@" --target "$triple" --bin aether-terminal-host
    run install -m 0755 -- "$CARGO_TARGET_DIR/$triple/release/aether-terminal-host" \
        "$CARGO_TARGET_DIR/release/aether-terminal-host"
}

if ((local_sources == 1)); then
    runner="$repo/../jterm_core/scripts/family-cargo.py"
    if ((dry_run == 0)); then
        [[ -f "$runner" ]] || die "--local-sources requires sibling jterm_core/scripts/family-cargo.py"
        python3 -c 'import tomllib' 2>/dev/null || die "--local-sources requires Python 3.11+"
    fi
    build_desktop python3 "$runner" aether build --release --bin tauri-terminal-lab
    build_file_helper python3 "$runner" aether-bridge build --release
else
    build_desktop cargo build --release --locked --manifest-path src-tauri/Cargo.toml --bin tauri-terminal-lab
    build_file_helper cargo build --release --locked --manifest-path bridge/Cargo.toml
fi
