(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    // ability_state.js wird vor dieser Datei geladen und besitzt die
    // Rundungsregel, weil applyStatsUpdate sie beim Zurückgewinnen exakter
    // Achsen spiegeln muss. Eine zweite Definition hier würde auseinanderlaufen.
    function formatPositionForDisplay(value) {
        return window.MCBEAbilityState.formatPositionForDisplay(value);
    }

    // Nur die Geschwindigkeiten sind editierbar. Fliegen, Unverwundbarkeit,
    // sofortigen Blockabbau und Baurechte berechnet Minecraft beim Laden aus
    // Spielmodus und Spielerberechtigung neu.
    const ABILITY_CONTROLS = [
        ["abMovementSpeed", "movement_speed", "minecraft:movement"],
        ["abWalkSpeed", "walk_speed", "walkSpeed"],
        ["abFlySpeed", "fly_speed", "flySpeed"],
        ["abVerticalFlySpeed", "vertical_fly_speed", "verticalFlySpeed"],
    ];

    function movementSpeedLockText(reason) {
        if (reason === "missing") {
            return t("Dieser Spieler hat kein Attribut minecraft:movement. Die Laufgeschwindigkeit wird sicherheitshalber nicht neu angelegt.");
        }
        if (reason === "modifiers") {
            return t("Auf die Laufgeschwindigkeit wirken gespeicherte Modifikatoren, etwa durch Sprinten oder einen Effekt. Sie bleibt deshalb unverändert erhalten.");
        }
        if (reason) {
            return t("Das Attribut minecraft:movement hat einen unerwarteten Aufbau und wird geschützt erhalten.");
        }
        return "";
    }

    const STAT_CONTROLS = [
        ["health", "health", "Health"],
        ["gamemode", "gamemode", "PlayerGameType"],
        ["xpLevel", "xp_level", "XPLevel"],
        ["xpProgress", "xp_progress", "XPProgress"],
        ["foodLevel", "food_level", "foodLevel"],
        ["foodSaturation", "food_saturation", "foodSaturationLevel"],
    ];

    function abilityControlModels({
        disabled = false,
        protectedFields = {},
        movementLock = "",
    } = {}) {
        return ABILITY_CONTROLS.map(([id, fieldName, tagName]) => {
            const fieldProtected = fieldName === "movement_speed"
                ? Boolean(movementLock)
                : Object.prototype.hasOwnProperty.call(protectedFields || {}, fieldName);
            let title = "";
            if (disabled) {
                title = t("abilities-Tag hat einen unbekannten NBT-Typ und wird geschützt erhalten.");
            } else if (fieldProtected && fieldName === "movement_speed") {
                title = movementSpeedLockText(movementLock);
            } else if (fieldProtected) {
                title = t("{tag}-Tag hat einen unerwarteten NBT-Typ und wird geschützt erhalten.", { tag: protectedFields[fieldName] || tagName });
            }
            return {
                id,
                disabled: disabled || fieldProtected,
                title,
            };
        });
    }

    function abilityFormModel({
        movementSpeedValue = "",
        walkSpeedValue = "",
        flySpeedValue = "",
        verticalFlySpeedValue = "",
    } = {}) {
        return {
            values: {
                abMovementSpeed: String(movementSpeedValue),
                abWalkSpeed: String(walkSpeedValue),
                abFlySpeed: String(flySpeedValue),
                abVerticalFlySpeed: String(verticalFlySpeedValue),
            },
        };
    }

    function statProtectionControlModels({
        posOpaque = false,
        posMissing = false,
        dimensionOpaque = false,
        dimensionMissing = false,
        protectedFields = {},
    } = {}) {
        const positionUnavailable = posOpaque === true || posMissing === true;
        const positionTitle = posMissing
            ? t("Pos-Tag fehlt; der Standort wird sicherheitshalber nicht neu erzeugt.")
            : posOpaque
                ? t("Pos-Tag hat einen unbekannten NBT-Typ und wird geschützt erhalten.")
                : "";
        const models = ["posX", "posY", "posZ"].map(key => ({
            key,
            disabled: positionUnavailable,
            title: positionTitle,
        }));
        const dimensionUnavailable = positionUnavailable || dimensionOpaque === true || dimensionMissing === true;
        let dimensionTitle = "";
        if (positionUnavailable) {
            dimensionTitle = t("Ein Dimensionswechsel benötigt eine sicher editierbare Spielerposition.");
        } else if (dimensionMissing) {
            dimensionTitle = t("DimensionId fehlt; die Spielerdimension wird sicherheitshalber nicht neu erzeugt.");
        } else if (dimensionOpaque) {
            dimensionTitle = t("DimensionId hat einen unbekannten Wert oder NBT-Typ und wird geschützt erhalten.");
        }
        models.unshift({
            key: "dimensionId",
            disabled: dimensionUnavailable,
            title: dimensionTitle,
        });
        STAT_CONTROLS.forEach(([key, fieldName, tagName]) => {
            const fieldProtected = Object.prototype.hasOwnProperty.call(protectedFields || {}, fieldName);
            models.push({
                key,
                disabled: fieldProtected,
                title: fieldProtected
                    ? t("{tag}-Tag hat einen unerwarteten NBT-Typ und wird geschützt erhalten.", { tag: protectedFields[fieldName] || tagName })
                    : "",
            });
        });
        return models;
    }

    function gamemodeDisplayModel(value) {
        const hasValue = typeof value === "number" || (typeof value === "string" && value.trim() !== "");
        const normalized = hasValue && Number.isFinite(Number(value)) ? Number(value) : null;
        const labels = {
            0: t("Überleben (Survival)"),
            1: t("Kreativ (Creative)"),
            2: t("Abenteuer (Adventure)"),
            3: t("Zuschauer (Spectator)"),
            5: t("Standard/Weltmodus (Default)"),
        };
        const summaryLabels = {
            0: t("Überleben"),
            1: t("Kreativ"),
            2: t("Abenteuer"),
            3: t("Zuschauer"),
            5: t("Weltvorgabe"),
        };
        const fullLabel = Object.prototype.hasOwnProperty.call(labels, normalized)
            ? t("{label} · NBT-Wert {value}", { label: labels[normalized], value: normalized })
            : t("Unbekannter oder serverspezifischer Wert · NBT-Wert {value}", { value: normalized ?? "?" });
        return {
            value: fullLabel,
            summaryLabel: summaryLabels[normalized] || t("Unbekannt"),
            summaryTitle: normalized === 5
                ? t("Verwendet die Spielmodus-Vorgabe der Welt oder des Servers.")
                : fullLabel,
            readOnly: true,
            title: t("Read-only: Dieser Player-Gamemode wird nur angezeigt. Der Editor schreibt ihn nicht; Welt-/Servermodus kann abweichen."),
        };
    }

    function statsFormModel(stats = {}, protection = {}) {
        const unknown = field => stats[field] == null || Object.hasOwn(protection.stat_fields_opaque || {}, field);
        const rawXpPercent = Number(stats.xp_progress) * 100;
        const displayXpPercent = Number(stats.xp_progress) >= 0 && Number(stats.xp_progress) < 1
            ? Math.min(rawXpPercent, 99.99)
            : rawXpPercent;
        const dimensionId = stats.dimension_id === null
            || stats.dimension_id === undefined
            || stats.dimension_id === ""
            ? null
            : Number(stats.dimension_id);
        return {
            values: {
                dimensionId: [0, 1, 2].includes(dimensionId) ? String(dimensionId) : "",
                // Gerundete Anzeige, exakter Speicherwert: applyStatsUpdate
                // stellt für jede unveränderte Achse den vollen Ausgangswert
                // wieder her, damit ein reiner Dimensionswechsel die Position
                // nicht auf die Anzeigegenauigkeit zusammenstaucht.
                posX: formatPositionForDisplay(stats.pos?.[0] ?? 0),
                posY: formatPositionForDisplay(stats.pos?.[1] ?? 70),
                posZ: formatPositionForDisplay(stats.pos?.[2] ?? 0),
                health: unknown("health") ? "" : stats.health.toFixed(1),
                xpLevel: unknown("xp_level") ? "" : stats.xp_level,
                xpProgress: unknown("xp_progress") ? "" : Number(displayXpPercent.toFixed(2)).toString(),
                foodLevel: unknown("food_level") ? "" : stats.food_level,
                foodSaturation: unknown("food_saturation") ? "" : stats.food_saturation.toFixed(1),
            },
            gamemode: gamemodeDisplayModel(unknown("gamemode") ? null : stats.gamemode),
        };
    }

    function applyControlState(element, model = {}) {
        if (!element) return;
        const apply = window.MCBEWriteStatusView?.applyIntrinsicEditControlState;
        if (apply) {
            apply(element, model);
        } else {
            element.disabled = Boolean(model.disabled || model.blocked);
            element.title = model.blockedTitle || model.title || "";
        }
    }

    function applyAbilityControlModels(doc = document, models = []) {
        models.forEach(model => {
            const element = doc.getElementById?.(model.id);
            if (!element) return;
            applyControlState(element, model);
        });
    }

    function applyAbilityFormModel(doc = document, model = {}) {
        Object.entries(model.values || {}).forEach(([id, value]) => {
            const element = doc.getElementById?.(id);
            if (!element) return;
            element.value = value;
        });
    }

    function readAbilitySpeedValues(doc = document) {
        return Object.fromEntries(ABILITY_CONTROLS.map(([id, fieldName]) => [fieldName, doc.getElementById?.(id)?.value]));
    }

    function readStatsFormValues(elements = {}) {
        return {
            dimensionId: elements.dimensionId?.value,
            posX: elements.posX?.value,
            posY: elements.posY?.value,
            posZ: elements.posZ?.value,
            health: elements.health?.value,
            xpLevel: elements.xpLevel?.value,
            xpProgress: elements.xpProgress?.value,
            foodLevel: elements.foodLevel?.value,
            foodSaturation: elements.foodSaturation?.value,
        };
    }

    function applyStatProtectionControlModels(elements = {}, models = []) {
        models.forEach(model => {
            const element = elements[model.key];
            if (!element) return;
            applyControlState(element, model);
        });
    }

    function applyStatsFormModel(elements = {}, model = {}) {
        Object.entries(model.values || {}).forEach(([key, value]) => {
            const element = elements[key];
            if (!element) return;
            element.value = value;
            if (["health", "xpLevel", "xpProgress", "foodLevel", "foodSaturation"].includes(key)) {
                element.placeholder = value === "" ? t("Unbekannt") : "";
            }
        });
        if (elements.gamemode && model.gamemode) {
            if (elements.gamemodeSummary) elements.gamemodeSummary.textContent = model.gamemode.summaryLabel;
            elements.gamemode.value = model.gamemode.value || "";
            elements.gamemode.readOnly = Boolean(model.gamemode.readOnly);
            elements.gamemode.title = model.gamemode.title || "";
            if (elements.gamemode.dataset) {
                elements.gamemode.dataset.summaryLabel = model.gamemode.summaryLabel || "";
                elements.gamemode.dataset.summaryTitle = model.gamemode.summaryTitle || "";
            }
        }
    }

    function locationConversionModel({
        sourceDimension,
        targetDimension,
        blocked = false,
        converted = false,
        positionInvalid = false,
    } = {}) {
        const source = sourceDimension === null || sourceDimension === undefined || sourceDimension === ""
            ? null
            : Number(sourceDimension);
        const target = targetDimension === null || targetDimension === undefined || targetDimension === ""
            ? null
            : Number(targetDimension);
        let label = t("Oberwelt ↔ Nether umrechnen");
        let title = t("Wähle als Ziel Oberwelt oder Nether. Die Umrechnung verändert nur X und Z; Y bleibt unverändert.");
        let available = false;
        if (source === 0 && target !== 2) {
            label = t("Zum Nether umrechnen (X/Z ÷ 8)");
            title = t("Rechnet die aktuell eingetragenen X-/Z-Koordinaten ausdrücklich für den Nether um.");
            available = true;
        } else if (source === 1 && target !== 2) {
            label = t("Zur Oberwelt umrechnen (X/Z × 8)");
            title = t("Rechnet die aktuell eingetragenen X-/Z-Koordinaten ausdrücklich für die Oberwelt um.");
            available = true;
        }
        if (converted) {
            label = t("Umrechnung zurücknehmen");
            title = t("Stellt Dimension und X-/Z-Koordinaten vor der Umrechnung wieder her. Die Höhe bleibt unverändert.");
        } else if (available && positionInvalid) {
            title = t("X, Y und Z müssen vollständig ausgefüllte, endliche Zahlen sein.");
        }
        // Browsers do not show a title tooltip on a disabled button, so the reason
        // has to be rendered as visible text next to it.
        let note = "";
        if (blocked) {
            note = source === null
                ? t("Die Dimension ist unbekannt. Die Koordinaten lassen sich deshalb nicht umrechnen.")
                : t("Dimension oder Position sind für diese Welt gesperrt.");
        } else if (converted) {
            note = "";
        } else if (source === null) {
            note = t("Die Ausgangsdimension der Welt ist nicht bekannt. Eine Umrechnung ist deshalb nicht möglich.");
        } else if (source === 2) {
            note = t("Aus dem Ende gibt es keine Koordinatenumrechnung. Nur Oberwelt und Nether stehen im Verhältnis 1:8.");

        } else if (!available) {
            note = t("Nur zwischen Oberwelt und Nether möglich. Wähle oben die jeweils andere Dimension.");
        } else if (positionInvalid) {
            note = title;
        }
        return {
            disabled: blocked || (!converted && (!available || positionInvalid)),
            label,
            title,
            note,
        };
    }

    function applyLocationConversionNote(element, model = {}) {
        if (!element) return;
        element.hidden = !model.note;
        element.textContent = model.note || "";
    }

    function applyLocationConversionModel(element, model = {}) {
        if (!element) return;
        applyControlState(element, model);
        element.textContent = model.label || "";
    }

    // Browser zeigen den title eines deaktivierten Feldes nicht an. Der Grund für
    // eine gesperrte Laufgeschwindigkeit steht deshalb sichtbar unter den Feldern.
    function movementLockNoteModel({
        abilitiesOpaque = false,
        reason = "",
    } = {}) {
        const text = abilitiesOpaque ? "" : movementSpeedLockText(reason);
        return {
            hidden: !text,
            text,
        };
    }

    function applyMovementLockNoteModel(element, model = {}) {
        if (!element) return;
        element.hidden = Boolean(model.hidden);
        element.textContent = model.text || "";
    }

    window.MCBEAbilityView = {
        abilityControlModels,
        abilityFormModel,
        applyAbilityControlModels,
        applyAbilityFormModel,
        applyControlState,
        applyLocationConversionModel,
        applyLocationConversionNote,
        applyMovementLockNoteModel,
        applyStatProtectionControlModels,
        applyStatsFormModel,
        gamemodeDisplayModel,
        locationConversionModel,
        movementLockNoteModel,
        readAbilitySpeedValues,
        readStatsFormValues,
        statsFormModel,
        statProtectionControlModels,
    };
}());
