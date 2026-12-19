import textwrap

from tests.node_runner import run_node


def test_status_details_remain_collapsed_and_escaped_without_entering_the_header_or_live_message():
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
        const context = {window: {}};
        for (const file of ['status_store', 'status_stack_view'])
            vm.runInNewContext(fs.readFileSync(`static/${file}.js`, 'utf8'), context);
        const store = context.window.MCBEStatusStore.createStatusStore();
        const view = context.window.MCBEStatusStackView;
        const details = 'Original reason <img src=x onerror=alert(1)>\nRetry after repair';
        store.addNotice({message: 'Short status', details, type: 'error', key: 'check', active: true});
        const model = view.statusStackModel({visibleNotices: store.allNotices()});
        assert.equal(model.summary, 'Short status');
        assert.doesNotMatch(model.liveMessage, /Original reason/);
        const html = view.statusStackPanelHtml(model.entries);
        assert.match(html, /<details[^>]*><summary>Details anzeigen/);
        assert.match(html, /Original reason &lt;img/);
        assert.doesNotMatch(html, /<img|<details[^>]*\bopen/);
        store.addNotice({message: 'Applied', type: 'success', key: 'apply', active: false, resolveKeys: ['check']});
        const previous = store.allNotices().find(entry => entry.key === 'check');
        assert.equal(previous.active, false);
        assert.equal(previous.details, details);
        assert.match(view.statusStackPanelHtml([previous]), /Retry after repair/);
        store.addNotice({message: 'Same headline', details: 'First reason'});
        store.addNotice({message: 'Same headline', details: 'Second reason'});
        assert.equal(store.allNotices().filter(entry => entry.message === 'Same headline').length, 2);
    """)


def test_frontend_status_stack_view_builds_models_and_escapes_html() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const htmlUtilsCode = fs.readFileSync("static/html_utils.js", "utf8");
            const statusStackCode = fs.readFileSync("static/status_stack_view.js", "utf8");
            const context = { window: {} };
            vm.runInNewContext(htmlUtilsCode, context, { filename: "static/html_utils.js" });
            vm.runInNewContext(statusStackCode, context, { filename: "static/status_stack_view.js" });

            const view = context.window.MCBEStatusStackView;
            const warningModel = view.statusStackModel({
                visibleNotices: [
                    { time: "12:00", type: "warning", message: "Achtung <prüfen>", active: true },
                    { time: "12:01", type: "success", message: "Gespeichert", active: false },
                ],
                statusText: "Fallback wird ignoriert",
                statusClassName: "save-status success",
                isDirty: true,
            });
            assert.strictEqual(warningModel.countText, "1");
            assert.strictEqual(warningModel.hasWarning, true);
            assert.strictEqual(warningModel.severity, "warning");
            assert.strictEqual(warningModel.headline, "Meldungen");
            assert.strictEqual(warningModel.summary, "Achtung <prüfen>");
            assert.strictEqual(warningModel.ariaLabel, "Meldungen: Achtung <prüfen>. 1 offen.");

            const warningWithNewSuccess = view.statusStackModel({
                visibleNotices: [
                    { time: "12:02", type: "success", message: "Icon-Update erfolgreich.", active: false },
                    { time: "12:01", type: "warning", message: "Neustart erforderlich.", active: true },
                ],
            });
            assert.strictEqual(warningWithNewSuccess.severity, "warning");
            assert.strictEqual(warningWithNewSuccess.summary, "Neustart erforderlich.");
            assert.strictEqual(warningWithNewSuccess.ariaLabel, "Meldungen: Neustart erforderlich. 1 offen.");
            assert.strictEqual(warningWithNewSuccess.liveMessage, "Erfolgreich: Icon-Update erfolgreich.");

            const warningHtml = view.statusStackPanelHtml(warningModel.entries);
            assert.ok(warningHtml.includes("status-stack-entry save-status warning"));
            assert.ok(warningHtml.includes("status-stack-kind"));
            assert.ok(warningHtml.includes("Warnung"));
            assert.ok(warningHtml.includes("12:00"));
            assert.ok(warningHtml.includes("Achtung &lt;prüfen&gt;"));
            assert.ok(!warningHtml.includes("Achtung <prüfen>"));

            const resolvedModel = view.statusStackModel({
                visibleNotices: [
                    { time: "12:02", type: "success", message: "Update erfolgreich.", active: false },
                    { time: "12:01", type: "warning", message: "Historischer Hinweis", active: false },
                ],
            });
            assert.strictEqual(resolvedModel.countText, "i");
            assert.strictEqual(resolvedModel.severity, "info");
            assert.strictEqual(resolvedModel.headline, "Meldungen");
            assert.strictEqual(resolvedModel.summary, "Update erfolgreich.");

            const historicalError = view.statusStackModel({visibleNotices: [
                {type: "error", message: "Alter Fehler", active: false},
            ]});
            assert.strictEqual(historicalError.severity, "info");
            assert.strictEqual(historicalError.openCount, 0);
            assert.ok(view.statusStackPanelHtml(historicalError.entries).includes("Alter Fehler"));
            const errorModel = view.statusStackModel({
                visibleNotices: [
                    { time: "12:03", type: "warning", message: "Warnung", active: true },
                    { time: "12:02", type: "error", message: "Fehler", active: true },
                ],
            });
            assert.strictEqual(errorModel.countText, "2");
            assert.strictEqual(errorModel.severity, "error");
            assert.strictEqual(errorModel.headline, "Meldungen");
            assert.strictEqual(errorModel.summary, "Fehler");

            const fallbackModel = view.statusStackModel({
                visibleNotices: [],
                statusText: "Bereit",
                statusClassName: "save-status success",
                isDirty: false,
            });
            assert.strictEqual(fallbackModel.countText, "i");
            assert.strictEqual(fallbackModel.severity, "info");
            assert.strictEqual(fallbackModel.headline, "Meldungen");
            assert.strictEqual(fallbackModel.summary, "Bereit");
            assert.strictEqual(
                JSON.stringify(fallbackModel.entries),
                JSON.stringify([{ time: "", type: "success", message: "Bereit", active: false }]),
            );

            const hiddenTransientModel = view.statusStackModel({
                visibleNotices: [],
                statusText: "Ungespeicherte Änderungen vorhanden",
                statusClassName: "save-status warning",
                isDirty: false,
                isTransientDirtyStatusText: text => text === "Ungespeicherte Änderungen vorhanden",
            });
            assert.strictEqual(hiddenTransientModel.countText, "i");
            assert.strictEqual(hiddenTransientModel.summary, "Keine Hinweise");
            assert.strictEqual(view.statusStackPanelHtml(hiddenTransientModel.entries), '<div class="status-stack-entry save-status">Keine Hinweise</div>');
            """
        )
    )


