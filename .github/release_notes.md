## What's changed in v0.13.1

- Docker and the Windows browser ZIP now include the read-only Rust scanner for large worlds. Python takes over automatically when needed.
- Double-click a world to open it. The list marks the loaded world, hides duplicate folder names and follows manual path changes.
- Under **Tools → Status & diagnostics → Show technical details**, you can see whether the last player search used Rust, Python or the cache.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.13.1/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.13.1/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.13.1/SECURITY.md)
