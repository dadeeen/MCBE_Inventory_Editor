from __future__ import annotations

import os
import random
import re
import selectors
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack, suppress
from dataclasses import dataclass, field
from itertools import batched
from typing import Any

from .config import AppConfig

RAKNET_MAGIC = bytes.fromhex("00ffff00fefefefefdfdfdfd12345678")
NETHERNET_JOIN_PATH = "/v1/join"
_HTTP_STATUS_LINE = re.compile(rb"HTTP/1\.[01] ([1-5][0-9][0-9])[ \r]")
_MAX_STATUS_LINE_BYTES = 256
_MAX_RAKNET_PROBES = 8
_MAX_NETHERNET_CONNECTIONS = 16
_TRUE_STRING_VALUES = {"1", "true", "yes", "ja", "on", "confirmed"}
_STATUS_REVISION_LOCK = threading.Lock()
_STATUS_REVISION = 0


def _message_fields(message_key: str, **message_params: object) -> dict[str, object]:
    message = message_key
    for name, value in message_params.items():
        message = message.replace(f"{{{name}}}", str(value))
    return {
        "message": message,
        "message_key": message_key,
        "message_params": message_params,
    }


class ServerStatusProbeError(OSError):
    """An expected probe failure with a stable, localizable API message."""

    def __init__(self, message_key: str, *, technical_error: str = "", **message_params: object):
        self.message_key = message_key
        self.message_params = message_params
        self.technical_error = technical_error
        super().__init__(_message_fields(message_key, **message_params)["message"])


def _observed_status(status: dict[str, object]) -> dict[str, object]:
    global _STATUS_REVISION
    with _STATUS_REVISION_LOCK:
        _STATUS_REVISION += 1
        revision = _STATUS_REVISION
    return {**status, "server_status_revision": revision}


def _bedrock_ping_packet() -> bytes:
    ping_time = int(time.time() * 1000)
    client_guid = random.getrandbits(64)
    return b"\x01" + ping_time.to_bytes(8, "big", signed=True) + RAKNET_MAGIC + client_guid.to_bytes(8, "big")


def _parse_bedrock_pong(response: bytes) -> dict:
    if not response:
        return {"status": "unknown", **_message_fields("Leere Serverantwort.")}
    if response[0] != 0x1C:
        return {"status": "unknown", **_message_fields("Unerwartete Bedrock-Serverantwort.")}

    motd = ""
    if len(response) > 35:
        try:
            motd_len = int.from_bytes(response[33:35], "big")
            motd = response[35 : 35 + motd_len].decode("utf-8", errors="replace")
        except Exception:
            motd = ""
    return {"status": "online", **_message_fields("Server erreichbar."), "motd": motd}


