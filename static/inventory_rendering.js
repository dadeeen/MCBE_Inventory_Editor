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

    function itemVisualHtml({ protectedKnown = false, iconUrl = "", fallbackIcon = "□", iconTint = "" } = {}) {
        if (protectedKnown) return "<span>🔒</span>";
        const tintAttr = iconTint ? ` data-icon-tint="${escapeAttr(iconTint)}"` : "";
        return iconUrl
            ? `<img src="${escapeAttr(iconUrl)}" alt="" draggable="false" loading="lazy" data-icon-fallback="${escapeAttr(fallbackIcon || "□")}"${tintAttr}>`
            : `<span>${escapeHtml(fallbackIcon || "□")}</span>`;
    }

    function createInventoryRenderer(deps) {
        const {
            buildSlotTooltipLines,
            currentSelectionState,
            entityVariantDisplayName = () => "",
            entityVariantSearchText = () => "",
            getItemEmoji,
            getItemIconMeta,
            getItemIconTint = () => "",
            getMaxDamage,
            itemDamageLabel = () => "Datenwert",
            itemUsesDurabilityDamage = () => false,
            isKnownItemId,
            itemNamesForId,
            itemRequiresOriginalNbt,
            isProtectedKnownSlot,
            isSlotSelected,
            showSlotNumbers,
            slotAreaLabel,
            variantItemNamesForId = () => null,
        } = deps;

        function removeSlotChildren(slotEl) {
            [".item-visual", ".item-count", ".item-damage-bar", ".item-unknown-badge", ".slot-number-badge", ".empty-slot-action"]
                .forEach(selector => {
                    const child = slotEl.querySelector(selector);
                    if (child) child.remove();
                });
        }

        function renderSlot(slotEl, slotId, item) {
            removeSlotChildren(slotEl);

            slotEl.className = slotEl.className.replace(/\b(enchanted|selected|unknown-item|unknown-enchants|protected-nbt|protected-known-slot|empty-slot|local-icon-item)\b/g, "").trim();
            const isEnderSlot = slotEl.hasAttribute("data-ender-slot");
            const containerName = isEnderSlot ? "ender_chest" : "inventory";
            const protectedKnown = isProtectedKnownSlot(slotId, containerName);
            slotEl.dataset.slotLabel = slotAreaLabel(slotId, containerName);

            if (showSlotNumbers()) {
                const numberEl = document.createElement("div");
                numberEl.className = "slot-number-badge";
                numberEl.textContent = isEnderSlot ? `E${slotId}` : String(slotId);
                slotEl.appendChild(numberEl);
            }

            slotEl.setAttribute("draggable", (!protectedKnown && item && item.name && item.name !== "minecraft:air") ? "true" : "false");

            if (isSlotSelected(currentSelectionState(), slotId, containerName)) {
                slotEl.classList.add("selected");
            }

            const overlay = slotEl.querySelector(".slot-overlay");
            if (overlay) {
                overlay.style.display = ((item && item.name && item.name !== "minecraft:air" && item.count > 0) || protectedKnown) ? "none" : "";
            }

            if (protectedKnown && (!item || !item.name || item.name === "minecraft:air" || item.count <= 0)) {
                renderProtectedKnownSlot(slotEl, slotId, containerName, item);
                return;
            }

            if (item && item.name && item.name !== "minecraft:air" && item.count > 0) {
                renderItemSlot(slotEl, slotId, containerName, item, protectedKnown);
            } else {
                renderEmptySlot(slotEl, slotId, containerName, item);
            }
        }

        function applyTooltip(slotEl, slotId, containerName, item, protectedKnown) {
            const tooltipText = buildSlotTooltipLines(slotId, containerName, item, protectedKnown).join("\n");
            slotEl.dataset.tooltip = tooltipText;
            slotEl.setAttribute("aria-label", tooltipText.replace(/\n/g, ". "));
            slotEl.removeAttribute("title");
        }

        function renderProtectedKnownSlot(slotEl, slotId, containerName, item) {
            slotEl.classList.add("protected-known-slot");

            const visualEl = document.createElement("div");
            visualEl.className = "item-visual";
            visualEl.innerHTML = itemVisualHtml({ protectedKnown: true });
            slotEl.appendChild(visualEl);

            const badgeEl = document.createElement("div");
            badgeEl.className = "item-unknown-badge";
            badgeEl.textContent = "NBT";
            badgeEl.setAttribute("aria-label", t("Geschützter nicht darstellbarer NBT-Eintrag; wird erhalten und kann nicht überschrieben werden"));
            slotEl.appendChild(badgeEl);

            applyTooltip(slotEl, slotId, containerName, item, true);
        }

        function renderItemSlot(slotEl, slotId, containerName, item, protectedKnown = false) {
            const unknownItem = !isKnownItemId(item.name);
            const hasUnknownEnchantments = item.has_unknown_enchantments === true;
            const hasProtectedNbt = item.has_protected_nbt === true;

            if (unknownItem) slotEl.classList.add("unknown-item");
            if (hasUnknownEnchantments) slotEl.classList.add("unknown-enchants");
            if (hasProtectedNbt) slotEl.classList.add("protected-nbt");
            if (protectedKnown) slotEl.classList.add("protected-known-slot");

            const visualEl = document.createElement("div");
            visualEl.className = "item-visual";
            const iconMeta = getItemIconMeta(item);
            const emoji = unknownItem ? "❓" : getItemEmoji(item.name);
            if (iconMeta && iconMeta.url) {
                visualEl.classList.add("has-local-icon");
                visualEl.innerHTML = itemVisualHtml({ iconUrl: iconMeta.url, fallbackIcon: emoji, iconTint: getItemIconTint(item) });
                slotEl.classList.add("local-icon-item");
            } else {
                visualEl.innerHTML = itemVisualHtml({ fallbackIcon: emoji });
            }
            slotEl.appendChild(visualEl);

            if (protectedKnown || unknownItem || hasUnknownEnchantments || hasProtectedNbt) {
                const badgeEl = document.createElement("div");
                badgeEl.className = "item-unknown-badge";
                badgeEl.textContent = protectedKnown ? "NBT" : unknownItem ? "?" : (hasProtectedNbt ? "NBT" : "!");
                const badgeLabel = protectedKnown
                    ? t("Geschützter NBT-Eintrag")
                    : unknownItem
                    ? t("Item-ID ist nicht in der lokalen Datenbank bekannt")
                    : hasProtectedNbt
                        ? t("Enthält zusätzliche NBT-Daten, die nicht vollständig im Formular angezeigt werden, aber erhalten bleiben")
                        : t("Enthält unbekannte/future Verzauberungen, die beim Speichern erhalten bleiben");
                badgeEl.setAttribute("aria-label", badgeLabel);
                slotEl.appendChild(badgeEl);
            }

            const countEl = document.createElement("div");
            countEl.className = "item-count";
            countEl.innerText = item.count > 1 ? item.count : "";
            slotEl.appendChild(countEl);

            if (item.damage > 0 && itemUsesDurabilityDamage(item.name)) {
                const damageBar = document.createElement("div");
                damageBar.className = "item-damage-bar";
                const fillEl = document.createElement("div");
                fillEl.className = "item-damage-fill";

                const maxDmg = getMaxDamage(item.name);
                const pct = maxDmg > 0 ? Math.min((item.damage / maxDmg) * 100, 100) : 70;
                if (pct >= 80) fillEl.classList.add("low");
                else if (pct >= 50) fillEl.classList.add("med");

                fillEl.style.width = pct + "%";
                damageBar.appendChild(fillEl);
                slotEl.appendChild(damageBar);
            }

            if (item.enchantments && item.enchantments.length > 0) {
                slotEl.classList.add("enchanted");
            }

            applyTooltip(slotEl, slotId, containerName, item, protectedKnown);
        }

        function renderEmptySlot(slotEl, slotId, containerName, item) {
            slotEl.classList.add("empty-slot");
            const actionEl = document.createElement("div");
            actionEl.className = "empty-slot-action";
            actionEl.textContent = "+ Item";
            slotEl.appendChild(actionEl);
            applyTooltip(slotEl, slotId, containerName, item, false);
        }

        function slotMatchesGridFilter(item, filterLower) {
            if (!filterLower) return true;
            if (!item || !item.name) return false;
            const knownItem = isKnownItemId(item.name);
            const itemNames = itemNamesForId(item.name);
            const variantNames = variantItemNamesForId(item, item.damage) || itemNames;
            const deName = knownItem ? String(itemNames[0] || "").toLowerCase() : "";
            const enName = knownItem ? String(itemNames[1] || "").toLowerCase() : "";
            const variantDeName = String(variantNames[0] || "").toLowerCase();
            const variantEnName = String(variantNames[1] || "").toLowerCase();
            const customName = String(item.display_name || "").toLowerCase();
            const entityVariantName = String(entityVariantDisplayName(item) || "").toLowerCase();
            const entityVariantKey = String(item.entity_variant?.key || "").toLowerCase();
            const entityVariantTerms = String(entityVariantSearchText(item) || "").toLowerCase();
            const unknownTerms = (!knownItem || itemRequiresOriginalNbt(item)) ? "unbekannt unknown future nbt geschützt protected zusatzdaten" : "";
            return item.name.toLowerCase().includes(filterLower)
                || deName.includes(filterLower)
                || enName.includes(filterLower)
                || variantDeName.includes(filterLower)
                || variantEnName.includes(filterLower)
                || customName.includes(filterLower)
                || entityVariantName.includes(filterLower)
                || entityVariantKey.includes(filterLower)
                || entityVariantTerms.includes(filterLower)
                || unknownTerms.includes(filterLower);
        }

        return {
            renderSlot,
            slotMatchesGridFilter,
        };
    }



    function createInventoryGridController(deps = {}) {
        const {
            doc = document,
            elements = {},
            rendererDeps = {},
            getInventory = () => ({}),
            getEnderChestInventory = () => ({}),
            getSelectedSlots = () => [],
            getSelectedEnderSlot = () => -1,
            setSelectedSlots = () => {},
            setSelectedEnderSlot = () => {},
            getGridFilter = () => "",
            setGridFilter = () => {},
            getWorldPath = () => "",
            getCurrentPlayerKey = () => "",
            getInventoryViewPreferences = () => null,
            buildSlotTooltipLines = () => [],
            buildSlotTooltipEntries = null,
            hideSlotInspector = () => {},
            showProtectedSlotMessage = () => {},
            loadSingleSlotEditor = () => {},
            renderEffectsList = () => {},
            loadAbilitiesUI = () => {},
            updateUndoButtons = () => {},
            renderPlayerInventorySummary = () => {},
            isProtectedKnownSlot = () => false,
            itemIsVisiblePresent = item => Boolean(item),
            ensureItemOrigin = item => item,
            pushUndo = () => {},
            recordAction = () => {},
            setDirty = () => {},
            guardEditingAction = () => false,
            guardSlotChanges = () => false,
            confirmSlotSelection = async () => true,
            reconcileSlotEditor = () => {},
            getSpecialItemModel = () => null,
            openSpecialEditor = () => {},
            canOpenSpecialEditor = () => true,
            slotDisplayName = (slotId, containerName) => `${containerName}:${slotId}`,
            itemLabel = item => item?.display_name || item?.name || "",
        } = deps;
        const {
            mainInventoryGrid = null,
            hotbarGrid = null,
            enderGrid = null,
            gridSearch = null,
            gridSearchResults = null,
            btnClearSelection = null,
            emptyState = null,
            multiSelectPanel = null,
            detailEditorPanel = null,
            dashboardPanel = null,
            selectedCountEl = null,
        } = elements;
        const inventoryRenderer = createInventoryRenderer({
            ...rendererDeps,
            currentSelectionState,
        });
        let slotHoverCard = null;
        let slotHoverTimer = null;
        let pendingSlotHover = null;

        function currentSelectionState() {
            return {
                selectedSlots: getSelectedSlots(),
                selectedEnderSlot: getSelectedEnderSlot(),
            };
        }

        function applySelectionState(selection) {
            setSelectedSlots(selection.selectedSlots || []);
            setSelectedEnderSlot(Number.isInteger(selection.selectedEnderSlot) ? selection.selectedEnderSlot : -1);
        }

        function getContainerMap(containerName) {
            return containerName === "ender_chest" ? getEnderChestInventory() : getInventory();
        }

        function moveOrCopySlot(fromContainerName, fromSlot, toContainerName, toSlot, copyMode = false) {
            if (guardEditingAction()) return false;
            const fromMap = getContainerMap(fromContainerName);
            const toMap = getContainerMap(toContainerName);
            const fromItem = fromMap[fromSlot];
            const toItem = toMap[toSlot];
            const plan = window.MCBESlotInteractionLogic.moveOrCopyPlan({
                fromContainerName,
                fromSlot,
                toContainerName,
                toSlot,
                fromProtected: isProtectedKnownSlot(fromSlot, fromContainerName),
                toProtected: isProtectedKnownSlot(toSlot, toContainerName),
                hasFromItem: Boolean(fromItem),
                hasToItem: Boolean(toItem),
                fromItemName: fromItem?.name || "",
                toItemName: toItem?.name || "",
                copyMode,
            });
            if (plan.reason === "protected_slot") {
                showProtectedSlotMessage(plan.protectedSlot, plan.protectedContainer);
                return false;
            }
            if (plan.reason === "not_wearable") {
                window.MCBEUiFeedback?.showToast?.(window.MCBEEquipmentRules.notWearableMessage(plan.slot, plan.itemName), "warning", 4000);
                return false;
            }
            if (!plan.ok) return false;

            const changedSlots = [{ slotId: toSlot, containerName: toContainerName }];
            if (!copyMode) changedSlots.push({ slotId: fromSlot, containerName: fromContainerName });
            if (guardSlotChanges(changedSlots)) return false;

            const itemText = item => t("{count}× {item}", { count: item.count, item: itemLabel(item) });
            const from = slotDisplayName(fromSlot, fromContainerName);
            const to = slotDisplayName(toSlot, toContainerName);
            const actionMessage = copyMode && fromItem
                ? t("{item} von {from} nach {to} kopiert", { item: itemText(fromItem), from, to })
                    + (toItem ? t(" · {item} ersetzt", { item: itemText(toItem) }) : "")
                : fromItem && toItem
                    ? t("{fromItem} ({from}) mit {toItem} ({to}) getauscht", { fromItem: itemText(fromItem), toItem: itemText(toItem), from, to })
                    : t("{item} von {from} nach {to} verschoben", { item: itemText(fromItem || toItem), from: fromItem ? from : to, to: fromItem ? to : from });
            pushUndo(actionMessage);
            const result = window.MCBEInventoryState.moveOrCopySlotState({
                fromMap,
                toMap,
                fromSlot,
                toSlot,
                fromContainerName,
                toContainerName,
                copyMode,
                ensureOrigin: ensureItemOrigin,
            });
            if (!result.changed) return false;
            recordAction(actionMessage, "edit");
            updateGridVisuals();
            setDirty(true);
            return true;
        }

        let activeDrag = null;
        let iconRefreshPending = false;

        function clearDragContext() {
            if (!activeDrag) return;
            activeDrag.element.classList.remove("dragging");
            activeDrag = null;
            doc.querySelectorAll(".inventory-slot").forEach(slot => slot.classList.remove("drag-over"));
        }

        function dragContextIsCurrent() {
            return activeDrag && activeDrag.worldPath === getWorldPath()
                && activeDrag.playerKey === getCurrentPlayerKey()
                && activeDrag.sourceMap === getContainerMap(activeDrag.container)
                && activeDrag.sourceItem === activeDrag.sourceMap[activeDrag.slot];
        }

        function makeSlotDraggable(el, slotId, containerName = "inventory") {
            el.addEventListener("dragstart", (e) => {
                clearDragContext();
                if (!e.dataTransfer || guardEditingAction()) { e.preventDefault(); return; }
                const sourceMap = getContainerMap(containerName);
                const dragId = window.crypto.getRandomValues(new Uint32Array(4)).join("-");
                const plan = window.MCBESlotInteractionLogic.dragStartPlan({
                    slotId,
                    containerName,
                    dragId,
                    protectedKnown: isProtectedKnownSlot(slotId, containerName),
                    hasItem: Boolean(sourceMap[slotId]),
                });
                if (!plan.ok) { e.preventDefault(); return; }
                activeDrag = { dragId, element: el, slot: slotId, container: containerName,
                    sourceMap, sourceItem: sourceMap[slotId], worldPath: getWorldPath(), playerKey: getCurrentPlayerKey() };
                e.dataTransfer.effectAllowed = plan.effectAllowed;
                e.dataTransfer.setData("application/x-mcbe-slot", plan.payload);
                e.dataTransfer.setData("text/plain", plan.payload);
                el.classList.add("dragging");
            });
            el.addEventListener("dragend", () => {
                clearDragContext();
                el.classList.remove("dragging");
                doc.querySelectorAll(".inventory-slot").forEach(s => s.classList.remove("drag-over"));
                if (iconRefreshPending) updateGridVisuals();
            });
            el.addEventListener("dragover", (e) => {
                if (!dragContextIsCurrent()) { clearDragContext(); return; }
                const plan = window.MCBESlotInteractionLogic.dragOverPlan({
                    protectedKnown: isProtectedKnownSlot(slotId, containerName),
                    copyMode: e.ctrlKey || e.metaKey,
                });
                if (!plan.ok) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = plan.dropEffect;
                el.classList.add("drag-over");
            });
            el.addEventListener("dragleave", () => {
                el.classList.remove("drag-over");
            });
            el.addEventListener("drop", (e) => {
                e.preventDefault();
                el.classList.remove("drag-over");
                const drag = dragContextIsCurrent() ? activeDrag : null;
                clearDragContext();
                if (!drag) return;
                const rawPayload = e.dataTransfer?.getData("application/x-mcbe-slot") || "";
                const plan = window.MCBESlotInteractionLogic.dropPlan({
                    rawPayload,
                    dragId: drag.dragId,
                    toContainerName: containerName,
                    toSlot: slotId,
                    copyMode: e.ctrlKey || e.metaKey,
                });
                if (!plan.ok || plan.fromSlot !== drag.slot || plan.fromContainerName !== drag.container) return;
                moveOrCopySlot(plan.fromContainerName, plan.fromSlot, plan.toContainerName, plan.toSlot, plan.copyMode);
            });
        }

        function focusSlotElement(containerName, slotId) {
            const selector = containerName === "ender_chest" ? `[data-ender-slot="${slotId}"]` : `[data-slot="${slotId}"]`;
            const el = doc.querySelector(selector);
            if (el && typeof el.focus === "function") el.focus();
        }

        function handleSlotKeyboard(event, slotId, containerName = "inventory") {
            const map = getContainerMap(containerName);
            const plan = window.MCBESlotInteractionLogic.keyboardSlotPlan({
                key: event.key,
                slotId,
                containerName,
                hasItem: Boolean(map[slotId]),
                protectedKnown: isProtectedKnownSlot(slotId, containerName),
            });
            if (plan.action === "activate" && plan.ok) {
                event.preventDefault();
                if (containerName === "ender_chest") handleEnderSlotClick(event, slotId);
                else handleSlotClick(event, slotId);
                return;
            }
            if (plan.action === "clear") {
                if (plan.ok) {
                    if (guardEditingAction() || guardSlotChanges()) return;
                    event.preventDefault();
                    const actionMessage = t("{slot} geleert", { slot: slotDisplayName(slotId, containerName) });
                    pushUndo(actionMessage);
                    window.MCBEInventoryState.clearTargets([{ map, slotId }]);
                    applySelectionState(containerName === "ender_chest"
                        ? window.MCBESelectionState.selectEnderSlot(currentSelectionState(), slotId)
                        : window.MCBESelectionState.selectInventorySlot(currentSelectionState(), slotId));
                    updateGridVisuals();
                    updateSelectionUI();
                    setDirty(true);
                    recordAction(actionMessage, "edit");
                }
                return;
            }
            if (plan.action === "navigate") {
                event.preventDefault();
                if (plan.ok && plan.target) focusSlotElement(plan.target.container, plan.target.slot);
            }
        }

        function currentSlotItem(slotEl) {
            return window.MCBESlotDisplay.slotItemFromElement(slotEl, {
                inventory: getInventory(),
                enderChestInventory: getEnderChestInventory(),
            });
        }

        function ensureSlotHoverCard() {
            if (slotHoverCard) return slotHoverCard;
            slotHoverCard = window.MCBESlotDisplay.slotHoverCardElement();
            doc.body.appendChild(slotHoverCard);
            return slotHoverCard;
        }

        function moveSlotHoverCard(e) {
            if (!slotHoverCard || slotHoverCard.style.display === "none") return;
            const position = window.MCBESlotDisplay.slotHoverPosition({
                clientX: e.clientX,
                clientY: e.clientY,
                cardWidth: slotHoverCard.offsetWidth,
                cardHeight: slotHoverCard.offsetHeight,
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
            });
            slotHoverCard.style.left = `${position.left}px`;
            slotHoverCard.style.top = `${position.top}px`;
        }

        function showSlotHover(e) {
            const slotEl = e.currentTarget;
            const { slotId, containerName, item } = currentSlotItem(slotEl);
            const protectedKnown = isProtectedKnownSlot(slotId, containerName);
            // Getaggte Einträge erlauben hervorgehobene Detailzeilen (Abnutzung
            // fett, Verzauberungen in Lavendel); Fallback auf reine Textzeilen.
            const lines = buildSlotTooltipEntries
                ? buildSlotTooltipEntries(slotId, containerName, item, protectedKnown)
                : buildSlotTooltipLines(slotId, containerName, item, protectedKnown).filter(Boolean);
            const card = ensureSlotHoverCard();
            card.innerHTML = window.MCBESlotDisplay.slotTooltipHtml(lines);
            card.style.display = "block";
            moveSlotHoverCard(e);
        }

        function hideSlotHover() {
            if (slotHoverTimer !== null) clearTimeout(slotHoverTimer);
            slotHoverTimer = null;
            pendingSlotHover = null;
            if (slotHoverCard) slotHoverCard.style.display = "none";
        }

        function attachSlotHover(slot) {
            slot.addEventListener("mouseenter", e => {
                if (doc.documentElement?.dataset?.layout !== "studio") {
                    showSlotHover(e);
                    return;
                }
                // Studio's compact grid should not flash a large floating
                // tooltip every time the cursor passes over a slot. Capture
                // the pointer coordinates: MouseEvent.currentTarget is only
                // valid during event dispatch, not inside a delayed callback.
                hideSlotHover();
                pendingSlotHover = { currentTarget: slot, clientX: e.clientX, clientY: e.clientY };
                slotHoverTimer = setTimeout(() => {
                    slotHoverTimer = null;
                    const pointer = pendingSlotHover;
                    if (pointer && doc.documentElement?.dataset?.layout === "studio" && slot.matches(":hover")) {
                        showSlotHover(pointer);
                    }
                }, 180);
            });
            slot.addEventListener("mousemove", e => {
                if (pendingSlotHover?.currentTarget === slot) {
                    pendingSlotHover.clientX = e.clientX;
                    pendingSlotHover.clientY = e.clientY;
                }
                moveSlotHoverCard(e);
            });
            slot.addEventListener("mouseleave", hideSlotHover);
            slot.addEventListener("dragstart", hideSlotHover);
        }

        function createSlotElement(slotId) {
            const slot = window.MCBESlotDisplay.slotButtonElement(slotId, "inventory");
            slot.addEventListener("click", (e) => handleSlotClick(e, slotId));
            slot.addEventListener("keydown", (e) => handleSlotKeyboard(e, slotId, "inventory"));
            makeSlotDraggable(slot, slotId);
            attachSlotHover(slot);
            return slot;
        }

        function createEnderSlotElement(slotId) {
            const slot = window.MCBESlotDisplay.slotButtonElement(slotId, "ender_chest");
            slot.addEventListener("click", (e) => handleEnderSlotClick(e, slotId));
            slot.addEventListener("keydown", (e) => handleSlotKeyboard(e, slotId, "ender_chest"));
            makeSlotDraggable(slot, slotId, "ender_chest");
            attachSlotHover(slot);
            return slot;
        }

        function wireStaticSlots() {
            doc.querySelectorAll(".armor-slot, .offhand-slot").forEach(slotEl => {
                if (slotEl.dataset.mcbeSlotWired === "1") return;
                slotEl.dataset.mcbeSlotWired = "1";
                const slotId = parseInt(slotEl.getAttribute("data-slot"), 10);
                slotEl.setAttribute("role", "button");
                slotEl.setAttribute("tabindex", "0");
                slotEl.setAttribute("aria-label", slotDisplayName(slotId, "inventory"));
                slotEl.removeAttribute("title");
                slotEl.addEventListener("click", (e) => handleSlotClick(e, slotId));
                slotEl.addEventListener("keydown", (e) => handleSlotKeyboard(e, slotId, "inventory"));
                makeSlotDraggable(slotEl, slotId);
                attachSlotHover(slotEl);
            });
        }

        function buildGrids() {
            if (mainInventoryGrid) mainInventoryGrid.innerHTML = "";
            if (hotbarGrid) hotbarGrid.innerHTML = "";
            for (let i = 9; i <= 35; i++) mainInventoryGrid?.appendChild(createSlotElement(i));
            for (let i = 0; i <= 8; i++) hotbarGrid?.appendChild(createSlotElement(i));
            const targetEnderGrid = enderGrid || doc.querySelector(".ender-chest-grid");
            if (targetEnderGrid) {
                targetEnderGrid.innerHTML = "";
                for (let i = 0; i <= 26; i++) targetEnderGrid.appendChild(createEnderSlotElement(i));
            }
        }

        function renderSlots(slotEl, slotId, item) {
            inventoryRenderer.renderSlot(slotEl, slotId, item);
        }

        function slotMatchesGridFilter(item, filterLower) {
            return inventoryRenderer.slotMatchesGridFilter(item, filterLower);
        }

        function renderSearchResults(direct, matches, incomplete, filterLower) {
            if (!gridSearchResults) return;
            const status = gridSearchResults.querySelector('[role="status"]');
            const list = gridSearchResults.querySelector(".inventory-search-matches");
            list.replaceChildren();
            gridSearchResults.hidden = !filterLower;
            if (!filterLower) { status.textContent = ""; return; }
            const limit = 100;
            const total = direct.length + matches.length;
            const notes = [!total ? t("Nichts gefunden") : total === 1 ? t("1 Treffer") : t("{count} Treffer", { count: total })];
            if (matches.length) notes.push(t("Treffer in Behältern: {count}", { count: matches.length }));
            if (direct.length) {
                const jump = doc.createElement("button");
                jump.type = "button";
                jump.className = "btn-text search-jump";
                let index = 0;
                const label = () => {
                    const { slot, container } = direct[index];
                    const location = slotDisplayName(slot, container);
                    jump.textContent = direct.length === 1 ? location : t("Zum Treffer {number} · {location}", { number: index + 1, location });
                };
                label();
                jump.addEventListener("click", () => {
                    const { slot, container } = direct[index];
                    if (container === "ender_chest") getInventoryViewPreferences()?.setEnderChestCollapsed?.(false);
                    focusSlotElement(container, slot);
                    doc.activeElement?.scrollIntoView?.({ block: "center", behavior: "instant" });
                    index = (index + 1) % direct.length;
                    label();
                });
                list.append(jump);
            }
            if (!total) {
                const clear = doc.createElement("button");
                clear.type = "button";
                clear.className = "btn-text search-jump";
                clear.textContent = t("Suche löschen");
                clear.addEventListener("click", () => {
                    gridSearch.value = "";
                    setGridFilter("");
                    updateGridVisuals();
                    gridSearch.focus();
                });
                list.append(clear);
            }
            if (matches.length > limit) notes.push(t("Die ersten {count} Treffer werden angezeigt. Grenze die Suche ein.", { count: limit }));
            if (incomplete) notes.push(t("Geschützte oder zu umfangreiche Behälter wurden nicht vollständig durchsucht."));
            status.textContent = notes.join(" · ");
            matches.slice(0, limit).forEach(({ root, slot, container, item, path }) => {
                const entry = doc.createElement("button");
                entry.type = "button";
                entry.className = "inventory-search-match";
                const label = doc.createElement("strong");
                label.textContent = `${itemLabel(item)} × ${item.count}`;
                const location = doc.createElement("span");
                location.textContent = [slotDisplayName(slot, container), itemLabel(root), ...path.map((child, index) =>
                    (getSpecialItemModel()?.kind(index === 0 ? root : path[index - 1]) === "bundle" ? itemLabel(child)
                        : t("Slot {slot}", { slot: child.slot + 1 }) + (index < path.length - 1 ? `: ${itemLabel(child)}` : "")))].join(" → ");
                entry.append(label, location);
                entry.disabled = isProtectedKnownSlot(slot, container) || !canOpenSpecialEditor();
                entry.title = entry.disabled ? t("Bearbeitung ist aktuell gesperrt.") : t("Inhalt im Editor öffnen");
                entry.addEventListener("click", async () => {
                    const selected = await (container === "ender_chest" ? handleEnderSlotClick(null, slot) : handleSlotClick(null, slot));
                    if (!selected) return;
                    openSpecialEditor(slot, container, null, path.map(child => child.slot));
                });
                list.append(entry);
            });
        }

        function refreshIcons() {
            // Icon responses can arrive while the user is dragging a slot.
            if (dragContextIsCurrent()) {
                iconRefreshPending = true;
                return;
            }
            updateGridVisuals();
        }

        function updateGridVisuals() {
            iconRefreshPending = false;
            clearDragContext();
            updateUndoButtons();
            getInventoryViewPreferences()?.applyInventoryViewPreferences?.();
            getInventoryViewPreferences()?.applyEnderChestVisibility?.();
            const filterLower = String(getGridFilter() || "").toLowerCase();
            const model = getSpecialItemModel();
            const direct = [];
            const matches = [];
            let incomplete = false;
            function matchesFilter(item, slot, container) {
                if (!filterLower) return true;
                const found = model?.searchContents(item, child => slotMatchesGridFilter(child, filterLower));
                found?.hits.forEach(hit => matches.push({ ...hit, root: item, slot, container }));
                incomplete ||= found?.incomplete || false;
                const hit = slotMatchesGridFilter(item, filterLower);
                if (hit) direct.push({ slot, container });
                return hit || Boolean(found?.hits.length);
            }
            doc.querySelectorAll("[data-slot]").forEach(slotEl => {
                const slotId = parseInt(slotEl.getAttribute("data-slot"), 10);
                const item = getInventory()[slotId];
                slotEl.style.opacity = matchesFilter(item, slotId, "inventory") ? "1" : "0.2";
                renderSlots(slotEl, slotId, item);
            });
            doc.querySelectorAll("[data-ender-slot]").forEach(slotEl => {
                const slotId = parseInt(slotEl.getAttribute("data-ender-slot"), 10);
                const item = getEnderChestInventory()[slotId];
                slotEl.style.opacity = matchesFilter(item, slotId, "ender_chest") ? "1" : "0.2";
                renderSlots(slotEl, slotId, item);
            });
            renderSearchResults(direct, matches, incomplete, filterLower);
            renderPlayerInventorySummary();
            reconcileSlotEditor();
        }

        function handleSlotClick(e, slotId) {
            if (isProtectedKnownSlot(slotId, "inventory")) {
                showProtectedSlotMessage(slotId, "inventory");
                return false;
            }
            return requestSelection(window.MCBESelectionState.selectInventorySlot(currentSelectionState(), slotId, Boolean(e && (e.ctrlKey || e.metaKey))));
        }

        function handleEnderSlotClick(e, slotId) {
            if (isProtectedKnownSlot(slotId, "ender_chest")) {
                showProtectedSlotMessage(slotId, "ender_chest");
                return false;
            }
            return requestSelection(window.MCBESelectionState.selectEnderSlot(currentSelectionState(), slotId));
        }

        async function requestSelection(selection) {
            if (!await confirmSlotSelection()) return false;
            const wasOpen = detailEditorPanel?.style.display === "flex";
            applySelectionState(selection);
            updateSelectionUI();
            // The open observer handles the first selection. A second explicit
            // selection reuses that panel without going through a closed state.
            if (wasOpen && detailEditorPanel.style.display === "flex") {
                detailEditorPanel.dispatchEvent?.(new Event("slotselected"));
            }
            return true;
        }

        async function requestClearSelection() {
            const origin = doc.querySelector?.(".inventory-slot.selected");
            if (!await requestSelection(window.MCBESelectionState.clearSelection())) return false;
            // Only replace focus lost with the inspector. A nested dialog may
            // already have returned it to the search field or another control.
            const active = doc.activeElement;
            const returnToSlot = active === doc.body || active === origin ||
                active?.closest?.("#detailEditorPanel, #multiSelectPanel");
            if (returnToSlot && origin?.isConnected && doc.body?.dataset.workflowView === "inventory") {
                origin.focus({ preventScroll: true });
                origin.scrollIntoView({ block: "nearest", behavior: "instant" });
            }
            return true;
        }

        function clearSelection() {
            applySelectionState(window.MCBESelectionState.clearSelection());
            updateSelectionUI();
        }

        function updateSelectionUI() {
            doc.querySelectorAll(".inventory-slot").forEach(slotEl => {
                const isEnder = slotEl.hasAttribute("data-ender-slot");
                const slotId = parseInt(slotEl.getAttribute(isEnder ? "data-ender-slot" : "data-slot"), 10);
                const isSelected = window.MCBESelectionState.isSlotSelected(currentSelectionState(), slotId, isEnder ? "ender_chest" : "inventory");
                slotEl.classList.toggle("selected", isSelected);
            });
            if (emptyState) emptyState.style.display = "none";
            if (multiSelectPanel) multiSelectPanel.style.display = "none";
            if (detailEditorPanel) detailEditorPanel.style.display = "none";
            if (dashboardPanel) dashboardPanel.style.display = "none";
            hideSlotInspector();

            const { selectedSlots, selectedEnderSlot } = currentSelectionState();
            const totalSelected = window.MCBESelectionState.selectedCount(currentSelectionState());
            if (selectedEnderSlot >= 0 && selectedSlots.length > 0) {
                if (multiSelectPanel) multiSelectPanel.style.display = "flex";
                if (selectedCountEl) selectedCountEl.innerText = totalSelected;
            } else if (selectedEnderSlot >= 0) {
                if (detailEditorPanel) detailEditorPanel.style.display = "flex";
                loadSingleSlotEditor(selectedEnderSlot, true);
            } else if (selectedSlots.length === 0) {
                if (getWorldPath()) {
                    if (dashboardPanel) dashboardPanel.style.display = "flex";
                    renderEffectsList();
                    loadAbilitiesUI();
                } else if (emptyState) {
                    emptyState.style.display = "flex";
                }
            } else if (selectedSlots.length === 1) {
                if (detailEditorPanel) detailEditorPanel.style.display = "flex";
                loadSingleSlotEditor(selectedSlots[0], false);
            } else {
                if (multiSelectPanel) multiSelectPanel.style.display = "flex";
                if (selectedCountEl) selectedCountEl.innerText = selectedSlots.length;
            }
        }

        function wireControls() {
            wireStaticSlots();
            btnClearSelection?.addEventListener("click", requestClearSelection);
            gridSearch?.addEventListener("input", () => {
                setGridFilter(gridSearch.value.trim());
                updateGridVisuals();
            });
        }

        return {
            applySelectionState,
            attachSlotHover,
            buildGrids,
            clearSelection,
            requestClearSelection,
            createEnderSlotElement,
            createSlotElement,
            currentSelectionState,
            currentSlotItem,
            focusSlotElement,
            getContainerMap,
            handleEnderSlotClick,
            handleSlotClick,
            handleSlotKeyboard,
            hideSlotHover,
            makeSlotDraggable,
            moveOrCopySlot,
            refreshIcons,
            renderSlots,
            showSlotHover,
            slotMatchesGridFilter,
            updateGridVisuals,
            updateSelectionUI,
            wireControls,
            wireStaticSlots,
        };
    }

    function collectInventoryGridElements(doc = document) {
        return {
            mainInventoryGrid: doc.querySelector(".main-inventory-grid"),
            hotbarGrid: doc.querySelector(".hotbar-grid"),
            enderGrid: doc.querySelector(".ender-chest-grid"),
            gridSearch: doc.getElementById("gridSearch"),
            gridSearchResults: doc.getElementById("gridSearchResults"),
            btnClearSelection: doc.getElementById("btnClearSelection"),
            emptyState: doc.getElementById("emptyState"),
            multiSelectPanel: doc.getElementById("multiSelectPanel"),
            detailEditorPanel: doc.getElementById("detailEditorPanel"),
            dashboardPanel: doc.getElementById("dashboardPanel"),
            selectedCountEl: doc.getElementById("selectedCount"),
        };
    }

    function createConfiguredInventoryGridController({
        doc = document,
        itemCatalog = {},
        state = {},
        renderer = {},
        helpers = {},
    } = {}) {
        return createInventoryGridController({
            doc,
            elements: collectInventoryGridElements(doc),
            rendererDeps: {
                buildSlotTooltipLines: renderer.buildSlotTooltipLines,
                entityVariantDisplayName: window.MCBESlotDisplay.entityVariantDisplayName,
                entityVariantSearchText: window.MCBESlotDisplay.entityVariantSearchText,
                getItemEmoji: itemCatalog.getItemEmoji,
                getItemIconMeta: itemCatalog.getItemIconMeta,
                getItemIconTint: itemCatalog.getItemIconTint,
                getMaxDamage: itemCatalog.getMaxDamage,
                itemDamageLabel: itemCatalog.itemDamageLabel,
                itemUsesDurabilityDamage: itemCatalog.itemUsesDurabilityDamage,
                isKnownItemId: itemCatalog.isKnownItemId,
                itemNamesForId: itemCatalog.itemNamesForId,
                itemRequiresOriginalNbt: helpers.itemRequiresOriginalNbt,
                isProtectedKnownSlot: helpers.isProtectedKnownSlot,
                isSlotSelected: window.MCBESelectionState.isSlotSelected,
                showSlotNumbers: () => helpers.getInventoryViewPreferences?.()?.getShowSlotNumbers?.(),
                slotAreaLabel: renderer.slotAreaLabel,
                variantItemNamesForId: itemCatalog.variantItemNamesForId,
            },
            getInventory: state.getInventory,
            getEnderChestInventory: state.getEnderChestInventory,
            getSelectedSlots: state.getSelectedSlots,
            getSelectedEnderSlot: state.getSelectedEnderSlot,
            setSelectedSlots: state.setSelectedSlots,
            setSelectedEnderSlot: state.setSelectedEnderSlot,
            getGridFilter: state.getGridFilter,
            setGridFilter: state.setGridFilter,
            getWorldPath: state.getWorldPath,
            getCurrentPlayerKey: state.getCurrentPlayerKey,
            getInventoryViewPreferences: helpers.getInventoryViewPreferences,
            buildSlotTooltipLines: renderer.buildSlotTooltipLines,
            buildSlotTooltipEntries: renderer.buildSlotTooltipEntries,
            hideSlotInspector: helpers.hideSlotInspector,
            showProtectedSlotMessage: helpers.showProtectedSlotMessage,
            loadSingleSlotEditor: helpers.loadSingleSlotEditor,
            renderEffectsList: helpers.renderEffectsList,
            loadAbilitiesUI: helpers.loadAbilitiesUI,
            updateUndoButtons: helpers.updateUndoButtons,
            renderPlayerInventorySummary: helpers.renderPlayerInventorySummary,
            isProtectedKnownSlot: helpers.isProtectedKnownSlot,
            itemIsVisiblePresent: helpers.itemIsVisiblePresent,
            ensureItemOrigin: helpers.ensureItemOrigin,
            pushUndo: helpers.pushUndo,
            recordAction: helpers.recordAction,
            setDirty: helpers.setDirty,
            guardEditingAction: helpers.guardEditingAction,
            guardSlotChanges: helpers.guardSlotChanges,
            confirmSlotSelection: helpers.confirmSlotSelection,
            reconcileSlotEditor: helpers.reconcileSlotEditor,
            getSpecialItemModel: helpers.getSpecialItemModel,
            openSpecialEditor: helpers.openSpecialEditor,
            canOpenSpecialEditor: helpers.canOpenSpecialEditor,
            slotDisplayName: renderer.slotDisplayName,
            itemLabel: renderer.itemLabel,
        });
    }

    window.MCBEInventoryRendering = {
        collectInventoryGridElements,
        createConfiguredInventoryGridController,
        createInventoryRenderer,
        createInventoryGridController,
    };
}());
