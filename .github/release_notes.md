## What's changed in v0.14.1

- **Storage details** — Select an item to see durability and enchantments. Inspect lore, book pages, container contents and NBT without editing the world.
- **Villager trading** — Preview the next level while editing and compare trading XP before and after each change in the save review.
- **Item icons** — 150 original pixel art icons cover tools, armor and common items offline. Other items show a neutral placeholder. Resource packs and downloaded vanilla textures take priority.
- **Inventory and storage** — World textures now load even without a selected player. Open containers and search results update in place. Slot numbers and NBT warnings stay readable on narrow screens.
- **Search results** — Inventory, storage and trade searches distinguish saved colors and ominous banners. Storage and trades work before player selection. Storage totals show a specific variant only when all matching stacks agree.
- **Map views** — Storage and Villagers open on the map in wide windows and in the list on smaller screens. Each tab remembers your choice. Storage searches let you jump to matches in other dimensions.
- **Map controls** — Switching layers or selecting a container keeps the current map view. Return to Storage to pick up at the same slot and zoom. Use **Show all** to fit the visible layers.
- **Villager selection** — Loading player positions no longer shifts the map while you select an area. Groups stay together as you pan or sort the list and count only points in view. Click a shared marker to choose a player.
- **Faster maps** — Both maps reuse nearby terrain as you move and can load the last saved overview after a restart.
- **World changes** — Terrain and map layers now check that they belong to the same saved world. After restoring or overwriting a world with an external tool, use **Rescan** to refresh both maps even if file sizes and timestamps stayed the same.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.1/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.1/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.1/SECURITY.md)
