# Development, Tests, and Release Hygiene

This document is for contributors and maintainers working in the full Git source tree. User installation and operation are in the [README](../README.md).

| Topic | Detailed documentation |
| --- | --- |
| Structure and dependencies | [Architecture](architecture.md), [dependency portability](dependency-portability-assessment.md), [lockfiles](../requirements/README.md) |
| Windows EXE | [Desktop architecture, build and validation](desktop.md) |
| Saving and storage | [Save contract](save_contract.md), [LevelDB writer](leveldb-writer.md) |
| Item catalog | [Names and source comparisons](item-localization.md), [stack limits](item-stack-limits.md), [publication and recovery](item_db_transactions.md), [icons](icon-resolution.md) |
| Experimental mounts | [Creation contract](experimental_mount_creation_status.md), [in-game validation](mount-game-validation.md) |
| Compatibility evidence | [Bedrock engine checks](engine-checks.md), [NBT source comparison](nbt-source-comparison.md), [NBT performance](nbt-performance.md) |

## HTTP servers

`python main.py` uses Waitress (eight worker threads), including `--debug`; debug
mode does not enable an interactive debugger or reloader. The local server binds
to loopback by default. `mcbe_editor.local_server` integrates the pinned Waitress
dispatcher and socket loop with graceful shutdown. Browser startup leaves the
server running until the console is stopped. `MCBE_LOCAL_HEARTBEAT_SHUTDOWN=true`
explicitly enables the legacy timeout; suspended background tabs can trigger it.
The frontend sends heartbeats only with this local opt-in, including setup/login.
Desktop forces the option off and follows its native window lifecycle. During
shutdown, the local server stops accepting new work,
keeps I/O running until active handlers finish, then allows up to five seconds to
flush buffered response bytes. A response whose full buffer
blocks a worker is disconnected after five seconds; application work such as a
save is still awaited. A stuck application handler can therefore delay shutdown;
a second Ctrl+C interrupts the wait. Recheck this integration when upgrading
Waitress. HTTP tests in `tests/test_local_server_cli.py` cover keep-alive,
concurrent requests, shutdown, port conflicts, upload limits and proxy policy.

Flask enforces the exact 10 MiB decoded request-body limit. Waitress limits the
buffered transfer to that limit plus 64 KiB for chunk framing and its exclusive
upper bound. Requests exceeding the transport limit receive Waitress's HTTP 413
response before reaching Flask's JSON error handler. Proxy header trust remains
controlled by the existing application
configuration and ProxyFix. Docker keeps Gunicorn with `--no-control-socket`:
the app does not use its management socket and the container root stays read-only.

The bundled Docker command uses one worker process and four threads. First-run
setup state and session signing keys are held in each process; live setup changes
are not synchronized across custom multi-worker deployments. Complete setup with
one worker, then restart all workers so they load the saved decision and signing
key together. Interprocess write locks prevent concurrent world writes but do not
provide authentication-state synchronization.

World, player and villager reads use background jobs. The browser sends
a random `X-MCBE-Read-ID` and `X-MCBE-Read-Wait: short` to wait up to one
second for a result. After HTTP 202 it polls `/api/world_reads/<id>`.
Requests time out after 15 seconds and the full operation after five minutes.
Clients without a read ID use the synchronous API.

A lost response can be retried under the same ID. The original request order
and server guard still apply. Saving a player or alias invalidates retries
for that player and the world’s player list.

### Optional native world scans

Both Windows release ZIPs and the Docker image include `mcbe-scan`. For a source checkout, install stable
Rust and run `python scripts/build_scan.py`. This builds the locked dependencies
and places the executable, checksum and licenses in `native/scan/bin`.
Only use a trusted build. The Windows app also checks the executable against
an embedded digest. Set `MCBE_NATIVE_SCAN=0` to use Python.

Python owns all database handles. It sends checksum-verified blocks from the
largest eligible level to the helper over pipes. Rust filters player and
entity candidates, keeping the newest version of each key across block
groups. Python merges the results with other levels and the write-ahead
log, preserving deletions and stream order for ties.

Storage uses a separate read-only request to filter block entity keys
(9 or 13 bytes ending in `0x31`). After the merge, Python validates the
concatenated NBT roots, extracts storage fields and pairs adjacent chests
across chunk boundaries. A single lead reference to an otherwise unpaired
half requires a unique claim, matching chest blocks, and matching facing
perpendicular to the pair axis. A free half may still carry `forceunpair`.

Both maps request a world-aligned Overworld rectangle. Up to 16 × 16 chunks,
the editor looks up surface blocks using Data3D heights and the first block
layer. Wider views combine Data3D (`0x2b`) with the first disk palette of
Overworld subchunks (`0x2f`). Rust and the Python fallback sample both the
height boundary and the block below it, preferring the upper visible block.
Each chunk and its sixteen 4 × 4 cells store a mean height, a water count
and a building material count. Each value saturates at 255. A zero height
means no data. Keep the material lists in `terrain.rs` and `block_layer.py`
in sync. If a height or section from another level or the WAL wins the
merge, Python recomputes that chunk from the winning records.

Both maps check the lightweight `world_revision` and an opaque `map_revision`
derived from the reader's database token. The latter covers the actual log and
manifest bytes, table identities and metadata, and the identity of `level.dat`.
A manual rescan refreshes the shared discovery and terrain caches even after
an in-place table overwrite with preserved timestamps. A 32-byte per-world
`cache/map-*.stamp` shares this invalidation across processes without storing
paths or game data. A missing or truncated stamp invalidates the old snapshot.
Rescans stay process-local until the cache is writable again.

