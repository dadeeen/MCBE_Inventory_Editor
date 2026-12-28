from __future__ import annotations

import os
import contextlib
import hashlib
import json
import runpy
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest

from mcbe_editor import desktop_app, desktop_window, desktop_worker, gui_dialogs, runtime_versions, update_script_runner
from scripts import build_desktop, build_scan
from scripts.build_desktop import verify_bundle

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    "area,dpi,expected",
    [
        ((0, 0, 2560, 1392), 96, (560, 56, 1440, 1280)),
        ((0, 0, 1366, 728), 96, (24, 24, 1318, 680)),
        ((0, 0, 1920, 1032), 144, (36, 36, 1848, 960)),
        ((-2560, 40, 2560, 1352), 96, (-2000, 76, 1440, 1280)),
        ((0, 0, 800, 560), 96, (24, 24, 752, 512)),
    ],
)
def test_initial_desktop_bounds_respect_work_area_and_dpi(area, dpi, expected):
    assert desktop_window.initial_window_bounds(*area, dpi) == expected


def test_initial_desktop_size_uses_native_monitor_and_limits_minimum(monkeypatch, tmp_path):
    native = SimpleNamespace(DeviceDpi=144, WindowState="normal", Resize=MagicMock(), FormClosed=MagicMock())
    native.Resize.__iadd__.return_value = native.Resize
    native.FormClosed.__iadd__.return_value = native.FormClosed
    screen = Mock(return_value=SimpleNamespace(WorkingArea=SimpleNamespace(Left=-1200, Top=40, Width=1200, Height=800)))
    monkeypatch.setitem(sys.modules, "System.Drawing", SimpleNamespace(Point=lambda *xy: xy, Size=lambda *wh: wh))
    monkeypatch.setitem(
        sys.modules,
        "System.Windows.Forms",
        SimpleNamespace(
            Screen=SimpleNamespace(FromControl=screen),
            FormStartPosition=SimpleNamespace(Manual="manual"),
            FormWindowState=SimpleNamespace(Normal="normal", Minimized="minimized", Maximized="maximized"),
        ),
    )
    desktop_window.DesktopWindowState(tmp_path).apply(SimpleNamespace(native=native))
    screen.assert_called_once_with(native)
    assert native.Size == (1128, 728)
    assert native.MinimumSize == (1128, 728)
    assert native.Location == (-1164, 76)
    assert native.StartPosition == "manual"
    native.FormClosed.__iadd__.assert_called_once()


@pytest.mark.parametrize("version,available", [("139.0.3405.125", True), ("0.0.0.0", False), ("", False), ("invalid", False)])
def test_webview2_requires_registered_runtime(monkeypatch, version, available):
    registry = SimpleNamespace(
        HKEY_CURRENT_USER=1,
        HKEY_LOCAL_MACHINE=2,
        KEY_READ=1,
        KEY_WOW64_32KEY=2,
        OpenKey=lambda *args: contextlib.nullcontext("key"),
        QueryValueEx=lambda *args: (version, 1),
    )
    monkeypatch.setitem(sys.modules, "winreg", registry)
    assert desktop_app.webview2_available() is available


def test_startup_error_does_not_blame_webview_for_another_failure():
    message = desktop_app.startup_error_message(RuntimeError("Already open"), Path("custom-data/desktop.log"))
    assert "Already open" in message
    assert "custom-data" in message
    assert "WebView2" not in message


@pytest.mark.skipif(sys.platform != "win32", reason="Windows instance lock")
def test_desktop_lock_rejects_duplicate_and_releases_on_exit(tmp_path):
    with desktop_app.desktop_instance(tmp_path), pytest.raises(RuntimeError, match="bereits geöffnet|already open"), desktop_app.desktop_instance(tmp_path):
        pytest.fail("Second host acquired the lock")
    with desktop_app.desktop_instance(tmp_path):
        pass


