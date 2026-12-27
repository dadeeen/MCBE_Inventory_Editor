## What's changed in v0.14.3

- **Faster browsing** — Player lists, compatibility reports, storage scans, item details and extra map layers no longer wait for a server ping. Villager details and player markers load while the server check runs in the background.
- **Responsive maps** — Both maps leave room for detail requests while loading terrain, player positions and extra layers. Retrying player positions follows the same rule. A fresh villager scan updates the server indicator and rejects mismatched player markers.
- **Server checks** — The editor checks multiple UDP and NetherNet addresses in parallel and gives each a full timeout. Status checks have a separate request limit and recover from stalled HTTP responses.
- **Write protection** — A server start detected during an import, manual backup or restore blocks the operation even if the next check times out. This includes detections in diagnostics. A failed restore preserves the selected backup for another attempt.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

For Docker, use `ghcr.io/dadeeen/mcbe-inventory-editor:0.14.3` with your existing configuration and volumes.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.3/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.3/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.3/SECURITY.md)
