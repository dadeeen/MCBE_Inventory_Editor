# Minecraft Bedrock Inventory Editor

**🇬🇧 English** | [🇩🇪 Deutsch](README.de.md)

[![CI](https://github.com/dadeeen/MCBE_Inventory_Editor/actions/workflows/ci.yml/badge.svg)](https://github.com/dadeeen/MCBE_Inventory_Editor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Python 3.12–3.14](https://img.shields.io/badge/Python-3.12%E2%80%933.14-blue.svg)](#local-windows-setup)

Edit your **inventory, equipment and ender chest** in Minecraft Bedrock locally in your browser or the Windows app. Use the [terrain map](#maps) to find containers and villagers.

| [Inventory](#editing-items-and-containers) | [Storage map](#storage) |
| --- | --- |
| [![Diamond armor and an enchanted pickaxe in the inventory editor](docs/assets/editor-inventory.png)](docs/assets/editor-inventory.png) | [![Storage locations on the terrain map and the contents of a double chest](docs/assets/editor-storage.png)](docs/assets/editor-storage.png) |

The screenshots use fictional demo data and the built-in icons. Select an image to enlarge it.

Use the gear icon at the top right to choose your language (English or German) and color scheme.

This is an unofficial community project. It is not affiliated with, endorsed by, or associated with Mojang Studios or Microsoft.

> **Before every edit:** stop Minecraft or the Bedrock server and create a complete, independent copy of the world. Keep that copy until the edited world has been verified in Minecraft. App-created backups are an additional safeguard, not a replacement.

The editor is intended for local use and trusted home networks. Do not expose it directly to the public internet.

## Download → backup → start

Choose how you want to run the editor:

| Option | Start with | Requirements |
| --- | --- | --- |
| [Portable Windows app](#portable-windows-app) | `_windows_x64.zip` → `MCBEInventoryEditor.exe` | Windows x64 and WebView2; Python is included |
| [Browser on Windows](#local-windows-setup) | `_runtime.zip` → `setup.bat`, then `start.bat` | Python 3.12–3.14 |
| [Docker / LAN](#docker-and-trusted-lans) | Published GHCR image and Compose | Docker with access to the stopped worlds |

All three options use the same editor. Release ZIPs are available on [GitHub Releases](https://github.com/dadeeen/MCBE_Inventory_Editor/releases).

Both Windows ZIPs and the Docker image include a read-only Rust helper for player discovery, storage search, and both maps in large worlds. Python takes over automatically when needed. Open **Tools → Status & diagnostics → Show technical details** to see how the last player scan ran. Set `MCBE_NATIVE_SCAN=0` before launch to disable the helper.

### Item data and icons wizard

You can open a world immediately. The editor includes item data and 150 original pixel art icons. Resource packs and downloaded vanilla textures take priority. Items without a matching image show a neutral placeholder. Choose **Open wizard** below the world list to check online and save changes directly.

For a preview, choose **Tools → Item data → Preview update**. The editor only checks online on request. The preview shows what changes in the editor. **Show details** also lists changes to the stored file, including values already supplied by the bundled catalog.

[![World selection with folder names and the item data wizard](docs/assets/editor-overview.png)](docs/assets/editor-overview.png)

## Why this exists

The editor was written for a private Bedrock server. Small corrections to a player's inventory or values meant copying world files to a Windows machine every time — far more effort than a routine fix deserves.

The goal was to make those adjustments possible from any device on the same network. The Docker deployment runs alongside the server and the browser interface works from a laptop, tablet, or phone, with no Windows machine and no local copy of the world involved.

## What it supports

| Area | Scope |
|---|---|
| Inventory | Hotbar, backpack, armor, offhand, moving, copying, and bulk actions |
| Ender chest | Viewing and editing, including transfers between visible areas |
| Player values | Health, food, experience, position, effects, and walking and flying speeds. The saved game mode is read-only. |
| Safety | Backups before saving, validated restores, and protection against concurrent changes |
| Player transfer | Local ↔ multiplayer migration and complete `.mcbe-player.zip` import/export |
| Icons | Shared Vanilla icons, active world packs, `.mcpack`, `.zip`, and custom icon folders |
| Mounts | Experimental creation of horses, donkeys, mules, skeleton horses, and camels |
| Villagers | World-wide scanning, Minecraft names, profession and trade tier, individual/bulk health editing, supplies, regions, a map, and trade/NBT details |
| Storage | World-wide item search, quantities, map, and read-only previews of container contents |
| Diagnostics | World status, runtime checks, reports, and private raw-player export |

## Editing items and containers

Items can be edited in the inventory and inside bundles and shulker boxes. The editors offer appropriate controls for wear and known variants.

Valid edits in inventory, equipment and ender chest slots apply immediately to the editor state. Item searches commit on selection or when leaving the field; invalid input stays in the form. Special dialogs for books, banners, fireworks and containers keep their Apply and Cancel buttons. Only saving the player writes changes to the world.

Unknown original values and untouched additional data are preserved. Containers enforce their capacity and nesting rules.

## Portable Windows app

Extract the **entire** release archive ending in `_windows_x64.zip` into a writable directory and double-click `MCBEInventoryEditor.exe`. Keep the EXE and its accompanying `_internal` folder together. No separate Python installation is required.

The app requires **Microsoft Edge WebView2 Runtime**. If it is missing, install the [official Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

Settings, icons and backups live in the `data` directory beside the EXE. Closing the editor prompts you about unsaved edits and waits for active writes to finish.

**Updating:** Close the editor, extract the complete new archive into a new directory and copy your existing `data` directory into it. Start `MCBEInventoryEditor.exe` there.

Startup errors are recorded in `data/desktop.log`. For interrupted restores, follow the [recovery instructions](SECURITY.md#interrupted-restores).

## Local Windows setup

1. Open [GitHub Releases](https://github.com/dadeeen/MCBE_Inventory_Editor/releases).
2. Download the asset ending in `_runtime.zip`. The automatically generated **Source code** archives are not ready-to-run packages.
3. **Optional:** Download the matching `.sha256` file and compare its checksum with the output of `Get-FileHash <runtime.zip> -Algorithm SHA256` in PowerShell.
4. Stop Minecraft or the server and copy the complete world folder to an independent location.
5. For new installations, use the latest [Python 3.14 for Windows](https://www.python.org/downloads/windows/). Python 3.12 and 3.13 remain supported. Enable the Python launcher or **Add Python to PATH**.
6. Extract the runtime ZIP, run `setup.bat` once, then start with `start.bat`. The editor opens automatically in your browser. If it does not, open `http://127.0.0.1:5000` yourself.

Keep the command-line window opened by `start.bat` open while using the editor. Closing a browser tab does not stop the editor. Save your changes, then stop it with **Ctrl+C** in the command-line window.

`setup.bat` keeps an existing `.venv`. To switch to Python 3.14, extract the ZIP into a fresh folder and copy only your existing `data/` folder while the editor is closed. The same startup commands work in a source checkout.

With Python 3.14, the editor can use multiple CPU cores for the first player scan of a large world. It does this automatically when the database layout allows it. The scan still covers players with unusual database keys.

**Updating:** Stop the editor, extract the new version into a new directory and copy your existing `data` directory into it. Run `setup.bat` again there, then start with `start.bat`.

### Uninstalling either Windows package

Close the editor. Back up `data/` (settings and backups) and any worlds or exports stored in the application folder to a separate location. Then delete only the extracted editor folder. Custom data directories outside that folder remain in place. Other applications may still need Python and WebView2. For the browser package, you can also clear site data for the local editor address.

## Docker and trusted LANs

For a straightforward setup, use `latest` to pull the current stable image:

```bash
docker pull ghcr.io/dadeeen/mcbe-inventory-editor:latest
```

`latest` follows stable releases. To pin a version, replace `latest` with the version number on the [Releases page](https://github.com/dadeeen/MCBE_Inventory_Editor/releases), without the leading `v`.

Save this example as `compose.yaml` or use it as a stack. Replace `/PATH/TO/BEDROCK/WORLDS` with the existing host directory containing your worlds. Set `MCBE_SERVER_HOST` to your Bedrock server's address as reachable from the container, and adjust its port if needed:

```yaml
services:
  mcbe-editor:
    image: ghcr.io/dadeeen/mcbe-inventory-editor:latest
    restart: unless-stopped
    ports:
      - "8088:8080"
    environment:
      MCBE_SERVER_HOST: "192.168.1.100"
      MCBE_SERVER_PORT: "19132"
    volumes:
      - /PATH/TO/BEDROCK/WORLDS:/worlds:rw
      - mcbe-editor-data:/data:rw

volumes:
  mcbe-editor-data:
```

From the directory containing `compose.yaml`, pull the image and start the editor in the background:

```bash
docker compose pull
docker compose up -d
```

Then open `http://<Docker-Host>:8088` in your browser.

To update, finish your edits and run the same commands again; the data volume is retained. In a stack manager, pull the image and redeploy the stack. `latest` does not update running containers automatically.

To uninstall, remove the editor container. For a dedicated editor Compose project, run `docker compose down` in its directory. This keeps the named data volume with your backups and the mounted world directory.

The commented [Compose example on GitHub](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docker-compose.example.yml) adds log rotation and container restrictions.

On first open, set a password or explicitly confirm passwordless use on a trusted network. Protect the port with host firewall rules and never add public ingress or a public tunnel.

Important Docker behavior:

- Mount the common parent directory of your worlds at `/worlds` to support full-world restores. Persistent app data and backups live under `/data`; keep this volume persistent.
- `MCBE_REQUIRE_SERVER_OFFLINE=true` is the default. A reachable configured Bedrock server blocks writes; unknown status requires confirmation. For NetherNet, the editor also needs access to the server's TCP port.
- For read-only access, use both `MCBE_READ_ONLY=true` and `/worlds:ro`, as in the [viewer example](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docker-compose.viewer.example.yml). Docker's `read_only: true` alone does not protect mounted worlds.
- The container runs as non-root UID/GID `10001`. Configure the required [write permissions for Docker worlds](#write-permissions-for-docker-worlds) before the first save.

### Write permissions for Docker worlds

The following guide explains filesystem access. Full-world restores also require the editor to preserve owners, groups and permissions; ACL or group write access alone does not guarantee this. For full restore support, use the same unprivileged UID/GID for the editor and server as described below.

<details>
<summary>Configure and diagnose Docker world permissions</summary>

A `:rw` mount alone does not grant write permission. An error such as

```text
IO error: /worlds/MyWorld/db/LOCK: Permission denied
```

means that UID `10001` cannot write to the database directory or create `LOCK` there.

Stop the Bedrock server before making any of the following changes and first resolve the actual mounted host path:

```bash
docker inspect mcbe-editor --format \
  '{{range .Mounts}}{{println .Source "->" .Destination "Mode:" .Mode}}{{end}}'
```

Replace `mcbe-editor` with your container name when necessary.

#### Recommended: targeted ACL for UID 10001

This keeps the server files' existing owner and group while granting only the editor additional access. On Debian/Ubuntu, install the `acl` package first when needed (use the corresponding package manager on other distributions), then set `WORLDS_ROOT` to the host path that `docker inspect` shows for `/worlds`:

```bash
sudo apt-get install -y acl

WORLDS_ROOT="/var/lib/docker/volumes/MY_VOLUME/_data/worlds" # Replace this example path

sudo setfacl -R -m u:10001:rwX "$WORLDS_ROOT"
sudo find "$WORLDS_ROOT" -type d -exec setfacl -m d:u:10001:rwX {} +
```

The default ACL on each directory lets newly created files and subdirectories inherit editor access.

Verify the actual world directory afterwards. `ls /worlds` prints the real folder names, so set `WORLD` to one of them rather than leaving the placeholder in place:

```bash
docker exec mcbe-editor sh -lc '
id
ls /worlds
WORLD=/worlds/MyWorld/db
if [ ! -d "$WORLD" ]; then
  echo "Path not found: $WORLD"
elif [ -w "$WORLD" ]; then
  echo "World database is writable"
else
  echo "World database is NOT writable"
fi
'
```

#### Compatibility mode: shared group or shared UID

If ACLs are not reliably available on the host filesystem, the Bedrock server and editor can deliberately use a dedicated shared group. Example with GID `12000`:

```yaml
services:
  mcbe-editor:
    group_add:
      - "12000"
```

On the host, the world files must belong to that group, be group-writable, and make new subdirectories inherit the group:

```bash
WORLDS_ROOT="/var/lib/docker/volumes/MY_VOLUME/_data/worlds" # Replace this example path

sudo chgrp -R 12000 "$WORLDS_ROOT"
sudo chmod -R g+rwX "$WORLDS_ROOT"
sudo find "$WORLDS_ROOT" -type d -exec chmod g+s {} +
```

The Bedrock server process needs the same supplemental group. Both processes must create new files as group-writable, typically with `umask 0002`; without that shared umask, group mode is not reliable for files created later.

For maximum compatibility, both containers can instead deliberately run under the same **unprivileged** UID/GID:

```yaml
services:
  mcbe-editor:
    user: "1234:1234"  # Example: the same UID/GID as the Bedrock server
    volumes:
      - /srv/bedrock/worlds:/worlds:rw
      - /srv/mcbe-editor-data:/data:rw
```

Before startup, `/srv/bedrock/worlds` and `/srv/mcbe-editor-data` must be writable by that identity. Never use UID `0` here.

Every process in the shared group or using the shared UID can modify the worlds. Use a dedicated group or unprivileged service UID, never a broadly shared system group.

Unsupported shortcuts:

- do not run `chmod -R 777` on world or data directories;
- do not add `privileged: true` or run the editor as root to bypass filesystem permissions;
- do not delete LevelDB's `db/LOCK` file or disable locking to bypass a running server.

</details>

## Safe workflow

1. Stop Minecraft or the Bedrock server.
2. Create an independent copy of the complete world.
3. Load a world and choose a player. If only one player is editable, their inventory opens directly. Each save covers one player. To switch, open **Player**. With unsaved edits, **Save and switch** opens the review. The next player opens after a successful save. **Discard and switch** also discards staged mounts and keeps villager changes staged.
4. Select a slot and search by item name or ID. Expand **Advanced** for lore and NBT details. Choose **Check changes** or press **Ctrl+S** to review the target, values and warnings. This step applies pending player stats to your draft.
5. Save. An actual write creates a backup first.
6. Close the editor, open the world in Minecraft, and verify the result.
7. Keep the independent copy until verification is complete.

The editor does not stop or start Minecraft or a Bedrock server itself.

### Identifying players

Under **Player**, search by name, alias or ID. A short ID such as `…a1b2c3` or `#47bf09` distinguishes multiplayer records in the current list, even when names match or are missing. The list also shows the name source, dimension and last saved position when available.

The editor reads `PlayerName` directly from the world, falling back to the name tag (`NameTag`). This works offline without an add-on. Bedrock may omit both fields, and neither guarantees the current gamertag.

Choose **Alias** next to a player to set or remove a display name that takes precedence over the saved name. The editor stores aliases in `data/player_aliases/` and leaves the world unchanged. Everyone using the same editor installation and world path shares these aliases. In read-only mode you can view aliases but cannot change them.

## Player migration and import

In **Player data → Compare & copy**, the loaded player is the target. Choose a second editable player as the source. Apply pending inputs first. **Show comparison** displays both players side by side. The preview shows what will change before you confirm. Protected slots retain their contents. Copying a location requires a readable position and dimension on both players and permission to edit both on the target. The changes stay in your draft until you save.

**Local ↔ multiplayer migration** transfers selected player data while preserving the destination player's identity. The destination multiplayer player must already have joined the world once. The source player is retained. Pet ownership is not transferred. If the destination record would stay unchanged, the editor skips the backup and write.

A `.mcbe-player.zip` import replaces the complete player record with the exported data. Verify the resulting player in Minecraft.

Player exports contain non-anonymized data. Keep them private and do not attach them to public issues or commit them to a repository.

## Storage

Open **Storage** after choosing a world, even without selecting a player. The list searches placed chests, double chests, barrels, and shulker boxes across all dimensions. Search by name, exact item ID such as `minecraft:diamond`, or coordinates such as `-20 64 54`. Click an item above the list to filter by its ID. The **Map** shows one dimension at a time. If your search finds containers in other dimensions, select a dimension next to the result count to switch to it. Select a marker to see contents and coordinates.

Select an occupied slot to see remaining durability and enchantments. Open **Details** to inspect item lore, book pages, container contents and NBT in read-only mode. Use **Previous** and **Next** to move between occupied slots.

Search counts items inside nested shulker boxes and bundles one level deep. Clear **Non-empty only** to include empty containers and pending loot. Uncertain chest pairs stay separate. For incomplete records, only readable stacks count. **Rescan** refreshes containers, saved player positions and distances together. The world stays unchanged.

## Maps

**Storage** and **Villagers** open in map view when the window is at least 1,101 pixels wide. Narrower windows start with the list. The editor remembers your choice separately for each tab on this device. Only visible maps load terrain.

[![Riverside village with storage, villagers and the player's position on the terrain map](docs/assets/editor-map.png)](docs/assets/editor-map.png)

On either map, toggle containers, villagers, job sites, beds and players without changing the map center or zoom. Select **Show all** to bring all markers on the active layers into view.

Search filters apply to the current view. Layers from the other tab load saved positions on first use and show the selected dimension. Open the corresponding tab to inspect contents or edit villagers.

White numbers count containers, green numbers count villagers and yellow numbers combine visible beds and job sites. Players count separately. Select a group to zoom in. For points on different floors, use the list with height coordinates.

**Terrain** shows an elevation map of the Overworld. Blue highlights water. Orange-brown highlights common building materials on the surface, suggesting where structures may be present. Individual houses and narrow rivers can disappear as you zoom out. Unknown areas stay transparent. Zoom in to see surface block colors.

[![Terrain overview with rivers, forested hills and 135 villagers in seven groups](docs/assets/editor-terrain.png)](docs/assets/editor-terrain.png)

Both maps share the terrain overview. The editor saves the last overview in `cache/terrain.bin` under the data directory and checks the world and database revisions when loading it. You can delete the file while the editor is closed. Building the first overview can take longer on large worlds without Rust. If the world is too large for the overview, you can still zoom in to see block colors.

If you overwrite a world with an external tool or restore a backup, click **Rescan**. This refreshes terrain and markers even if the tool preserved file sizes and modification times. The editor avoids reading the entire database on every pan.

## Villagers

Use **Trade offer** to search both sides of trades for items and enchantments such as `Red Bed` or `Mending`. Include a level to match the full enchantment name. Both `Protection IV` and `Protection 4` exclude Fire Protection. Results show saved prices, tiers, and remaining uses. Player-specific discounts can change in-game prices. Open a villager to see all matching offers.

**Job sites** and **Beds** show saved locations with unambiguous owner assignments. Select a marker to open its villager. **More filters → No job site** shows working-age villagers with a profession and an explicitly empty job assignment. Missing village records count as unknown.

[![Villagers, job sites and beds on the map of Willow Bay](docs/assets/editor-villagers.png)](docs/assets/editor-villagers.png)

The **Villagers** workspace scans all dimensions without requiring a selected player. The map includes every filtered villager with a known position in the chosen dimension. Click a marker or use Page Up / Page Down and Enter. **Select area** uses each villager’s exact X/Z coordinates, even inside a group. Drag a rectangle, tap two corners, or set each corner with the arrow keys and Enter to replace the selection. Player markers show saved positions. Named regions and aliases stay in the editor.

Edit Minecraft names, health and supplies, with health changes for up to **1,000 villagers** at once. Individual offers, equipment and raw NBT are read-only.

**Profession and trading level** shows how trading XP will change and how much XP the next level requires before you save. This experimental feature supports adult vanilla villagers. With active behavior packs, the editor disables these controls and hides the next level's XP threshold. Changing profession resets offers and trading experience. Replace the workstation in Minecraft as shown in the preview.

Use **Stage changes** to collect edits for multiple villagers in the same world. Staged villager edits survive player switches. **Check changes** shows each villager’s previous and new values. For more than 50 villagers, choose which range to view. Saving includes every staged edit. Save them on their own or together with one player’s changes and mounts. The editor creates one full-world backup for the entire save. When the server runs or the world changes, the last scan remains readable but editing is blocked. Stop the server and scan again before editing.

Test changes on a world copy in Minecraft. The [engine checks](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/engine-checks.md#villager-reference) describe tested versions, coverage and limitations.

## Experimental mounts

The Mounts view lets you stage mounts near the player in the Overworld. The placement check shows:

- **Green:** placement allowed.
- **Yellow:** placement uncertain; confirmation required.
- **Red:** placement blocked.

Player changes and staged mounts are written to the world together when you save. This feature is experimental; test it on expendable world copies first.

## Data safety and privacy

The editor sends no usage statistics. It processes world and player data on the machine running the editor. On a LAN, the connected browser also receives the data it displays. The [privacy notes](SECURITY.md#data-and-network-connections) describe storage and external connections.

- Editing works offline. Online checks for the **Item DB** and **Vanilla icons** use HTTPS. After an Item DB update, the editor checks the installed icons locally. If they still match, it shows **Already up to date**. Otherwise, **Icons → Check for updates** offers to reuse the matching source archive or download it. You can retry a failed check.
- The **Item DB** can update even when Mojang omits a translation. A later official translation can replace a fallback. Your own catalog names are kept separately for German and English. Open **Show details** to see where a name comes from or why part of an update was skipped. A skipped section keeps its previous data.
- Before saving, the editor checks server status, file locks and concurrent changes. It creates a full-world backup before each actual change.
- If a restore is interrupted or its outcome is uncertain, keep the backup and recovery files and follow the [recovery instructions](SECURITY.md#interrupted-restores) before editing further.
- World folders must contain ordinary files and directories. Symlinks, Windows junctions and other reparse points are unsupported.
- Backups and restores default to **1 GiB uncompressed** and **50,000 entries** per archive. The restore preview shows the uncompressed size and the limit applied during validation. Check the setting under **Tools → Backup Manager** and keep enough free disk space for backup and restore copies.
- Automatic cleanup skips ZIP files without a recognizable Bedrock database. Before replacing a world, the editor checks the extracted database. This can take time for large worlds.
- Worlds, backups, exports and diagnostics can contain personal information. Keep them private.

The [security policy](SECURITY.md) covers deployment, recovery and vulnerability reports. The [save contract](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/save_contract.md#backups-and-restore) describes backup limits and validation in detail.

## Compatibility and limitations

- The server check does not replace stopping Minecraft or the Bedrock server.
- Not all Bedrock versions, add-ons and world formats are covered. Verify changes in Minecraft.
- The editor blocks writes when it detects database errors or missing files. It does not repair damaged databases.

## Development and license

Bug reports and contributions are welcome. Use synthetic examples and sanitized logs without personal information or credentials.

See the [developer documentation](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/development.md) for contributor guidance. The [Bedrock engine checks](https://github.com/dadeeen/MCBE_Inventory_Editor/blob/main/docs/engine-checks.md) describe tested versions, coverage and limitations.

The project's own code is licensed under the [MIT license](LICENSE). Dependencies have their own licenses.

Minecraft content belongs to Mojang Studios/Microsoft and remains subject to their terms. The bundled item database is based on `Mojang/bedrock-samples` and Microsoft Learn; vanilla icons are downloaded only on request.

Key upstream projects include [Amulet Team](https://github.com/Amulet-Team), Flask and the Pallets team, and the [Minecraft Wiki](https://minecraft.wiki/) as a reference for manually verified gameplay mechanics.
