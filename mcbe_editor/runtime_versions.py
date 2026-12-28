"""Verify the interpreter and loaded TLS library used for distribution."""

import platform
import ssl
import sys
import sysconfig

RELEASE_PYTHON = (3, 14, 11)
# OpenSSL 3 stores the patch level in the fourth field, e.g. (3, 5, 0, 10, 0).
MIN_OPENSSL = (3, 5, 0, 10)


def runtime_description() -> str:
    return f"{platform.python_implementation()} {platform.python_version()}, {ssl.OPENSSL_VERSION}"


def local_runtime_notice() -> str:
    if sys.version_info[:3] < RELEASE_PYTHON or ssl.OPENSSL_VERSION_INFO[:4] < MIN_OPENSSL:
        return f"{runtime_description()}. For local use, prefer an up-to-date Python 3.14 with OpenSSL 3.5 LTS."
    return ""


def check_release_runtime() -> str:
    """Keep local source installs compatible with the wider tested range."""
    if (
        sys.implementation.name != "cpython"
        or sys.version_info[:4] != (*RELEASE_PYTHON, "final")
        or sysconfig.get_config_var("Py_GIL_DISABLED")
        or ssl.OPENSSL_VERSION_INFO[:2] != MIN_OPENSSL[:2]
        or ssl.OPENSSL_VERSION_INFO[:4] < MIN_OPENSSL
    ):
        version = ".".join(map(str, RELEASE_PYTHON))
        raise RuntimeError(f"Release requires standard CPython {version} and OpenSSL 3.5.{MIN_OPENSSL[3]} or newer 3.5.x. Found {runtime_description()}.")
    ssl.create_default_context()
    return runtime_description()


if __name__ == "__main__":
    print(check_release_runtime())
