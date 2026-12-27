(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function createPlayerApiClient({
        fetchFn = fetch,
        withCsrf = () => ({}),
        parseJsonResponse = async response => response.json(),
        buildErrorMessage = (data, fallback = t("Fehler")) => data?.error || fallback,
        readTimeoutMs = 15000,
        operationTimeoutMs = 310000,
        createReadId = () => window.crypto?.getRandomValues
            ? Array.from(window.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("") : null,
    } = {}) {
        const unfinished = new Map();
        const readKey = (url, body) => JSON.stringify([url, body]);

        async function postJson(url, body, signal) {
            const response = await fetchFn(url, {
                method: "POST",
                headers: withCsrf(),
                body: JSON.stringify(body),
                signal,
            });
            return parseJsonResponse(response);
        }

        function read(url, body, options = {}, headers = {}) {
            return window.MCBEApiClient.readJson(url, {
                method: "POST",
                headers: { ...withCsrf(), ...headers },
                body: JSON.stringify(body),
            }, { fetchFn, parseJsonResponse, timeoutMs: readTimeoutMs, signal: options.signal });
        }

        function waitForPoll(milliseconds, signal) {
            return new Promise((resolve, reject) => {
                const cancel = () => {
                    clearTimeout(timer);
                    signal?.removeEventListener("abort", cancel);
                    const error = new Error(t("Leseanfrage abgebrochen."));
                    error.name = "AbortError";
                    reject(error);
                };
                const timer = setTimeout(() => {
                    signal?.removeEventListener("abort", cancel);
                    resolve();
                }, milliseconds);
                signal?.addEventListener("abort", cancel, { once: true });
                if (signal?.aborted) cancel();
            });
        }

        async function readWorld(url, body, options = {}) {
            if (options.signal?.aborted) return read(url, body, options);
            const key = readKey(url, body);
            for (const [oldKey, entry] of unfinished) {
                if (Date.now() - entry.started > operationTimeoutMs) unfinished.delete(oldKey);
            }
            const previous = unfinished.get(key);
            const id = previous?.id || createReadId();
            // Legacy clients without Web Crypto retain the synchronous API.
            if (!id) return read(url, body, options);
            // Response ordering belongs to the logical read, including retries
            // of a completed response that was lost on its way to the browser.
            const entry = previous || { id, started: Date.now(), context: options.operationContext };
            unfinished.set(key, entry);
            if (unfinished.size > 16) unfinished.delete(unfinished.keys().next().value);
            const cancel = () => {
                unfinished.delete(key);
                // Separate transport: the caller's signal is already aborted.
                window.MCBEApiClient.readJson(`/api/world_reads/${id}`, {
                    method: "DELETE", headers: withCsrf(),
                }, { fetchFn, parseJsonResponse, timeoutMs: readTimeoutMs }).catch(() => {});
            };
            options.signal?.addEventListener("abort", cancel, { once: true });
            try {
                options.onOperation?.(entry.context);
                const headers = { "X-MCBE-Read-ID": id, "X-MCBE-Read-Wait": "short" };
                let data = await read(url, body, options, headers);
                // A cancelled map read can still occupy a slot until its next
                // checkpoint. Retry a refused detail read only once.
                if (options.retryBusy && data.code === "read_jobs_busy") {
                    await waitForPoll(300, options.signal);
                    data = await read(url, body, options, headers);
                }
                // Give a just-finished read a short path back to the UI, then
                // return to one poll per second for longer scans.
                let pollDelay = 125;
                while (data.pending === true && data.success === true) {
                    if (data.read_id !== id) throw new Error(t("Die Ladeantwort gehört zu einer anderen Anfrage."));
                    options.onProgress?.(data.progress || {});
                    if (Date.now() - entry.started >= operationTimeoutMs) {
                        cancel();
                        const error = new Error(t("Das Laden der Welt hat zu lange gedauert. Der Lesevorgang wurde beendet."));
                        error.name = "TimeoutError";
                        error.code = "read_timeout";
                        throw error;
                    }
                    await waitForPoll(pollDelay, options.signal);
                    pollDelay = Date.now() - entry.started >= 8000 ? 1000 : Math.min(500, 2 * pollDelay);
                    data = await window.MCBEApiClient.readJson(`/api/world_reads/${id}`, {
                        headers: withCsrf(),
                    }, { fetchFn, parseJsonResponse, timeoutMs: readTimeoutMs, signal: options.signal });
                }
                if ([408, 504].includes(data.http_status) && !data.code) {
                    const error = new Error(t("HTTP {status}: Die Anfrage hat das Zeitlimit überschritten.", { status: data.http_status }));
                    error.name = "TimeoutError";
                    throw error;
                }
                if (data.response_unreadable) throw new Error(buildErrorMessage(data, t("Die Ladeantwort konnte nicht gelesen werden.")));
                unfinished.delete(key);
                return data;
            } finally {
                options.signal?.removeEventListener("abort", cancel);
            }
        }

        function listPlayers(worldPath, options = {}) {
            return readWorld("/api/players", { world_path: worldPath }, options);
        }

        function loadPlayer(worldPath, playerKey, options = {}) {
            return readWorld("/api/player/load", {
                world_path: worldPath,
                player_key: playerKey,
            }, options);
        }

        function invalidatePlayerReads(worldPath, playerKey) {
            // A lost response may still contain the pre-save player or alias.
            unfinished.delete(readKey("/api/players", { world_path: worldPath }));
            unfinished.delete(readKey("/api/player/load", { world_path: worldPath, player_key: playerKey }));
        }

        async function savePlayerAlias(body) {
            const data = await postJson("/api/player/alias", body, AbortSignal.timeout(readTimeoutMs));
            if (data?.success) invalidatePlayerReads(body.world_path, body.player_key);
            return data;
        }

        async function loadPlayerOrThrow(worldPath, playerKey, fallbackMessage = t("Spieler konnte nicht geladen werden."), options = {}) {
            const data = await loadPlayer(worldPath, playerKey, options);
            if (!data.success) throw new Error(buildErrorMessage(data, fallbackMessage));
            return data;
        }

        function previewStateTransfer(worldPath, sourcePlayerKey, targetPlayerKey, options = {}) {
            return read("/api/player/state_transfer_preview", {
                world_path: worldPath,
                source_player_key: sourcePlayerKey,
                target_player_key: targetPlayerKey,
            }, options);
        }

        function applyStateTransfer({
            worldPath,
            sourcePlayerKey,
            targetPlayerKey,
            transferToken,
            serverGuardEpoch,
            serverGuardToken = "",
            sessionId = "",
            confirmPresenceConflict = false,
        }) {
            const body = {
                world_path: worldPath,
                source_player_key: sourcePlayerKey,
                target_player_key: targetPlayerKey,
                transfer_token: transferToken,
                confirm_transfer: true,
                server_guard_epoch: serverGuardEpoch,
                server_guard_token: serverGuardToken,
                session_id: sessionId,
            };
            if (confirmPresenceConflict) body.confirm_presence_conflict = true;
            return postJson("/api/player/state_transfer", body);
        }

        return {
            applyStateTransfer,
            invalidatePlayerReads,
            savePlayerAlias,
            readWorld,
            listPlayers,
            loadPlayer,
            loadPlayerOrThrow,
            previewStateTransfer,
        };
    }

    window.MCBEPlayerApi = {
        createPlayerApiClient,
    };
}());
