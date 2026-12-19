from __future__ import annotations

import textwrap
from pathlib import Path

from tests.node_runner import run_node


def test_name_quality_survives_status_rendering_and_current_does_not_repeat_apply() -> None:
    run_node(
        r"""
        const assert = require("node:assert/strict");
        const fs = require("node:fs"), vm = require("node:vm");
        const context = {window: {}, console};
        for (const file of ["api_client", "data_source_view", "update_db_view"])
            vm.runInNewContext(fs.readFileSync(`static/${file}.js`, "utf8"), context);
        const view = context.window.MCBEDataSourceView;
        const quality = {schema: 1, sections: {effects: {status: "checked", release: "v-test",
            locales: {de: {total: 3, official: 0, fallbacks: [
                {id: "<img src=x onerror=alert(1)>", source: "identifier"},
                {id: "freezing", source: "other_language"},
                {id: "minecraft:future_item", source: "microsoft"},
            ]}},
        }}};
        const model = view.itemDbQualityModel(quality);
        assert.equal(model.hasWarnings, true);
        assert.match(model.lines.join(" "), /0 von 3 offiziellen Namen/);
        assert.match(model.details.join(" "), /technische Kennung/);
        assert.match(model.details.join(" "), /andere Sprache/);
        assert.match(model.details.join(" "), /Microsoft-Learn-Itemliste/);
        const html = view.itemDbQualityHtml(quality);
        assert.match(html, /&lt;img/);
        assert.doesNotMatch(html, /<img/);
        assert.equal(view.itemDbStatusValue({status: "ok", verification: {verified: true}, update_quality: quality}), "geprüft mit Hinweisen");
        const blocked = {schema: 1, sections: {effects: {status: "blocked", release: "v-old", reason: "IDs doppelt <script>"}}};
        assert.equal(view.itemDbSetupFeedback({update_quality: blocked}).partial, true);
        assert.match(view.itemDbQualityHtml(blocked), /IDs doppelt &lt;script&gt;/);
        assert.match(view.itemDbQualityHtml(blocked), /v-old/);

        const apply = {disabled: false, addEventListener(type, callback) {this[type] = callback;}};
        const notices = [];
        let calls = 0;
        const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
            outputEl: {textContent: "", scrollHeight: 0}, applyButton: apply,
            withCsrf: () => ({}), parseJsonResponse: async response => response,
            fetchImpl: async () => {calls++; return {success: true, outcome: "current", verification_required: false,
                summary: {status: "current", quality}};},
            logStatus: (message, type) => notices.push({message, type}),
            showConfirmDialog: async () => {throw new Error("Already current must not apply again");},
        });
        (async () => {
            await controller.run(false, true);
            assert.equal(apply.disabled, true);
            assert.equal(notices.at(-1).type, "warning");
            assert.equal(notices.at(-1).message, 'Bereits aktuell. Hinweise in den Details.');
            assert.doesNotMatch(notices.at(-1).message, /Sprachwerte/);
            await apply.click();
            assert.equal(calls, 1);
        })().catch(error => {console.error(error); process.exitCode = 1;});
        """
    )


def test_partial_preview_binds_safe_apply_to_its_checked_sources() -> None:
    run_node(
        r"""
        const assert = require("node:assert/strict");
        const fs = require("node:fs"), vm = require("node:vm");
        const context = {window: {}, console};
        for (const file of ["api_client", "update_db_view"])
            vm.runInNewContext(fs.readFileSync(`static/${file}.js`, "utf8"), context);
        const requests = [];
        const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
            outputEl: {textContent: "", scrollHeight: 0}, withCsrf: () => ({}),
            parseJsonResponse: async response => response,
            fetchImpl: async (_url, options) => {
                requests.push(JSON.parse(options.body));
                return {success: false, outcome: "partial", summary: {status: "incomplete"},
                    update_review_token: "a".repeat(64), resource_pack_release: "v-checked"};
            },
        });
        (async () => {
            await controller.run(true);
            await controller.run(false, true);
            assert.equal(requests[1].expected_update_review_token, "a".repeat(64));
            // The receipt is consumed by apply, even if applying fails.
            await controller.run(false, true);
            assert.equal(Object.hasOwn(requests[2], "expected_update_review_token"), false);
        })().catch(error => {console.error(error); process.exitCode = 1;});
        """
    )


ROOT = Path(__file__).resolve().parents[1]