def test_frontend_status_stack_view_applies_dom_model() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const htmlUtilsCode = fs.readFileSync("static/html_utils.js", "utf8");
            const statusStackCode = fs.readFileSync("static/status_stack_view.js", "utf8");
            const context = { window: {} };
            vm.runInNewContext(htmlUtilsCode, context, { filename: "static/html_utils.js" });
            vm.runInNewContext(statusStackCode, context, { filename: "static/status_stack_view.js" });

            const toggles = [];
            const attributes = [];
            const elements = {
                button: {
                    classList: { toggle(name, enabled) { toggles.push([name, enabled]); } },
                    setAttribute(name, value) { attributes.push([name, value]); },
                },
                count: { textContent: "" },
                headline: { textContent: "" },
                summary: { textContent: "" },
                panel: { innerHTML: "" },
                live: { textContent: "" },
            };
            const model = {
                countText: "1",
                headline: "Hinweise",
                summary: "Achtung <prüfen>",
                hasWarning: true,
                severity: "warning",
                ariaLabel: "Hinweise: Achtung prüfen. 1 offen.",
                liveMessage: "Warnung: Achtung prüfen.",
                entries: [{ time: "12:00", type: "warning", message: "Achtung <prüfen>", active: true }],
            };

            const view = context.window.MCBEStatusStackView;
            view.applyStatusStackModel(elements, model);

            assert.strictEqual(elements.count.textContent, "1");
            assert.strictEqual(elements.headline.textContent, "Hinweise");
            assert.strictEqual(elements.summary.textContent, "Achtung <prüfen>");
            assert.deepStrictEqual(toggles, [
                ["info", false],
                ["success", false],
                ["running", false],
                ["warning", true],
                ["error", false],
            ]);
            assert.deepStrictEqual(attributes, [["aria-label", "Hinweise: Achtung prüfen. 1 offen."]]);
            assert.strictEqual(elements.live.textContent, "Warnung: Achtung prüfen.");
            assert.ok(elements.panel.innerHTML.includes("status-stack-entry save-status warning"));
            assert.ok(elements.panel.innerHTML.includes("Achtung &lt;prüfen&gt;"));
            assert.ok(!elements.panel.innerHTML.includes("Achtung <prüfen>"));
            """
        )
    )


def test_clearing_status_updates_header_without_reannouncing_history() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {} };
            for (const file of ["static/html_utils.js", "static/status_store.js", "static/status_stack_view.js", "static/session_log.js"]) {
                vm.runInNewContext(fs.readFileSync(file, "utf8"), context, { filename: file });
            }

            let statusText = "";
            const statusMsg = {
                className: "save-status",
                get textContent() { return statusText; },
                set innerText(value) { statusText = value; },
            };
            const live = { textContent: "" };
            const elements = {
                statusMsg,
                statusStackButton: { classList: { toggle() {} }, setAttribute() {} },
                statusStackPanel: { innerHTML: "" },
                statusStackCount: { textContent: "" },
                statusStackHeadline: { textContent: "" },
                statusStackSummary: { textContent: "" },
                statusStackLive: live,
            };
            const store = context.window.MCBEStatusStore.createStatusStore();
            const controller = context.window.MCBESessionLog.createStatusSessionController({
                elements,
                statusNoticeStore: store,
                getIsDirty: () => true,
            });

            controller.logStatus("Ungespeicherte Änderungen vorhanden", "warning", { key: "dirty", active: true });
            controller.logStatus("Icon-Update erfolgreich.", "success", { key: "icons", active: false });
            assert.strictEqual(live.textContent, "Erfolgreich: Icon-Update erfolgreich.");
            assert.strictEqual(controller.clearStatus("dirty"), true);
            assert.strictEqual(live.textContent, "", "Auflösung kündigt keinen alten Verlaufseintrag erneut an");
            assert.strictEqual(elements.statusStackSummary.textContent, "Icon-Update erfolgreich.");
            assert.strictEqual(elements.statusStackCount.textContent, "i");
            assert.strictEqual(controller.clearStatus("icons"), true);
            assert.strictEqual(statusText, "");
            assert.strictEqual(elements.statusStackSummary.textContent, "Keine Hinweise");
            """
        )
    )


