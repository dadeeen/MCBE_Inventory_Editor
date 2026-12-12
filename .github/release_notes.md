## Unreleased

- Studio replaces the Classic and Focus layouts. The gear menu offers Dark, Light, and System. Previous Minecraft color settings fall back to Dark.
- Compare world names, folders, and modification times side by side. The optional **Item data and icons wizard** opens from the banner below the list.
- Choose a player when multiple players are editable. A single editable player opens directly.
- Session warnings stay in the header without moving the editor. The Ender Chest notice links to diagnostics and leaves the hotbar accessible.
- Empty slots start with item search and the catalog. Inventory search includes direct matches and container contents. Mobile slot changes bring the editor into view.
- Player data groups health, food, experience and position. Use the arrow keys to switch tabs. Missing values stay blank until explicitly set, including zero. Compare and copy previews skip identical items, invalid values and protected slots. Location copies require a readable dimension and position on both players.
- **Show map** opens a wider villager map with zoom controls along the edge. Overlapping markers offer a choice by name and position that works across window resizes. Use Page Up and Page Down to move between points, or the arrow keys and Enter to select an area.
- Tools remember the last tab. Active effects come before advanced abilities. Help starts with the editing workflow.
- The sidebar, mobile action and Ctrl+S open the same review. Compare old and new values for one player and staged villagers before saving. Large batches show 50 villagers at a time. The review flags unstaged villager edits and applies valid player stats to the draft. **Keep editing** returns to the previous view.
- When switching players, **Save and switch** opens the review and loads the next player only after a successful save. **Discard and switch** keeps villager changes staged.
- Holding Enter no longer confirms a save or discards edits. Escape closes the active header menu, and keyboard focus follows the item editor on narrow screens.
- Save or discard pending edits before switching languages.

## What's changed in v0.11.0

- Worlds saved with Bedrock 26.70 (BDS 1.26.70.3) can add all 28 Deep Freeze items at their in-game stack limits.
- In worlds last saved before 26.70, the winter experiment unlocks four Deep Freeze items (Ice Balls, Ice Crystals, Icicles and Frostbite Spawn Eggs). The editor preserves existing stacks even with the experiment off.
- When the world's off-hand experiment is enabled, any item in the editor's item list can be placed in the off-hand slot.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.11.0/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.11.0/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.11.0/SECURITY.md)