def test_compact_update_feedback_keeps_causes_in_details_and_distinguishes_preview_from_commit():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}, console: {error() {}}};
        for (const file of ['api_client', 'data_source_view', 'update_db_view'])
            vm.runInNewContext(fs.readFileSync(`static/${file}.js`, 'utf8'), context);
        const element = () => ({children: [], dataset: {}, text: '', hidden: true, open: false,
            get textContent() {return this.text + this.children.map(child => child.textContent).join('\n');},
            set textContent(value) {this.text = value; this.children = [];},
            get childElementCount() {return this.children.length;},
            appendChild(child) {this.children.push(child);},
            replaceChildren(...children) {this.text = ''; this.children = children;},
        });
        (async () => {
            for (const dryRun of [false, true]) {
                const nodes = Object.fromEntries(['updateDbResult', 'updateDbAudit', 'updateDbDetails'].map(id => [id, element()]));
                const doc = {createElement: element, getElementById: id => nodes[id]};
                const output = {...element(), ownerDocument: doc};
                const causes = ['effects', 'enchants'].map(section => ({section, reason: `${section} conflict: ` + '<script>source</script>'.repeat(25)}));
                const quality = {schema: 1, sections: Object.fromEntries(causes.map(cause => [cause.section,
                    {status: 'blocked', release: 'v-retained', reason: cause.reason, locales: {}}]))};
                const notices = [], toasts = [];
                let response = {success: false, outcome: dryRun ? 'failed' : 'partial', update_committed: !dryRun,
                    error: 'Main source error', hint: 'Retry after source repair',
                    summary: {status: 'incomplete', blocked: causes, quality}};
                const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                    outputEl: output, withCsrf: () => ({}), fetchImpl: async () => response,
                    parseJsonResponse: async value => value,
                    logStatus: message => notices.push(message), showToast: message => toasts.push(message),
                });
                await controller.run(dryRun, true);
                const visible = nodes.updateDbResult.textContent;
                assert.doesNotMatch(visible, /Main source error|v-retained|script|Retry after/);
                for (const cause of causes) assert.ok(nodes.updateDbAudit.textContent.includes(cause.reason));
                assert.match(nodes.updateDbAudit.textContent, /Retry after source repair/);
                assert.equal(nodes.updateDbDetails.hidden, false);
                assert.equal(nodes.updateDbDetails.open, false);
                assert.ok(toasts.at(-1).length < 100);
                assert.equal(toasts.at(-1), notices.at(-1));
                if (dryRun) {
                    assert.match(toasts.at(-1), /Prüfung unvollständig/);
                    assert.doesNotMatch(visible + toasts.at(-1), /gespeichert|übernommen|Teilweise aktualisiert/);
                } else assert.match(visible, /geprüften Änderungen sind gespeichert/);
                nodes.updateDbDetails.open = true;
                response = {success: true, outcome: 'current', verification_required: false, summary: {status: 'current'}};
                await controller.run(true);
                assert.equal(nodes.updateDbDetails.open, false);
                assert.doesNotMatch(nodes.updateDbAudit.textContent, /source error|source repair|v-retained/);
                assert.equal(toasts.at(-1), 'Bereits aktuell.');
            }
        })().catch(error => {console.error(error); process.exitCode = 1;});
    """)


def test_saved_update_refresh_cause_remains_in_details_across_preview_until_refresh_succeeds():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}, console};
        vm.runInNewContext(fs.readFileSync('static/update_db_view.js', 'utf8'), context);
        const element = () => ({children: [], dataset: {}, text: '',
            get textContent() {return this.text + this.children.map(child => child.textContent).join('\n');},
            set textContent(value) {this.text = value; this.children = [];},
            get childElementCount() {return this.children.length;},
            appendChild(child) {this.children.push(child);},
            replaceChildren(...children) {this.text = ''; this.children = children;},
        });
        const nodes = Object.fromEntries(['updateDbResult', 'updateDbAudit', 'updateDbDetails'].map(id => [id, element()]));
        const doc = {createElement: element, getElementById: id => nodes[id]};
        let warning = 'Player refresh requires keeping the unsaved draft';
        let reloaded = true;
        const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
            outputEl: {...element(), ownerDocument: doc}, withCsrf: () => ({}),
            fetchImpl: async () => ({success: true, reloaded, update_committed: true, summary: {status: 'current'}}),
            parseJsonResponse: async value => value, onReloaded: () => ({warning}),
        });
        (async () => {
            const result = await controller.run(false, true);
            assert.equal(result.client_warning, warning);
            assert.ok(nodes.updateDbAudit.textContent.includes(warning));
            warning = '';
            await controller.run(true);
            assert.match(nodes.updateDbAudit.textContent, /unsaved draft/);
            await controller.run(false, true);
            assert.doesNotMatch(nodes.updateDbAudit.textContent, /unsaved draft/);
            reloaded = false;
            const saved = await controller.run(false, true);
            assert.match(saved.reload_warning, /Editor neu starten/);
            assert.match(nodes.updateDbResult.textContent, /Gespeichert, noch nicht aktiv/);
            assert.doesNotMatch(nodes.updateDbResult.textContent, /bereits aktuell|Kein Update erforderlich|übernommen|Update anwenden/i);
            assert.match(nodes.updateDbAudit.textContent, /Editor neu starten/);
            await controller.run(true);
            assert.match(nodes.updateDbAudit.textContent, /Editor neu starten/);
            reloaded = true;
            await controller.run(false, true);
            assert.doesNotMatch(nodes.updateDbAudit.textContent, /Editor neu starten/);
        })().catch(error => {console.error(error); process.exitCode = 1;});
    """)


