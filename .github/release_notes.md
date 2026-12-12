## Unreleased

- **Item data.** The preview distinguishes changes in the editor from values already active through the bundled catalog. It shows the source version for the selected section. The wizard always checks all sections afresh.
- **Safer updates.** The updater stops if the database or its source records change during review. Conflicting numeric IDs block only the affected section. A saved update that needs a restart is clearly marked.

## What's changed in v0.12.0

**Studio** replaces the Classic and Focus layouts. Choose Dark, Light or System in settings. If you used the Minecraft theme, the editor opens in Dark.

- **Find your world.** Compare names, folders and modification times side by side. A single editable player opens automatically. The optional item data and icons wizard is below the world list.
- **Edit your inventory.** Search inside containers and pick an item right from an empty slot. On small screens the editor scrolls into view. Session warnings stay in the header so the slots stay in place.
- **Compare players.** Missing values stay blank until you set them, even to zero. Copying skips identical items, invalid values and protected slots. Unreadable equipment no longer clears the other player's gear.
- **Explore the villager map.** Choose **Show map** for a larger view. Pick overlapping villagers by name and position, or select an area with the arrow keys and Enter.
- **Review before saving.** Press Ctrl+S to compare old and new values for the current player and any staged villagers. Large groups show 50 villagers per page. **Keep editing** takes you back.

**Save and switch** waits for a successful save before loading the next player. **Discard and switch** keeps staged villager changes. Holding Enter no longer confirms a save or discards edits. Save or discard pending edits before switching languages.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.0/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.0/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.0/SECURITY.md)
