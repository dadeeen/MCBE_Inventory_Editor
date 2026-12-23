"""Build the optional discovery helper from the locked Rust sources."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "native" / "scan"


def build_scan(destination: Path = SOURCE / "bin") -> Path:
    result = subprocess.run(
        ["cargo", "build", "--release", "--locked", "--message-format=json-render-diagnostics"],
        cwd=SOURCE,
        check=True,
        stdout=subprocess.PIPE,
    )
    artifacts = {event["target"]["name"]: event for line in result.stdout.splitlines() if (event := json.loads(line)).get("reason") == "compiler-artifact"}
    binary = Path(artifacts["mcbe-scan"]["executable"])
    destination.mkdir(parents=True, exist_ok=True)
    for crate, notice in (("adler2", "LICENSE-MIT"), ("miniz_oxide", "LICENSE-MIT.md")):
        manifest = Path(artifacts[crate]["manifest_path"])
        shutil.copyfile(manifest.with_name(notice), destination / f"{crate}-LICENSE.txt")
    target = destination / ("mcbe-scan.exe" if os.name == "nt" else "mcbe-scan")
    shutil.copy(binary, target)
    target.with_suffix(".sha256").write_text(hashlib.sha256(target.read_bytes()).hexdigest() + "\n", encoding="ascii")
    return target


def desktop_scan_files(work: Path) -> tuple[list[tuple[str, str]], Path]:
    """Package one build and freeze its expected hash in the desktop EXE."""
    binary = build_scan(work / "scan")
    digest = hashlib.sha256(binary.read_bytes()).hexdigest()
    hook = work / "mcbe_scan_pin.py"
    hook.write_text(f"import sys\nsys._mcbe_scan_sha256 = {digest!r}\n", encoding="ascii")
    files = (binary, binary.with_suffix(".sha256"), binary.with_name("adler2-LICENSE.txt"), binary.with_name("miniz_oxide-LICENSE.txt"))
    return [(str(path), "native/scan/bin") for path in files], hook


if __name__ == "__main__":
    print(build_scan())