def test_source_notes_distinguish_composed_category_and_unresolved_names():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}};
        vm.runInNewContext(fs.readFileSync('static/data_source_view.js', 'utf8'), context);
        const view = context.window.MCBEDataSourceView;
        const quality = {schema: 1, sections: {items: {status: 'checked', locales: {
            de: {total: 4, official: 0, fallbacks: [
                {id: 'disc', source: 'composed', reason: 'composed'},
                {id: 'potion', source: 'curated', reason: 'category'},
                {id: 'future', source: 'identifier'},
                {id: 'conflict', source: 'existing', reason: 'ambiguous'},
            ]},
        }}}};
        const result = view.itemDbQualityModel(quality);
        assert.equal(result.hasWarnings, true);
        assert.match(result.summary, /Für 2 Sprachwerte/);
        assert.match(result.summary, /erneuter Download derselben Quelle/);
        assert.match(result.details.join(' '), /Bezeichnung und Titel stehen in der Quelle getrennt/);
        assert.match(result.details.join(' '), /geprüfte Sammelbezeichnung für Varianten/);
        assert.match(result.details.join(' '), /aus Quellen zusammengesetzter Name/);
        assert.match(result.details.join(' '), /Quellzuordnung mehrdeutig/);
        assert.match(result.details.join(' '), /kein eindeutig zugeordneter Quellenname/);
    """)


def test_reviewed_names_are_neutral_and_old_160_reports_only_count_unresolved_language_values():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}};
        vm.runInNewContext(fs.readFileSync('static/data_source_view.js', 'utf8'), context);
        const view = context.window.MCBEDataSourceView;
        const makeQuality = source => ({schema: 1, sections: {items: {status: 'checked', locales: {
            de: {total: 1627, official: 1547, fallbacks: Array.from({length: 80}, (_, i) => ({id: `item_${i}`, source: i < 76 ? 'curated' : source}))},
            en: {total: 1627, official: 1547, fallbacks: Array.from({length: 80}, (_, i) => ({id: `item_${i}`, source: i < 76 ? 'curated' : source}))},
        }}}});
        const legacy = view.itemDbQualityModel(makeQuality('identifier'));
        assert.equal(legacy.hasWarnings, true);
        assert.match(legacy.summary, /Für 8 Sprachwerte/);
        assert.doesNotMatch(legacy.summary, /160/);
        const quality = makeQuality('curated');
        const status = {status: 'ok', verification: {verified: true}, update_quality: quality};
        const model = view.itemDbQualityModel(quality);
        assert.equal(model.hasWarnings, false);
        assert.equal(model.hasNotes, true);
        assert.match(model.summary, /Kein Handlungsbedarf wegen der Namen/);
        assert.doesNotMatch(model.summary, /160|Ersatznamen/);
        assert.equal(view.itemDbStatusValue(status), 'geprüft');
        assert.equal(view.assetDataStatusHtml({itemDbStatus: status}), '');
        assert.match(view.itemDbQualityHtml(quality), /class="hint-text"/);
        assert.match(view.itemDbQualityHtml(quality), /Namensherkunft/);
        assert.equal(view.itemDbSetupFeedback(status).warnings, false);
        const retained = {schema: 1, sections: {items: {status: 'checked', locales: {
            de: {total: 1, official: 1, fallbacks: [], retained: [{id: 'petrified_oak_slab', source: 'curated', reason: 'editorial'}]},
        }}}};
        assert.match(view.itemDbQualityModel(retained).details.join(' '), /redaktionelle Bezeichnung des Editors/);
        assert.equal(view.itemDbQualityModel(retained).hasWarnings, false);
        retained.sections.items.locales.en = {total: 1, official: 0, fallbacks: [{id: 'chemical_heat', source: 'curated', reason: 'documented'}]};
        const documented = view.itemDbQualityModel(retained);
        assert.match(documented.details.join(' '), /Bezeichnung aus offizieller Mojang-Dokumentation/);
        assert.equal(documented.hasWarnings, false);
        assert.match(view.itemDbQualityHtml(retained), /Die Quellenabdeckung zählt Namen aus den aktuellen Mojang-Sprachdateien/);
    """)


def test_committed_worker_interruption_reports_saved_data_without_claiming_partial_update() -> None:
    run_node(r"""
        const assert = require('node:assert/strict');
        const fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}, console};
        for (const file of ['api_client', 'update_db_view'])
            vm.runInNewContext(fs.readFileSync(`static/${file}.js`, 'utf8'), context);
        const element = () => ({
            children: [], dataset: {}, text: '',
            get textContent() {return this.text + this.children.map(child => child.textContent).join('\n');},
            set textContent(value) {this.text = value; this.children = [];},
            get childElementCount() {return this.children.length;},
            appendChild(child) {this.children.push(child);},
            replaceChildren(...children) {this.text = ''; this.children = children;},
        });
        const result = element(), audit = element();
        const doc = {createElement: element, getElementById: id => ({updateDbResult: result, updateDbAudit: audit})[id]};
        const notices = [];
        const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
            outputEl: {...element(), textContent: '', ownerDocument: doc}, withCsrf: () => ({}),
            parseJsonResponse: async response => response,
            fetchImpl: async () => ({success: false, returncode: -1, recovery: 'committed',
                update_committed: true, reloaded: true, outcome: 'updated_with_warnings',
                error: 'Das Update-Skript wurde unterbrochen. Die Daten wurden vollständig übernommen.'}),
            logStatus: (message, type) => notices.push({message, type}),
        });
        (async () => {
            await controller.run(false, true);
            assert.match(result.textContent, /Aktualisiert mit Hinweisen/);
            assert.match(audit.textContent, /vollständig übernommen/);
            assert.doesNotMatch(result.textContent, /Update-Skript wurde unterbrochen/);
            assert.doesNotMatch(result.textContent, /nichts übernommen|teilweise|Einige Bereiche/);
            assert.doesNotMatch(notices.at(-1).message, /teilweise/);
            assert.equal(notices.at(-1).type, 'warning');
        })().catch(error => {console.error(error); process.exitCode = 1;});
    """)


