"""Exercise the release gate without credentials, network or publishing."""

import hashlib
import os
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASH = Path(os.environ.get("PROGRAMFILES", "C:/Program Files")) / "Git/bin/bash.exe" if os.name == "nt" else shutil.which("bash")
pytestmark = pytest.mark.skipif(not BASH or not Path(BASH).is_file(), reason="Requires Bash as used on release runners")


@pytest.mark.skipif(sys.platform not in ("linux", "win32"), reason="Uses GNU tools on Ubuntu and Git for Windows")
@pytest.mark.parametrize("mismatch", ["", "bytes", "filename"])
def test_prepare_release_checks_the_named_desktop_zip_before_attesting(tmp_path, mismatch):
    workflow = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
    step = workflow.split("id: archives", 1)[1].split("      - name:", 1)[0]
    command = textwrap.dedent(step.split("run: |\n", 1)[1])
    desktop = tmp_path / "dist/desktop"
    desktop.mkdir(parents=True)
    (desktop.parent / "mcbe_inventory_editor_test_runtime.zip").write_bytes(b"runtime")
    archive = desktop / "mcbe_inventory_editor_1.2.3rc1_windows_x64.zip"
    archive.write_bytes(b"edited" if mismatch == "bytes" else b"desktop")
    other = desktop / "other.zip"
    other.write_bytes(b"desktop")
    name = other.name if mismatch == "filename" else archive.name
    archive.with_suffix(".zip.sha256").write_bytes(f"{hashlib.sha256(b'desktop').hexdigest()}  {name}\r\n".encode())
    env = {"GITHUB_REF_NAME": "v1.2.3rc1", "GITHUB_SHA": "test", "GITHUB_OUTPUT": "../outputs"}
    result = subprocess.run([BASH, "-c", command], cwd=tmp_path, env=env, text=True, capture_output=True)
    if mismatch:
        assert result.returncode != 0
        assert not (tmp_path / "outputs").exists()
    else:
        assert result.returncode == 0, result.stderr
        assert (tmp_path / "outputs").read_text().splitlines() == [
            "runtime=dist/mcbe_inventory_editor_v1.2.3rc1_runtime.zip",
            f"desktop=dist/desktop/{archive.name}",
        ]


@pytest.mark.parametrize("fail", ["", "runtime.zip", "desktop.zip"])
def test_release_verification_checks_each_artifact_and_stops_on_failure(fail):
    env = {
        "GITHUB_REPOSITORY": "example/project",
        "GITHUB_SHA": "a" * 40,
        "GITHUB_REF": "refs/tags/v1.2.3",
        "FAIL": fail,
    }
    # A shell function replaces gh even on workstations with the real CLI installed.
    command = """
        gh() { echo "$*"; [[ "$3" != "$FAIL" ]]; }
        source scripts/verify_attestation.sh bundle.json runtime.zip desktop.zip
    """
    result = subprocess.run([BASH, "-c", command], cwd=ROOT, env=env, text=True, capture_output=True)
    assert result.returncode == int(bool(fail)), result.stderr
    expected = ["runtime.zip"] if fail == "runtime.zip" else ["runtime.zip", "desktop.zip"]
    assert result.stdout.splitlines() == [
        f"attestation verify {name} --bundle bundle.json --repo example/project "
        f"--signer-workflow example/project/.github/workflows/ci.yml --source-ref refs/tags/v1.2.3 "
        f"--source-digest {env['GITHUB_SHA']} --deny-self-hosted-runners"
        for name in expected
    ]
