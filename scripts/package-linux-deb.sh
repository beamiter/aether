#!/usr/bin/env bash
set -euo pipefail

legacy=false
if [[ ${1:-} == --legacy ]]; then
    legacy=true
    shift
fi
if (( $# < 3 || $# > 4 )); then
    printf 'Usage: %s [--legacy] DESKTOP_BINARY SSH_HOST_BINARY OUTPUT_DIRECTORY [PACKAGE_VERSION]\n' "$0" >&2
    exit 2
fi

desktop=$(realpath -- "$1")
host=$(realpath -- "$2")
for binary in "$desktop" "$host"; do
    if [[ ! -f "$binary" || ! -x "$binary" ]]; then
        printf 'Expected an executable file at %s\n' "$binary" >&2
        exit 2
    fi
done

project=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
mkdir -p -- "$3"
output=$(realpath -- "$3")
stage=$(mktemp -d "$output/.aether-bundle.XXXXXX")
trap 'rm -r -- "$stage"' EXIT
install -D -m 0755 -- "$desktop" "$stage/release/tauri-terminal-lab"
install -m 0755 -- "$host" "$stage/release/aether-terminal-host"
terminfo=
workflow_files=()
if ! "$legacy"; then
    install -m 0755 -- "$project/packaging/aether" "$stage/release/aether"
    install -m 0644 -- "$project/packaging/aether.desktop" "$stage/aether.desktop"
    terminfo="$stage/jterm-256color"
    "$host" terminfo > "$terminfo"
    test -s "$terminfo"
    # shellcheck source=scripts/workflow-assets.sh
    source "$project/scripts/workflow-assets.sh"
    read_workflow_assets "$project/scripts/workflows"
    for source in "${workflow_sources[@]}"; do
        file="$stage/workflows/${source##*/}"
        install -D -m 0644 -- "$source" "$file"
        workflow_files+=("$file")
    done
fi

overlay=$(python3 -B - "$stage/release/aether-terminal-host" "$terminfo" "${4:-}" "${workflow_files[@]}" <<'PY'
import json
from pathlib import Path
import sys

host, terminfo, version, *workflows = sys.argv[1:]
files = {"/usr/bin/aether-terminal-host": host}
if terminfo:
    files["/usr/share/terminfo/j/jterm-256color"] = terminfo
    files["/usr/bin/aether"] = str(Path(host).with_name("aether"))
for source in workflows:
    files["/usr/share/aether/workflows/" + Path(source).name] = source
config = {"bundle": {"linux": {"deb": {"files": files}}}}
if terminfo:
    config["bundle"]["linux"]["deb"]["desktopTemplate"] = str(Path(terminfo).with_name("aether.desktop"))
if version:
    config["version"] = version
print(json.dumps(config))
PY
)

cd -- "$project"
CARGO_TARGET_DIR="$stage" npm run --silent tauri -- bundle --bundles deb --ci --no-binary-patching \
    --config "$project/packaging/linux-deb.json" --config "$overlay" >&2

shopt -s nullglob
packages=("$stage"/release/bundle/deb/*.deb)
if (( ${#packages[@]} != 1 )); then
    printf 'Expected one Debian package, found %s\n' "${#packages[@]}" >&2
    exit 1
fi
package="$output/${packages[0]##*/}"
ln -T -- "${packages[0]}" "$package"
printf '%s\n' "$package"
