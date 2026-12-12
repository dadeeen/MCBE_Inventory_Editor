(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function escapeHtml(value) {
        return String(value ?? "")
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#039;");
    }

    function comparisonHtml({ currentLabel = "", current = {}, otherLabel = "", other = {}, skipped = [] } = {}) {
        const rows = [
            [t("Inventar (belegt)"), "inv"], [t("Ausrüstung"), "equipment"],
            [t("Enderchest (belegt)"), "ec"], [t("Beschädigte Items"), "damaged"],
            ...window.MCBEPlayerViewModels.comparisonFields().map(([key, label]) => [label, key]),
        ];
        return `<table class="player-comparison">
            <thead><tr>
                <th scope="col">${t("Vergleich")}</th>
                <th scope="col">${escapeHtml(otherLabel)}</th>
                <th scope="col">${escapeHtml(currentLabel)}</th>
            </tr></thead>
            <tbody>${rows.map(([label, key]) => `<tr${current[key] != null && other[key] != null && current[key] !== other[key] ? ' class="different"' : ""}>
                <th scope="row">${label}</th>
                <td>${escapeHtml(other[key] ?? t("Unbekannt"))}</td><td>${escapeHtml(current[key] ?? t("Unbekannt"))}</td>
            </tr>`).join("")}</tbody>
        </table>${skipped.length ? `<p class="comparison-note">${escapeHtml(t("Bei der Übernahme ausgelassen · {fields}", { fields: skipped.join(", ") }))}</p>` : ""}`;
    }

    function comparisonLoadingHtml() {
        return `<div class="no-backups">${t("Vergleich wird geladen...")}</div>`;
    }

    function comparisonErrorHtml(message = t("Vergleich fehlgeschlagen.")) {
        return `<div class="no-backups error">${escapeHtml(message || t("Vergleich fehlgeschlagen."))}</div>`;
    }

    window.MCBEPlayerCompareView = {
        comparisonErrorHtml,
        comparisonHtml,
        comparisonLoadingHtml,
    };
}());
