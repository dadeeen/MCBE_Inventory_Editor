## What's changed in v0.14.0

- **Storage** — Search chests, double chests, barrels and shulker boxes across all dimensions without changing the world. Results include items one level inside bundles and shulker boxes. Uncertain chest pairs stay separate. Rescanning refreshes saved player positions and distances.
- **Maps** — Toggle containers, villagers, beds, job sites and players independently on either map. A color key below each Overworld overview explains water, common building materials and elevation. Zoom in for surface block colors. Groups include all matching villagers with known positions, even above 1,000. Area selection uses individual coordinates.
- **Villagers** — Search trades by item variant or enchantment and level, check saved costs and remaining uses, and find workers without a job site. The map shows unambiguous bed and job site assignments. Tier filters now distinguish novice, missing and unknown tiers.
- **Mounts** — Previews follow the original viewing direction and recognize older fences and gates. Saving rechecks the chosen position and stops if the player moved, the site became blocked or queued mounts would overlap. Cloned horses start at rest.
- **Performance** — Both maps share cached terrain. The Rust scanner speeds up villager scans and terrain overviews, including worlds with many chunks in small database files. Large terrain scans briefly wait for a busy scanner before switching to Python. Saving several mounts checks templates and reserves IDs in a single scan.
- **World selection** — The folder name is always visible, even when it matches the world name.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.0/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.0/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.0/SECURITY.md)