def _bedrock_unconnected_ping(host: str, port: int, timeout: float = 1.5) -> dict:
    """Return Bedrock ping status for IPv4 or IPv6 server addresses.

    Try distinct addresses concurrently, each with its full timeout. Only
    a positive reply can finish the check before all addresses have replied
    or timed out. A missing UDP response cannot prove the server is offline.
    """

    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_DGRAM)
    except OSError as exc:
        raise ServerStatusProbeError(
            "Serverstatus unbekannt: Serveradresse konnte nicht aufgelöst werden.",
            technical_error=str(exc),
        ) from exc
    if not addresses:
        raise ServerStatusProbeError("Serverstatus unbekannt: Serveradresse konnte nicht aufgelöst werden.")

    targets = {}
    for family, socktype, proto, _canonname, sockaddr in addresses:
        targets.setdefault(sockaddr, (family, socktype, proto))
    packet = _bedrock_ping_packet()

    saw_timeout = False
    last_error: OSError | None = None
    first_unknown_response: tuple[int, dict] | None = None
    # Bound open sockets even for large DNS replies. Give each batch a fresh
    # deadline so an unresponsive family cannot starve the remaining targets.
    for batch in batched(enumerate(targets.items()), _MAX_RAKNET_PROBES):
        with ExitStack() as sockets, selectors.DefaultSelector() as selector:
            for index, (address, args) in batch:
                try:
                    sock = sockets.enter_context(socket.socket(*args))
                    sock.setblocking(False)
                    sock.sendto(packet, address)
                    selector.register(sock, selectors.EVENT_READ, index)
                except OSError as exc:
                    last_error = exc
            deadline = time.monotonic() + timeout
            while selector.get_map():
                remaining = deadline - time.monotonic()
                ready = selector.select(remaining) if remaining > 0 else []
                if not ready:
                    saw_timeout = True
                    break
                for key, _ in ready:
                    try:
                        response, _addr = key.fileobj.recvfrom(4096)
                    except (BlockingIOError, InterruptedError):
                        continue
                    except OSError as exc:
                        last_error = exc
                    else:
                        parsed = _parse_bedrock_pong(response)
                        if parsed.get("status") == "online":
                            return parsed
                        if first_unknown_response is None or key.data < first_unknown_response[0]:
                            first_unknown_response = key.data, parsed
                    selector.unregister(key.fileobj)
    if first_unknown_response is not None:
        return first_unknown_response[1]
    if saw_timeout:
        raise TimeoutError("Keine Antwort vom Server.")
    assert last_error is not None
    raise last_error


def _http_authority(host: str, port: int) -> str:
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    return f"{host}:{port}"


def _nethernet_status_response(head: bytes | bytearray) -> dict:
    if not head:
        raise ConnectionResetError("Verbindung ohne Antwort geschlossen.")
    match = _HTTP_STATUS_LINE.match(head)
    if match is None:
        return {"status": "unknown", **_message_fields("Unerwartete Antwort am Serverport.")}
    code = int(match.group(1))
    if 200 <= code < 300:
        return {"status": "online", **_message_fields("Server erreichbar (NetherNet).")}
    return {
        "status": "unknown",
        **_message_fields("Unerwartete HTTP-Antwort am Serverport (Status {status}).", status=code),
    }


@dataclass
class _NetherNetConnection:
    address_index: int
    deadline: float
    sent: int = 0
    head: bytearray = field(default_factory=bytearray)


def _advance_nethernet_connection(conn: socket.socket, state: _NetherNetConnection, request: bytes, events: int) -> dict | None:
    if events & selectors.EVENT_WRITE:
        if state.sent == 0:
            error = conn.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
            if error:
                raise OSError(error, os.strerror(error))
        sent = conn.send(request[state.sent :])
        if sent == 0:
            raise ConnectionResetError("Verbindung ohne Antwort geschlossen.")
        state.sent += sent
        return None
    chunk = conn.recv(_MAX_STATUS_LINE_BYTES - len(state.head))
    state.head.extend(chunk)
    if chunk and b"\n" not in state.head and len(state.head) < _MAX_STATUS_LINE_BYTES:
        return None
    return _nethernet_status_response(state.head)