Detail views reuse up to 256 rendered chunks, including empty ones,
prioritizing the current viewport. The last complete nonempty overview also
persists in a single atomically replaced `cache/terrain.bin` in the data directory.
Its checksum covers the sampling format, world revision, database token
(including the path) and packed samples. Bump the format in `terrain._digest`
when sampling rules change. If the file is missing, invalid or inaccessible,
the editor builds the overview from the database.
The overview holds up to 500,000 chunks in at most 32,768 sparse tiles of
32 × 32 chunks. If either limit is exceeded,
the cache remembers that result for the snapshot. Detail views still work.
Overview requests return at most 512 × 512 pixels. Extra layers use the other tab's scan with
`map_only: true`, returning positions and labels for the same pair of revisions.
Test with `python -m pytest tests/test_storage.py tests/test_storage_workflow.py tests/test_map_terrain.py tests/test_native_discovery.py -q`.

Either the player list or the villager map can start an actor scan. Standalone
equine template searches and the mount reference export use the same actor
filter. For larger batches, Rust validates complete actor NBT and returns
the location of each UniqueID. For the map it also extracts the fields
needed for identity, health, trades, equipment and inventory checks. Keep
the field selection in `actors.rs` in sync with `villagers._project`,
including trade costs, uses, and enchantments. The map joins village
`_POI` records to verified `_DWELLERS` membership by owner ID and dimension.
Conflicting claims never establish a job site or bed.
Python checks duplicate IDs and determines editability. Details and revisions
use the original bytes. Change previews scan a fresh database view, decoding
the full selected actors and checking identities across the entire world.
Writes use Python and repeat the checks under the writer lock.
Unsupported data, invalid responses or a 20-second timeout trigger Python
fallback. Cancellation and database errors stop the read.

Keep the Rust candidate filter a superset of the Python filters. Check changes
with `cargo test --locked --manifest-path native/scan/Cargo.toml` and, after
building the helper, `python -m pytest tests/test_native_discovery.py tests/test_native_actors.py tests/test_native_villager_maps.py -q`.

### Python discovery and shared scan results

Both the Rust scanner and Python 3.14 parallel discovery require at least three
available CPUs and a non-overlapping LevelDB level. The minimum level size
is 2 MiB for Rust terrain scans and 96 MiB for other scans. For levels of
96 MiB or more, terrain requests wait up to one second for a busy scanner
before falling back to Python. The wait supports cancellation.
A completed scan can keep up to 100,000 candidate records within 48 MiB for
the other view to use once. The database state must still match.

Before writes, Python checks known player keys directly and scans unfamiliar
targets afresh. Villager previews and writes always use fresh entity data.
Mount creation finds the highest actor key and any required template in
one pass under the write lock. Later mounts in the same batch see previously
staged actors and chunk indexes without rescanning the world.

### Read job lifecycle

The shared private `data/cache/world_reads` directory lets different application
workers serve the same job. Jobs are scoped to the requesting CSRF session.
Completed read payloads expire after one minute and are pruned on access or
subsequent starts; cleanup retains at most 64 completed payloads. Two active jobs
are allowed across workers, with an additional two-thread bound in each process.
World directories remain read-only.
Progress, world-lock waits and table scans check cancellation cooperatively.
Missing observers or stalled progress expire after 45 seconds. Polling, worker
checkpoints and admission of new reads use the same expiry decision, including
jobs left by a terminated worker. A blocked operating system read cannot be
forcibly interrupted, but its result cannot replace a newer
job and it continues to occupy its thread slot until it returns. Cancellation and
expiry do not publish successful results. Explicit cancellation reserves the ID
for the operation timeout plus result-retention period, including when DELETE
arrives before POST or replaces a completed or expired result. Repeated DELETE
requests do not extend an unexpired reservation. These reservations are scoped
to the session and survive worker restarts. Active jobs and cancellation
reservations share a 64-entry admission bound; running jobs remain cancellable
at that bound. Cancelling a missing or completed job requires a free reservation
slot and returns HTTP 429 if none is available. Capacity pressure never evicts an
unexpired cancellation. Jobs are not a persistent player cache.

Replacing the selected player or world cancels obsolete reads, and the loading
overlay offers cancellation. Player comparison and copy operations share one
cancellable snapshot read; a replacement tool request or a player/world load or
reset aborts it through the same read-job API. Copy cancellation discards the read
without applying inventory or undo changes. Response timeouts, operation timeouts
and connection failures have distinct messages. Presence polling keeps its 15-second deadline
and allows one active read per selection. It runs in the background after loading
and cannot hold the loading overlay or delay the completed read. Write requests
retain their existing transport and completion handling.

Progress polling has a separate quota of 300 requests per minute per client IP;
two active loads therefore leave the normal read quota available for navigation.

Docker CI loads the runtime image and runs `scripts/docker/smoke_image.sh` before
publication. The probe uses a read-only root, temporary data/world mounts and no
external network or host ports. It checks HTTP readiness, absence of the unused
Gunicorn control socket, and graceful termination; its own container is removed
on exit. This check also runs on ordinary Docker build jobs.

## Python portability

Python 3.12, 3.13 and 3.14 are supported. CI runs the application suite on all
three versions on Windows and Linux without Amulet libraries. Docker uses a
pinned Python 3.14 base image. Python 3.15 is not enabled implicitly.

