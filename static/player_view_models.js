(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function playerByKey(players = [], key) {
        return players.find(player => player.player_key === key) || null;
    }

    function editablePlayers(players = []) {
        return players.filter(player => player.editable);
    }

    // Keep the distinguishing part first, also in truncated selects and headers.
    // API requests always use the full player_key, never this presentation text.
    function playerLabel(player) {
        if (!player) return "";
        const name = player.alias || player.saved_name;
        if (player.short_id) return name ? `${player.short_id} · ${name}` : `${t("Spieler")} ${player.short_id}`;
        if (name && player.kind === "local") return `${t("Lokal")} · ${name}`;
        return name || player.label || "";
    }

    function savedNameLabel(player) {
        if (!player.saved_name) return "";
        return player.name_source === "NameTag" ? t("Namensschild") : t("Name aus der Welt");
    }

    function playerLocation(player) {
        const point = player.position;
        const dimension = [t("Oberwelt"), t("Nether"), t("Ende")][player.dimension];
        const coords = point && [point.x, point.y, point.z];
        return [dimension, coords?.every(Number.isFinite) ? coords.map(Math.floor).join(", ") : ""].filter(Boolean).join(" · ");
    }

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

    function playerToolOptionModels(players = [], { currentPlayerKey = "", previousValue = "" } = {}) {
        const editable = editablePlayers(players);
        const firstOther = editable.find(player => player.player_key !== currentPlayerKey) || null;
        const selectedValue = previousValue && previousValue !== currentPlayerKey && editable.some(player => player.player_key === previousValue)
            ? previousValue
            : (firstOther?.player_key || "");
        return {
            disabled: !firstOther,
            selectedValue,
            options: editable.map(player => ({
                value: player.player_key,
                label: player.player_key === currentPlayerKey ? t("{label} (aktuell)", { label: playerLabel(player) }) : playerLabel(player),
                isCurrent: player.player_key === currentPlayerKey,
            })),
        };
    }

    function playerToolOptionsHtml(model = {}, { disableCurrent = false } = {}) {
        if (model.disabled) return `<option value="">${t("Keine bearbeitbaren Spieler")}</option>`;
        return (model.options || []).map(option => {
            const disabled = disableCurrent && option.isCurrent ? " disabled" : "";
            return `<option value="${escapeAttr(option.value || "")}"${disabled}>${escapeHtml(option.label || "")}</option>`;
        }).join("");
    }

    function copyFromPlayerRequestModel({
        currentPlayerKey = "",
        sourcePlayerKey = "",
        useInventory = false,
        useEnder = false,
        useStats = false,
        sourceLabel = "",
        targetLabel = "",
    } = {}) {
        if (!currentPlayerKey) {
            return { valid: false, message: t("Lade zuerst den Zielspieler."), confirmationText: "" };
        }
        if (!sourcePlayerKey || sourcePlayerKey === currentPlayerKey) {
            return { valid: false, message: t("Wähle einen anderen Quellspieler."), confirmationText: "" };
        }
        if (!useInventory && !useEnder && !useStats) {
            return { valid: false, message: t("Wähle mindestens einen Bereich."), confirmationText: "" };
        }
        const source = sourceLabel || t("Quellspieler");
        return {
            valid: true,
            message: "",
            confirmationText: t("Daten von {source} in {target} übernehmen? Die Änderung bleibt bis zum Speichern nur lokal und kann per Undo rückgängig gemacht werden.", { source, target: targetLabel }),
        };
    }

    function comparisonFields() {
        return [
            ["health", t("Lebenspunkte")], ["food_level", t("Hungerleiste")],
            ["food_saturation", t("Sättigung")], ["xp_level", t("XP-Level")],
            ["xp_progress", t("XP-Fortschritt")], ["dimension_id", t("Dimension")],
            ["pos", t("Position (X / Y / Z)")],
        ];
    }

    function readableStat(data, field) {
        const flags = data.protected_nbt || {};
        const value = data.stats?.[field];
        if (Object.hasOwn(flags.stat_fields_opaque || {}, field)
            || flags.stat_fields_unreadable?.includes(field)) return false;
        if (field === "dimension_id") return !flags.dimension_id_missing && !flags.dimension_id_opaque && [0, 1, 2].includes(value);
        if (field === "pos") return !flags.pos_missing && !flags.pos_opaque
            && Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
        return Number.isFinite(value);
    }

    function comparisonValue(data, field) {
        if (!readableStat(data, field)) return null;
        const value = data.stats[field];
        if (field === "dimension_id") return [t("Oberwelt"), t("Nether"), t("Ende")][value];
        if (field === "pos") return value.join(" / ");
        if (field === "xp_progress") return Number((value * 100).toPrecision(8)) + " %";
        return value;
    }

    function containerReadable(data, key) {
        const hidden = data.hidden_unknown_slots || {};
        const slots = hidden[key + "_protected_known_slots"] || [];
        const map = data[key];
        return Boolean(map && typeof map === "object" && !Array.isArray(map)
            && !data.protected_nbt?.[key + "_opaque"] && !hidden[key + "_opaque"]
            && Array.isArray(slots) && !(Number(hidden[key + "_protected_known"]) > slots.length)
            && !(Number(hidden[key]) > 0));
    }

    function snapshotSummaryForComparison(data = {}, itemIsVisiblePresent, itemHasRepairableDamage = null) {
        const inv = data.inventory || {};
        const ec = data.ender_chest || {};
        const inventoryReadable = containerReadable(data, "inventory");
        const equipmentSlots = [103, 102, 101, 100, -106];
        const protectedSlots = data.hidden_unknown_slots?.inventory_protected_known_slots || [];
        const equipmentReadable = inventoryReadable && !equipmentSlots.some(slot => protectedSlots.includes(slot) && !inv[slot]);
        const enderReadable = containerReadable(data, "ender_chest");
        const repairableDamage = typeof itemHasRepairableDamage === "function"
            ? itemHasRepairableDamage
            : item => Number(item.damage || 0) > 0;
        const used = (map, size) => Array.from({ length: size }, (_, i) => map[i]).filter(itemIsVisiblePresent).length;
        const values = Object.fromEntries(comparisonFields().map(([key]) => [key, comparisonValue(data, key)]));
        return {
            inv: inventoryReadable ? used(inv, 36) : null,
            equipment: equipmentReadable ? equipmentSlots.map(slot => inv[slot]).filter(itemIsVisiblePresent).length : null,
            ec: enderReadable ? used(ec, 27) : null,
            damaged: inventoryReadable && enderReadable
                ? [...Object.values(inv), ...Object.values(ec)].filter(itemIsVisiblePresent).filter(repairableDamage).length : null,
            ...values,
            xp: values.xp_level,
            food: values.food_level,
        };
    }

    function playerRowModel(player = {}, currentPlayerKey = "") {
        const canSelect = player.editable || player.exportable || player.reason;
        const kindLabel = player.kind === "local"
            ? t("Lokal")
            : player.kind === "remote"
                ? t("Multiplayer")
                : t("Unbekannt");
        let badgeText;
        let badgeTitle;
        if (player.editable) {
            badgeText = player.inventory_create_requires_confirmation ? t("Ohne Inventory") : t("Bearbeitbar");
            badgeTitle = player.inventory_create_requires_confirmation ? player.reason : "";
        } else if (player.reason && player.reason.toLowerCase().includes("corrupt")) {
            badgeText = t("Fehlerhaft");
            badgeTitle = t("{kind} · Konfidenz: {confidence} · Grund: {reason}", { kind: player.kind, confidence: player.confidence, reason: player.reason });
        } else if (player.exportable) {
            badgeText = t("Nur Export");
            badgeTitle = t("{kind} · Konfidenz: {confidence} · Grund: {reason}", { kind: player.kind, confidence: player.confidence, reason: player.reason });
        } else {
            badgeText = t("Schreibgeschützt");
            badgeTitle = t("{kind} · Konfidenz: {confidence} · Grund: {reason}", { kind: player.kind, confidence: player.confidence, reason: player.reason });
        }
        const actionMeta = player.editable
            ? (player.inventory_create_requires_confirmation ? t("Bearbeitbar · kein Inventory-Tag, Erzeugung nur nach Bestätigung") : t("Klick zum Bearbeiten"))
            : player.reason || "";
        const location = playerLocation(player);
        const source = player.alias ? t("Editor-Alias") : savedNameLabel(player);
        const standardAccess = player.editable && !player.inventory_create_requires_confirmation;
        const description = standardAccess && (source || location) ? "" : actionMeta;
        const displayName = player.alias || player.saved_name;
        const omitKind = (player.kind === "remote" && (source || location))
            || (player.kind === "local" && !displayName && !player.short_id);
        return {
            active: player.player_key === currentPlayerKey,
            badgeClass: player.editable ? "player-badge" : "player-badge readonly",
            badgeText,
            badgeTitle,
            standardAccess,
            canSelect,
            meta: [!omitKind && kindLabel, source, description].filter(Boolean).join(" · "),
            location,
            name: displayName || playerLabel(player),
            shortId: displayName ? player.short_id : "",
            searchText: [player.saved_name, player.raw_key_preview, player.label].filter(Boolean).join(" "),
            keyLabel: player.raw_key_preview || player.label,
            playerKey: player.player_key || "",
        };
    }

    function playerRowHtml(model = {}) {
        const title = model.badgeTitle ? ` title="${escapeAttr(model.badgeTitle)}"` : "";
        const id = model.shortId ? ` <span class="player-short-id">${escapeHtml(model.shortId)}</span>` : "";
        const location = model.location ? `<span class="player-location">${escapeHtml(model.location)}</span>` : "";
        const badge = model.standardAccess ? "" :
            `<span class="${escapeAttr(model.badgeClass || "player-badge")}"${title}>${escapeHtml(model.badgeText || "")}</span>`;
        return `
            <span class="player-name"><bdi>${escapeHtml(model.name || "")}</bdi>${id}</span>
            ${badge}
            <span class="player-meta">${escapeHtml(model.meta || "")}${model.meta && location ? " · " : ""}${location}</span>
        `;
    }

    function playerRowElement(model = {}, doc = document) {
        const row = doc.createElement("button");
        row.type = "button";
        row.className = "player-row";
        if (model.active) {
            row.classList.add("active");
            row.setAttribute?.("aria-current", "true");
        }
        if (!model.canSelect) row.disabled = true;
        // Finds the row again after the list is rendered anew.
        if (model.playerKey) row.dataset.playerKey = model.playerKey;
        row.dataset.searchText = model.searchText || "";
        row.title = [...new Set([model.name, model.keyLabel, model.playerKey].filter(Boolean))].join(" · ");
        row.innerHTML = playerRowHtml(model);
        return row;
    }

    const PLAYER_LIST_STATUS_TEXT = {
        empty: () => t("Keine Spieler-Datensätze erkannt."),
        loading: () => t("Suche Spieler..."),
        loadError: () => t("Spieler konnten nicht geladen werden."),
        connectionError: () => t("Verbindungsfehler beim Laden der Spieler."),
    };

    function playerListStatusHtml(status = "empty") {
        const level = status === "loadError" || status === "connectionError" ? " error" : "";
        const text = (PLAYER_LIST_STATUS_TEXT[status] || PLAYER_LIST_STATUS_TEXT.empty)();
        return `<div class="no-backups${level}">${escapeHtml(text)}</div>`;
    }

    window.MCBEPlayerViewModels = {
        playerLabel,
        savedNameLabel,
        playerLocation,
        comparisonFields,
        comparisonValue,
        containerReadable,
        readableStat,
        copyFromPlayerRequestModel,
        editablePlayers,
        playerByKey,
        playerListStatusHtml,
        playerRowElement,
        playerRowHtml,
        playerRowModel,
        playerToolOptionModels,
        playerToolOptionsHtml,
        snapshotSummaryForComparison,
    };
}());
