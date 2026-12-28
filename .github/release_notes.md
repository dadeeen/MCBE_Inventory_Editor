## What's changed in v0.14.4

- **Windows app and Docker** — Both now ship with Python 3.14.11 and OpenSSL 3.5 LTS. The build checks the versions loaded by the packaged application.
- **Local web server** — Setup shows your Python and OpenSSL versions. We recommend an up-to-date Python 3.14 installation. Python 3.12 and 3.13 remain supported.

## Updating

Close the editor, extract the new ZIP into a fresh folder and copy your existing `data` folder into it.

The unsigned Windows app (`_windows_x64.zip`) requires WebView2. For the browser runtime (`_runtime.zip`), run `setup.bat` before `start.bat`. Each ZIP has a matching `.sha256` file.

For Docker, use `ghcr.io/dadeeen/mcbe-inventory-editor:0.14.4` with your existing configuration and volumes.

Back up your world and stop Minecraft or the Bedrock server before editing.

[README](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.4/README.md) · [Deutsch](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.4/README.de.md) · [Security](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/v0.14.4/SECURITY.md)