The project-owned NBT codec and Bedrock LevelDB reader/writer use only the standard
library. Runtime and ordinary dev installs contain no Amulet, NumPy or Cython.
A separate Windows Python 3.12 CI job installs `requirements/leveldb-reference.lock`
and `requirements/nbt-reference.lock` from published wheels into an isolated virtual
environment and runs the full suite with `--require-references`. Lockfile and
dependency audits use that same environment, excluding packages preinstalled on
the runner. Missing or unloadable references fail that job before
optional tests can silently skip. The reference engine has no Linux wheels, so a
macOS Python 3.12 job runs the LevelDB suites against it to cover the POSIX `fcntl`
lock and recovery. It uses Intel by default. For the latest same-repository CI
run on a branch or tag, GitHub Actions retries this job once on ARM64 if it was
the only unsuccessful, non-skipped job and GitHub reports that it could not
assign a runner. The job must have been cancelled before any steps started.
Manual reruns use Intel. Reruns have a separate concurrency group per run ID
so they cannot cancel new work on the same branch or pull request. Release packaging and Docker
publication still require both reference jobs, the application matrix and fresh
runtime setup checks.

Generate normal locks with Python 3.12 on Windows or Linux. To also regenerate or
check the reference locks, use Windows Python 3.12 and add `--include-references`;
no source build tools are needed. See [requirements](../requirements/README.md)
and [the portability guide](dependency-portability-assessment.md).

For codec changes, run the standard suite on every supported interpreter and,
from an isolated Python 3.12 reference environment on Windows, where the pinned
Amulet binary packages are available (CI uses its dedicated reference job):

```bash
python -m pip install --only-binary=:all: --require-hashes -r requirements/leveldb-reference.lock -r requirements/nbt-reference.lock
python scripts/test_full.py --require-references -q
# For a focused codec comparison after the full suite:
python -m pytest tests/test_nbt_reference.py tests/test_nbt_reference_write_path.py tests/test_nbt_reference_workflows.py tests/test_nbt_codec.py -q
```