def test_success_resolves_only_covered_update_failures_and_preserves_history() -> None:
    run_node(r"""
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const vm = require('node:vm');
        const context = {window: {}, console};
        for (const name of ['status_store', 'status_stack_view', 'session_log', 'api_client', 'update_db_view']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        (async () => {
            const applied = {success: true, reloaded: true};
            const current = {success: true, summary: {status: 'current'}, verification_required: false};
            for (const [firstDryRun, firstScope, nextScope, next, resolved] of [
                [true, null, null, applied, true],
                [true, 'items', null, applied, true],
                [true, 'items', 'items', applied, true],
                [true, null, 'items', applied, false],
                [true, 'effects', 'items', applied, false],
                [true, null, null, {success: false, error: 'Retry failed'}, false],
                [false, null, null, current, true],
                [false, 'items', 'items', current, true],
                [false, null, 'items', current, false],
                [false, null, null, {...current, verification_required: true}, false],
                [false, null, null, {...current, summary: {status: 'available'}}, false],
            ]) {
                const store = context.window.MCBEStatusStore.createStatusStore();
                const session = context.window.MCBESessionLog.createStatusSessionController({
                    statusNoticeStore: store, elements: {statusMsg: {innerText: '', className: ''}},
                });
                const responses = [{success: false, error: 'Previous failure'}, next];
                const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                    outputEl: {textContent: '', scrollTop: 0, scrollHeight: 0},
                    fetchImpl: async () => responses.shift(), parseJsonResponse: async value => value,
                    withCsrf: () => ({}), logStatus: session.logStatus,
                });
                const oldKey = ['database-update', firstDryRun ? 'dry-run' : 'apply', firstScope].filter(Boolean).join(':');
                await controller.run(firstDryRun, !firstDryRun, {only: firstScope});
                const original = {...store.allNotices().find(entry => entry.key === oldKey)};
                store.addNotice({key: 'vanilla-icons-update', type: 'error', message: 'Unrelated icon failure', active: true});
                await controller.run(!firstDryRun, firstDryRun, {only: nextScope});
                const oldNotice = store.allNotices().find(entry => entry.key === oldKey);
                assert.equal(oldNotice.active, !resolved);
                assert.equal(oldNotice.message, original.message);
                assert.match(oldNotice.details, /Previous failure/);
                assert.equal(oldNotice.details, original.details);
                assert.equal(oldNotice.time, original.time);
                assert.equal(oldNotice.type, 'error');
                assert.equal(store.allNotices().find(entry => entry.key === 'vanilla-icons-update').active, true);
                store.removeNotice('vanilla-icons-update');
                const model = context.window.MCBEStatusStackView.statusStackModel({visibleNotices: store.allNotices()});
                assert.equal(model.hasError, !resolved);
            }
        })().catch(error => {console.error(error); process.exitCode = 1;});
    """)


def test_database_update_replaces_running_status_with_success() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/status_store.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);

            const store = context.window.MCBEStatusStore.createStatusStore();
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            let reloadFinished = false;
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl,
                fetchImpl: async () => ({ payload: { success: true, reloaded: true } }),
                parseJsonResponse: async response => response.payload,
                withCsrf: () => ({ "X-CSRF-Token": "test" }),
                logStatus: (message, type, options) => store.addNotice({ message, type, ...options }),
                onReloaded: async () => {
                    await Promise.resolve();
                    reloadFinished = true;
                },
            });

            (async () => {
                await controller.run(false, true);
                assert.strictEqual(reloadFinished, true);
                const notices = store.allNotices();
                assert.strictEqual(notices.length, 1);
                assert.strictEqual(notices[0].key, "database-update:apply");
                assert.strictEqual(notices[0].type, "success");
                assert.strictEqual(notices[0].message, "Update erfolgreich.");
                assert.strictEqual(notices[0].active, false);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        ),
    )


def test_repeating_preview_or_apply_in_another_scope_keeps_the_first_failure():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}, console};
        for (const file of ['api_client', 'status_store', 'update_db_view'])
            vm.runInNewContext(fs.readFileSync('static/' + file + '.js', 'utf8'), context);
        (async () => {
            for (const dryRun of [false, true]) {
                const store = context.window.MCBEStatusStore.createStatusStore();
                let response = {success: false, category: 'network-or-dns', error: 'DNS lookup failed'};
                const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                    outputEl: {}, fetchImpl: async () => response, parseJsonResponse: async value => value,
                    withCsrf: () => ({}), logStatus: (message, type, options) => store.addNotice({message, type, ...options}),
                });
                await controller.run(dryRun, !dryRun, {only: 'items'});
                response = {success: true, reloaded: !dryRun, summary: {status: 'current'}, verification_required: false};
                await controller.run(dryRun, !dryRun, {only: 'effects'});
                const active = store.allNotices().filter(entry => entry.active);
                assert.equal(active.length, 1);
                assert.match(active[0].key, /:items$/);
                assert.equal(active[0].message, 'Online-Quelle nicht erreichbar.');
                assert.match(active[0].details, /DNS lookup failed/);
                await controller.run(dryRun, !dryRun, {only: null});
                assert.equal(store.allNotices().filter(entry => entry.active).length, 0);
            }
        })().catch(err => {console.error(err); process.exitCode = 1;});
    """)


def test_clean_full_apply_resolves_a_scoped_quality_warning_and_viewer_cannot_start_an_update():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}, console};
        for (const file of ['api_client', 'data_source_view', 'status_store', 'update_db_view'])
            vm.runInNewContext(fs.readFileSync('static/' + file + '.js', 'utf8'), context);
        const store = context.window.MCBEStatusStore.createStatusStore();
        const quality = {schema: 1, sections: {items: {status: 'checked', locales: {de: {
            total: 1, official: 0, fallbacks: [{id: 'minecraft:future', source: 'other_language'}],
        }}}}};
        let mayWrite = false, reads = 0;
        const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
            outputEl: {}, withCsrf: () => ({}), canWriteAppState: () => mayWrite,
            parseJsonResponse: async v => v,
            fetchImpl: async () => (++reads === 1 ? {success: true, summary: {status: 'available', quality}}
                : {success: true, reloaded: true, summary: {status: 'current'}, verification_required: false}),
            logStatus: (message, type, options) => store.addNotice({message, type, ...options}),
        });
        (async () => {
            assert.equal((await controller.run(true)).success, false);
            assert.equal((await controller.run(false, true)).success, false);
            assert.equal(reads, 0);
            mayWrite = true;
            await controller.run(true, false, {only: 'items'});
            await controller.run(false, true, {only: 'effects'});
            assert.ok(store.allNotices().some(n => n.active && n.key.endsWith(':items') && n.type === 'warning'));
            await controller.run(false, true, {only: null});
            assert.equal(store.allNotices().filter(n => n.active).length, 0);
        })().catch(err => {console.error(err); process.exitCode = 1;});
    """)


