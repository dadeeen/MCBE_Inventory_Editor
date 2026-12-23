(function () {
    "use strict";

    const t = window.t;
    const { playerLabel, playerLocation, savedNameLabel } = window.MCBEPlayerViewModels;

    function createAliasEditor({ dialog, getState, getPlayerApi, isLoading, buildErrorMessage, onSaved }) {
        const doc = dialog.ownerDocument;
        const field = name => doc.getElementById("playerAlias" + name);
        const input = field("Input");
        const save = field("Save");
        const remove = field("Remove");
        const cancel = field("Cancel");
        const error = field("Error");
        let target = null;
        let busy = false;

        function updateControls() {
            const previous = target.player.alias || "";
            input.disabled = cancel.disabled = remove.disabled = busy;
            remove.hidden = !previous;
            save.disabled = busy || input.value.trim() === previous;
            save.textContent = busy ? t("Alias wird gespeichert…") : t("Speichern");
        }

        function open(player) {
            const { worldPath, players } = getState();
            if (isLoading() || !players.includes(player) || dialog.open) return;
            target = { worldPath, player, revision: player.alias_revision };
            field("Target").textContent = playerLabel(player);
            const source = player.saved_name ? [savedNameLabel(player), player.alias && player.saved_name].filter(Boolean).join(" · ")
                : t("Kein Name in der Welt gespeichert");
            field("Source").textContent = source;
            const location = playerLocation(player);
            if (location) {
                const line = doc.createElement("span");
                line.className = "player-location";
                line.textContent = location;
                field("Source").append(line);
            }
            dialog.querySelector("details[open]")?.removeAttribute("open");
            field("Key").textContent = player.raw_key_preview || player.label || player.player_key;
            error.hidden = true;
            input.value = player.alias || "";
            updateControls();
            dialog.showModal();
            input.select();
        }

        input.addEventListener("input", updateControls);
        cancel.addEventListener("click", () => dialog.close());
        dialog.addEventListener("cancel", event => {
            if (busy) event.preventDefault();
        });
        remove.addEventListener("click", () => {
            input.value = "";
            updateControls();
            field("Form").requestSubmit();
        });
        field("Form").addEventListener("submit", async event => {
            event.preventDefault();
            if (busy || save.disabled || !dialog.open) return;
            const { worldPath, player, revision } = target;
            const isCurrent = () => getState().worldPath === worldPath && getState().players.includes(player)
                && player.alias_revision === revision;
            if (!isCurrent()) return dialog.close();
            busy = true;
            error.hidden = true;
            updateControls();
            let data;
            const fallback = t("Der Spieler-Alias konnte nicht gespeichert werden.");
            try {
                data = await getPlayerApi().savePlayerAlias({
                    world_path: worldPath, player_key: player.player_key,
                    alias: input.value.trim(), alias_revision: revision,
                });
            } catch {
                data = null;
            } finally {
                busy = false;
                updateControls();
            }
            if (!isCurrent()) return dialog.close();
            if (!data?.success || data.player_key !== player.player_key || typeof data.alias !== "string" || !data.alias_revision) {
                error.textContent = data ? buildErrorMessage(data, fallback) : fallback;
                error.hidden = false;
                input.focus();
                return;
            }
            dialog.close();
            onSaved(player, { alias: data.alias, alias_revision: data.alias_revision });
        });

        function wrapRow(player, row) {
            if (!player.alias_revision) return row;
            const entry = doc.createElement("div");
            entry.className = "player-entry";
            const button = doc.createElement("button");
            button.type = "button";
            button.className = "player-alias-button";
            button.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m14 5 5 5M3 21l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L4 16z"/></svg>';
            button.append(t("Alias"));
            button.setAttribute("aria-label", t("Alias für {player} bearbeiten", { player: playerLabel(player) }));
            button.title = button.getAttribute("aria-label");
            button.setAttribute("aria-controls", dialog.id);
            button.setAttribute("aria-haspopup", "dialog");
            button.addEventListener("click", () => open(player));
            entry.append(row, button);
            return entry;
        }

        return { wrapRow };
    }

    window.MCBEPlayerAliases = { createAliasEditor };
}());