def _nethernet_join_probe(host: str, port: int, timeout: float = 1.5) -> dict:
    """Return Bedrock status from a NetherNet server's HTTP signaling endpoint.

    A server with ``transport=nethernet`` ignores RakNet pings. That value is in
    the server.properties template of current releases; a file without the key
    keeps RakNet. NetherNet accepts an HTTP signaling handshake on TCP
    ``server-port`` and answers ``GET /v1/join`` with 2xx while the server runs;
    the itzg image uses the same request as its health check. Any other HTTP
    status, such as a reverse proxy's 502 while the server is down, stays
    unknown. Up to sixteen connections run concurrently. Each address gets
    its full timeout once a slot opens, even if all earlier attempts stalled.
    All sockets close before returning, including on early success.
    """

    addresses = list(dict.fromkeys(socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)))
    if not addresses:
        raise ServerStatusProbeError("Serverstatus unbekannt: Serveradresse konnte nicht aufgelöst werden.")
    request = f"GET {NETHERNET_JOIN_PATH} HTTP/1.1\r\nHost: {_http_authority(host, port)}\r\nConnection: close\r\n\r\n".encode("ascii", errors="replace")
    first_unknown_response: tuple[int, dict] | None = None
    last_error: OSError | None = None
    pending = iter(enumerate(addresses))
    with selectors.DefaultSelector() as selector:
        try:
            while True:
                while len(selector.get_map()) < _MAX_NETHERNET_CONNECTIONS:
                    next_address = next(pending, None)
                    if next_address is None:
                        break
                    index, (family, socktype, proto, _canonname, sockaddr) = next_address
                    conn = None
                    try:
                        conn = socket.socket(family, socktype, proto)
                        conn.setblocking(False)
                        with suppress(BlockingIOError, InterruptedError):
                            conn.connect(sockaddr)
                        selector.register(conn, selectors.EVENT_WRITE, _NetherNetConnection(index, time.monotonic() + timeout))
                    except OSError as exc:
                        if conn is not None:
                            conn.close()
                        last_error = exc
                    except BaseException:
                        if conn is not None:
                            conn.close()
                        raise
                if not selector.get_map():
                    break
                earliest = min(selector.get_map().values(), key=lambda key: key.data.deadline)
                remaining = earliest.data.deadline - time.monotonic()
                if remaining <= 0:
                    selector.unregister(earliest.fileobj)
                    earliest.fileobj.close()
                    last_error = TimeoutError("Keine Antwort vom Server.")
                    continue
                for key, events in selector.select(remaining):
                    conn, state = key.fileobj, key.data
                    try:
                        outcome = _advance_nethernet_connection(conn, state, request, events)
                        if outcome is None:
                            if state.sent == len(request) and events & selectors.EVENT_WRITE:
                                selector.modify(conn, selectors.EVENT_READ, state)
                            continue
                    except (BlockingIOError, InterruptedError):
                        continue
                    except OSError as exc:
                        last_error = exc
                    else:
                        if outcome.get("status") == "online":
                            return outcome
                        if first_unknown_response is None or state.address_index < first_unknown_response[0]:
                            first_unknown_response = state.address_index, outcome
                    selector.unregister(conn)
                    conn.close()
        finally:
            for key in list(selector.get_map().values()):
                key.fileobj.close()
    if first_unknown_response is not None:
        return first_unknown_response[1]
    if last_error is not None:
        raise last_error
    raise TimeoutError("Keine Antwort vom Server.")


def _probe_server(host: str, port: int) -> dict:
    """Probe both Bedrock transports at once; the first online answer wins.

    Waiting for both would add a full timeout whenever the other transport's
    port silently drops packets. The losing probe ends on its own timeout.
    Without an online answer, a RakNet result keeps its previous meaning; an
    HTTP answer from the server port is reported only when RakNet got none.
    """

    outcomes: dict[str, dict | Exception] = {}
    executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bedrock-status")
    try:
        futures = {
            executor.submit(_bedrock_unconnected_ping, host, port): "raknet",
            executor.submit(_nethernet_join_probe, host, port): "nethernet",
        }
        for future in as_completed(futures):
            transport = futures[future]
            try:
                outcome = future.result()
            except (OSError, UnicodeError) as exc:
                outcomes[transport] = exc
                continue
            if outcome.get("status") == "online":
                return {**outcome, "transport": transport}
            outcomes[transport] = outcome
    finally:
        executor.shutdown(wait=False, cancel_futures=True)
    raknet = outcomes["raknet"]
    if isinstance(raknet, dict):
        return raknet
    nethernet = outcomes["nethernet"]
    if isinstance(nethernet, dict):
        return nethernet
    raise raknet


