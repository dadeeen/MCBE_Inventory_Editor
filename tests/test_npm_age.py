import io
import json
from datetime import UTC, datetime, timedelta
from http.client import HTTPException
from unittest.mock import Mock

import pytest

from scripts import check_npm_age as age

NOW = datetime(2026, 8, 24, 12, 0, tzinfo=UTC)
CUTOFF = NOW - timedelta(days=7)
INTEGRITY = "sha512-" + "A" * 86 + "=="


def entry(name, version="1.2.3"):
    return {"version": version, "resolved": f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz", "integrity": INTEGRITY}


def lock(*, name="demo"):
    return {"lockfileVersion": 3, "packages": {"": {}, f"node_modules/{name}": entry(name)}}


def metadata(name="demo", version="1.2.3"):
    release = {"name": name, "version": version, "dist": {"tarball": entry(name, version)["resolved"], "integrity": INTEGRITY}}
    return {"versions": {version: release}, "time": {version: CUTOFF.isoformat()}}


@pytest.fixture(autouse=True)
def connection(monkeypatch):
    client = Mock()
    monkeypatch.setattr(age, "HTTPSConnection", client)
    return client


def test_scoped_name_uses_fixed_https_origin_and_exact_seven_day_boundary(connection):
    response = io.BytesIO(json.dumps(metadata("@scope/demo")).encode())
    response.status = 200
    connection.return_value.getresponse.return_value = response
    assert age.check_lock(lock(name="@scope/demo"), NOW) == 1
    connection.assert_called_once_with("registry.npmjs.org", timeout=30)
    connection.return_value.request.assert_called_once_with("GET", "/@scope%2Fdemo", headers={"Accept": "application/json"})


def test_nested_optional_package_checks_its_own_version_even_on_another_os(monkeypatch):
    data = lock()
    data["packages"]["node_modules/@scope/parent/node_modules/demo"] = {**entry("demo", "2.0.0"), "optional": True, "os": ["darwin"]}
    info = metadata()
    info["versions"].update(metadata(version="2.0.0")["versions"])
    info["time"]["2.0.0"] = (CUTOFF + timedelta(milliseconds=1)).isoformat()
    fetch = Mock(return_value=info)
    monkeypatch.setattr(age, "registry_metadata", fetch)
    with pytest.raises(ValueError, match="demo@2.0.0: published"):
        age.check_lock(data, NOW)
    fetch.assert_called_once_with("demo")


@pytest.mark.parametrize("published", [None, "invalid", "2024-01-01T10:00:00", (NOW + timedelta(days=1)).isoformat(), "2026-08-17T14:00:01+02:00"])
def test_missing_invalid_or_young_publication_time_fails(monkeypatch, published):
    info = metadata()
    info["time"]["1.2.3"] = published
    monkeypatch.setattr(age, "registry_metadata", Mock(return_value=info))
    with pytest.raises(ValueError):
        age.check_lock(lock(), NOW)


@pytest.mark.parametrize("field", ["name", "version", "integrity", "tarball"])
def test_registry_identity_and_tarball_must_match(monkeypatch, field):
    info = metadata()
    release = info["versions"]["1.2.3"]
    target = release if field in {"name", "version"} else release["dist"]
    target[field] = "different"
    monkeypatch.setattr(age, "registry_metadata", Mock(return_value=info))
    with pytest.raises(ValueError, match="unverified"):
        age.check_lock(lock(), NOW)


@pytest.mark.parametrize(
    "change",
    [
        {"version": "latest"},
        {"name": "../demo"},
        {"link": True},
        {"resolved": "https://registry.npmjs.org.example/demo/-/demo-1.2.3.tgz"},
        {"resolved": "https://registry.npmjs.org/demo/-/demo-1.2.4.tgz"},
        {"integrity": ""},
    ],
)
def test_reject_invalid_sources_before_contacting_registry(connection, change):
    data = lock()
    data["packages"]["node_modules/demo"].update(change)
    with pytest.raises(ValueError):
        age.check_lock(data, NOW)
    connection.assert_not_called()


@pytest.mark.parametrize("status", [302, 404, 503])
def test_http_errors_and_redirects_stop_without_following_them(connection, status):
    connection.return_value.getresponse.return_value.status = status
    with pytest.raises(ValueError, match=f"HTTP {status}"):
        age.check_lock(lock(), NOW)
    connection.assert_called_once()
    connection.return_value.close.assert_called_once()


@pytest.mark.parametrize("failure", [TimeoutError(), HTTPException(), ValueError("invalid JSON")])
def test_cli_exits_unsuccessfully_if_metadata_is_unavailable(tmp_path, monkeypatch, failure):
    monkeypatch.setattr(age, "ROOT", tmp_path)
    (tmp_path / "package-lock.json").write_text(json.dumps(lock()), encoding="utf-8")
    monkeypatch.setattr(age, "registry_metadata", Mock(side_effect=failure))
    assert age.main() == 1


def test_cli_rejects_empty_or_shadowed_lock(tmp_path, monkeypatch, connection):
    monkeypatch.setattr(age, "ROOT", tmp_path)
    path = tmp_path / "package-lock.json"
    path.write_text('{"lockfileVersion": 3, "packages": {"": {}}}', encoding="utf-8")
    assert age.main() == 1
    path.write_text(json.dumps(lock()), encoding="utf-8")
    (tmp_path / "npm-shrinkwrap.json").write_text("{}", encoding="utf-8")
    assert age.main() == 1
    connection.assert_not_called()
