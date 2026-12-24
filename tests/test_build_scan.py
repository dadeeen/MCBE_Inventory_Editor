"""Windows release flags for the standalone scanner."""

import os

from scripts import build_scan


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
