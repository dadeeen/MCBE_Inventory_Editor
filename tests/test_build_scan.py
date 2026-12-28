"""Windows release flags for the standalone scanner."""

import os
from pathlib import Path

import pytest

from scripts import build_scan, windows_version


@pytest.mark.parametrize("version", ["1.25.310", "1.25.310rc1", "1.25.310-rc.2", "1.25.310.dev3+build"])
def test_executables_follow_the_project_version_but_identify_their_own_role(tmp_path, monkeypatch, version):
    monkeypatch.setattr(windows_version, "ROOT", tmp_path)
    (tmp_path / "pyproject.toml").write_text(f'[project]\nversion = "{version}"\n', encoding="utf-8")
    for filename, description in (("MCBEInventoryEditor.exe", "MCBE Inventory Editor"), ("mcbe-scan.exe", "MCBE Read-Only World Scanner")):
        parts, fields = windows_version.file_properties(filename, windows_version.project_version())
        assert parts == (1, 25, 310, 0)
        assert fields["FileVersion"] == "1.25.310.0"
        assert fields["ProductVersion"] == version
        assert fields["ProductName"] == "Minecraft Bedrock Inventory Editor"
        assert fields["FileDescription"] == description
        assert fields["OriginalFilename"] == filename
        assert fields["InternalName"] == Path(filename).stem
        assert fields["CompanyName"] == "dadeeen"
        assert fields["LegalCopyright"]


@pytest.mark.parametrize("version", ["1.2", "1.2.3.4", "65536.0.0", "0.65536.0", "0.0.65536", '1.2.3"\nEND'])
def test_invalid_or_overflowing_windows_versions_fail_the_build(version):
    with pytest.raises(ValueError, match="Windows product version"):
        windows_version.file_properties("mcbe-scan.exe", version)


def test_windows_defaults_hide_profile_and_keep_rustflags(tmp_path, monkeypatch):
    profile = tmp_path / "Test User"
    monkeypatch.setenv("USERPROFILE", str(profile))
    monkeypatch.setenv("HOME", str(profile))
    monkeypatch.delenv("CARGO_HOME", raising=False)
    monkeypatch.delenv("CARGO_ENCODED_RUSTFLAGS", raising=False)
    monkeypatch.setenv("RUSTFLAGS", "-D warnings")

    env = build_scan._windows_build_env()
    flags = env["CARGO_ENCODED_RUSTFLAGS"].split("\x1f")
    assert flags[:2] == ["-D", "warnings"]
    assert "-Ctarget-feature=+crt-static" in flags
    assert f"--remap-path-prefix={profile / '.cargo'}=/cargo" in flags
    assert f"--remap-path-prefix={build_scan.SOURCE}=/scan" in flags
    assert "CARGO_HOME" not in os.environ


def test_windows_relative_cargo_home_preserves_encoded_arguments(tmp_path, monkeypatch):
    monkeypatch.setattr(build_scan, "SOURCE", tmp_path / "source")
    monkeypatch.setenv("CARGO_HOME", "../Cargo Cache")
    monkeypatch.setenv("RUSTFLAGS", "-D warnings")
    monkeypatch.setenv("CARGO_ENCODED_RUSTFLAGS", "-L\x1fvendor libs")

    env = build_scan._windows_build_env()
    flags = env["CARGO_ENCODED_RUSTFLAGS"].split("\x1f")
    assert flags[:2] == ["-L", "vendor libs"]
    assert "-D" not in flags
    assert env["CARGO_HOME"] == str(tmp_path / "Cargo Cache")
    assert f"--remap-path-prefix={env['CARGO_HOME']}=/cargo" in flags
