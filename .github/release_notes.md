## What's changed in v0.12.1

- **Clearer previews.** See what will change in the editor and which stack limits are already active. Details show changes to the stored file and the source version for the selected section.
- **Safer updates.** The updater stops if the database or its source records change during review. Conflicting numeric IDs block only the affected section.
- **Setup and recovery.** The wizard checks all sections afresh. If a saved update needs a restart, the editor tells you and disables repeat application.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.1/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.1/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.12.1/SECURITY.md)