def test_desktop_environment_forces_loopback_but_preserves_write_guards(tmp_path, monkeypatch):
    monkeypatch.setenv("MCBE_EDITOR_MODE", "docker")
    monkeypatch.setenv("MCBE_EDITOR_HOST", "0.0.0.0")
    monkeypatch.setenv("MCBE_REQUIRE_SERVER_OFFLINE", "true")
    monkeypatch.setenv("MCBE_READ_ONLY", "true")
    monkeypatch.setenv("MCBE_TRUST_PROXY_HEADERS", "true")
    monkeypatch.setenv("MCBE_TRUSTED_HOSTS", ".external.invalid")
    # prepare_environment writes a few process settings; restore them after this test.
    for name in ("MCBE_EDITOR_PORT", "MCBE_OPEN_BROWSER", "MCBE_LOCAL_HEARTBEAT_SHUTDOWN", "MCBE_DATA_ROOT"):
        monkeypatch.setenv(name, os.environ.get(name, ""))
    data = desktop_app.prepare_environment(tmp_path / "Daten ü", 5001)
    assert data == tmp_path / "Daten ü"
    assert os.environ["MCBE_EDITOR_HOST"] == "127.0.0.1"
    assert os.environ["MCBE_EDITOR_MODE"] == "local"
    assert os.environ["MCBE_OPEN_BROWSER"] == "false"
    assert os.environ["MCBE_LOCAL_HEARTBEAT_SHUTDOWN"] == "false"
    assert os.environ["MCBE_REQUIRE_SERVER_OFFLINE"] == "true"
    assert os.environ["MCBE_READ_ONLY"] == "true"
    assert os.environ["MCBE_TRUST_PROXY_HEADERS"] == "false"
    assert os.environ["MCBE_TRUSTED_HOSTS"] == "localhost,127.0.0.1,[::1]"


