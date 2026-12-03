#!/usr/bin/env python3
"""Verify the published GLib archive and the exact two-line upstream backport."""
import argparse
import hashlib
import json
from pathlib import Path
import tarfile

ARCHIVE_SHA256 = "233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5"
FIX_COMMIT = "b5a4071e439bef2b5eea76c3aa25e5ae84839e34"
ADDED = {
    "AETHER-UPSTREAM.json", "AETHER-VARIANT-STR-ITER.patch", "AETHER-BACKPORT.md",
    "tests/variant_str_iter_soundness.rs", "verify-backport.py",
}


def verify(archive):
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != ARCHIVE_SHA256:
        raise ValueError("the archive differs from the published glib 0.18.5 checksum")
    root = Path(__file__).resolve().parent
    original = {}
    with tarfile.open(archive) as source:
        for member in source.getmembers():
            relative = Path(member.name).relative_to("glib-0.18.5")
            if ".." in relative.parts or not (member.isfile() or member.isdir()):
                raise ValueError("unexpected source archive entry")
            if member.isfile():
                original[relative.as_posix()] = source.extractfile(member).read()
    changed = []
    for name, data in original.items():
        expected = data
        if name == "src/variant_iter.rs":
            old = b"let p: *mut libc::c_char = std::ptr::null_mut();"
            if data.count(old) != 1 or data.count(b"                &p,\n") != 1:
                raise ValueError("the original iterator differs from the reviewed upstream patch")
            expected = data.replace(old, b"let mut p: *mut libc::c_char = std::ptr::null_mut();", 1)
            expected = expected.replace(b"                &p,\n", b"                &mut p,\n", 1)
            changed.append(name)
        if (root / name).read_bytes() != expected:
            raise ValueError("unreviewed source change in " + name)
    actual = {path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()}
    if actual != set(original) | ADDED:
        raise ValueError("missing or unexpected files in the vendored package")
    metadata = json.loads((root / "AETHER-UPSTREAM.json").read_text())
    if metadata["version"] != "0.18.5" or metadata["version_changed"] or metadata["fix_commit"] != FIX_COMMIT:
        raise ValueError("the declared backport identity differs from the reviewed source")
    return {"passed": True, "archive_sha256": digest, "version": "0.18.5",
            "upstream_fix_commit": FIX_COMMIT, "upstream_files_verified": len(original),
            "changed_upstream_files": changed, "documented_added_files": sorted(ADDED)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    result = verify(args.archive.resolve(strict=True))
    text = json.dumps(result, indent=2) + "\n"
    if args.report:
        args.report.write_text(text)
    print(text, end="")


if __name__ == "__main__":
    main()
