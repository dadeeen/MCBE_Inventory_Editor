## Unreleased

- **Enchantments** — The editor now identifies bow-only and crossbow-only enchantments on incompatible items. It shows their saved levels as text and preserves them when you repair the item.

## What's changed in v0.14.5

- **Windows** — File properties identify the editor and its separate Rust scanner and show the project version in both Windows packages. The executables remain unsigned.
- **Release verification** — GitHub build attestations cover both ZIPs and the Docker image. See the [verification commands](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.5/SECURITY.md#releases-and-recovery).
- **Packaging and documentation** — The smaller desktop download includes additional third-party license notices. Both guides explain how to remove the editor, keep backups and check which services it contacts.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

For Docker, use `ghcr.io/dadeeen/mcbe-inventory-editor:0.14.5` with your existing configuration and volumes.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.5/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.5/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.5/SECURITY.md)