def test_an_active_notice_offers_its_action_in_the_status_panel() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, document: { addEventListener() {} } };
            for (const file of ["static/html_utils.js", "static/status_store.js", "static/status_stack_view.js", "static/session_log.js"]) {
                vm.runInNewContext(fs.readFileSync(file, "utf8"), context, { filename: file });
            }

            let panelClick = null;
            const keydown = {};
            let focused = 0;
            const attributes = {};
            const statusMsg = { className: "save-status", textContent: "", set innerText(value) { this.textContent = value; } };
            const elements = {
                statusMsg,
                statusStackButton: {
                    classList: { toggle() {} },
                    setAttribute(name, value) { attributes[name] = value; },
                    addEventListener(type, handler) { if (type === "keydown") keydown.button = handler; },
                    focus() { focused += 1; },
                },
                statusStackPanel: {
                    innerHTML: "",
                    hidden: false,
                    addEventListener(type, handler) {
                        if (type === "click") panelClick = handler;
                        if (type === "keydown") keydown.panel = handler;
                    },
                },
                statusStackCount: { textContent: "" },
                statusStackHeadline: { textContent: "" },
                statusStackSummary: { textContent: "" },
                statusStackLive: { textContent: "" },
            };
            const store = context.window.MCBEStatusStore.createStatusStore();
            const controller = context.window.MCBESessionLog.createStatusSessionController({
                elements,
                statusNoticeStore: store,
                getIsDirty: () => false,
            });
            controller.wire();
            const clickOn = key => panelClick({
                target: { closest: selector => (selector === "[data-status-action]" ? { dataset: { statusAction: key } } : null) },
            });

            let runs = 0;
            const action = { label: "Neu <laden>", onClick: () => { runs += 1; } };
            controller.logStatus("Spieler verändert", "error", { key: "changed", active: true, action });
            controller.logStatus("Früherer Hinweis", "warning", { key: "earlier", active: false, action });
            controller.logStatus("Ohne Schlüssel", "error", { active: true, action });
            const html = elements.statusStackPanel.innerHTML;
            // Only the active notice with a key offers its action, escaped.
            assert.strictEqual((html.match(/data-status-action=/g) || []).length, 1);
            assert.ok(html.includes('data-status-action="changed">Neu &lt;laden&gt;</button>'));
            assert.strictEqual(store.noticeAction("earlier"), null);

            // Escape works on the toggle and on an action inside the panel.
            // Closing a disclosure must not dismiss its notice or clear slots.
            let prevented = 0;
            let stopped = 0;
            const escape = { key: "Escape", preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; } };
            for (const handler of [keydown.button, keydown.panel]) {
                elements.statusStackPanel.hidden = false;
                handler({ ...escape, key: "Enter" });
                assert.strictEqual(elements.statusStackPanel.hidden, false);
                handler(escape);
                assert.strictEqual(elements.statusStackPanel.hidden, true);
                assert.strictEqual(attributes["aria-expanded"], "false");
                assert.strictEqual(store.noticeAction("changed").onClick, action.onClick);
                handler(escape); // A closed panel leaves global shortcuts alone.
            }
            assert.strictEqual(prevented, 2);
            assert.strictEqual(stopped, 2);
            assert.strictEqual(focused, 2);
            focused = 0;
            elements.statusStackPanel.hidden = false;

            clickOn("changed");
            assert.strictEqual(runs, 1);
            assert.strictEqual(elements.statusStackPanel.hidden, true);
            assert.strictEqual(attributes["aria-expanded"], "false");
            assert.strictEqual(focused, 1);

            // A cleared notice has no action left to run.
            controller.clearStatus("changed");
            elements.statusStackPanel.hidden = false;
            clickOn("changed");
            clickOn("earlier");
            assert.strictEqual(runs, 1);
            assert.strictEqual(elements.statusStackPanel.hidden, false);
            assert.ok(!elements.statusStackPanel.innerHTML.includes("data-status-action"));
            """
        )
    )