def _boolish(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value == 1
    if isinstance(value, str):
        return value.strip().lower() in _TRUE_STRING_VALUES
    return False


def unknown_status_confirmation_from_payload(data: Any) -> bool:
    """Parse the explicit unknown-server confirmation flag from a request payload.

    Pure Hilfsfunktion ohne Flask-Kopplung: Die Web-Schicht (main.py) liest das
    Request-JSON und übergibt das Ergebnis explizit an ``write_gate``.
    """

    if not isinstance(data, dict):
        return False
    return _boolish(data.get("confirm_unknown_server_status"))


def check_server_status(config: AppConfig) -> dict:
    base = {
        "server_name": config.server_name,
        "server_host": config.server_host,
        "server_port": config.server_port,
        "require_server_offline": config.require_server_offline,
        "allow_edit_while_online": config.allow_edit_while_online,
        "read_only": bool(getattr(config, "read_only", False)),
    }

    if not config.server_host:
        return _observed_status(
            {
                **base,
                "status": "unknown",
                **_message_fields("Kein Minecraft-Server konfiguriert."),
            }
        )

    try:
        result = _probe_server(config.server_host, config.server_port)
        status = {**base, **result}
    except TimeoutError:
        status = {**base, "status": "unknown", **_message_fields("Keine Antwort vom Server.")}
    except ServerStatusProbeError as exc:
        status = {
            **base,
            "status": "unknown",
            **_message_fields(exc.message_key, **exc.message_params),
            "technical_error": exc.technical_error,
        }
    except OSError as exc:
        status = {
            **base,
            "status": "unknown",
            **_message_fields("Serverstatus unbekannt."),
            "technical_error": str(exc),
        }
    return _observed_status(status)


def _public_gate_config(config: AppConfig) -> dict:
    """Return only non-secret config fields useful for write-gate diagnostics."""

    return {
        "mode": config.mode,
        "server_name": config.server_name,
        "server_host": config.server_host,
        "server_port": config.server_port,
        "require_server_offline": config.require_server_offline,
        "allow_edit_while_online": config.allow_edit_while_online,
        "read_only": bool(getattr(config, "read_only", False)),
    }


def write_gate(config: AppConfig, status: dict | None = None, *, unknown_status_confirmed: bool | None = None) -> dict:
    status = status or check_server_status(config)
    allowed = True
    reason = "Bearbeitung erlaubt."
    override_active = False
    requires_unknown_server_confirmation = False
    # Die Bestätigung wird von der Web-Schicht explizit übergeben; dieses Modul
    # liest bewusst nicht mehr implizit aus dem Flask-Request.
    confirmed_unknown = bool(unknown_status_confirmed)

    status_value = status.get("status")
    if status_value == "unknown":
        if confirmed_unknown:
            allowed = True
            override_active = True
            reason = "Serverstatus unbekannt; Nutzerbestätigung für Schreibversuch liegt vor."
        else:
            allowed = False
            requires_unknown_server_confirmation = True
            reason = "Serverstatus unbekannt. Bitte bestätige vor dem Schreiben ausdrücklich, dass der Server gestoppt ist."
    elif config.require_server_offline and status_value == "online":
        allowed = False
        reason = "Server läuft noch. Bitte Server stoppen."

    # LevelDB read endpoints are always allowed because they must use the pure
    # readonly reader and never fall back to the writable LevelDbAdapter.
    # Server state is enforced at every write boundary instead.
    read_allowed = True
    read_only = bool(getattr(config, "read_only", False))
    if read_only:
        allowed = False
        override_active = False
        requires_unknown_server_confirmation = False
        reason = "Read-Only-Modus aktiv (MCBE_READ_ONLY). Welten können angesehen werden; Schreibaktionen bleiben blockiert."

    return {
        "allowed": allowed,
        "reason": reason,
        "override_active": override_active,
        "read_allowed": read_allowed,
        "read_only": read_only,
        "requires_unknown_server_confirmation": requires_unknown_server_confirmation,
        "unknown_status_confirmed": confirmed_unknown,
        "server_status": status,
        "config": _public_gate_config(config),
    }
