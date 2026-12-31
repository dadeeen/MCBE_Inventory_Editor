## What's changed in v0.14.6

- **Enchantments** — You can edit compatible enchantments and remove individual incompatible ones without losing the others. The editor identifies bow-only and crossbow-only entries and locks duplicate IDs or invalid levels to preserve the original data.
- **Windows** — The desktop app includes a security update for Bottle, a component of the embedded web view.
- **Runtime** — The editor uses updated libraries for HTML escaping and native checksum calculations. Existing worlds and backups need no conversion.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

For Docker, use `ghcr.io/dadeeen/mcbe-inventory-editor:0.14.6` with your existing configuration and volumes.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.6/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.6/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.6/SECURITY.md)
