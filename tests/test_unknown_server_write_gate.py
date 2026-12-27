import socket
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from dataclasses import replace
from types import SimpleNamespace

import pytest


@pytest.fixture
def no_nethernet(monkeypatch):
    """Keep RakNet-focused status tests off the network: nothing answers on TCP."""

    from mcbe_editor import server_status

    def refuse(_host, _port):
        raise ConnectionRefusedError("no NetherNet listener")

    monkeypatch.setattr(server_status, "_nethernet_join_probe", refuse)


def test_unknown_server_status_requires_explicit_confirmation_before_write():
    from mcbe_editor.server_status import write_gate

    import main

    config = replace(
        main.APP_CONFIG,
        read_only=False,
        require_server_offline=True,
        allow_edit_while_online=False,
    )
    gate = write_gate(config, status={"status": "unknown"}, unknown_status_confirmed=False)
    assert gate["allowed"] is False
    assert gate["read_allowed"] is True
    assert gate["requires_unknown_server_confirmation"] is True
    assert gate["unknown_status_confirmed"] is False


def test_unknown_server_status_requires_confirmation_without_offline_lock():
    from mcbe_editor.server_status import write_gate

    import main

    config = replace(
        main.APP_CONFIG,
        read_only=False,
        require_server_offline=False,
        allow_edit_while_online=False,
    )
    gate = write_gate(config, status={"status": "unknown"}, unknown_status_confirmed=False)
    assert gate["allowed"] is False
    assert gate["read_allowed"] is True
    assert gate["requires_unknown_server_confirmation"] is True


def test_confirmed_unknown_server_status_allows_write_attempt():
    from mcbe_editor.server_status import write_gate

    import main

    config = replace(
        main.APP_CONFIG,
        read_only=False,
        require_server_offline=True,
        allow_edit_while_online=False,
    )
    gate = write_gate(config, status={"status": "unknown"}, unknown_status_confirmed=True)
    assert gate["allowed"] is True
    assert gate["read_allowed"] is True
    assert gate["requires_unknown_server_confirmation"] is False
    assert gate["unknown_status_confirmed"] is True


def test_confirmed_online_server_status_still_blocks_write():
    from mcbe_editor.server_status import write_gate

    import main

    config = replace(
        main.APP_CONFIG,
        read_only=False,
        require_server_offline=True,
        allow_edit_while_online=False,
    )
    gate = write_gate(config, status={"status": "online"}, unknown_status_confirmed=True)
    assert gate["allowed"] is False
    assert gate["read_allowed"] is True
    assert gate["requires_unknown_server_confirmation"] is False
    assert gate["unknown_status_confirmed"] is True
    assert "Server läuft noch" in gate["reason"]


@contextmanager
def _udp_listener(family=socket.AF_INET):
    with ExitStack() as stack:
        try:
            sock = stack.enter_context(socket.socket(family, socket.SOCK_DGRAM))
            sock.bind(("::1" if family == socket.AF_INET6 else "127.0.0.1", 0))
        except OSError as exc:
            if family == socket.AF_INET6:
                pytest.skip(f"IPv6 loopback is unavailable: {exc}")
            raise
        sock.settimeout(3)
        yield sock


@pytest.mark.usefixtures("no_nethernet")
def test_server_status_detects_ipv6_bedrock_pong_after_ipv4_socket_error(monkeypatch):
    from mcbe_editor.server_status import check_server_status

    import main

    with _udp_listener(socket.AF_INET6) as server, ThreadPoolExecutor(1) as pool:
        config = replace(main.APP_CONFIG, server_host="bedrock.example", server_port=server.getsockname()[1])
        addresses = [
            (socket.AF_INET, socket.SOCK_DGRAM, 17, "", ("127.0.0.1", config.server_port)),
            (socket.AF_INET6, socket.SOCK_DGRAM, 17, "", server.getsockname()),
        ]
        monkeypatch.setattr(socket, "getaddrinfo", lambda *_args, **_kwargs: addresses)
        real_socket = socket.socket

        def ipv6_only(family, *args):
            if family == socket.AF_INET:
                raise OSError("IPv4 unavailable")
            return real_socket(family, *args)

        monkeypatch.setattr(socket, "socket", ipv6_only)
        result = pool.submit(check_server_status, config)
        packet, peer = server.recvfrom(4096)
        assert packet[:1] == b"\x01"
        server.sendto(b"\x1c" + bytes(40), peer)
        assert result.result(timeout=3)["status"] == "online"


