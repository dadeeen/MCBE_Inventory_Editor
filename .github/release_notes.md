## What's changed in v0.14.2

- **Faster map navigation** — Loading terrain in Storage and Villagers no longer waits for a Bedrock server ping. This removes a delay of several seconds when the configured server is offline or unreachable.
- **Smoother panning** — Both maps load a small margin around the visible area when space allows. Short movements can reuse it at the same resolution. World and database revision checks and all save safeguards remain in place.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

For Docker, use `ghcr.io/dadeeen/mcbe-inventory-editor:0.14.2` with your existing configuration and volumes.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.2/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.2/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.2/SECURITY.md)
