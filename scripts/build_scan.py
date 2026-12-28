"""Build the optional discovery helper from the locked Rust sources."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "native" / "scan"


def _windows_build_env() -> dict[str, str]:
    # Cargo runs in SOURCE. Use the same absolute prefix for Cargo and rustc,
    # including when CARGO_HOME is relative or the profile contains spaces.
    env = os.environ.copy()
    home = (SOURCE / (env.get("CARGO_HOME") or Path.home() / ".cargo")).resolve()
    env["CARGO_HOME"] = str(home)
    inherited = env.get("CARGO_ENCODED_RUSTFLAGS")
    if inherited is None:
        inherited = "\x1f".join(env.get("RUSTFLAGS", "").split())
    # The scanner runs in its own directory without Python's DLL search path.
    flags = ["-Ctarget-feature=+crt-static", f"--remap-path-prefix={home}=/cargo", f"--remap-path-prefix={SOURCE}=/scan"]
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(filter(None, [inherited, *flags]))
    return env


def _cargo(*args: str) -> bytes:
    return subprocess.run(
        ["cargo", *args],
        cwd=SOURCE,
        env=_windows_build_env() if os.name == "nt" else None,
        check=True,
        stdout=subprocess.PIPE,
    ).stdout


def build_scan(destination: Path = SOURCE / "bin") -> Path:
    flags = ["--release", "--locked", "--message-format=json-render-diagnostics"]
    if os.name == "nt":
        from scripts.windows_version import scanner_resource

        with tempfile.TemporaryDirectory(prefix="mcbe-scan-") as work:
            resource = scanner_resource(Path(work))
            output = _cargo("rustc", *flags, "--bin", "mcbe-scan", "--", f"-Clink-arg={resource}")
    else:
        output = _cargo("build", *flags)
    artifacts = {event["target"]["name"]: event for line in output.splitlines() if (event := json.loads(line)).get("reason") == "compiler-artifact"}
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
    sys.path.insert(0, str(SOURCE.parents[1]))
    print(build_scan())
