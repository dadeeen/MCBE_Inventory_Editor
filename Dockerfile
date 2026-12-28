# Refresh the multi-architecture digest together with the release interpreter.
ARG PYTHON_BASE_IMAGE=python:3.14.11-slim-trixie@sha256:6d1ef73b35eb9aa9e2e268517bc82e2e8ec7a74dbac397b46c70b020331084d0

FROM rust:1.100.1-slim-trixie@sha256:ad7ede69a91f2774ba938f9beeb7971568f056854f269b7be7b27cfb4d72062e AS scan-builder
WORKDIR /scan
COPY native/scan/Cargo.toml native/scan/Cargo.lock ./
COPY native/scan/src/main.rs native/scan/src/actors.rs native/scan/src/terrain.rs ./src/
RUN cargo build --release --locked \
 && mkdir /out \
 && cp target/release/mcbe-scan /out/ \
 && sha256sum /out/mcbe-scan | cut -d ' ' -f1 > /out/mcbe-scan.sha256 \
 && cp "$CARGO_HOME"/registry/src/*/adler2-*/LICENSE-MIT /out/adler2-LICENSE.txt \
 && cp "$CARGO_HOME"/registry/src/*/miniz_oxide-*/LICENSE-MIT.md /out/miniz_oxide-LICENSE.txt

FROM ${PYTHON_BASE_IMAGE} AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VIRTUAL_ENV=/opt/build-venv \
    PATH=/opt/build-venv/bin:$PATH

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/build-venv
COPY requirements/bootstrap.lock requirements/bootstrap.txt requirements/runtime.lock requirements/runtime.txt requirements/docker.lock requirements/docker.txt ./requirements/
RUN mkdir -p /wheelhouse/bootstrap /wheelhouse/runtime \
 && python -m pip download --no-cache-dir --only-binary=:all: --require-hashes --dest /wheelhouse/bootstrap -r requirements/bootstrap.lock \
 && python -m pip install --no-cache-dir --no-index --only-binary=:all: --find-links=/wheelhouse/bootstrap --require-hashes -r requirements/bootstrap.lock \
 && python -m pip download --no-cache-dir --only-binary=:all: --require-hashes --dest /wheelhouse/runtime -r requirements/docker.lock

FROM builder AS dependency-audit
COPY requirements/dev.lock requirements/dev.txt ./requirements/
COPY scripts/security_check.py scripts/security_check.py
RUN python -m pip install --no-cache-dir --no-index --only-binary=:all: --no-deps /wheelhouse/runtime/*.whl \
 && python -m pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements/dev.lock \
 && python scripts/security_check.py --require-pip-audit

FROM ${PYTHON_BASE_IMAGE}

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    MCBE_EDITOR_MODE=docker \
    MCBE_EDITOR_HOST=0.0.0.0 \
    MCBE_EDITOR_PORT=8080 \
    MCBE_OPEN_BROWSER=false \
    MCBE_WORLDS_ROOT=/worlds \
    MCBE_WORLD_SCAN_DEPTH=3 \
    MCBE_DATA_ROOT=/data \
    MCBE_ITEM_DB_PATH=/data/item_db.json \
    MCBE_UPDATE_CACHE_DIR=/data/cache/item_update \
    MCBE_SOURCE_VERSION_PATH=/data/source_version.json \
    MCBE_SOURCE_VERSION_HISTORY_PATH=/data/source_version_history.json \
    MCBE_SETTINGS_PATH=/data/settings.json \
    MCBE_SETUP_PATH=/data/setup.json \
    MCBE_BACKUP_ROOT=/data/backups \
    MCBE_REQUIRE_SERVER_OFFLINE=true \
    MCBE_ALLOW_EDIT_WHILE_ONLINE=false \
    MCBE_STARTUP_NETWORK_CHECK=false \
    MCBE_STARTUP_NETWORK_CHECK_TIMEOUT=1.5 \
    MCBE_FAIL_ON_INSECURE_CONFIG=false \
    MCBE_AUDIT_LOG_ENABLED=true \
    MCBE_AUDIT_LOG_PATH=/data/audit/events.jsonl \
    MCBE_AUDIT_LOG_MAX_BYTES=5000000

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app

RUN python -m venv /opt/venv
COPY requirements/bootstrap.lock requirements/bootstrap.txt ./requirements/
COPY --from=builder /wheelhouse /wheelhouse
RUN python -m pip install --no-cache-dir --no-index --only-binary=:all: --find-links=/wheelhouse/bootstrap --require-hashes -r requirements/bootstrap.lock \
 && python -m pip install --no-cache-dir --no-index --only-binary=:all: --no-deps /wheelhouse/runtime/*.whl \
 && python -m pip check \
 && rm -rf /wheelhouse
COPY --from=scan-builder /out/ ./native/scan/bin/
COPY main.py pyproject.toml ./
COPY mcbe_editor/ ./mcbe_editor/
COPY static/ ./static/
COPY templates/ ./templates/
COPY scripts/__init__.py scripts/update_db.py scripts/update_icons.py ./scripts/
RUN python -m mcbe_editor.runtime_versions \
 && python -m mcbe_editor.distribution --write-manifest /app \
 && python -c "from mcbe_editor.distribution import distribution_snapshot; status = distribution_snapshot(); assert status['kind'] == 'release', status" \
 && python -c "from mcbe_editor.leveldb_readonly import _native_crc32c, _crc32c; assert _native_crc32c is not None and _crc32c(b'123456789') == 0xE3069283" \
 && mkdir -p /worlds /data/cache/item_update /data/backups /data/audit \
 && chown -R app:app /data /worlds \
 && python -m pip check

USER app
RUN python -c "from mcbe_editor.desktop_app import _probe_native_scan; _probe_native_scan()"

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["python", "-m", "mcbe_editor.healthcheck"]

CMD ["sh", "-c", "exec gunicorn --no-control-socket --bind 0.0.0.0:${MCBE_EDITOR_PORT:-8080} --workers 1 --threads 4 --log-level info --error-logfile - main:app"]
