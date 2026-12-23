## What's changed in v0.13.0

- **Faster loading.** The player list and villager map can share a scan of the same world. The Windows app also speeds up large worlds with a read-only scanner.
- **Player search.** Find players by saved name, alias or short ID. Names work without an add-on. Aliases stay in the editor. Positions and inventory status update after saving.
- **Backups.** The restore preview shows the unpacked size and the configured limit.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.13.0/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.13.0/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.13.0/SECURITY.md)
