(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function escapeHtml(value) {
        if (window.MCBEHtmlUtils?.escapeHtml) return window.MCBEHtmlUtils.escapeHtml(value);
        return String(value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;")
            .replace(/`/g, "&#96;");
    }

    function escapeAttr(value) {
        if (window.MCBEHtmlUtils?.escapeAttr) return window.MCBEHtmlUtils.escapeAttr(value);
        return escapeHtml(value);
    }

    function normalizeStatusClassName(className) {
        return String(className || "").replace("save-status", "").trim();
    }

    const STATUS_META = Object.freeze({
        info: { label: t("Information"), icon: "i", rank: 0 },
        success: { label: t("Erfolgreich"), icon: "✓", rank: 0 },
        running: { label: t("Läuft"), icon: "↻", rank: 1 },
        warning: { label: t("Warnung"), icon: "!", rank: 2 },
        error: { label: t("Fehler"), icon: "×", rank: 3 },
    });

    function normalizeEntryType(value) {
        const type = String(value || "").trim().toLowerCase();
        return STATUS_META[type] ? type : "info";
    }

    function entryType(entry = {}) {
        const explicitType = String(entry.type || "").trim();
        const message = String(entry.message || "").trim();
        if (message.startsWith("Fehler:") || message.startsWith("Error:")) return "error";
        // Deutsche und englische Backend-Formulierungen erkennen (Server
        // übersetzt Meldungen jetzt pro Request-Locale).
        if (/\b(blockiert|gesperrt|abgebrochen|blocked|locked|aborted|rejected)\b|Server läuft noch|server is still running/i.test(message)) {
            return explicitType ? normalizeEntryType(explicitType) : "warning";
        }
        return normalizeEntryType(explicitType);
    }

    function entryIsActive(entry = {}) {
        if (typeof entry.active === "boolean") return entry.active;
        return entryType(entry) === "running";
    }

    function highestPriorityEntry(entries = []) {
        return entries.reduce((current, entry) => {
            if (!current) return entry;
            return STATUS_META[entryType(entry)].rank > STATUS_META[entryType(current)].rank ? entry : current;
        }, null);
    }

    function fallbackEntries({ statusText = "", statusClassName = "" } = {}) {
        const message = String(statusText || "").trim();
        if (!message) return [];
        return [{
            time: "",
            type: normalizeEntryType(normalizeStatusClassName(statusClassName)),
            message,
            active: false,
        }];
    }

    function statusStackModel({
        visibleNotices = [],
        statusText = "",
        statusClassName = "",
        isDirty = false,
        isTransientDirtyStatusText = null,
    } = {}) {
        const normalizedStatusText = String(statusText || "").trim();
        const hideTransientFallback = !isDirty
            && typeof isTransientDirtyStatusText === "function"
            && isTransientDirtyStatusText(normalizedStatusText);
        const entries = visibleNotices.length
            ? visibleNotices
            : (hideTransientFallback ? [] : fallbackEntries({ statusText: normalizedStatusText, statusClassName }));
        const activeEntries = entries.filter(entryIsActive);
        const latestEntry = entries[0] || null;
        // One-shot failures are not persistent notices, but remain relevant
        // while they are the current operation status. History alone is neutral.
        const issues = activeEntries.filter(entry => ["warning", "error"].includes(entryType(entry)));
        const currentIssue = !hideTransientFallback && ["warning", "error"].includes(normalizeStatusClassName(statusClassName))
            ? entries.find(entry => entry.message === normalizedStatusText && ["warning", "error"].includes(entryType(entry))) : null;
        if (currentIssue && !issues.includes(currentIssue)) issues.push(currentIssue);
        const activeIssue = highestPriorityEntry(issues);
        const currentEntry = activeIssue || highestPriorityEntry(activeEntries) || latestEntry;
        const severity = activeIssue ? entryType(activeIssue) : "info";
        const latestType = latestEntry ? entryType(latestEntry) : "info";
        const openCount = issues.length;
        const presence = issues.find(entry => entry.key === "world-presence");
        const headline = presence
            ? (entryType(presence) === "error" ? t("Parallel bearbeitet") : t("Parallel geöffnet"))
            : t("Meldungen");
        // Anzeige-Grenze: Server-Meldungen laufen durch t(); unbekannte Texte
        // bleiben unverändert (deutsche Quelle als Fallback).
        const summary = currentEntry?.message ? t(currentEntry.message) : t("Keine Hinweise");
        const sentence = /[.!?…]$/.test(summary) ? summary : summary + ".";
        const latestStatusLabel = STATUS_META[latestType]?.label || STATUS_META.info.label;
        return {
            countText: openCount ? String(openCount) : STATUS_META[severity].icon,
            entries: presence ? [presence, ...entries.filter(entry => entry !== presence)] : entries,
            hasWarning: severity === "warning",
            hasError: severity === "error",
            openCount,
            severity,
            headline,
            summary,
            ariaLabel: t("{headline}: {summary} {count} offen.", { headline, summary: sentence, count: openCount }),
            liveMessage: latestEntry
                ? `${latestStatusLabel}: ${t(latestEntry.message)}`
                : t("Status: Keine offenen Hinweise."),
        };
    }

    function statusStackPanelHtml(entries = []) {
        return entries.length
            ? entries.map(entry => {
                const type = entryType(entry);
                const meta = entry.key === "world-presence" && type === "error"
                    ? { label: t("Parallel bearbeitet"), icon: "!" } : STATUS_META[type];
                const active = entryIsActive(entry);
                // The page runs the action of the notice with this key.
                const action = active && entry.key && entry.action?.label
                    ? `<button type="button" class="btn btn-secondary btn-sm status-stack-action" data-status-action="${escapeAttr(entry.key)}">${escapeHtml(t(entry.action.label))}</button>`
                    : "";
                return `
            <div class="status-stack-entry save-status ${escapeAttr(type)}${active ? " active" : ""}">
                <span class="status-stack-meta">
                    <span class="status-stack-kind"><span aria-hidden="true">${meta.icon}</span> ${meta.label}</span>
                    ${entry.time ? `<span class="status-stack-time">${escapeHtml(entry.time)}</span>` : ""}
                </span>
                <span class="status-stack-message">${escapeHtml(t(entry.message))}</span>
                ${entry.details ? `<details class="tool-details status-stack-details"><summary>${t("Details anzeigen")}</summary><div>${escapeHtml(entry.details)}</div></details>` : ""}
                ${action}
            </div>
        `;
            }).join("")
            : `<div class="status-stack-entry save-status">${t("Keine Hinweise")}</div>`;
    }

    const lastPanelHtml = new WeakMap();

    function applyStatusStackModel(elements = {}, model = {}) {
        const {
            button = null,
            count = null,
            headline = null,
            summary = null,
            panel = null,
            live = null,
        } = elements;
        if (count) count.textContent = model.countText || "0";
        if (headline) headline.textContent = model.headline || t("Meldungen");
        if (summary) summary.textContent = model.summary || t("Keine Hinweise");
        if (button) {
            for (const type of Object.keys(STATUS_META)) {
                button.classList.toggle(type, model.severity === type);
            }
            button.setAttribute?.("aria-label", model.ariaLabel || t("Status anzeigen"));
        }
        if (panel) {
            // Compare with the last rendered model. Reading panel.innerHTML
            // here would include the user's native <details open> attribute.
            const html = statusStackPanelHtml(model.entries || []);
            if (html !== lastPanelHtml.get(panel)) {
                panel.innerHTML = html;
                lastPanelHtml.set(panel, html);
            }
        }
        if (live && live.textContent !== model.liveMessage) live.textContent = model.liveMessage || "";
    }

    window.MCBEStatusStackView = {
        applyStatusStackModel,
        entryIsActive,
        entryType,
        fallbackEntries,
        highestPriorityEntry,
        normalizeStatusClassName,
        statusStackModel,
        statusStackPanelHtml,
    };
}());
