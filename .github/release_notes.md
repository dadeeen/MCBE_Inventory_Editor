## What's changed in v0.12.2

- **Backups.** Restore checks the extracted database before replacing your world. Automatic cleanup skips unrelated ZIPs and checks database files for damage before deleting older backups.
- **Inventory.** Bulk fill warns before removing container contents or other item data. It checks data values and counts only compatible slots. You can move oversized stacks without duplicating them.
- **Item database.** Updates stop if the result differs from the preview. Incomplete sources and duplicate JSON keys can no longer silently erase catalog data. If a restart is required, Apply stays disabled.
- **Player migration.** If the target already matches, the editor skips the backup and write.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.2/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.2/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.2/SECURITY.md)
