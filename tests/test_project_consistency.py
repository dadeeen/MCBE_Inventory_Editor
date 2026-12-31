from __future__ import annotations

import re
import sys
import tomllib
from pathlib import Path

from tests import project_consistency_base as _base
from tests.project_consistency_base import *  # noqa: F403


def test_ci_checks_npm_age_before_either_browser_shard_can_install():
    workflow = _base._read(".github/workflows/ci.yml")
    integrity = workflow.split("  integrity:", 1)[1].split("  tests:", 1)[0]
    browser = workflow.split("  browser-smoke:", 1)[1].split("  native-reference:", 1)[0]
    assert "run: python -I scripts/check_npm_age.py" in integrity
    assert "    needs: integrity\n" in browser
    assert workflow.count("npm ci ") == 1
    assert browser.index("npm ci --ignore-scripts") < browser.index("npm audit --audit-level=high") < browser.index("npm audit signatures")
    assert "min-release-age=7" in _base._read(".npmrc").splitlines()


def test_ci_checks_rustsec_with_verified_tool_outside_checkout():
    workflow = _base._read(".github/workflows/ci.yml")
    integrity = workflow.split("  integrity:", 1)[1].split("  tests:", 1)[0]
    checksum = re.search(r"echo '[0-9a-f]{64}  audit.tgz' \| sha256sum --check -", integrity)
    assert checksum and checksum.end() < integrity.index("tar -xzf audit.tgz")
    assert 'cd "$(mktemp -d)"' in integrity
    assert 'audit --file "$GITHUB_WORKSPACE/native/scan/Cargo.lock"' in integrity
    assert "cargo audit fix" not in workflow


def test_ci_and_docker_bootstrap_pip_from_a_hash_locked_file():
    workflow = _base._read(".github/workflows/ci.yml")
    dockerfile = _base._read("Dockerfile")
    bootstrap_source = _base._read("requirements/bootstrap.txt")
    bootstrap_wrapper = _base._read("requirements/bootstrap.lock")

    assert "pip install --upgrade pip" not in workflow
    assert "pip install --upgrade pip" not in dockerfile
    assert workflow.count("pip install --require-hashes -r requirements/bootstrap.lock") == 9
    docker_bootstrap = (
        "pip install --no-cache-dir --no-index --only-binary=:all: --find-links=/wheelhouse/bootstrap --require-hashes -r requirements/bootstrap.lock"
    )
    assert docker_bootstrap in dockerfile
    assert "pip==26.3.1" in bootstrap_source
    assert bootstrap_source.count("--hash=sha256:") == 2
    assert bootstrap_wrapper == "-r bootstrap.txt\n"
    check_script = _base._read("scripts/check_lockfiles.py")
    assert '"bootstrap.txt"' in check_script
    assert '"bootstrap.lock"' in check_script


def test_requirements_are_grouped_without_legacy_plaintext_fallbacks():
    expected = {
        "README.md",
        "bootstrap.in",
        "bootstrap.lock",
        "bootstrap.txt",
        "crc32c.in",
        "crc32c.lock",
        "crc32c.txt",
        "dev.in",
        "dev.lock",
        "dev.txt",
        "docker.in",
        "docker.lock",
        "docker.txt",
        "runtime.in",
        "runtime.lock",
        "runtime.txt",
        "nbt-reference.in",
        "nbt-reference.txt",
        "nbt-reference.lock",
        "leveldb-reference.in",
        "leveldb-reference.txt",
        "leveldb-reference.lock",
        "desktop-build.in",
        "desktop-build.txt",
        "desktop-build.lock",
    }
    actual = {path.name for path in (_base.ROOT / "requirements").iterdir() if path.is_file()}

    assert actual == expected
    assert not list(_base.ROOT.glob("requirements*.txt"))
    assert not list(_base.ROOT.glob("requirements*.in"))
    assert not list(_base.ROOT.glob("requirements*.lock"))

    project_dependencies = tomllib.loads(_base._read("pyproject.toml"))["project"]["dependencies"]
    runtime_dependencies = [line.strip() for line in _base._read("requirements/runtime.in").splitlines() if line.strip() and not line.lstrip().startswith("#")]
    assert runtime_dependencies == project_dependencies

    for name in ("bootstrap", "runtime", "crc32c", "docker", "dev", "nbt-reference", "leveldb-reference", "desktop-build"):
        assert _base._read(f"requirements/{name}.lock") == f"-r {name}.txt\n"

    # Dependabot cannot run pip-compile, so it can only widen version ceilings
    # in pyproject.toml and the .in files while the hash-pinned lockfiles keep
    # installing the old version -- a green pipeline that proves nothing.
    # Python updates stay deliberate; npm can update its own lockfile safely.
    dependabot = _base._read(".github/dependabot.yml")
    assert dependabot.count("package-ecosystem:") == 1
    assert "package-ecosystem: npm" in dependabot
    assert "interval: weekly" in dependabot

    dockerignore = _base._read(".dockerignore")
    assert "requirements/*.in" in dockerignore
    assert "requirements/README.md" in dockerignore


def test_lockfile_check_seeds_existing_pins_before_compile(tmp_path: Path, monkeypatch):
    from scripts import compile_lockfiles

    requirements_dir = tmp_path / "requirements"
    requirements_dir.mkdir()
    source = requirements_dir / "runtime.in"
    target = requirements_dir / "runtime.txt"
    source.write_text("example>=1\n", encoding="utf-8")
    target.write_text("example==1.0.0\n", encoding="utf-8")
    target.with_suffix(".lock").write_text("-r runtime.txt\n", encoding="utf-8")
    observed = {}

    def fake_run(cmd):
        output_path = compile_lockfiles.ROOT / cmd[cmd.index("--output-file") + 1]
        observed["seeded_output"] = output_path.read_text(encoding="utf-8")

    monkeypatch.setattr(compile_lockfiles, "ROOT", tmp_path)
    monkeypatch.setattr(compile_lockfiles, "CACHE_DIR", tmp_path / ".pip-tools-cache")
    monkeypatch.setattr(compile_lockfiles, "LOCK_TARGETS", [(source, target)])
    monkeypatch.setattr(compile_lockfiles, "run", fake_run)
    monkeypatch.setattr(compile_lockfiles.sys, "version_info", (3, 12, 14))
    monkeypatch.setattr(sys, "argv", ["compile_lockfiles.py", "--check"])

    assert compile_lockfiles.main() == 0
    assert observed["seeded_output"] == "example==1.0.0\n"
    assert not (tmp_path / ".lockcheck").exists()


def test_reference_lock_generation_requires_supported_wheel_platform(monkeypatch, capsys):
    from scripts import compile_lockfiles

    monkeypatch.setattr(compile_lockfiles.sys, "version_info", (3, 12, 14))
    monkeypatch.setattr(compile_lockfiles.sys, "platform", "linux")
    monkeypatch.setattr(sys, "argv", ["compile_lockfiles.py", "--include-references"])
    assert compile_lockfiles.main() == 2
    assert "Windows Python 3.12" in capsys.readouterr().err