@pytest.mark.usefixtures("no_nethernet")
@pytest.mark.parametrize("first_reply", [None, b"?"])
def test_server_status_probes_distinct_families_concurrently_before_unknown(monkeypatch, first_reply):
    from mcbe_editor.server_status import check_server_status, write_gate

    import main

    with _udp_listener() as first, _udp_listener(socket.AF_INET6) as second, ThreadPoolExecutor(1) as pool:
        addresses = [(sock.family, socket.SOCK_DGRAM, 17, "", sock.getsockname()) for sock in (first, first, second)]
        monkeypatch.setattr(socket, "getaddrinfo", lambda *_args, **_kwargs: addresses)
        config = replace(main.APP_CONFIG, server_host="bedrock.example", server_port=19132, read_only=False, require_server_offline=True)
        result = pool.submit(check_server_status, config)
        _, peer = first.recvfrom(4096)
        # Both packets must arrive before the first address times out (1.5 s).
        second.settimeout(1)
        _, other = second.recvfrom(4096)
        if first_reply:
            first.sendto(first_reply, peer)
        second.sendto(b"\x1c" + bytes(40), other)
        status = result.result(timeout=3)
        assert status["status"] == "online"
        assert not write_gate(config, status, unknown_status_confirmed=True)["allowed"]
        first.setblocking(False)
        with pytest.raises(BlockingIOError):
            first.recvfrom(4096)


@pytest.mark.usefixtures("no_nethernet")
def test_server_status_keeps_timeout_unknown_after_all_addresses_timeout(monkeypatch):
    from mcbe_editor import server_status

    import main

    # Last address must still be tried when earlier batches time out.
    monkeypatch.setattr(server_status, "_MAX_RAKNET_PROBES", 1)
    ping = server_status._bedrock_unconnected_ping
    monkeypatch.setattr(server_status, "_bedrock_unconnected_ping", lambda host, port: ping(host, port, timeout=0.05))
    with _udp_listener() as first, _udp_listener() as second:
        addresses = [(s.family, socket.SOCK_DGRAM, 17, "", s.getsockname()) for s in (first, second)]
        monkeypatch.setattr(socket, "getaddrinfo", lambda *_args, **_kwargs: addresses)
        config = replace(main.APP_CONFIG, server_host="bedrock.example", server_port=19132)
        status = server_status.check_server_status(config)
        assert first.recvfrom(4096)[0] == second.recvfrom(4096)[0]
        assert status["status"] == "unknown"
        assert "Keine Antwort" in status["message"]


@pytest.mark.usefixtures("no_nethernet")
def test_server_status_exposes_structured_message_for_dns_failure(monkeypatch):
    from mcbe_editor.server_status import check_server_status

    import main

    def fail_resolution(*_args, **_kwargs):
        raise OSError("DNS lookup failed")

    monkeypatch.setattr(socket, "getaddrinfo", fail_resolution)

    config = replace(main.APP_CONFIG, server_host="missing.example", server_port=19132)
    status = check_server_status(config)

    assert status["status"] == "unknown"
    assert status["message_key"] == "Serverstatus unbekannt: Serveradresse konnte nicht aufgelöst werden."
    assert status["message_params"] == {}
    assert status["message"] == "Serverstatus unbekannt: Serveradresse konnte nicht aufgelöst werden."
    assert status["technical_error"] == "DNS lookup failed"


@pytest.mark.usefixtures("no_nethernet")
def test_every_server_status_observation_gets_a_new_revision(monkeypatch):
    from mcbe_editor import server_status

    import main

    monkeypatch.setattr(
        server_status,
        "_bedrock_unconnected_ping",
        lambda *_args, **_kwargs: {
            "status": "unknown",
            "message": "Leere Serverantwort.",
            "message_key": "Leere Serverantwort.",
            "message_params": {},
        },
    )
    config = replace(main.APP_CONFIG, server_host="bedrock.example", server_port=19132)

    first = server_status.check_server_status(config)
    second = server_status.check_server_status(config)

    assert second["server_status_revision"] == first["server_status_revision"] + 1


def test_leveldb_adapter_runs_bound_guard_before_open_and_each_write(monkeypatch):
    from mcbe_editor.db import LevelDbAdapter

    calls = []

    class FakeDb:
        def __init__(self, path):
            calls.append(("open", path))

        def put(self, key, value):
            calls.append(("put", key, value))

        def put_batch(self, data):
            calls.append(("batch", data))

    monkeypatch.setattr("mcbe_editor.db.LevelDbWriter", FakeDb)
    adapter = LevelDbAdapter("/tmp/world/db", write_guard=lambda label: calls.append(("guard", label)))
    adapter.put(b"player", b"data")
    adapter.put_batch({b"player": b"updated"})
    assert calls == [
        ("guard", "LevelDB-Öffnen"),
        ("open", "/tmp/world/db"),
        ("guard", "LevelDB-Schreiben"),
        ("put", b"player", b"data"),
        ("guard", "LevelDB-Batch-Schreiben"),
        ("batch", {b"player": b"updated"}),
    ]


@pytest.mark.parametrize("operation", ["open", "put", "put_batch"])
def test_leveldb_adapter_bound_guard_rejects_before_mutation(monkeypatch, operation):
    from mcbe_editor.db import LevelDbAdapter

    calls = []
    blocked = operation == "open"

    class FakeDb:
        def __init__(self, path):
            calls.append("open")

        def put(self, *_args):
            calls.append("put")

        def put_batch(self, *_args):
            calls.append("put_batch")

    def guard(_label):
        if blocked:
            raise ValueError("final gate blocked")

    monkeypatch.setattr("mcbe_editor.db.LevelDbWriter", FakeDb)
    if operation == "open":
        with pytest.raises(ValueError, match="final gate blocked"):
            LevelDbAdapter("/tmp/world/db", write_guard=guard)
        assert calls == []
    else:
        adapter = LevelDbAdapter("/tmp/world/db", write_guard=guard)
        blocked = True
        with pytest.raises(ValueError, match="final gate blocked"):
            if operation == "put":
                adapter.put(b"player", b"data")
            else:
                adapter.put_batch({b"player": b"data"})
        assert calls == ["open"]