def test_database_update_can_force_full_scope_without_mutating_tools_selection() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);

            const requests = [];
            const onlySelect = {
                value: "items",
                disabled: false,
                selectedIndex: 1,
                options: [
                    { value: "", text: "Alles" },
                    { value: "items", text: "Nur Items" },
                ],
            };
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl,
                onlySelect,
                fetchImpl: async (_url, options) => {
                    requests.push(JSON.parse(options.body));
                    return { payload: { success: true, reloaded: true } };
                },
                parseJsonResponse: async response => response.payload,
                withCsrf: () => ({}),
            });

            (async () => {
                await controller.run(false, true, { only: null });
                assert.strictEqual(requests.length, 1);
                assert.strictEqual(requests[0].only, null);
                assert.strictEqual(onlySelect.value, "items");
                assert.match(outputEl.textContent, /Bereich: Alles/);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_database_update_surfaces_loaded_player_refresh_warning() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/status_store.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);

            const store = context.window.MCBEStatusStore.createStatusStore();
            const toasts = [];
            let finalizing = false;
            let stopped = false;
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl,
                fetchImpl: async (_url, options) => {
                    assert.equal(options.headers["X-CSRF-Token"], "test");
                    assert.equal(options.headers["X-MCBE-Progress"], "progress-id");
                    return { payload: { success: true, reloaded: true } };
                },
                parseJsonResponse: async response => response.payload,
                withCsrf: () => ({ "X-CSRF-Token": "test" }),
                logStatus: (message, type, options) => store.addNotice({ message, type, ...options }),
                showToast: (message, type, duration) => toasts.push({ message, type, duration }),
                startUpdateProgress: () => ({
                    headers: { "X-MCBE-Progress": "progress-id" },
                    finalizing() { finalizing = true; },
                    stop() { stopped = true; },
                }),
                onReloaded: async () => {
                    assert.equal(finalizing, true, "Polling must end before a slow player refresh");
                    assert.equal(stopped, false, "Keep the completion phase visible during refresh");
                    return { warning: "Spieler später neu laden." };
                },
            });

            (async () => {
                await controller.run(false, true);
                const notice = store.allNotices()[0];
                assert.equal(stopped, true);
                assert.strictEqual(notice.type, "warning");
                assert.strictEqual(notice.active, true);
                assert.strictEqual(notice.message, "Datenbank aktualisiert. Anzeige noch nicht erneuert. Details prüfen.");
                assert.strictEqual(toasts.length, 1);
                assert.strictEqual(toasts[0].type, "warning");
                assert.strictEqual(toasts[0].duration, 8000);
                assert.match(outputEl.textContent, /Item-Datenbank aktualisiert/);
                assert.match(outputEl.textContent, /Spieler später neu laden/);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_loaded_player_refresh_policy_preserves_dirty_state_and_refreshes_clean_state() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            const refresh = context.window.MCBEUpdateDbView.refreshLoadedPlayerAfterDbUpdate;

            (async () => {
                const calls = [];
                const loadPlayer = async (...args) => {
                    calls.push(args);
                    return true;
                };

                assert.deepStrictEqual(
                    JSON.parse(JSON.stringify(await refresh({ currentPlayerKey: "", loadPlayer }))),
                    {},
                );
                assert.strictEqual(calls.length, 0);

                const dirty = await refresh({
                    currentPlayerKey: "local_player",
                    isDirty: true,
                    loadPlayer,
                });
                assert.match(dirty.warning, /ungespeicherter Änderungen/);
                assert.strictEqual(calls.length, 0);

                const clean = await refresh({
                    currentPlayerKey: "local_player",
                    isDirty: false,
                    loadPlayer,
                });
                assert.strictEqual(clean.warning, undefined);
                assert.strictEqual(calls.length, 1);
                assert.strictEqual(
                    JSON.stringify(calls[0]),
                    JSON.stringify(["local_player", true, { showLoadingOverlay: false, refreshIcons: false }]),
                );

                const failed = await refresh({
                    currentPlayerKey: "local_player",
                    loadPlayer: async () => false,
                });
                assert.match(failed.warning, /manuell neu/);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_app_wires_current_player_state_into_database_refresh_policy() -> None:
    source = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    callback = source.split("// --- DB Update Management ---", 1)[1].split("// --- End DB Update Management ---", 1)[0]

    assert "async onReloaded(data)" in callback
    assert "refreshLoadedPlayerAfterDbUpdate({" in callback
    assert "currentPlayerKey," in callback
    assert "isDirty: hasUnsavedChanges()" in callback
    assert "loadPlayer," in callback


def test_update_controllers_do_not_expose_manual_release_cache_controls() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const elements = {};
            const document = { getElementById: id => elements[id] || null };
            const context = { window: {}, document, console, fetch: async () => ({}) };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/icon_sources_controller.js", "utf8"), context);

            const dbElements = context.window.MCBEUpdateDbView.collectUpdateDbElements(document);
            const iconElements = context.window.MCBEIconSourcesController.collectInventoryIconSourceElements(document);
            assert.strictEqual(Object.hasOwn(dbElements, "useCacheCheckbox"), false);
            assert.strictEqual(Object.hasOwn(iconElements, "useCacheCheckbox"), false);

            const payload = context.window.MCBEUpdateDbView.updateDbPayload({
                dryRun: true,
                force: false,
                onlySelect: { value: "items" },
            });
            assert.strictEqual(Object.hasOwn(payload, "use_cache"), false);
            """
        )
    )


def test_apply_uses_source_receipt_from_matching_successful_dry_run() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);

            const requests = [];
            const responses = [
                { success: true, output: "preview", update_review_token: "a".repeat(64), resource_pack_release: "v1.26.40.5" },
                { success: true, output: "apply", reloaded: true },
            ];
            const onlySelect = {
                value: "items",
                options: [{ value: "items", text: "Nur Items" }],
                addEventListener() {},
            };
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl,
                onlySelect,
                fetchImpl: async (_url, options) => {
                    requests.push(JSON.parse(options.body));
                    return { payload: responses.shift() };
                },
                parseJsonResponse: async response => response.payload,
                withCsrf: () => ({}),
            });

            (async () => {
                await controller.run(true, false);
                await controller.run(false, true);
                assert.strictEqual(requests.length, 2);
                assert.strictEqual(Object.hasOwn(requests[0], "expected_update_review_token"), false);
                assert.strictEqual(requests[1].expected_update_review_token, "a".repeat(64));
                assert.match(outputEl.textContent, /zuvor geprüfte Quellen \(Mojang v1\.26\.40\.5\)/);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_dry_run_does_not_resolve_apply_reload_warning() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/status_store.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);

            const store = context.window.MCBEStatusStore.createStatusStore();
            const responses = [
                { success: true, update_committed: true, reload_warning: "Neustart erforderlich." },
                { success: true, reloaded: false, summary: {status: 'current'}, verification_required: false },
            ];
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl,
                fetchImpl: async () => ({ payload: responses.shift() }),
                parseJsonResponse: async response => response.payload,
                withCsrf: () => ({ "X-CSRF-Token": "test" }),
                logStatus: (message, type, options) => store.addNotice({ message, type, ...options }),
            });

            (async () => {
                await controller.run(false, true);
                await controller.run(true, false);
                const notices = store.allNotices();
                const applyNotice = notices.find(entry => entry.key === "database-update:apply");
                const dryRunNotice = notices.find(entry => entry.key === "database-update:dry-run");
                assert.strictEqual(applyNotice.type, "warning");
                assert.strictEqual(applyNotice.active, true);
                assert.strictEqual(applyNotice.message, "Datenbank aktualisiert. Anzeige noch nicht erneuert. Details prüfen.");
                assert.strictEqual(dryRunNotice.type, "success");
                assert.strictEqual(dryRunNotice.message, "Prüfung abgeschlossen. Keine Änderungen übernommen.");
                assert.strictEqual(dryRunNotice.active, false);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_update_output_normalizes_spacing_and_classifies_web_formatting() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);

            const view = context.window.MCBEUpdateDbView;
            const output = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            view.appendOutput(output, "--- 1/4 · Resource Pack herunterladen ---\n\n");
            view.appendOutput(output, "  Alles aktuell, keine Änderungen.\n");

            assert.strictEqual(
                output.textContent,
                "--- 1/4 · Resource Pack herunterladen ---\n  Alles aktuell, keine Änderungen.\n",
            );
            assert.strictEqual(view.outputLineType("=== Update gestartet ==="), "banner");
            assert.strictEqual(view.outputLineType("--- 3/4 · Items verarbeiten ---"), "step");
            assert.strictEqual(view.outputLineType("Alles aktuell, keine Änderungen."), "success");
            assert.strictEqual(view.outputLineType("Fehler: Download fehlgeschlagen"), "error");

            const document = {
                createDocumentFragment() {
                    return { children: [], appendChild(node) { this.children.push(node); } };
                },
                createElement() {
                    return { className: "", textContent: "" };
                },
                createTextNode(text) {
                    return { textContent: text, textNode: true };
                },
            };
            const rendered = {
                ownerDocument: document,
                replaceChildren(fragment) { this.children = fragment.children; },
            };
            view.renderOutput(rendered, "<script>alert(1)</script>\n--- 3/4 · Items verarbeiten ---");
            assert.strictEqual(rendered.children[0].textContent, "<script>alert(1)</script>");
            assert.strictEqual(rendered.children[0].className, "");
            assert.strictEqual(rendered.children[2].className, "update-log-step");
            """
        )
    )


def test_apply_keeps_confirmed_scope_and_prevents_duplicate_confirmation() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            const apply = {addEventListener(_type, callback) { this.click = callback; }};
            const select = {value: "items", options: [{value: "items", text: "Nur Items"}], addEventListener() {}};
            let resolveConfirmation;
            let confirmations = 0;
            const confirmation = new Promise(resolve => { resolveConfirmation = resolve; });
            const requests = [];
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl: {textContent: "", scrollHeight: 0}, applyButton: apply, onlySelect: select,
                withCsrf: () => ({}), parseJsonResponse: async response => response,
                fetchImpl: async (_url, options) => {
                    requests.push(JSON.parse(options.body));
                    return {success: true, reloaded: requests.length > 1, update_review_token: "a".repeat(64), resource_pack_release: "v1"};
                },
                showConfirmDialog: message => {
                    confirmations += 1;
                    assert.match(message, /Bereich: Nur Items/);
                    return confirmation;
                },
            });
            (async () => {
                await controller.run(true);
                const applying = apply.click();
                await apply.click();
                assert.strictEqual(confirmations, 1);
                select.value = "effects";
                resolveConfirmation(true);
                await applying;
                assert.strictEqual(requests.length, 2);
                assert.strictEqual(requests[1].only, "items");
                assert.strictEqual(requests[1].expected_update_review_token, "a".repeat(64));
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_current_check_disables_only_matching_apply_and_can_be_checked_again() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console: {error() {}} };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/status_store.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            const element = () => ({disabled: false, addEventListener(type, callback) { this[type] = callback; }});
            const apply = element(), check = element(), clear = element(), select = element();
            select.value = "";
            select.options = [{value: "", text: "Alles"}, {value: "items", text: "Nur Items"}];
            const hint = {textContent: ""};
            const wrapper = {hidden: true};
            const output = {textContent: "", scrollHeight: 0, closest: () => wrapper};
            const store = context.window.MCBEStatusStore.createStatusStore();
            let confirmations = 0;
            let fail = false;
            let failFeedback = false;
            let next = {success: true, summary: {status: "current"}};
            const requests = [];
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl: output, applyButton: apply, dryRunButton: check, clearButton: clear,
                onlySelect: select, actionHint: hint,
                withCsrf: () => ({}), parseJsonResponse: async response => response,
                fetchImpl: async (_url, options) => {
                    requests.push(JSON.parse(options.body));
                    assert.equal(apply.disabled, true);
                    assert.equal(check.disabled, true);
                    if (fail) throw new Error("Synthetic network failure");
                    return {...next, output: `Run ${requests.length}`};
                },
                showConfirmDialog: async () => { confirmations++; return true; },
                showToast: () => {
                    if (failFeedback) {
                        failFeedback = false;
                        throw new Error("Synthetic feedback failure");
                    }
                },
                logStatus: (message, type, options) => store.addNotice({message, type, ...options}),
            });
            (async () => {
                for (let i = 0; i < 25; i++) {
                    await check.click();
                    assert.equal(apply.disabled, true);
                    assert.equal(check.disabled, false);
                    assert.match(hint.textContent, /Keine Änderungen bei der letzten Prüfung/);
                    assert.equal((output.textContent.match(/Run \d+/g) || []).length, 1);
                    assert.equal(store.allNotices().length, 1);
                }
                await apply.click(); // Synthetic dispatch must respect the same guard as native disabled buttons.
                assert.equal(confirmations, 0);
                assert.equal(requests.length, 25);
                clear.click();
                assert.equal(wrapper.hidden, true);
                assert.equal(apply.disabled, true);
                assert.match(hint.textContent, /Keine Änderungen/);

                select.value = "items";
                select.change();
                assert.equal(apply.disabled, false);
                assert.match(hint.textContent, /Prüfe zuerst die Vorschau/);
                await check.click();
                assert.equal(apply.disabled, true);
                await controller.run(true, false, {only: null});
                assert.equal(apply.disabled, false, "A full-scope background run must not gate a different selected scope");

                for (const response of [
                    {success: true, summary: {status: "available"}},
                    {success: true, summary: {status: "metadata_only"}},
                    {success: false, summary: {status: "current"}, error: "Incomplete"},
                    {success: true, summary: {status: "incomplete"}},
                    {success: true},
                    {success: true, summary: {status: "current"}, reload_warning: "Restart required"},
                ]) {
                    next = {success: true, summary: {status: "current"}};
                    await check.click();
                    assert.equal(apply.disabled, true);
                    next = response;
                    await check.click();
                    assert.equal(apply.disabled, false);
                    assert.equal(check.disabled, false);
                }
                next = {success: true, summary: {status: "current"}};
                await check.click();
                fail = true;
                await check.click();
                assert.equal(apply.disabled, false);
                fail = false;
                await check.click();
                assert.equal(apply.disabled, true);
                failFeedback = true;
                await check.click();
                assert.equal(apply.disabled, false, "A failed completion must clear the current-result state");
                await check.click();
                assert.equal(apply.disabled, true);
                // Existing explicit repair workflows can still persist a verification receipt.
                const beforeRepair = requests.length;
                await controller.run(false, true);
                assert.equal(requests.length, beforeRepair + 1);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_current_database_can_confirm_missing_full_verification() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = {window: {}, console};
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            const element = () => ({
                children: [], dataset: {}, disabled: false, text: "",
                get textContent() { return this.text + this.children.map(child => child.textContent).join("\n"); },
                set textContent(value) { this.text = value; this.children = []; },
                get childElementCount() { return this.children.length; },
                appendChild(child) { this.children.push(child); },
                replaceChildren(...children) { this.text = ""; this.children = children; },
                addEventListener(type, callback) { this[type] = callback; },
            });
            const result = element(), audit = element();
            const doc = {
                createElement: element,
                getElementById: id => ({updateDbResult: result, updateDbAudit: audit})[id] || null,
            };
            const output = {...element(), textContent: "", ownerDocument: doc, scrollHeight: 0};
            const apply = element(), check = element(), select = element(), hint = element();
            select.value = "";
            select.options = [{value: "", text: "Alles"}, {value: "items", text: "Nur Items"}];
            const requests = [];
            let confirmations = 0, reloads = 0;
            let next = {
                success: true, summary: {status: "current"}, verification_required: true,
                update_review_token: "a".repeat(64), resource_pack_release: "v1",
            };
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl: output, applyButton: apply, dryRunButton: check, onlySelect: select, actionHint: hint,
                withCsrf: () => ({}), parseJsonResponse: async response => response,
                fetchImpl: async (_url, options) => { requests.push(JSON.parse(options.body)); return next; },
                showConfirmDialog: async message => {
                    confirmations++;
                    assert.match(message, /zuvor geprüften Quellen/);
                    return true;
                },
                onReloaded: () => { reloads++; },
            });
            (async () => {
                await check.click();
                assert.equal(apply.disabled, false, "Current content still needs a full verification receipt");
                assert.match(hint.textContent, /bestätigt die vollständige Prüfung/);
                assert.match(result.textContent, /bestätigt die vollständige Prüfung/);
                assert.doesNotMatch(result.textContent, /Kein Update erforderlich/);
                assert.doesNotMatch(output.textContent, /Kein Update erforderlich/);

                next = {success: true, reloaded: true, summary: {status: "current"}, verification_required: false};
                await apply.click();
                assert.equal(confirmations, 1);
                assert.equal(requests.length, 2);
                assert.equal(requests[1].dry_run, false);
                assert.equal(requests[1].force, true);
                assert.equal(requests[1].only, null);
                assert.equal(requests[1].expected_update_review_token, "a".repeat(64));
                assert.equal(reloads, 1);
                assert.equal(apply.disabled, true, "A verified current database needs no further apply");
                assert.match(result.textContent, /Kein Update erforderlich/);
                await apply.click();
                assert.equal(requests.length, 2);

                select.value = "items";
                select.change();
                next = {success: true, summary: {status: "current"}, verification_required: true};
                await check.click();
                assert.equal(apply.disabled, true, "A partial no-op cannot renew full verification");
                assert.match(hint.textContent, /„Alles“ wählen, prüfen und anwenden/);
                assert.match(result.textContent, /„Alles“ wählen, prüfen und anwenden/);
                assert.doesNotMatch(result.textContent, /Kein Update erforderlich/);
                await apply.click();
                assert.equal(requests.length, 3);

                select.value = "";
                select.change();
                await check.click();
                assert.equal(apply.disabled, false, "Switching back to a full check permits verification");
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_verified_current_database_stays_current_when_only_player_refresh_warns() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("node:assert/strict");
            const fs = require("node:fs");
            const vm = require("node:vm");
            const context = {window: {}, console: {error() {}}};
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            const view = context.window.MCBEUpdateDbView;
            const element = () => ({disabled: false, addEventListener(type, callback) {this[type] = callback;}});

            (async () => {
                for (const mode of ["pending-draft", "client-error", "server-error"]) {
                    const apply = element(), check = element(), select = element();
                    select.value = "";
                    const output = {textContent: "", scrollHeight: 0}, hint = {textContent: ""};
                    const notices = [], toasts = [];
                    const serverReloaded = mode !== "server-error";
                    let requests = 0, reloads = 0, playerReads = 0, pendingDraft = true;
                    const controller = view.createUpdateDbController({
                        outputEl: output, applyButton: apply, dryRunButton: check, onlySelect: select, actionHint: hint,
                        withCsrf: () => ({}), parseJsonResponse: async response => response,
                        fetchImpl: async () => {
                            requests++;
                            return {
                                success: true, update_committed: true, reloaded: serverReloaded,
                                summary: {status: "current"}, verification_required: !serverReloaded,
                                ...(serverReloaded ? {} : {reload_warning: "Server restart required"}),
                            };
                        },
                        onReloaded: () => {
                            reloads++;
                            if (mode === "client-error") throw new Error("Synthetic client refresh failure");
                            return view.refreshLoadedPlayerAfterDbUpdate({
                                currentPlayerKey: "player-a", isDirty: pendingDraft,
                                loadPlayer: async () => {playerReads++; pendingDraft = false; return true;},
                            });
                        },
                        logStatus: (message, type) => notices.push({message, type}),
                        showToast: (message, type) => toasts.push({message, type}),
                        showConfirmDialog: async () => {throw new Error("No further Apply is needed");},
                    });
                    await controller.run(false, true);
                    assert.equal(apply.disabled, true, mode);
                    assert.equal(check.disabled, false, mode);
                    assert.equal(reloads, Number(serverReloaded), mode);
                    assert.equal(playerReads, 0, mode);
                    assert.equal(pendingDraft, true, mode);
                    const warning = mode === "pending-draft" ? /wegen ungespeicherter Änderungen/
                        : mode === "client-error" ? /Browseransicht konnte nicht vollständig aktualisiert werden/
                            : /Server restart required/;
                    assert.equal(notices.at(-1).type, "warning", mode);
                    assert.equal(toasts.at(-1).type, "warning", mode);
                    assert.equal(notices.at(-1).message, 'Datenbank aktualisiert. Anzeige noch nicht erneuert. Details prüfen.', mode);
                    assert.match(output.textContent, warning, mode);
                    if (serverReloaded) {
                        assert.match(hint.textContent, /Keine Änderungen bei der letzten Prüfung/, mode);
                    } else {
                        assert.match(hint.textContent, /erneutes Anwenden ist nicht nötig/, mode);
                    }
                    await apply.click();
                    assert.equal(requests, 1, mode);
                }
            })().catch(error => {console.error(error); process.exitCode = 1;});
            """
        )
    )


def test_failed_apply_discards_previous_review_receipt() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = {window: {}, console: {error() {}}};
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/update_db_view.js", "utf8"), context);
            const requests = [];
            const controller = context.window.MCBEUpdateDbView.createUpdateDbController({
                outputEl: {textContent: "", scrollHeight: 0}, withCsrf: () => ({}),
                parseJsonResponse: async response => response,
                fetchImpl: async (_url, options) => {
                    requests.push(JSON.parse(options.body));
                    if (requests.length === 2) throw new Error("Response lost");
                    return {success: true, update_review_token: "a".repeat(64), resource_pack_release: "v1"};
                },
            });
            (async () => {
                await controller.run(true);
                await controller.run(false, true);
                assert.equal(requests[1].expected_update_review_token, "a".repeat(64));
                await controller.run(false, true);
                assert.equal(Object.hasOwn(requests[2], "expected_update_review_token"), false);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )
