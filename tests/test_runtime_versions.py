from types import SimpleNamespace

import pytest

from mcbe_editor import runtime_versions as versions


@pytest.fixture
def release(monkeypatch):
    runtime = SimpleNamespace(implementation=SimpleNamespace(name="cpython"), version_info=(*versions.RELEASE_PYTHON, "final", 0))
    monkeypatch.setattr(versions, "sys", runtime)
    monkeypatch.setattr(versions.sysconfig, "get_config_var", lambda _: 0)
    monkeypatch.setattr(versions.ssl, "OPENSSL_VERSION_INFO", (*versions.MIN_OPENSSL, 0))
    return runtime


@pytest.mark.parametrize("old", [(3, 12, 10), (3, 13, 1), (3, 14, 0)])
def test_older_local_interpreters_get_advice_but_cannot_build_a_release(release, old):
    release.version_info = (*old, "final", 0)
    assert versions.local_runtime_notice()
    with pytest.raises(RuntimeError, match="CPython"):
        versions.check_release_runtime()


@pytest.mark.parametrize("openssl", [(3, 0, 0, 16, 0), (3, 5, 0, 9, 0)])
def test_outdated_openssl_is_detected_even_on_expected_python(release, monkeypatch, openssl):
    monkeypatch.setattr(versions.ssl, "OPENSSL_VERSION_INFO", openssl)
    assert versions.local_runtime_notice()
    with pytest.raises(RuntimeError, match="OpenSSL"):
        versions.check_release_runtime()


def test_release_accepts_lts_patch_updates(release, monkeypatch):
    major, minor, fix, patch = versions.MIN_OPENSSL
    monkeypatch.setattr(versions.ssl, "OPENSSL_VERSION_INFO", (major, minor, fix, patch + 1, 0))
    assert not versions.local_runtime_notice()
    assert versions.check_release_runtime() == versions.runtime_description()


def test_release_rejects_an_unusable_tls_context(release, monkeypatch):
    def broken_context():
        raise OSError("TLS unavailable")

    monkeypatch.setattr(versions.ssl, "create_default_context", broken_context)
    with pytest.raises(OSError, match="TLS unavailable"):
        versions.check_release_runtime()


def test_release_rejects_free_threaded_python(release, monkeypatch):
    monkeypatch.setattr(versions.sysconfig, "get_config_var", lambda name: name == "Py_GIL_DISABLED")
    with pytest.raises(RuntimeError, match="standard CPython"):
        versions.check_release_runtime()


def test_release_rejects_another_patch_or_prerelease(release):
    release.version_info = (*versions.RELEASE_PYTHON, "candidate", 1)
    with pytest.raises(RuntimeError):
        versions.check_release_runtime()
    major, minor, patch = versions.RELEASE_PYTHON
    release.version_info = (major, minor, patch + 1, "final", 0)
    assert not versions.local_runtime_notice()
    with pytest.raises(RuntimeError):
        versions.check_release_runtime()