`tests/test_nbt_reference_write_path.py` compares player edits through the real
service in separate project-codec and Amulet-NBT processes.
`tests/test_nbt_reference_workflows.py` extends that comparison to mount creation,
state transfer and all codec pairings for export/import. Intended writes must
succeed; equal failures or unexpected no-ops cannot pass. Resulting NBT must match
byte for byte, and untouched data is independently compared with the original.
Only path-dependent tokens, backup filenames, export timestamps and ZIP metadata
are excluded. See [reference coverage](dependency-portability-assessment.md#executable-validation)
for scope and limits.

Synthetic cases run in the reference CI job. The two
[private-world opt-ins](#test-fixtures-and-private-worlds) also enable these
comparisons on temporary copies, limited by `MCBE_PRIVATE_WORLD_MAX_WORLDS`
(default 3). Worlds without editable players are ineligible; failed eligible
operations fail the test. Allow several times the largest selected world's size
for copies and backups. Source fixtures stay unchanged and private payloads
remain outside the repository.

When running multiple local interpreter suites concurrently, give each process
its own `MCBE_DATA_ROOT` before Python starts. Some tests import the app during
collection, before session fixtures can isolate persisted server-guard state.

### Windows runtime installation

`setup.bat` retains a supported existing `.venv`. For a new environment it selects
the newest installed standard CPython 3.12–3.14. `scripts/windows_setup.py`
restricts installation to the project's `.venv`, installs the pinned pip and
runtime wheels with hashes, runs `pip check`, and verifies imports in a fresh
process. Setup uses published wheels without source builds or LevelDB bundles.

CI builds the runtime ZIP on Windows, extracts it and installs it in a fresh environment on
each supported Python version. It runs the packaged scanner on a synthetic block,
checks that Amulet, NumPy and Cython are absent and verifies the release manifest.
The ZIP tested with the pinned Python 3.14 interpreter passes through archive validation to publication. Repeat using an extracted
runtime ZIP or a separate clean checkout:

```powershell
py -3.14 -m venv .venv
.venv/Scripts/python.exe scripts/windows_setup.py install
```

Setup never uninstalls development or reference packages from an existing
environment. Use a fresh project copy and `.venv` to
verify the minimal runtime. Preserve runtime data separately when replacing an
installation. Check release downloads against their published ZIP checksums.

## Local check round

Optional version-specific checks against the real Bedrock engine are documented
in [Engine checks](engine-checks.md). The reusable runner and script-only probe
are public developer tools; server binaries, generated worlds and local reports
remain ignored. They are excluded from the application runtime bundle.

Recommended local check round on Windows:

```bash
python -m venv .venv
.venv/Scripts/python -m pip install --require-hashes -r requirements/bootstrap.lock
.venv/Scripts/python -m pip install --only-binary=:all: --require-hashes -r requirements/dev.lock
.venv/Scripts/python scripts/smoke_check.py
.venv/Scripts/python -m pytest tests -q
.venv/Scripts/python -m ruff check .
.venv/Scripts/python -m ruff format --check .
.venv/Scripts/python -m pip check
.venv/Scripts/python scripts/release_check.py --path .
```

For release/CI runs, use `scripts/test_full.py`. The regular suite requires the project modules; the separate reference job additionally passes `--require-references`:

```bash
python scripts/test_full.py -v
```

CI runs the full validation, including a Docker build, on pull requests, `main`, version tags, a weekly schedule and manual **Actions → CI → Run workflow** requests. Only version tags may publish; see [release hygiene](#release-hygiene). External actions are pinned to full commit SHAs with their release tag in a comment.

The `Lint` job requires both `ruff check .` and `ruff format --check .` to pass.
Package and release jobs depend on it. Apply formatting locally with
`python -m ruff format .` using the Ruff version from the locked development
requirements. `pyproject.toml` defines the shared style, including LF line endings
consistent with `.gitattributes`. Keep broad formatting changes separate from
functional changes so reviews remain focused.

`python scripts/coverage_check.py -q` measures `main`, `mcbe_editor`, and the shipped item/icon updaters. Its 75% gate combines executed lines and branches; the report also displays both percentages separately. Developer-only scripts are outside the gate. Code executed only in subprocesses is not instrumented by this parent-process measurement and needs separate behavioral checks.

Docker uses a wheel-download stage with hash verification and installs those wheels offline in the runtime stage. The pinned pip bootstrap is shared with setup and CI. The runtime uses the project's Python storage implementation and contains neither native compilers nor LevelDB-specific system packages. Independent reference libraries stay outside this image.

A separate digest-pinned Rust stage builds the scanner with `Cargo.lock`. Only the executable, checksum and license notices enter the runtime image. The build tests a synthetic block as the app user.

Both Python stages use the same multi-architecture digest. For a runtime update, inspect the official image with `docker buildx imagetools inspect python:3.14-slim-trixie`. Review the Python patch, Debian base and OpenSSL version. Keep `PYTHON_BASE_IMAGE`, `mcbe_editor/runtime_versions.py` and the Windows setup and desktop jobs in CI in sync. Run the complete Docker and release checks, including the read-only container probe.

## Frontend tests and Node.js

The frontend logic under `static/` is primarily tested without an npm build step: the `tests/test_frontend_*.py` files and a few backend test modules execute the browser modules directly through `run_node` from `tests/node_runner.py`. It starts one `node -e` process per script from the repository root, so scripts share no module state, fails the test on a non-zero exit with Node's output, and stops a script after 60 seconds unless the test passes its own `timeout`. `tests/test_frontend_syntax.py` syntax-checks every JS file with `node --check` (pure parsing, no execution).

The standalone Node tests under `tests/javascript/` run with `npm run test:javascript`, including in the browser CI job. A non-zero test exit fails the job.

In addition, there are Playwright browser smoke tests under `tests/browser/`. These use `package.json` and `package-lock.json`; locally, the dependencies are installed on demand with `npm ci --ignore-scripts`. The command `npm run test:browser` automatically re-launches through the repository's `.venv` when present, starts three local Flask test servers, runs Playwright, and shuts the servers down again afterwards. The authenticated server uses a temporary synthetic database for a complete login, save, backup, stale/CSRF rejection, restore and logout flow; independent disk reads check the changed record, unchanged control records and restored bytes. Other browser cases use controlled API responses for focused UI checks. Failed tests retain Playwright traces, screenshots and server logs in the reported temporary directory; successful runs remove their temporary files. CI uploads only browser test results and server logs as `browser-diagnostics-<commit>-<attempt>-<shard>` for seven days. Runtime directories and synthetic world databases are excluded from that upload. `node_modules/` is a local working artifact and is not committed.

The managed test servers bind to loopback and use the normal application with a larger read-request quota, because many independent browser sessions share the same test IP within one minute. Mutation and authentication quotas remain active. Production entry points use the standard limits; dedicated Python tests verify rate limiting independently of browser-suite traffic.

Browser specifications are grouped by feature, with shared setup helpers in `tests/browser/fixtures/app.mjs`. CI splits the suite across two runners. Each runner starts its own servers and uses one Playwright worker because browser sessions on the same servers share persistent settings and quotas. To reproduce a single shard, run `npm run test:browser -- --shard=1/2` or `npm run test:browser -- --shard=2/2`. Run them separately on one machine because both use the same local ports. Each shard has a 30-minute test timeout. CI allows 40 minutes per job including setup and diagnostics and rejects focused-only tests.

The regular browser suite runs only in managed Chromium. Playwright is pinned per project, and its matching Chromium binaries use the shared per-user Playwright cache. Browser tests use fresh contexts and enable Chromium's process sandbox. Personal Chrome profiles and installed Chrome/Edge channels are independent of this test configuration. Linux runners must support unprivileged Chromium sandboxing. On Ubuntu runners with AppArmor user-namespace restrictions, `scripts/browser_sandbox.py` generates allowances for the exact installed Chromium executables, and CI loads them for its ephemeral runner. Other programs and system-wide restrictions stay unchanged. A container requires a non-root user and the user-namespace permissions described in the [Playwright Docker guide](https://playwright.dev/docs/docker). The sandbox protects browser subprocesses; trusted test scripts still run with the test account's permissions.

Dependabot proposes weekly npm updates with a seven-day cooldown for version updates. Security fixes may be proposed sooner. Before either browser shard installs dependencies, the integrity job runs `python -I scripts/check_npm_age.py`. It checks every version in `package-lock.json`, including optional dependencies and security updates, against the public npm registry. The tarball and SHA-512 digest must match and at least seven full days must have passed since publication. Missing or unverifiable metadata blocks installation. Run the same command locally before `npm ci --ignore-scripts`.

CI audits all npm test dependencies at the high-severity threshold and verifies registry signatures and available provenance before running package programs. Playwright updates include installation of the matching browser binaries and validation of the complete browser suite.

The authoritative Python, coverage, and managed browser runners keep per-run data under the operating system's temporary directory (`mcbe-inventory-editor-tests`) instead of the checkout. Set `MCBE_TEST_ARTIFACT_ROOT` to another external directory when required. Successful runs remove their unique runtime directories immediately; failed runs retain them for diagnosis and print their location. At runner startup, expired directories with a recognized project-generated name are removed after seven days, except when their owning process is still active. Unknown entries, links, junctions, and the current run directory are never pruned.

This requires a Playwright-supported **Node.js** version in the local `PATH`; CI uses Node.js 22. Additional JavaScript dependencies should not be introduced without prior discussion.

## Internationalization (i18n)

The UI is bilingual (German/English). German is the source language: user-facing strings appear in the code as German literals and are translated at runtime.

- Frontend: `static/i18n.js` provides `t(text, params)` plus the only supported locale-sensitive helpers: `localizedPair`, `compare`, `formatNumber`, `formatDate`, and `tp` (plural selection). Feature modules must use these helpers instead of reading `MCBEI18n.locale` directly. The English catalog lives in `static/i18n/en.json` and maps the exact German source string to its English translation. Placeholders use the `{name}` syntax and are substituted after catalog lookup.
- Templates: visible text and translatable attributes use Jinja `t()`. CSS-generated labels use translated `data-*` attributes, never hard-coded text. The server selects the locale from `mcbe_locale`, falling back to `Accept-Language`, so pages render in the selected language.
- Fallback: a missing catalog entry falls back to the German source string. When adding or changing a user-facing string, update `static/i18n/en.json` in the same change.
- Backend messages: `mcbe_editor/i18n.py` provides a request-aware `t(text, **params)` that resolves the locale of the active Flask request (outside a request it falls back to German, the source language). API failures use `mcbe_editor/api_errors.py` and return stable `code`, `params`, `message_key`, and localized `message`; the legacy `error` alias remains during migration. The frontend localizes `message_key` again at the display boundary, so a stale or separately negotiated API locale cannot leak into the active page language. A specific backend message already names the failed action and is shown as it is; the page puts its own context (for example `Fehler beim Speichern: {error}`) only in front of a technical reason: an unreadable answer, an error answer without a message, a bare `error`, or a generic handler message such as `Interner Serverfehler` (`errorMessageInContext` in `static/api_client.js`). Because a refusal is such a specific message, the save routes put `Speichern abgelehnt:` in front of one that names only its reason, such as `Welt-Ordner existiert nicht.` (`save_refusal_payload` in `mcbe_editor/api_errors.py`). Localized responses include `Vary: Accept-Language, Cookie`.
- Tests: the pytest suite pins the Flask test client to German via `tests/conftest.py` (`Accept-Language: de` in `environ_base`), because assertions use the German source strings. Translation itself is covered by `tests/test_backend_i18n.py`; tests that exercise English send their own `Accept-Language` header, which overrides the pin. `tests/test_i18n_catalog.py` checks unique keys, placeholders, referenced literals, and rejects raw translatable template text; `tests/test_frontend_i18n.py` prevents feature modules from reintroducing raw locale checks or a DOM-translation fallback.
- Operator-facing console output, CLI help, batch scripts and internal logs are outside the request-locale translation contract. Their language varies by tool; do not assume that all console output is English.

`README.md` and `SECURITY.md` have maintained German counterparts (`README.de.md`, `SECURITY.de.md`). Developer documentation under `docs/` is English only.

## Bundled item database and enchantment max levels

`python -m scripts.update_db` regenerates `mcbe_editor/resources/item_db.json` from the `Mojang/bedrock-samples` release and the Microsoft Learn item listing. Identifiers, effects, and display names update from those sources. Normal runs always query the current release metadata first and reuse the cached ZIP only when release identity, size, and ZIP validation match. Enchantment **maximum levels** come from the reviewed table in `mcbe_editor/resources/enchantment_max_levels.json`.

Bundled provenance is shipped beside the database in `item_db_source.json` and
`item_db_source_history.json`. Startup seeds missing persistent provenance only
when the active database is byte-identical to the bundled snapshot; existing
metadata and verification receipts are preserved. When refreshing that snapshot,
update both public provenance resources from the same reviewed update and keep
the root publication copies (`source_version.json` and
`source_version_history.json`) byte-identical to their resource counterparts.
Do not promote installation-specific verification receipts or other private
runtime state into these public files. The updater writes its provenance to the
configured runtime paths (by default under `data/`); it does not refresh the
public copies automatically. `tests/test_bundled_item_db_metadata.py` checks
resource/copy consistency, packaged startup and preservation of runtime data.
The private runtime filenames remain excluded from release and Docker packages.

Invalid shared English or German language files stop the update. A damaged
registry or conflicting numeric IDs block only the affected section. Missing
translations use fallbacks recorded in the source metadata. The locale parsers
accept Mojang's `potion.*` effect labels and `enchantment.*` names, including
their aliases and legacy `effect.*` and `enchant.*` keys. They exclude potion
item names, levels, durations and descriptions. An older source registry
preserves reviewed effects from the bundled catalog.

The enchantment table needs manual maintenance in two cases.

- **Mojang adds an enchantment.** The updater skips the enchantment section and reports the missing identifiers. Add the reviewed levels to `enchantment_max_levels.json`, then run the update again.
- **Mojang changes the max level of an existing enchantment.** Mojang's metadata is used only for identifiers, so this is not detected automatically. `python -m scripts.update_db --check-wiki` compares the local table against the currently fetched Minecraft Wiki page and reports differences without changing a value. When the stable check reference changes, it records the wiki URL, revision id, content hash, fetch timestamp, and generation timestamp in `source_version.json` and the version history; the page content itself is never stored.

`--check-wiki` is a maintainer-only flag and the in-app update never passes it, so the running application never contacts `minecraft.wiki`. The web UI does not expose a cache switch. `--cache` / `--reuse-cached-release` is an internal replay mode that skips online source lookups. To replay a preview, the API validates a scope-bound receipt covering the Mojang archive, the bundled catalog, the starting database and source-version files, and the Microsoft Learn snapshot or bundled enchantment table when relevant. The updater subprocess validates the same receipt again before processing. The icon updater follows the same automatic latest-release lookup and matching-cache reuse policy without the Item DB dry-run receipt.

A `wiki_*` stamp in `source_version.json` records a comparison made by that update. A later update without `--check-wiki` removes the stamp. The initial table values came from wiki revision 3648146; this is recorded in the table's `seeded_from` block.

The updater emits a structured report separately from the localized console log.
It compares saved and checked sources, stored changes and validation findings.
For complete comparisons, `effective` shows the differences after loading both
catalogs with the editor's bundled corrections. A blocked or unreadable catalog
omits this comparison. Fully blocked attempts record diagnostics and retain
the previous source identity and history.
A confirmed atomic write emits `applied: true`; the reader uses the last report.
The API reloads confirmed writes even if skipped sections cause a nonzero exit,
and the UI retains the partial-failure warning.

A preview leaves persistent data unchanged. Applying a preview uses its scope
and matching review receipt. A scope change discards an actionable preview
and requires a new one. The setup wizard always starts a fresh full check.
Before saving a preview or committing files, the updater checks the database,
source metadata and history against their hashes at the start of the run.
A failed request discards the receipt. The API derives `verification_required`
from the existing receipt, using the reloaded status after an apply. When
contents are current, applying remains available only for a full check that
still needs confirmation. A partial check directs the user to "All" for full
verification. A player refresh warning leaves a confirmed database valid.
If the server cannot load a saved update, the editor asks for a restart
and disables repeat application until a new check or scope change.
A preview or partial update never grants full verification. Change
details list actual changes and unresolved findings; deliberately preserved
names appear in the separate technical log.
See [Item names and source comparisons](item-localization.md).

Each update replaces the browser's technical output. Successful source changes append metadata to `source_version_history.json`; unchanged sources do not extend this history. A full apply can refresh the verification timestamp without rewriting the item database. The Item-DB download keeps one replaceable archive and item-list snapshot; the icon updater keeps its current managed release ZIP. Progress snapshots are removed when requests finish; a later tracked request removes crash leftovers older than 24 hours.

For app-launched icon updates, the parent runner owns both the temporary download
directory and the render staging directory. It removes them after the child exits
or is terminated on timeout. The child receives the exact staging path and checks
that it is a separate, empty, non-linked directory beside the target. Direct CLI
runs own their staging context. Cleanup never searches for or deletes sibling
directories belonging to other runs; publication locking and rollback recovery
remain the responsibility of `mcbe_editor/icon_cache.py`.

The Microsoft Learn source identity uses `microsoft_item_listing_items_hash`, a canonical hash of the parsed item mapping. The full HTML hash remains provenance; page-layout changes and fetch timestamps do not establish a different item-source identity. Metadata without the normalized fingerprint retains its original verification semantics and requires one source-metadata update to persist that fingerprint. Cached listings already contain a verified normalized mapping and supply the same fingerprint as an online fetch. Review receipts bind the complete cache files and starting files, including HTML provenance, so changed inputs still invalidate an outstanding apply receipt.

Regression tests cover missing local values, table completeness, and wiki-only entries.

Item names use Mojang's `de_DE`/`en_US` files plus reviewed distinctions for legacy IDs and variants. Both runtime loading and the updater apply the exact-match migration policy in `mcbe_editor/item_name_policy.py`, preserving custom names. When refreshing the bundled snapshot, compare it with the chosen release and review obsolete label pairs; see [Item names and source comparisons](item-localization.md). Tooltip-only language keys are excluded through `NON_ITEM_LANG_KEY_IDS` in `mcbe_editor/item_registry_policy.py`.

Inventory icon binding, preview limitations, and before/after verification are
documented in [Inventory icon resolution](icon-resolution.md).

## Curated item-availability labels

`mcbe_editor/resources/item_availability.json` supplies reviewed availability
badges for the item browser. It is separate from generated `item_db.json` because
registry membership does not determine availability in Survival, Creative,
commands, Education features, generated worlds or legacy saves.

The file records its Bedrock sample release, review date and references. Rules
use explicit item IDs, with data-value exceptions under `variants`.
`mcbe_editor/item_availability.py` validates the schema, source release, category
coverage, duplicate assignments, registry membership and variant ranges at
startup. Validation uses the bundled snapshot, so a newer persistent catalog
can load before its availability labels receive a review.

A newer versioned Mojang source with an explicit item registry determines the
addable set. Same-release, older, unversioned and legacy catalogs without that
registry use the bundled set. New IDs receive a non-blocking `unreviewed` badge
in the client payload; persisted schemas remain unchanged.

Missing official names produce a readable identifier-derived fallback in both
locales. This runtime fallback is not persisted and gives way to an official
translation when available. The updater warns about missing names for valid
registry IDs; malformed IDs, invalid existing names and invalid limits block
the affected update.

Missing stack limits remain unverified: new stacks use a bound of 1 while
recorded original amounts are preserved. Confirmed limits, including 64, are
stored per item. Durability editing also requires an explicit limit. Source
precedence and validation are described in [Item stack limits](item-stack-limits.md).

One shared technical-ID policy is applied while generating the database, loading an existing persistent copy, and selecting icon targets. These block-only patterns override temporary exposure in Mojang's positive item registry. In particular, double-slab block states remain recognizable for lossless handling of existing worlds but are excluded from new-item creation and icon targets. Missing icons remain non-fatal and use the normal fallback behavior.

After refreshing the bundled item database, review this file against the linked Minecraft Wiki pages before shipping. In particular, check every new spawn egg, newly exposed Creative-only block, Education-gated identifier, and removed legacy identifier. Do not infer Creative-only status merely because an item is difficult or non-renewable in Survival.

## Slot and container item fields

`static/slot_detail_logic.js` owns `itemDamageEditorModel` and `itemFormModel` for both the normal slot editor and container children. Durability uses explicit catalog entries; known data variants use the catalog's named choices. Other items have no editable raw data field. An unchanged value from the same source item remains valid even when unknown, negative, or outside a known range. Container children carry `source_index`; they do not need an inventory-level digest just to display and retain their original value. Only the backend validates the actual source NBT and its provenance.

Ordinary inventory, equipment and ender chest forms apply valid input directly to editor state through the shared validator. Numeric and text input is grouped into one undo step per focused field; picker and enchantment actions use separate steps. Item-ID searches commit on selection or when leaving the field. Incomplete, invalid and composing input stays local, while stale sources and write gates prevent application. Empty searches require the explicit Clear slot action. Follow-up edits preserve pending entity edits and NBT warnings until saving or undoing them.

The selected container slot is fixed in the UI, item builder, and `withChild` update. Existing bundle capacity, stack, and nesting rules remain in the shared container model and writer. Special-item dialogs retain explicit Apply and Cancel controls. Only the save controller writes accepted editor state to the world.

The common backend validator enforces the same damage policy for every write entry point, including bulk edits. Without documented durability or variants it permits `0` or the unchanged original value. Changing another field does not normalize unknown data or replace untouched NBT tags. The three potion item IDs expose values 0–48: values 0–46 match [Microsoft's documented Bedrock potion values](https://learn.microsoft.com/en-us/minecraft/creator/documents/create-custom-potions?view=minecraft-bedrock-stable) (documented version 1.21.111), while engine-created BDS 1.26.60.6 references establish 47 (`freezing`) and 48 (`long_freezing`) for all three delivery types. The selector marks these two variants as experimental in worlds saved before the 26.70 release. Display/icon compatibility for `tipped_arrow` does not establish editable variants.

Regression coverage is in `tests/test_item_damage_policy.py`, the catalog/slot-detail/container frontend tests, and the `item damage policy` DE/EN browser cases. The writer tests compare untouched NBT values and types, including unusual originals; browser tests cover visible controls, variant round trips, fixed slots, adjacent items, and undo.

## Dependency and security checks

The CI integrity job checks Python packages and the Rust scanner's lockfile on
pull requests, main pushes, release tags and the weekly run. CI verifies the
pinned RustSec tool archive before use. Local checks with pip-audit and
cargo-audit installed include the following commands.

```bash
python scripts/security_check.py --require-pip-audit
cargo audit --file native/scan/Cargo.lock
docker build --target dependency-audit .
```

These checks do not change dependencies automatically. Security updates are applied deliberately, after which lockfiles are regenerated and the tests are run again.

## Private player diagnostics

The browser runtime ZIP and source checkout include `scripts/export_player_raws.py`. The portable EXE does not expose this Python CLI. Stop Minecraft or the server before inspecting a world, and run from the installation directory using its virtual environment:

```powershell
.venv/Scripts/python.exe scripts/export_player_raws.py list --world "C:/PATH/TO/WORLD"
.venv/Scripts/python.exe scripts/export_player_raws.py export --world "C:/PATH/TO/WORLD" --all --bundle-zip
```

On Linux/macOS, use `.venv/bin/python`. Exports contain raw, non-anonymized NBT; keep them private and out of commits, releases and public issues. For interrupted world restores, use the separate [recovery instructions](../SECURITY.md#interrupted-restores).

## Test fixtures and private worlds

Real Bedrock worlds and player data are private data. Place them only under `fixtures/private/`; that folder is ignored, excluded from Docker builds, and protected by release checks.

Private worlds do not belong in `tests/fixtures/` and not in a release archive.

Most tests need no world at all: `tests/nbt_fixtures.py` builds synthetic player records (`make_minimal_player_tag`, `make_full_player_tag`, `make_player_bytes`) from `mcbe_editor.nbt` alone, so any test can use them without loading Flask or the service. `tests/conftest.py` holds only the automatic fixtures: isolated runtime storage, the German test client, the rate-limit reset, and the read factory for `tests/test_service.py`.

A private example world can be inspected without printing private values with:

```bash
python scripts/fixture_world.py inspect --world-zip /path/to/Sample-World.zip
```

Public fixtures must be synthetic or individually reviewed, anonymized and non-playable. The scanner-fixture generator removes original LevelDB files and binary world metadata from a world copy:

```bash
python scripts/fixture_world.py make-scanner-fixture --world-zip /path/to/Sample-World.zip --output tests/fixtures/public_scanner_world.zip
```

These generated scanner fixtures serve scanner, ZIP hygiene and restore preview tests. Anonymization and manual review remain required before any world-derived fixture is committed. Isolated entity NBT records belong under `tests/data/` only after individual review under its [fixture contract](../tests/data/README.md).

`tests/fixtures/mount_reference.json` is a separate kind of public fixture: distilled evidence rather than world data. The mount writer's per-type constants are claims about what Minecraft itself writes, and `tests/test_mount_writer_matches_game_reference.py` checks those claims on every run without needing a private world. Regenerate it from a reference world after a relevant Bedrock update:

```bash
python scripts/export_mount_reference.py --world "fixtures/private/<reference world>" --output tests/fixtures/mount_reference.json
```

A useful reference world holds at least two adult specimens of every rideable type, spawned and left untouched. Two are the minimum because a single specimen cannot separate a type-invariant value from a per-specimen roll; single observations are retained as unconfirmed evidence. The export is a condensed reference requiring manual review before sharing or committing. Known coordinates, entity ids and owner ids are recorded by tag name only, and custom names are dropped. Unknown scalar values, definitions, attribute names, tag names and supplied labels can still contain private information; the export does not guarantee anonymization.

Optional integration tests against locally stored private worlds run only after explicit opt-in. Without the flag they are skipped; write tests operate exclusively on temporary copies:

```powershell
$env:MCBE_RUN_PRIVATE_WORLD_TESTS = "1"
python -m pytest tests/test_private_world_integration.py -m private_world -q

$env:MCBE_RUN_PRIVATE_WORLD_TESTS = "1"
$env:MCBE_RUN_PRIVATE_WORLD_WRITE_TESTS = "1"
python -m pytest tests/test_private_world_integration.py -m "private_world and destructive" -q
```

The scope can be limited for large private worlds:

```powershell
$env:MCBE_PRIVATE_WORLD_MAX_WORLDS = "1"
$env:MCBE_PRIVATE_WORLD_MAX_PLAYERS = "2"
```

## Release hygiene

Normal work in the source tree does not require a constantly rebuilt runtime package. Only before a state is handed over or published must it be committed, unambiguously versioned, verified, and packaged.

For the browser runtime ZIP on Windows, a double-click workflow bundles the full check round, browser smoke tests, dependency audit, package build, and final archive verification:

```bat
scripts\release_windows.bat
```

The script aborts on a dirty Git working tree and does not overwrite an existing archive by default. Before the version has been tagged or published, an obsolete local archive can be replaced explicitly:

```bat
scripts\release_windows.bat --replace-existing --no-pause
```

The replacement is built under a temporary name and validated completely before it atomically replaces the old ZIP. The option refuses replacement when the matching local version tag already exists. Never replace an artifact for a published version; bump the version instead. Playwright is not shipped; if `node_modules/` is missing, `npm.cmd ci --ignore-scripts` must be run once.

The portable EXE has a separate Windows x64/Python 3.14 build described in [Desktop build](desktop.md#build). `release_windows.bat` does not build it. CI's `desktop` job creates its ZIP and checksum and runs the packaged startup probe.

The Windows x64 release build uses stable MSVC Rust and the Windows SDK resource compiler (`rc.exe`). To build a Python-only archive
on any platform, omit `--windows-scan` from both commands.

```bash
python scripts/release_check.py --path .
python scripts/make_release_zip.py --output dist/mcbe_inventory_editor_vX_runtime.zip --windows-scan
python scripts/release_check.py --archive dist/mcbe_inventory_editor_vX_runtime.zip --windows-scan
```

Pushing a tag named `v<project-version>` is the official release path. CI compares it exactly with the version from `pyproject.toml` before anything is published.

| Trigger | Docker result | GitHub Release |
| --- | --- | --- |
| Pull request, `main`, schedule, or manual run | Build and validation only | None |
| Stable tag `vX.Y.Z` | `X.Y.Z`, `X.Y`, `sha-...`, and `latest` | Stable release |
| Pre-release tag | Full version and `sha-...`; no minor tag or `latest` | Pre-release |

A tagged GitHub Release attaches four build assets:

- `mcbe_inventory_editor_v<version>_runtime.zip` and its `.sha256` file;
- `mcbe_inventory_editor_<version>_windows_x64.zip` and its `.sha256` file.

GitHub also supplies its own source snapshots. Both application ZIPs contain the README screenshots. After pushing to GHCR, CI pulls the image by digest, checks its commit label and reruns the read-only container and scanner tests.

On a version tag push, CI generates GitHub build attestations for the tested image digest and the two final ZIPs. Before creating the GitHub Release, it verifies all three against the repository, workflow, tag and commit using the bundles from the same run. A failure blocks the release but leaves an already pushed GHCR image in place. See [release verification](../SECURITY.md#releases-and-recovery).

Exclude development environments, Git metadata, caches, coverage reports and
previous build outputs. Runtime `data/`, `.env*`, private fixtures, real worlds,
backups and player exports must never enter a release.

`RELEASE_MANIFEST.json` is generated during each package build and belongs in both application archives. A copy lying in the local working tree is only an ignored build/check artifact and should not be committed.

The runtime archive uses an explicit allowlist. It contains the readable application code, static files, templates, required lockfiles, user-facing README and security policy, screenshots, and supported operational tools. Internal contracts, contributor documentation, tests, CI configuration, npm/Playwright, fixtures, the release builder, and remaining maintainer tools stay exclusively in the Git source tree. This keeps the package auditable without becoming a second development checkout.

The archive check validates physical ZIP entries before looking up manifest files.
Duplicate or case-colliding names, noncanonical or unsafe paths, links and special
files fail the check. Each manifest path must be unique and its recorded size and
SHA-256 must match the archive bytes. A manifest hash does not establish trust in
the source; it establishes the exact contents of an unambiguous package.

The desktop archive follows its own build allowlist: EXE, `_internal`, manifest, licenses and user documentation. It contains no BAT setup, Compose files or general Python CLI; developer instructions must not imply that it is a source checkout.

The project root contains configuration and entry points such as
`pyproject.toml`, `Dockerfile`, Compose examples, `setup.bat` and `start.bat`.
Development, diagnostic and release helpers live under `scripts/`. Caches,
runtime data and build outputs are ignored and excluded from releases and Docker.
