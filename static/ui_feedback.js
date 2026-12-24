(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    const UNKNOWN_SERVER_WRITE_PATHS = new Set([
        "/api/restore_backup",
        "/api/player/import",
        "/api/player/state_transfer",
        "/api/backup/create",
    ]);
    const DEDUPED_WRITE_PATHS = new Set([
        "/api/player/save",
        "/api/restore_backup",
        "/api/player/import",
        "/api/player/state_transfer",
        "/api/backup/create",
    ]);
    const inFlightWriteRequests = new Set();
    // Eine Bestätigung gilt nur für den einmaligen Presence-Konflikt-Retry
    // derselben Aktion, nie für einen späteren unabhängigen Schreibversuch.
    const UNKNOWN_SERVER_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
    const confirmedUnknownServerWriteRequests = new Map();

    function storeUnknownServerConfirmation(key, now = Date.now()) {
        confirmedUnknownServerWriteRequests.set(key, now);
    }

    function clearUnknownServerConfirmation(key) {
        confirmedUnknownServerWriteRequests.delete(key);
    }

    function hasUnknownServerConfirmation(key, now = Date.now()) {
        const confirmedAt = confirmedUnknownServerWriteRequests.get(key);
        if (confirmedAt === undefined) return false;
        if (now - confirmedAt > UNKNOWN_SERVER_CONFIRMATION_TTL_MS) {
            confirmedUnknownServerWriteRequests.delete(key);
            return false;
        }
        return true;
    }

    let copyFallbackFocusTimer = null;

    function showCopyFallback({ overlay, textEl, text = "", onMissing = null } = {}) {
        if (!overlay || !textEl) {
            if (typeof onMissing === "function") onMissing();
            return false;
        }
        textEl.value = text || "";
        // Fallback for browsers without field-sizing: content.
        textEl.rows = textEl.value.split("\n", 13).length;
        overlay.style.display = "flex";
        if (copyFallbackFocusTimer != null) clearTimeout(copyFallbackFocusTimer);
        copyFallbackFocusTimer = setTimeout(() => {
            copyFallbackFocusTimer = null;
            textEl.focus();
            textEl.select();
        }, 0);
        return true;
    }

    function closeCopyFallback(overlay) {
        if (overlay) overlay.style.display = "none";
        if (copyFallbackFocusTimer != null) clearTimeout(copyFallbackFocusTimer);
        copyFallbackFocusTimer = null;
    }

    function renderConfirmMessage(msgEl, message, options = {}) {
        msgEl.replaceChildren();
        if (options.detailText) {
            String(message).split("\n\n").forEach((part) => {
                const paragraph = document.createElement("p");
                paragraph.className = "modal-message-block";
                paragraph.textContent = part;
                msgEl.appendChild(paragraph);
            });
            const detail = document.createElement("div");
            detail.className = "modal-message-detail";
            const label = document.createElement("span");
            label.className = "modal-message-detail-label";
            label.textContent = `${options.detailLabel || "Details"}:`;
            const text = document.createElement("code");
            text.textContent = options.detailText;
            detail.append(label, text);
            msgEl.appendChild(detail);
        } else {
            msgEl.textContent = message;
        }
    }

    let activeConfirmFinish = null;
    let loadingRequested = false;

    function showConfirmDialog(message, options = {}) {
        // The application owns one modal confirmation surface. If another action
        // requests it concurrently, cancel the stale action explicitly so its
        // Promise cannot remain unresolved after the button handlers are replaced.
        activeConfirmFinish?.(false);
        const opener = document.activeElement;
        return new Promise((resolve) => {
            const overlay = document.getElementById("confirmOverlay");
            const msgEl = document.getElementById("confirmMessage");
            const okBtn = document.getElementById("confirmOk");
            const cancelBtn = document.getElementById("confirmCancel");
            const heading = options.heading && document.getElementById("confirmHeading");
            const discardBtn = options.discardLabel && document.getElementById("confirmDiscard");
            if (!overlay || !msgEl || !okBtn || !cancelBtn) {
                resolve(false);
                return;
            }
            const loadingOverlay = document.getElementById("loadingOverlay");
            if (loadingOverlay?.style.display === "flex") loadingRequested = true;
            if (loadingRequested && loadingOverlay) loadingOverlay.style.display = "none";
            let settled = false;
            const finish = value => {
                if (settled) return;
                settled = true;
                if (activeConfirmFinish === finish) activeConfirmFinish = null;
                overlay.style.display = "none";
                cancelBtn.style.display = "";
                okBtn.textContent = t("Fortfahren");
                cancelBtn.textContent = t("Abbrechen");
                okBtn.onclick = null;
                cancelBtn.onclick = null;
                if (discardBtn) {
                    overlay.classList.remove("player-switch");
                    discardBtn.onclick = null;
                    discardBtn.hidden = true;
                    discardBtn.textContent = "";
                }
                if (heading) {
                    heading.hidden = true;
                    heading.textContent = "";
                    overlay.setAttribute("aria-labelledby", "confirmMessage");
                    overlay.removeAttribute("aria-describedby");
                }
                overlay.onkeydown = null;
                if (loadingRequested && loadingOverlay) loadingOverlay.style.display = "flex";
                returnFocus(opener, overlay);
                resolve(value);
            };
            activeConfirmFinish = finish;
            if (heading) {
                heading.textContent = options.heading;
                heading.hidden = false;
                overlay.setAttribute("aria-labelledby", "confirmHeading");
                overlay.setAttribute("aria-describedby", "confirmMessage");
            }
            if (discardBtn) {
                overlay.classList.add("player-switch");
                discardBtn.hidden = false;
                discardBtn.textContent = options.discardLabel;
                discardBtn.onclick = () => finish("discard");
            }
            renderConfirmMessage(msgEl, message, options);
            const requestedOkLabel = options.okLabel || t("Fortfahren");
            const okLabel = requestedOkLabel === t("Ja, Server ist gestoppt")
                ? t("Ich bin sicher, der Server ist gestoppt")
                : requestedOkLabel;
            const cancelLabel = options.cancelLabel === undefined ? t("Abbrechen") : options.cancelLabel;
            okBtn.textContent = okLabel;
            cancelBtn.textContent = cancelLabel || "";
            cancelBtn.style.display = cancelLabel ? "" : "none";
            overlay.style.display = "flex";
            // The key opening a confirmation may still be held. Require a
            // fresh activation before accepting a write or discarding edits.
            (cancelLabel ? cancelBtn : okBtn).focus?.();
            okBtn.onclick = () => finish(true);
            cancelBtn.onclick = () => finish(false);
            overlay.onkeydown = event => {
                if (event.repeat && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    finish(false);
                } else if (event.key === "Tab") {
                    event.preventDefault();
                    event.stopPropagation();
                    const buttons = [cancelBtn, okBtn, discardBtn]
                        .filter(button => button && !button.hidden && !button.disabled && button.style.display !== "none");
                    if (!buttons.length) return;
                    const index = buttons.indexOf(document.activeElement);
                    const next = index < 0 ? (event.shiftKey ? buttons.length - 1 : 0)
                        : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
                    buttons[next].focus();
                }
            };
        });
    }

    let loadingReturnFocus = null;

    function showLoading(text, { onCancel = null } = {}) {
        window.MCBEAssetUpdateProgress?.stop();
        const overlay = document.getElementById("loadingOverlay");
        const textEl = document.getElementById("loadingText");
        if (!overlay || !textEl) return;
        const cancel = document.getElementById("cancelWorldRead");
        const newlyCancellable = cancel?.hidden && typeof onCancel === "function";
        if (cancel) {
            cancel.hidden = typeof onCancel !== "function";
            cancel.onclick = onCancel;
            if (newlyCancellable) loadingReturnFocus = document.activeElement;
        }
        overlay.onkeydown = typeof onCancel === "function" ? event => {
            if (event.key !== "Tab" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") onCancel();
            else cancel?.focus();
        } : null;
        loadingRequested = true;
        textEl.textContent = text;
        const confirmOverlay = document.getElementById("confirmOverlay");
        overlay.style.display = confirmOverlay?.style.display === "flex" ? "none" : "flex";
        if (newlyCancellable) cancel.focus();
    }

    function hideLoading() {
        window.MCBEAssetUpdateProgress?.stop();
        loadingRequested = false;
        const overlay = document.getElementById("loadingOverlay");
        if (!overlay) return;
        overlay.style.display = "none";
        overlay.onkeydown = null;
        const cancel = document.getElementById("cancelWorldRead");
        if (cancel) {
            cancel.hidden = true;
            cancel.onclick = null;
        }
        if (loadingReturnFocus?.isConnected) loadingReturnFocus.focus();
        loadingReturnFocus = null;
    }

    function showToast(msg, type = "success", duration = 3000, action = null) {
        let container = document.querySelector(".toast-container");
        if (!container) {
            container = document.createElement("div");
            container.className = "toast-container";
            document.body.appendChild(container);
        }
        const toast = document.createElement("div");
        toast.className = `toast toast-${type}`;
        toast.setAttribute("role", type === "error" ? "alert" : "status");
        toast.setAttribute("aria-atomic", "true");
        // Anzeige-Grenze: Auch Server-Meldungen laufen durch t(); unbekannte
        // Texte bleiben unverändert (deutsche Quelle als Fallback).
        toast.textContent = t(msg);
        if (action?.label && typeof action.onClick === "function") {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "btn btn-secondary btn-sm";
            button.textContent = action.label;
            button.addEventListener("click", () => { action.onClick(); toast.remove(); });
            toast.appendChild(button);
        }
        container.appendChild(toast);
        setTimeout(() => {
            toast.classList.add("toast-fade");
            setTimeout(() => toast.remove(), 300);
        }, duration);
        // Lets a caller take back a toast whose occasion has passed.
        return toast;
    }

    function requestPath(input, win = window) {
        const rawUrl = typeof input === "string" ? input : input?.url;
        if (!rawUrl) return "";
        try {
            return new URL(rawUrl, win?.location?.href || "http://localhost/").pathname;
        } catch (_e) {
            return String(rawUrl).split("?", 1)[0];
        }
    }

    function requestMethod(input, init = {}) {
        return String(init?.method || input?.method || "GET").toUpperCase();
    }

    function jsonBodyFromInit(init = {}) {
        if (!init || typeof init.body !== "string") return null;
        try {
            const parsed = JSON.parse(init.body);
            return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
        } catch (_e) {
            return null;
        }
    }

    async function responseJson(response) {
        try {
            const readable = response && typeof response.clone === "function" ? response.clone() : response;
            if (!readable || typeof readable.json !== "function") return null;
            return await readable.json();
        } catch (_e) {
            return null;
        }
    }

    function duplicateWriteResponse() {
        const payload = {
            success: false,
            error: t("Diese Schreibaktion läuft bereits. Bitte warte, bis der laufende Vorgang abgeschlossen ist."),
            duplicate_request: true,
        };
        return new Response(JSON.stringify(payload), {
            status: 409,
            headers: { "Content-Type": "application/json" },
        });
    }

    function writeRequestKey(path, init = {}) {
        return `${path}\n${typeof init.body === "string" ? init.body : ""}`;
    }

    function stableJsonObject(value = {}) {
        return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])));
    }

    function unknownConfirmationKey(path, requestBody = {}) {
        const comparable = { ...requestBody };
        delete comparable.confirm_presence_conflict;
        delete comparable.confirm_unknown_server_status;
        return `${path}\n${stableJsonObject(comparable)}`;
    }

    function applyStoredUnknownServerConfirmation(path, init = {}) {
        if (!UNKNOWN_SERVER_WRITE_PATHS.has(path)) return init;
        const requestBody = jsonBodyFromInit(init);
        if (!requestBody) return init;
        const key = unknownConfirmationKey(path, requestBody);
        const confirmed = hasUnknownServerConfirmation(key);
        clearUnknownServerConfirmation(key);
        if (requestBody.confirm_unknown_server_status === true
            || requestBody.confirm_presence_conflict !== true || !confirmed) return init;
        return {
            ...init,
            body: JSON.stringify({
                ...requestBody,
                confirm_unknown_server_status: true,
            }),
        };
    }

    async function confirmUnknownServerWrite(writeGate = {}) {
        const status = writeGate.server_status || {};
        const detailText = [
            writeGate.reason,
            status.message,
            status.server_host ? `Server: ${status.server_host}:${status.server_port || "?"}` : "",
        ].filter(Boolean).join("\n");
        const ok = await showConfirmDialog(
            t("Der Serverstatus konnte nicht sicher geprüft werden. Es wurde noch nichts geschrieben.") + "\n\n" +
                t("Bestätige nur, wenn du sicher bist, dass Minecraft bzw. der Bedrock-Server diese Welt nicht geöffnet hat.") + " " +
                t("Wenn der Server beim erneuten Prüfversuch online erkannt wird, blockiert die App den Schreibvorgang weiterhin."),
            {
                okLabel: t("Ich bin sicher, der Server ist gestoppt"),
                cancelLabel: t("Nicht schreiben"),
                detailLabel: t("Statusprüfung"),
                detailText,
            }
        );
        if (!ok) {
            showToast(t("Schreibaktion abgebrochen: Serverstatus nicht bestätigt."), "warning", 5000);
        }
        return ok;
    }

    function installUnknownServerWriteConfirmationFetchGuard(win = window) {
        if (!win || win.__MCBEUnknownServerWriteConfirmationFetchGuardInstalled) return false;
        const originalFetch = win.fetch;
        if (typeof originalFetch !== "function") return false;
        win.__MCBEUnknownServerWriteConfirmationFetchGuardInstalled = true;
        win.fetch = async function guardedFetch(input, init = {}) {
            const path = requestPath(input, win);
            const method = requestMethod(input, init);
            const effectiveInit = method === "POST" ? applyStoredUnknownServerConfirmation(path, init) : init;
            const shouldDedupe = method === "POST" && DEDUPED_WRITE_PATHS.has(path);
            const dedupeKey = shouldDedupe ? writeRequestKey(path, effectiveInit) : "";
            if (shouldDedupe) {
                if (inFlightWriteRequests.has(dedupeKey)) return duplicateWriteResponse();
                inFlightWriteRequests.add(dedupeKey);
            }
            try {
                const response = await originalFetch.call(this, input, effectiveInit);
                if (method !== "POST" || !UNKNOWN_SERVER_WRITE_PATHS.has(path)) {
                    return response;
                }
                const requestBody = jsonBodyFromInit(effectiveInit);
                if (!requestBody) return response;
                const confirmationKey = unknownConfirmationKey(path, requestBody);
                if (requestBody.confirm_unknown_server_status === true) return response;
                const data = await responseJson(response);
                const writeGate = data?.write_gate;
                // This wrapper runs before the action controller sees the
                // response. Never turn an uncertain/completed write into a retry.
                if (!data || data.success !== false || writeGate?.requires_unknown_server_confirmation !== true
                    || data.write_committed === true || data.write_outcome_unknown === true
                    || data.reload_required === true || data.response_unreadable === true) {
                    return response;
                }
                const proceed = await confirmUnknownServerWrite(writeGate);
                if (!proceed) return response;
                const retryInit = {
                    ...effectiveInit,
                    body: JSON.stringify({
                        ...requestBody,
                        confirm_unknown_server_status: true,
                    }),
                };
                const retryResponse = await originalFetch.call(this, input, retryInit);
                const retryData = await responseJson(retryResponse);
                // Nur eine eindeutige Ablehnung vor dem Schreiben darf die
                // Bestätigung an die anschließende Konfliktbestätigung weitergeben.
                if (requestBody.confirm_presence_conflict !== true
                    && retryData?.success === false && retryData.presence_conflict?.conflict === true
                    && retryData.write_committed !== true && retryData.write_outcome_unknown !== true
                    && retryData.response_unreadable !== true && retryData.reload_required !== true) {
                    storeUnknownServerConfirmation(confirmationKey);
                }
                return retryResponse;
            } finally {
                if (shouldDedupe) inFlightWriteRequests.delete(dedupeKey);
            }
        };
        return true;
    }



    function createClipboardFeedbackController({
        doc = window.document,
        elements = {},
        clipboard = navigator.clipboard,
        logStatus = () => {},
        clearStatus = () => {},
        showToastFn = showToast,
    } = {}) {
        const fallbackStatusKey = "clipboard-copy:fallback";
        const {
            overlay = null,
            textEl = null,
            closeButton = null,
            doneButton = null,
            selectButton = null,
        } = elements;
        let opener = null;

        function showFallback(text, source = doc?.activeElement) {
            if (overlay?.style.display !== "flex") opener = source || null;
            const shown = showCopyFallback({
                overlay,
                textEl,
                text,
                onMissing: () => logStatus(
                    t("Kopieren nicht automatisch möglich. Bitte Browser-Zwischenablage/HTTPS prüfen."),
                    "warning",
                    { key: fallbackStatusKey, active: true },
                ),
            });
            if (shown) {
                logStatus(
                    t("Der Browser hat den automatischen Zwischenablagezugriff blockiert. Der Text ist markiert und kann mit Strg+C kopiert werden."),
                    "info",
                    { key: fallbackStatusKey, active: false },
                );
            }
            return shown;
        }

        function closeFallback() {
            closeCopyFallback(overlay);
            if (doc) returnFocus(opener, overlay, doc);
            opener = null;
            clearStatus(fallbackStatusKey);
        }

        async function copyTextToClipboard(text, successMessage = t("In die Zwischenablage kopiert."), { onFailure = null, allowEmpty = false } = {}) {
            if (!text && !(allowEmpty && text === "")) return false;
            const copyOpener = doc?.activeElement;
            try {
                if (!clipboard || typeof clipboard.writeText !== "function") {
                    throw new Error("Clipboard API nicht verfügbar");
                }
                await clipboard.writeText(text);
                clearStatus(fallbackStatusKey);
                logStatus(successMessage, "success");
                showToastFn(successMessage, "success", 2500);
                return true;
            } catch (_e) {
                // A native modal makes the global fallback overlay inert. Its
                // caller can keep manual copying inside that active dialog.
                if (typeof onFailure === "function") onFailure(text, copyOpener);
                else showFallback(text, copyOpener);
                return false;
            }
        }

        function wire() {
            closeButton?.addEventListener("click", closeFallback);
            doneButton?.addEventListener("click", closeFallback);
            selectButton?.addEventListener("click", () => {
                textEl?.focus();
                textEl?.select();
            });
            overlay?.addEventListener("click", event => {
                if (event.target === overlay) closeFallback();
            });
            overlay?.addEventListener("keydown", event => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeFallback();
                } else if (event.key === "Tab") {
                    event.preventDefault();
                    event.stopPropagation();
                    const controls = [closeButton, textEl, selectButton, doneButton]
                        .filter(control => control && !control.disabled && control.getClientRects().length > 0);
                    if (!controls.length) return;
                    const index = controls.indexOf(doc.activeElement);
                    const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
                        : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
                    controls[next].focus();
                }
            });
        }

        return {
            closeFallback,
            copyTextToClipboard,
            showFallback,
            wire,
        };
    }


    function collectClipboardFeedbackElements(doc = document) {
        return {
            overlay: doc.getElementById("copyFallbackOverlay"),
            textEl: doc.getElementById("copyFallbackText"),
            closeButton: doc.getElementById("btnCopyFallbackClose"),
            doneButton: doc.getElementById("btnCopyFallbackDone"),
            selectButton: doc.getElementById("btnCopyFallbackSelect"),
        };
    }

    function createInventoryClipboardFeedbackController({ doc = document, ...deps } = {}) {
        return createClipboardFeedbackController({
            ...deps,
            doc,
            elements: collectClipboardFeedbackElements(doc),
        });
    }


    function createHelpOverlayController({
        doc = document,
        openButton = null,
        closeButton = null,
        overlay = null,
    } = {}) {
        let opener = null;

        function open() {
            opener = doc.activeElement;
            if (overlay) overlay.style.display = "flex";
            closeButton?.focus?.({ preventScroll: true });
        }

        function close() {
            if (overlay) overlay.style.display = "none";
            returnFocus(opener, overlay, doc);
            opener = null;
        }

        function wire() {
            openButton?.addEventListener("click", open);
            closeButton?.addEventListener("click", close);
            overlay?.addEventListener("click", event => {
                if (event.target === overlay) close();
            });
            overlay?.addEventListener("keydown", event => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                } else if (event.key === "Tab") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeButton?.focus?.({ preventScroll: true });
                }
            });
        }

        return { close, open, wire };
    }

    // Attributes that find an element again after it was rendered anew, such
    // as an inventory slot or a player row after loading.
    const FOCUS_LOCATOR_ATTRIBUTES = ["id", "data-slot", "data-ender-slot", "data-player-key"];

    function focusLocator(element) {
        for (const name of FOCUS_LOCATOR_ATTRIBUTES) {
            const value = element?.getAttribute?.(name);
            if (value !== null && value !== undefined && value !== "") {
                return `[${name}="${String(value).replace(/["\\]/g, "\\$&")}"]`;
            }
        }
        return "";
    }

    function isShown(element) {
        return Boolean(element?.isConnected && !element.closest?.("[hidden]") && element.getClientRects?.().length > 0);
    }

    function canTakeFocus(element, container = null) {
        return Boolean(
            isShown(element)
            && (!container || container.contains(element))
            && !element.disabled
            && !element.closest?.("[inert]")
        );
    }

    function focusIsFree(doc, dialog = null) {
        const active = doc.activeElement;
        return !active || active === doc.body || active === doc.documentElement || Boolean(dialog?.contains?.(active));
    }

    // A closing dialog gives the focus back to the element that had it when
    // the dialog opened, if nothing else took it meanwhile.
    function returnFocus(opener, dialog, doc = document) {
        if (!focusIsFree(doc, dialog) || !canTakeFocus(opener)) return false;
        opener.focus({ preventScroll: true });
        return doc.activeElement === opener;
    }

    // Loading and saving make the app area inert, which drops the focus of an
    // element inside it. Once the area is usable again, the focus returns to
    // the element last focused there, or to the one rendered in its place, as
    // long as nothing else took it and no dialog is open. If that element is
    // no longer shown, for example after the view changed, the focus goes to
    // ``landing()`` instead; a disabled one keeps the focus where it is.
    function createFocusKeeper({ container = null, landing = () => null, doc = document, win = window } = {}) {
        if (!container) return { restore: () => false };
        let lastFocused = null;
        let lastLocator = "";
        container.addEventListener("focusin", event => {
            lastFocused = event.target;
            lastLocator = focusLocator(event.target);
        });

        function restore() {
            if (!focusIsFree(doc)) return false;
            if (!lastFocused || container.inert || doc.querySelector('.modal-overlay[style*="flex"]')) return false;
            const current = lastFocused.isConnected
                ? lastFocused
                : (lastLocator ? container.querySelector(lastLocator) : null);
            let target = current;
            if (!canTakeFocus(current, container)) {
                if (isShown(current)) return false;
                target = landing();
            }
            if (!canTakeFocus(target, container)) return false;
            target.focus({ preventScroll: true });
            return doc.activeElement === target;
        }

        // Runs after the code that lifted the lock has rendered the result.
        new win.MutationObserver(() => {
            if (!container.inert) restore();
        }).observe(container, { attributes: true, attributeFilter: ["inert"] });

        return { restore };
    }

    installUnknownServerWriteConfirmationFetchGuard();

    window.MCBEUiFeedback = {
        createClipboardFeedbackController,
        collectClipboardFeedbackElements,
        createInventoryClipboardFeedbackController,
        createHelpOverlayController,
        createFocusKeeper,
        focusLocator,
        returnFocus,
        installUnknownServerWriteConfirmationFetchGuard,
        showCopyFallback,
        closeCopyFallback,
        showConfirmDialog,
        showLoading,
        hideLoading,
        showToast,
    };
}());