@pytest.mark.parametrize("module", sorted(desktop_worker.WORKERS))
def test_desktop_worker_runs_without_starting_the_application(tmp_path, module):
    output = tmp_path / "Ausgabe ü.txt"
    result = subprocess.run(
        [sys.executable, str(ROOT / "desktop.py"), "--worker", module, "--worker-output", str(output), "--", "--help"],
        cwd=tmp_path,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert "usage:" in output.read_text(encoding="utf-8").lower()
    assert not (tmp_path / "data").exists()


def test_desktop_worker_refuses_arbitrary_module(tmp_path):
    with pytest.raises(ValueError, match="Unsupported"):
        desktop_worker.worker_main("os", tmp_path / "output", [])
    assert not (tmp_path / "output").exists()


def test_frozen_updater_uses_explicit_worker_and_utf8_file(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    seen = {}

    def run(command, **kwargs):
        seen.update(command=command, **kwargs)
        Path(command[command.index("--worker-output") + 1]).write_text("Überprüfung ✓", encoding="utf-8")
        return SimpleNamespace(returncode=7)

    monkeypatch.setattr(desktop_worker.subprocess, "run", run)
    result = update_script_runner._run_update([sys.executable, "-m", "scripts.update_db", "--help"], cwd=str(tmp_path), env={}, timeout=12)
    assert result.returncode == 7
    assert result.stdout == "Überprüfung ✓"
    assert seen["command"][1:3] == ["--worker", "scripts.update_db"]
    assert "-m" not in seen["command"]
    assert seen["timeout"] == 12
    assert not Path(seen["command"][4]).exists()


@pytest.mark.parametrize("dirty,accept,closes", [(False, False, True), (True, False, False), (True, True, True)])
def test_close_guard_preserves_unsaved_edits(dirty, accept, closes):
    window = Mock()
    window.evaluate_js.return_value = {"dirty": dirty, "title": "Unsaved", "message": "Discard?"}
    window.create_confirmation_dialog.return_value = accept
    guard = desktop_app.CloseGuard(window, lambda: False)
    guard._confirming.acquire()
    guard._confirm()
    assert guard.allowed is closes
    assert window.destroy.called is closes
    assert window.create_confirmation_dialog.called is dirty


def test_close_guard_does_not_assume_failed_renderer_is_clean():
    window = Mock()
    window.evaluate_js.side_effect = RuntimeError("renderer stopped")
    window.create_confirmation_dialog.return_value = False
    guard = desktop_app.CloseGuard(window, lambda: False)
    guard._confirming.acquire()
    guard._confirm()
    window.create_confirmation_dialog.assert_called_once()
    window.destroy.assert_not_called()


def test_close_guard_waits_for_write_before_closing(monkeypatch):
    window = Mock()
    window.evaluate_js.return_value = {"dirty": False}
    pending = Mock(side_effect=[True, True, False, False])
    monkeypatch.setattr(desktop_app.time, "sleep", Mock())
    guard = desktop_app.CloseGuard(window, pending)
    guard._confirming.acquire()
    guard._confirm()
    desktop_app.time.sleep.assert_called_once()
    window.destroy.assert_called_once()


def test_native_dialog_adapter_bypasses_python_cli(monkeypatch):
    provider = Mock(return_value="C:/Welten/Überwelt")
    monkeypatch.setattr(gui_dialogs, "_desktop_dialog", provider)
    monkeypatch.setattr(gui_dialogs, "run_gui_script", Mock(side_effect=AssertionError("Python CLI must not run")))
    assert gui_dialogs.select_folder("C:/Welten") == "C:/Welten/Überwelt"
    assert provider.call_args.kwargs == {"folder": True, "initial_dir": "C:/Welten"}
    gui_dialogs.select_player_export()
    assert "*.mcbe-player.zip" in provider.call_args.kwargs["file_types"][0]


@pytest.mark.parametrize(
    "extra",
    [
        "data/settings.json",
        "DATA/settings.json",
        "fixtures/private/world",
        ".env.local",
        ".ENV.local",
        "setup.bat",
        "a.mcbe-player.zip",
        "A.MCBE-PLAYER.ZIP",
        "a.mcbe-player-bundle.zip",
        "_internal/static/cache/terrain.bin",
        "_internal/static/world/level.dat",
        "_internal/static/world/db/000001.LDB",
        "_internal/templates/AGENTS.override.md",
        "_internal/static/AGENTS.md",
        "_internal/static/Settings.json",
        "_internal/static/world/World_Icon.jpeg",
        "_internal/static/db/MANIFEST-000002",
        "_internal/static/world_backup.ZIP",
        "_internal/static/base_library.zip",
        "_internal/static/Release_Manifest.json",
        "_internal/static/diagnose.JSONL.2",
        "_internal/templates/server.Log.1",
        "_internal/static/.world_RESTORING_123/a.bin",
        "_internal/static/world_backups/a.bin",
        "_internal/static/level.dat~",
    ],
)
def test_desktop_bundle_rejects_private_or_unrelated_files(tmp_path, extra):
    path = tmp_path / extra
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()
    with pytest.raises(ValueError, match="Unexpected"):
        verify_bundle(tmp_path)


def test_desktop_bundle_requires_embedded_python_and_assets(tmp_path):
    (tmp_path / "_internal").mkdir()
    (tmp_path / "_internal" / "base_library.zip").touch()
    with pytest.raises(ValueError, match="Missing"):
        verify_bundle(tmp_path)


def test_desktop_bundle_requires_offline_icons_and_screenshots(tmp_path):
    for name in ("MCBEInventoryEditor.exe", "_internal/python314.dll", "_internal/templates/index.html", "_internal/static/app.js"):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    with pytest.raises(ValueError, match="item-icons.png"):
        verify_bundle(tmp_path)
    (tmp_path / "_internal/static/item-icons.png").touch()
    with pytest.raises(ValueError, match="docs/assets/"):
        verify_bundle(tmp_path)


def test_desktop_notices_use_installed_components_and_supplement_missing_wheel_files(tmp_path, monkeypatch):
    build = tmp_path / "build"
    build.mkdir()
    (build / "LICENSE.txt").write_bytes(b"CPython notice")
    (build / "COPYING.txt").write_bytes(b"PyInstaller terms and bootloader exception")
    monkeypatch.setattr(sys, "base_prefix", str(build))
    entry = SimpleNamespace(name="COPYING.txt", locate=lambda: build / "COPYING.txt")
    monkeypatch.setattr(build_desktop, "distribution", lambda name: SimpleNamespace(files=[entry] if name == "pyinstaller" else []))
    bundle = tmp_path / "bundle"
    (bundle / "_internal").mkdir(parents=True)

    build_desktop.copy_licenses(bundle)

    assert (bundle / "_internal/PYTHON_LICENSE.txt").read_bytes() == (build / "LICENSE.txt").read_bytes()
    assert (bundle / "licenses/PyInstaller.txt").read_bytes() == (build / "COPYING.txt").read_bytes()
    for name, owner in (("WebView2.txt", "Microsoft Corporation"), ("proxy_tools.txt", "Jonathan Tushman")):
        notice = (bundle / "licenses" / name).read_bytes()
        assert notice == (ROOT / "packaging/windows/licenses" / name).read_bytes()
        assert owner.encode() in notice
        assert b"Redistribution and use" in notice


@pytest.mark.parametrize("has_policy", [False, True])
def test_desktop_bundles_the_build_runtimes_ssl_policy_without_other_certificates(tmp_path, monkeypatch, has_policy):
    runtime = tmp_path / "Lib"
    runtime.mkdir()
    monkeypatch.setattr(build_desktop.ssl, "__file__", str(runtime / "ssl.py"))
    policy = runtime / "codex-rejected-cas.pem"
    if has_policy:
        policy.write_text("runtime CA policy", encoding="ascii")
    (runtime / "unrelated-private.pem").write_text("unrelated file", encoding="ascii")

    expected = [(str(policy), ".")] if has_policy else []
    assert build_desktop.ssl_runtime_data_files() == expected


def test_frozen_scanner_requires_the_embedded_hash_even_if_sidecar_matches(tmp_path, monkeypatch):
    from mcbe_editor import native_discovery

    def fake_build(_destination):
        directory = tmp_path / "native" / "scan" / "bin"
        directory.mkdir(parents=True)
        binary = directory / ("mcbe-scan.exe" if os.name == "nt" else "mcbe-scan")
        binary.write_bytes(b"synthetic scanner")
        binary.with_suffix(".sha256").write_text(hashlib.sha256(binary.read_bytes()).hexdigest(), encoding="ascii")
        return binary

    monkeypatch.setattr(build_scan, "build_scan", fake_build)
    files, hook = build_scan.desktop_scan_files(tmp_path)
    binary = Path(files[0][0])
    monkeypatch.setattr(native_discovery, "_ROOT", tmp_path)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_mcbe_scan_sha256", None, raising=False)
    assert native_discovery._executable() is None
    runpy.run_path(str(hook))
    assert native_discovery._executable() == binary
    binary.write_bytes(b"replaced")
    binary.with_suffix(".sha256").write_text(hashlib.sha256(binary.read_bytes()).hexdigest(), encoding="ascii")
    assert native_discovery._executable() is None


def test_native_scan_probe_uses_real_helper_when_built(monkeypatch):
    from mcbe_editor import native_discovery

    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    if native_discovery._executable() is None:
        pytest.skip("Build with python scripts/build_scan.py to exercise the real Rust process")
    desktop_app._probe_native_scan()


@pytest.mark.parametrize("failure", ["disabled", "missing", "error", "incomplete"])
def test_native_scan_probe_cannot_pass_via_fallback(monkeypatch, failure):
    from mcbe_editor import native_discovery

    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0" if failure == "disabled" else "1")
    monkeypatch.setattr(native_discovery, "_executable", lambda: None if failure == "missing" else Path("synthetic"))
    run = Mock(side_effect=native_discovery._UnavailableError if failure == "error" else None, return_value=(1, [(b"player_probe", b"ok")]))
    monkeypatch.setattr(native_discovery, "_run", run)
    with pytest.raises(RuntimeError, match="Packaged Rust scanner"):
        desktop_app._probe_native_scan()
    assert run.call_count == int(failure not in {"disabled", "missing"})


@pytest.mark.parametrize("backend", ["native", "disabled_scan", "missing", "incorrect"])
def test_frozen_diagnose_requires_a_working_native_crc32c(monkeypatch, tmp_path, backend):
    import urllib.request

    from mcbe_editor import leveldb_readonly

    response = SimpleNamespace(status=200, read=lambda: b"packaged asset")
    opener = Mock()
    opener.open.side_effect = lambda *args, **kwargs: contextlib.nullcontext(response)
    monkeypatch.setattr(urllib.request, "build_opener", Mock(return_value=opener))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    native = Mock(return_value=0xE3069283 if backend in ("native", "disabled_scan") else 0)
    monkeypatch.setattr(leveldb_readonly, "_native_crc32c", None if backend == "missing" else native)
    probe = Mock()
    monkeypatch.setattr(desktop_app, "_probe_native_scan", probe)
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0" if backend == "disabled_scan" else "1")
    workers = Mock(return_value=SimpleNamespace(returncode=0, stdout="usage: updater --help"))
    monkeypatch.setattr(desktop_app, "run_frozen_update", workers)
    application = SimpleNamespace(APP_ROOT=tmp_path, APP_CONFIG=SimpleNamespace(data_root=str(tmp_path / "data")))
    server = SimpleNamespace(port=12345)

    if backend in ("native", "disabled_scan"):
        result = desktop_app._diagnose(application, server)
        assert result["ok"] is True
        assert result["checks"]["runtime"] == runtime_versions.runtime_description()
        assert result["checks"]["native_crc32c"] is True
        assert result["checks"]["native_scan"] == ("disabled" if backend == "disabled_scan" else True)
        assert probe.call_count == int(backend == "native")
        native.assert_called_once_with(b"123456789")
        assert workers.call_count == len(desktop_app.WORKERS)
    else:
        with pytest.raises(RuntimeError, match="native CRC32C check failed"):
            desktop_app._diagnose(application, server)
        probe.assert_not_called()
        workers.assert_not_called()


@pytest.mark.parametrize("check", ["native_crc32c", "native_scan", "runtime"])
@pytest.mark.parametrize("status", [True, False, None, "disabled"])
def test_bundle_smoke_requires_native_checks_and_matching_runtime(monkeypatch, tmp_path, check, status):
    bundle = tmp_path / "bundle"
    temporary = tmp_path / "smoke"
    bundle.mkdir()
    temporary.mkdir()
    monkeypatch.setenv("SYSTEMROOT", str(tmp_path / "Windows"))
    checks = {"native_close": True, "native_crc32c": True, "native_scan": True, "runtime": runtime_versions.runtime_description()}
    if status is None:
        del checks[check]
    elif status is not True:
        checks[check] = status

    def run(command, **kwargs):
        report = Path(command[command.index("--diagnose") + 1])
        report.write_text(json.dumps({"ok": True, "checks": checks}), encoding="utf-8")
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(build_desktop.subprocess, "run", run)
    recovery = Mock()
    monkeypatch.setattr(build_desktop, "smoke_recovery", recovery)
    if status is True:
        build_desktop.smoke_bundle(bundle, temporary)
        recovery.assert_called_once()
    else:
        with pytest.raises(RuntimeError, match="Packaged application check failed"):
            build_desktop.smoke_bundle(bundle, temporary)
        recovery.assert_not_called()


@pytest.mark.parametrize("state", [None, {}, {"dirty": 0}, {"dirty": "false"}, {"dirty": True}])
def test_close_guard_requires_an_explicit_clean_state(state):
    window = Mock()
    window.evaluate_js.return_value = state
    window.create_confirmation_dialog.return_value = False
    guard = desktop_app.CloseGuard(window, lambda: False)
    guard._confirming.acquire()
    guard._confirm()
    window.create_confirmation_dialog.assert_called_once()
    window.destroy.assert_not_called()
    assert not guard.allowed


def test_close_guard_recovers_from_a_nonreturning_renderer_without_spawning_more_queries(monkeypatch):
    release = threading.Event()
    entered = threading.Event()

    def blocked_query(_script):
        entered.set()
        release.wait()
        return {"dirty": False}

    window = Mock()
    window.evaluate_js.side_effect = blocked_query
    window.create_confirmation_dialog.return_value = False
    monkeypatch.setattr(desktop_app, "CLOSE_STATE_TIMEOUT", 0.02)
    guard = desktop_app.CloseGuard(window, lambda: False)
    try:
        for _ in range(2):
            assert guard._confirming.acquire(blocking=False)
            guard._confirm()
        assert entered.wait(1)
        window.evaluate_js.assert_called_once()
        assert window.create_confirmation_dialog.call_count == 2
        assert not guard.allowed
        window.destroy.assert_not_called()
    finally:
        release.set()
        # Do not let the query outlive the test's patched objects.
        assert guard._querying.acquire(timeout=2)
        guard._querying.release()
    window.destroy.assert_not_called()  # A late clean result cannot close a cancelled window.


def test_close_guard_waits_for_a_write_started_during_confirmation(monkeypatch):
    window = Mock()
    window.evaluate_js.return_value = {"dirty": True, "title": "Unsaved", "message": "Discard?"}
    window.create_confirmation_dialog.return_value = True
    pending = Mock(side_effect=[False, True, True, False])
    monkeypatch.setattr(desktop_app.time, "sleep", lambda _seconds: window.destroy.assert_not_called())
    guard = desktop_app.CloseGuard(window, pending)
    guard._confirming.acquire()
    guard._confirm()
    assert pending.call_count == 4
    window.destroy.assert_called_once()


def test_close_guard_failed_destroy_does_not_bypass_the_next_close():
    window = Mock()
    window.evaluate_js.return_value = {"dirty": False}
    window.destroy.side_effect = RuntimeError("window unavailable")
    guard = desktop_app.CloseGuard(window, lambda: False)
    guard._confirming.acquire()
    guard._confirm()
    assert not guard.allowed
    assert guard._confirming.acquire(blocking=False)
    guard._confirming.release()


def test_windowed_log_rotates_instead_of_growing_without_bound(tmp_path):
    path = tmp_path / "desktop.log"
    with desktop_app.desktop_log(path) as stream:
        stream.handler.maxBytes = 64
        for _ in range(8):
            assert stream.write("x" * 40) == 40
        stream.flush()
        assert not stream.isatty()
    logs = list(tmp_path.iterdir())
    assert len(logs) == 4  # current log plus three backups
    assert all(log.stat().st_size == 40 for log in logs)


@pytest.mark.parametrize("args", [["--with-window"], ["--recovery-report", "out.txt"], ["--diagnose", "out.json", "--recover"], ["--work", "os"]])
def test_desktop_rejects_incompatible_or_abbreviated_modes(args):
    with pytest.raises(SystemExit) as error:
        desktop_app.main(args)
    assert error.value.code == 2


def test_windowed_log_failure_does_not_recurse_into_redirected_stderr(tmp_path, monkeypatch):
    import contextlib
    import logging

    previous = logging.raiseExceptions
    with desktop_app.desktop_log(tmp_path / "desktop.log") as stream:
        fail = Mock(side_effect=OSError("disk full"))
        monkeypatch.setattr(stream.handler, "shouldRollover", fail)
        with contextlib.redirect_stderr(stream):
            assert stream.write("message") == len("message")
        fail.assert_called_once()
    assert logging.raiseExceptions is previous


@pytest.mark.parametrize("outcome", ["normal", "exception", "return", "shutdown_error", "notice_error", "navigation_error"])
def test_desktop_supervises_server_lifecycle(tmp_path, monkeypatch, outcome):
    """A real worker thread; only OS window and application dependencies are doubles."""
    release = threading.Event()
    window = MagicMock()
    window.create_confirmation_dialog.return_value = False
    for name in ("closing", "closed"):
        event = getattr(window.events, name)
        event.__iadd__.return_value = event
    if outcome == "notice_error":
        window.create_confirmation_dialog.side_effect = RuntimeError("dialog unavailable")

    def serve():
        assert release.wait(5), "test host did not shut down its server"
        if outcome in {"exception", "shutdown_error", "notice_error"}:
            raise RuntimeError("injected HTTP failure")

    server = SimpleNamespace(port=5001, serve_forever=serve, shutdown=release.set)
    application = SimpleNamespace(
        create_local_server=Mock(return_value=server),
        gui_dialogs=Mock(),
        has_pending_operations=lambda: False,
    )

    def start(func, **kwargs):
        assert kwargs["gui"] == "edgechromium"
        if outcome in {"exception", "return", "notice_error"}:
            release.set()
            func()  # waits for the real failing worker, then offers a visible error
            window.create_confirmation_dialog.assert_called_once()
            window.destroy.assert_not_called()  # cancellation preserves the document
        else:
            monitor = threading.Thread(target=func)
            monitor.start()
        window.events.closed.__iadd__.call_args.args[0]()
        if outcome in {"normal", "shutdown_error", "navigation_error"}:
            monitor.join(timeout=5)
            assert not monitor.is_alive()

    view = SimpleNamespace(settings={}, create_window=Mock(return_value=window), start=start)
    monkeypatch.setitem(sys.modules, "main", application)
    monkeypatch.setitem(sys.modules, "webview", view)
    navigation = Mock()
    if outcome == "navigation_error":
        navigation.wait_ready.side_effect = RuntimeError("injected navigation failure")
    monkeypatch.setattr(desktop_app, "DesktopNavigation", Mock(return_value=navigation))
    monkeypatch.setattr(desktop_app, "_wait_for_server", Mock())
    if outcome == "navigation_error":
        with pytest.raises(RuntimeError, match="injected navigation failure"):
            desktop_app.run_desktop(tmp_path, 5001)
        window.destroy.assert_called_once()
    elif outcome in {"notice_error", "shutdown_error"}:
        with pytest.raises(RuntimeError, match="HTTP server failed"):
            desktop_app.run_desktop(tmp_path, 5001)
    else:
        assert desktop_app.run_desktop(tmp_path, 5001) == (0 if outcome == "normal" else 1)
    assert application.gui_dialogs.set_desktop_dialog.call_args.args == (None,)
    assert not any(thread.name == "desktop-http" for thread in threading.enumerate())


@pytest.mark.parametrize("allowed", [(False,), (True, False)])
def test_close_state_does_not_trust_a_foreign_document(allowed):
    window = Mock()
    window.evaluate_js.return_value = {"dirty": False}
    guard = desktop_app.CloseGuard(window, lambda: False, Mock(side_effect=allowed))
    assert guard._close_state() is None
    assert window.evaluate_js.called is allowed[0]


@pytest.mark.parametrize("shutdown_error", [False, True])
def test_headless_diagnose_includes_shutdown_failure(tmp_path, monkeypatch, shutdown_error):
    import json

    release = threading.Event()

    def serve():
        assert release.wait(5)
        if shutdown_error:
            raise RuntimeError("shutdown failed")

    server = SimpleNamespace(port=5001, serve_forever=serve, shutdown=release.set)
    application = SimpleNamespace(create_local_server=lambda *args: server, gui_dialogs=Mock())
    monkeypatch.setitem(sys.modules, "main", application)
    monkeypatch.setattr(desktop_app, "_wait_for_server", Mock())
    monkeypatch.setattr(desktop_app, "_diagnose", lambda *args: {"ok": True, "checks": {"/healthz": True}})
    report = tmp_path / "report.json"
    assert desktop_app.run_desktop(tmp_path, 5001, diagnose=report) == int(shutdown_error)
    result = json.loads(report.read_text())
    assert result["ok"] is not shutdown_error
    assert result["checks"]["/healthz"] is True
    if shutdown_error:
        assert result["error"] == "shutdown failed"


@pytest.mark.parametrize("payload", [b'{"success":true,"status":"ok"}', b'{"status":"wrong"}', b"not json"])
def test_desktop_readiness_requires_health_response_and_bypasses_proxy(monkeypatch, payload):
    import urllib.request

    opener = Mock()
    response = SimpleNamespace(status=200, read=lambda _limit: payload)
    opener.open.return_value = contextlib.nullcontext(response)
    build = Mock(return_value=opener)
    monkeypatch.setattr(urllib.request, "build_opener", build)
    if payload == b'{"success":true,"status":"ok"}':
        desktop_app._wait_for_server(SimpleNamespace(port=12345), threading.Event())
    else:
        with pytest.raises((ValueError, RuntimeError)):
            desktop_app._wait_for_server(SimpleNamespace(port=12345), threading.Event())
    assert build.call_args.args[0].proxies == {}
    assert opener.open.call_args.args == ("http://127.0.0.1:12345/healthz",)
    assert 0 < opener.open.call_args.kwargs["timeout"] <= 1


@pytest.mark.parametrize("already_stopped", [False, True])
def test_desktop_readiness_stops_on_failure_or_deadline(monkeypatch, already_stopped):
    import urllib.request

    opener = Mock()
    opener.open.side_effect = OSError("connection refused")
    monkeypatch.setattr(urllib.request, "build_opener", Mock(return_value=opener))
    monkeypatch.setattr(desktop_app, "SERVER_START_TIMEOUT", 0.01)
    finished = threading.Event()
    if already_stopped:
        finished.set()
    with pytest.raises(RuntimeError, match="did not become ready"):
        desktop_app._wait_for_server(SimpleNamespace(port=12345), finished)
    assert opener.open.called is not already_stopped


@pytest.mark.parametrize("failure", ["readiness", "thread_start"])
def test_desktop_startup_failure_cleans_up_without_opening_window(tmp_path, monkeypatch, failure):
    released = threading.Event()
    server = SimpleNamespace(port=5001, serve_forever=lambda: released.wait(5), shutdown=released.set)
    application = SimpleNamespace(create_local_server=lambda *args: server, gui_dialogs=Mock())
    window_factory = Mock()
    monkeypatch.setitem(sys.modules, "main", application)
    monkeypatch.setitem(sys.modules, "webview", SimpleNamespace(create_window=window_factory))
    fail = Mock(side_effect=RuntimeError("injected startup failure"))
    if failure == "readiness":
        monkeypatch.setattr(desktop_app, "_wait_for_server", fail)
    else:
        monkeypatch.setattr(threading.Thread, "start", fail)
    with pytest.raises(RuntimeError, match="injected startup failure"):
        desktop_app.run_desktop(tmp_path, 5001)
    assert released.is_set()
    assert application.gui_dialogs.set_desktop_dialog.call_args.args == (None,)
    window_factory.assert_not_called()
    assert not any(thread.name == "desktop-http" for thread in threading.enumerate())