def test_offline_adapter_is_independent_of_imported_web_modules(monkeypatch):
    import sys

    from mcbe_editor.db import LevelDbAdapter

    calls = []

    def unexpected_guard(_label):
        raise AssertionError("Offline tools must not discover a web guard")

    class FakeDb:
        def put(self, key, value):
            calls.append((key, value))

    monkeypatch.setattr("mcbe_editor.db.LevelDbWriter", lambda _: FakeDb())
    for name in ("main", "__main__", "wsgi_app"):
        monkeypatch.setitem(sys.modules, name, SimpleNamespace(require_final_world_write_allowed=unexpected_guard))
    LevelDbAdapter("/tmp/world/db").put(b"player", b"data")
    assert calls == [(b"player", b"data")]


def test_wsgi_app_instances_bind_their_own_guards_and_keep_sessions_isolated(monkeypatch, tmp_path):
    import importlib.util
    import sys
    from pathlib import Path

    import main

    calls = []

    class FakeDb:
        def __init__(self, path):
            calls.append(("open", path))

        def put(self, key, value):
            calls.append(("put", key, value))

    monkeypatch.setattr("mcbe_editor.db.LevelDbWriter", FakeDb)
    monkeypatch.setattr("mcbe_editor.server_status.check_server_status", lambda _: {"status": "offline"})
    applications = []
    for name, read_only in (("mcbe_wsgi_allowed", False), ("mcbe_wsgi_blocked", True)):
        monkeypatch.setenv("MCBE_DATA_ROOT", str(tmp_path / name))
        spec = importlib.util.spec_from_file_location(name, Path(main.__file__))
        module = importlib.util.module_from_spec(spec)
        monkeypatch.setitem(sys.modules, name, module)
        spec.loader.exec_module(module)
        module.APP_CONFIG = replace(module.APP_CONFIG, read_only=read_only, require_server_offline=True)
        applications.append(module)
    allowed, blocked = applications
    adapter = allowed.editor_service.db_factory("/tmp/allowed/db")
    with pytest.raises(blocked.FinalWriteGateBlockedError):
        blocked.editor_service.db_factory("/tmp/blocked/db")
    adapter.put(b"player", b"data")
    allowed.APP_CONFIG = replace(allowed.APP_CONFIG, read_only=True)
    with pytest.raises(allowed.FinalWriteGateBlockedError):
        adapter.put(b"player", b"changed")
    assert calls == [("open", "/tmp/allowed/db"), ("put", b"player", b"data")]


@pytest.mark.parametrize("require_server_offline", [False, True])
def test_player_save_route_honors_explicit_unknown_server_confirmation(require_server_offline):
    """Route-level: das Bestätigungsflag muss aus dem Request-JSON gelesen und
    explizit an write_gate übergeben werden (kein implizites Flask-Coupling mehr)."""

    from unittest.mock import Mock, patch

    import main

    previous_epoch = main._SERVER_ONLINE_EPOCH
    previous_config = main.APP_CONFIG
    main._SERVER_ONLINE_EPOCH = 0
    main.APP_CONFIG = replace(
        main.APP_CONFIG,
        require_server_offline=require_server_offline,
        allow_edit_while_online=False,
        read_only=False,
    )
    guard_token = main.server_guard_token()
    try:
        with (
            patch("main.CSRF_TOKEN", "gate-token"),
            patch("mcbe_editor.server_status.check_server_status", return_value={"status": "unknown", "message": "keine Antwort"}),
            patch.object(main.editor_service, "save_player", Mock(return_value={"success": True})) as save_player,
        ):
            client = main.app.test_client()
            client.testing = True

            blocked = client.post(
                "/api/player/save",
                json={
                    "world_path": "C:/world",
                    "player_key": "local_player",
                    "server_guard_epoch": 0,
                    "server_guard_token": guard_token,
                },
                headers={"X-CSRF-Token": "gate-token"},
            )
            assert blocked.status_code == 409
            blocked_data = blocked.get_json()
            assert blocked_data["success"] is False
            assert blocked_data["write_gate"]["requires_unknown_server_confirmation"] is True
            save_player.assert_not_called()

            confirmed = client.post(
                "/api/player/save",
                json={
                    "world_path": "C:/world",
                    "player_key": "local_player",
                    "server_guard_epoch": 0,
                    "server_guard_token": guard_token,
                    "confirm_unknown_server_status": True,
                },
                headers={"X-CSRF-Token": "gate-token"},
            )
            assert confirmed.status_code == 200
            assert confirmed.get_json()["success"] is True
            save_player.assert_called_once()
    finally:
        main._SERVER_ONLINE_EPOCH = previous_epoch
        main.APP_CONFIG = previous_config
