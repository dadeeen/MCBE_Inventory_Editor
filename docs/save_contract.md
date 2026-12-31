# Save Contract

This document describes the current contract between frontend and backend for saving player changes, staged mounts and signed villager previews. Changes to `static/save_payload_logic.js`, `static/save_controller.js`, the save routes, or `EditorService.save_player()` must preserve these invariants, or the document and the regression tests must be adjusted together.

## Endpoints and selection

The frontend sends JSON via `POST` with CSRF headers from `window.MCBEApiClient`:

| State | Endpoint | Behavior |
|---|---|---|
| No staged mounts or villager previews | `/api/player/save` | Saves changed player sections only. |
| At least one staged mount or villager preview | `/api/workspace/save` | Saves player changes and staged entity changes in one shared LevelDB batch; villager-only changes require no selected player. |

`static/save_controller.js` selects the workspace endpoint when the current request includes mount drafts or `villager_previews`. The workspace endpoint accepts at most 32 mounts per operation.

The Flask routes remain registered in `main.py`. Player orchestration lives in `mcbe_editor/player_api_routes.py`, workspace orchestration in `mcbe_editor/mount_api_routes.py`.

`mcbe_editor/write_results.py` defines the typed save, import and restore results and shared-write callbacks. Save results distinguish a no-op with no backup, a confirmed save, and a failure after a confirmed commit. The result constructors are included in the strict type check and preserve the wire format. Unknown write outcomes remain exceptions with their recovery information; they do not become ordinary retryable failures. Service orchestration uses these contracts while its broader dynamic NBT payloads remain outside the strict module scope.

## Special item edits

Bulk fill replaces the whole item even when its ID and count stay the same. The confirmation shows which data the current draft would lose. The save review compares the replacement with the last saved item.

Ordinary inventory, equipment and ender chest forms apply valid changes to editor state immediately. Typing in one field forms one undo step; changing focus, explicit actions, undo/redo and save separate editing groups. Invalid, incomplete, composing or stale input remains a local form draft and blocks save until corrected or discarded. An empty item search does not delete the accepted item; clearing a slot is explicit. Special-item dialogs retain their Apply and Cancel transaction, and the player stats form retains explicit confirmation. Effect and movement-speed fields apply valid input directly; incomplete numeric input remains visible across view changes and blocks save and undo/redo. Returning to a field's original displayed value preserves its stored precision and absent defaults; a reverted typing group creates no undo step. Unchanged names and lore retain their raw text representation even when another item field changes. None of these editor-state changes writes to the world before Save.

Item JSON includes optional, read-only `special_item` metadata (`kind`, `editable`, `data` or `reason`). A requested edit uses `special_edit: {kind, data}`. Presentation metadata is stripped recursively from save payloads. The root item's existing origin and digest bind its entire nested NBT tree; no raw NBT from the browser is accepted. Nested items use `source_index`, an index into their original parent's stored list, to preserve unknown fields when moved or edited. Explicit copies use `copy_source_index` into that same list; only copies may reuse an origin, and the two fields are mutually exclusive. Replacing an item's type discards that identity; root replacements use `replace_original_nbt` and contained replacements omit both origin fields. Returning to an old item ID or filling a cleared slot therefore creates a fresh item. Page, firework and banner rows use the same original-row identity rule. Duplicate or out-of-range origins, duplicate slots, external child origins and excessive nesting fail before the world write.

`inventory.py` routes contained items and root equipment through the same builder and item validators as normal inventory items. `special_items.py` owns metadata fields; `item_containers.py` owns container lists and bundle weights. Unchanged editor data is a no-op, including absent tags, raw strings and unknown fields. Editing one page or effect preserves absent defaults in other rows. A changed row retains all fields outside its editor's ownership. Unsupported original formats are read-only; ordinary item edits preserve them. The UI stages nested drafts in one native modal dialog and commits the root item as one undo step. Cancelling a nested editor discards only that editor's changes and retains the parent item form. Contained items and inventory slots use `slot_detail_logic.buildItemForm` for numeric, text, enchantment and preservation checks. The shared item browser returns a selection to the active form; container selections remain local drafts until accepted. Its container-specific availability comes from the same capacity model used on apply, including prohibited shulker nesting and unknown bundle weights. Contained enchantments use the inventory's `id`/`lvl` schema, compatibility filtering and catalog bounds. Unchanged names and lore in ordinary and contained-item forms retain their original text despite HTML control normalization; oversized new text is rejected before applying the draft. Registered item data variants and absolute bundle nesting depth are validated in the contained-item form. Parent identity, write gates and equipment-slot rules are checked again on apply. Persisting the player uses the existing revision, backup and atomic write contract. Save responses include `saved_items` for inventory and ender chest, parsed from the serialized record alongside `item_source_digests`, including no-op responses. The UI applies these items atomically before marking the state clean, replacing consumed edits and stale row indices. Missing or inconsistent saved special-item data requires reloading before another write.

Partial special-item edits also preserve absent metadata outside the actual change. A book title, author or page edit does not synthesize another missing field or a `generation` tag; signing belongs to the game. A flight edit leaves absent explosion data absent. A star's missing `customColor` is derived only when its colors change. Existing unknown tags and the declared types of unchanged empty lists remain intact.

Typing an item ID retains the form draft across intermediate search matches. Selecting an item or leaving the search commits the ID; only a different registered item resets the fields. Selecting the current item through autocomplete or the browser retains its form fields. Accepting unchanged fields returns the original item representation and creates no undo entry. Live numeric previews use the same number interpretation as form validation.

| Editor | Owned Bedrock fields | Bounds |
| --- | --- | --- |
| Shulker box | `tag.Items`, child item fields | 27 slots; no nested shulker boxes |
| Bundle | `tag.storage_item_component_content`, `tag.bundle_weight` | 64 content weight units; nested bundles allowed, shulker boxes rejected |
| Books | `tag.pages[].text`, new-page `photoname`; written-book `title`, `author` | 50 pages, 256 UTF-16 units per page, title 32, author 64 |
| Fireworks | `tag.Fireworks.Flight`, `Explosions`; star `tag.FireworksItem` | Flight 1–3, 7 rocket effects or 1 star effect; 5 shapes, 16 dye colors |
| Banner | `tag.Patterns[].Pattern`, `Color`, `tag.Type` | 6 ordered layers for normal banners; ominous banners use Bedrock type 1 and a fixed motif |

Converting to an ominous banner sets the white base color and removes pattern layers; unrelated tags remain intact. Existing hybrids retain their design when opened, saved unchanged or edited through general item fields. Switching back before accepting restores the normal-banner draft. Bundle insertions combine stacks only when editable fields and preserved NBT agree; unchanged legacy splits remain intact.

The star's `customColor` follows the mixed dye colors unless it is an explicit nonmatching override. Colors and limits are served to the UI from the backend schema. The banner preview composites the original Vanilla front-face textures with dye tints and alpha in stored layer order; see [banner preview rendering](icon-resolution.md#banner-preview-rendering). Containers are bounded to eight special-item levels and 256 occupied descendant items. Reads and writes use the same item budget, including preserved descendants without their own special edit; canonical empty slots do not consume it. Per-container slot limits and the depth limit also bound scans of dense lists. These are conservative editor limits, not a claim that every game-created or add-on item fits them. Existing out-of-bounds special data remains preserved and read-only. Bundle content weight is `count × 64 / verified_stack_limit`; an inner bundle adds four units to its contents. The root bundle's stored weight includes its own four units (a full bundle stores 68). Unknown stack weights are rejected when changing bundle contents. Existing Count tags use the same supported integer representations as the inventory reader and retain their original NBT types.

Format references: [Mojang storage item component](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/itemreference/examples/itemcomponents/minecraft_storage_item?view=minecraft-bedrock-stable), [storage weight modifier](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/itemreference/examples/itemcomponents/minecraft_storage_weight_modifier?view=minecraft-bedrock-stable), and PocketMine-MP's Bedrock serializers for [books](https://github.com/pmmp/PocketMine-MP/blob/stable/src/item/WritableBookBase.php), [fireworks](https://github.com/pmmp/PocketMine-MP/blob/stable/src/item/FireworkRocketExplosion.php), [stars](https://github.com/pmmp/PocketMine-MP/blob/stable/src/item/FireworkStar.php) and [banners](https://github.com/pmmp/PocketMine-MP/blob/stable/src/item/Banner.php).

The [specialized engine checks](engine-checks.md#specialized-item-editors-and-manual-gameplay-checks) exercise production writes and persistence through BDS **1.26.60.6** with the [verified source and catalog hashes](engine-checks.md#verified-builds). An independent typed-NBT check verifies saved contents after editor writes and engine shutdown. Script API observation covers outer item properties, not specialized contents in memory. Client rendering and interaction require separate gameplay checks.

## Shared base fields

Every generated save payload starts with:

```json
{
  "world_path": "...",
  "player_key": "...",
  "session_id": "...",
  "base_revision": "...",
  "server_guard_epoch": 0,
  "server_guard_token": "...",
  "stats": {}
}
```

- `session_id` comes from the world presence session.
- `base_revision` is the revision of the loaded player and must be sent unchanged with every network save.
- `server_guard_token` is the authoritative, opaque snapshot guard returned when the player was loaded. It must be sent unchanged with every network attempt.
- `server_guard_epoch` is retained as diagnostic metadata and for compatibility with older frontends. It is not an authorization credential.
- `stats` is always present but may be empty.

Depending on the confirmation flow, the following may be added:

- `confirm_presence_conflict: true`
- `confirm_unknown_server_status: true`
- `allow_create_inventory: true`
- `allow_create_ender_chest: true`
- `allow_create_effects: true`
- `allow_create_abilities: true`
- `root_equipment_editable: true`

## Mount payload of the workspace save

With staged mounts, the controller adds `mounts` as a list. Every draft contains the selection values that are re-checked server-side:

```json
{
  "mounts": [
    {
      "mount_type": "minecraft:horse",
      "create_mode": "synthetic_full",
      "placement_radius": 6,
      "preferred_offset": {"x": 2, "z": 0},
      "horse_profile": null,
      "mount_stats": null,
      "tamed": false,
      "allow_unchecked_placement": false
    }
  ]
}
```

The backend recomputes each position from the current player snapshot and the bounded offset. The optional `preview_player_revision` and `preview_position` must match that result. A selected offset never triggers a new search. The player must have a valid position and an unambiguous Overworld dimension. Unsafe positions and overlapping mount bodies within a batch are rejected. Unchecked positions require `allow_unchecked_placement=true`. After backup creation, direct creation and workspace saves recheck the exact position against terrain through the locked write connection. Newly detected obstructions abort the write. A position that has become unchecked still requires explicit confirmation.

Known footprint obstructions, liquids and unsupported central floor blocks take precedence over missing neighboring columns. The unchecked-placement confirmation cannot override an obstruction already established by readable terrain data. Tamed mounts require a valid integer owner ID from the current player in both direct creation and workspace saves; a missing or opaque player ID must not produce an ownerless tamed entity.

The workspace save prepares the changed player record as well as all new `actorprefix` and merged `digp` records. After exactly one backup, `putBatch` writes the complete key set atomically. The response only counts as successful if every created mount has been validated afterwards.

## Invariants for included player sections

A missing field always means: "Do not modify this NBT section." This applies to both save endpoints.

### Inventory

- Only send `inventory` if no clean snapshot exists or the inventory section has changed.
- If included, send the complete visible container state as a list.
- A change in another section must not pull the unchanged inventory into the payload.
- Writable root equipment may require `root_equipment_editable=true`; read-only echo items must never be sent as changes.
- A root equipment entry hidden by an existing legacy Inventory equipment slot is not a missing visible item. Unrelated inventory changes must preserve that hidden root entry, even when `root_equipment_editable=true`.
- Modern dense `Armor` lists use their stored index before occupied-slot checks, regardless of an item's usual equipment category. Existing incompatible equipment may be echoed byte-for-byte in its original slot; creating, moving or modifying an incompatible item there remains rejected.

If multiple visible original entries share one Inventory or EnderChestInventory slot, the slot is ambiguous and read-only through the existing `*_protected_known_slots` metadata. An unchanged echo preserves every original entry byte-for-byte and in its original list position; it does not create a backup by itself. Other slots remain editable. Changing, deleting, moving, replacing or using the ambiguous slot as a copy source is rejected before writing, including copies between containers or players. Omitting the entire section preserves it; sending an empty complete list is rejected when it would clear an ambiguous slot.

### Ender chest

- Only send `ender_chest` if no clean snapshot exists or the section has changed.
- If included, send the complete visible ender chest state as a list.
- Other changes must not pull the unchanged ender chest into the payload.

### Stats

- Always send `stats`.
- Include only changed scalar keys from `health`, `xp_level`, `xp_progress`, `food_level`, and `food_saturation`.
- Treat `pos` and `dimension_id` as one player location: if either changes, include the complete current three-axis `pos` and, when it is present, valid, and editable, the current `dimension_id`.
- Never send `dimension_id` without `pos`; the backend rejects such a partial dimension switch. Missing or opaque location components are protected and must not be synthesized.
- Compare number-like values numerically and arrays index-wise numerically.
- Remove protected stat fields before sending.

### Effects

- Only synchronize UI values if the effects section is not opaque and it has been touched, already exists as a tag, or is not empty.
- Only send `effects` on an actual change.
- With `protectedNbt.active_effects_opaque`, never send `effects`.
- Form synchronization must leave opaque and unknown effect rows untouched. Stored negative durations are protected because the seconds form cannot represent them safely.
- Unchanged boolean effect controls retain their original byte values, including nonzero values other than `1`; only an actual boolean change rewrites them.

### Abilities

- Only collect UI values after an actual user change and only for non-opaque data.
- Only send `abilities` if a non-null object with actual changes exists.
- With `protectedNbt.abilities_opaque` or `playerAbilities._opaque`, never send `abilities`.
- Marker-only or unknown-only ability objects are no-ops at the backend too; they must not require creation confirmation, create an empty compound, or trigger a backup.
- The editable fields are speeds: `fly_speed` (`flySpeed`, horizontal flight, 0–1), `vertical_fly_speed` (`verticalFlySpeed`, climbing and descending, 0–20), `walk_speed` (`walkSpeed`, 0–1) and `movement_speed` (`Base` and `Current` of the `minecraft:movement` attribute, 0–1). Bedrock derives `mayfly`, `flying`, `invulnerable`, `instabuild` and the permission flags such as `build` from the game mode and the player permission level when the player loads. The editor neither shows nor writes them, and the backend ignores such keys.
- In Bedrock, `walkSpeed` only sets the reference for the field of view; `minecraft:movement` is the walking speed. A movement edit in the form also sets `walk_speed` to the same value, which keeps the field of view normal. The backend stores both independently.
- `movement_speed` never creates the attribute or the `abilities` compound. `protected_nbt.movement_speed_locked` names why it is not editable: `missing`, `modifiers` (a non-empty `Modifiers` list, for example from sprinting or an effect, makes `Current` differ from `Base`) or `value` (duplicate entries, a non-float type, a non-finite value, `Base` outside 0–1 or `Base` ≠ `Current`). The frontend omits a locked field and shows the reason; the backend rejects it.

## No-op behavior

If the payload contains no player changes and there are no mount drafts or villager previews, no save endpoint may be called and no backup created. The state is marked clean and the existing no-op message is shown.

If there are no player changes but at least one mount draft or villager preview, `/api/workspace/save` must still be called. An entity-only workspace request is not a client-side no-op; the backend still checks whether the requested changes would alter stored data.

## Confirmation when creating missing tags

Confirmations happen after payload construction and before the save review view:

- A missing `Inventory` with a non-empty `inventory` requires `allow_create_inventory=true`.
- A missing `EnderChestInventory` with a non-empty `ender_chest` requires `allow_create_ender_chest=true`.
- A missing `ActiveEffects` with non-empty `effects` requires `allow_create_effects=true`.
- A missing `abilities` with `fly_speed`, `walk_speed` or `vertical_fly_speed` requires `allow_create_abilities=true`. The frontend asks for any ability key other than `_opaque`, because it always sends the complete speed set.
- Declining ends the operation before review and network request.
- Empty lists or pure marker objects do not create missing tags.

After a successful save, the frontend updates the respective `has_*_tag` and confirmation states.

## Write outcomes and post-write validation

`WritePlan` owns an immutable copy of the binary record/batch mapping. `WriteState.execute()` tracks `PREPARED`, `ATTEMPTED`, and `COMMITTED` separately and rejects a repeated attempt. A failed database call stays `ATTEMPTED`, because an exception cannot prove that storage was untouched. Save and mount workflows retain the backup after an attempted write; import and migration keep their existing conditional rollback. A confirmed commit remains committed through validation, close, retention, and response errors.

If the mount post-validation fails after an already completed workspace write, the backend responds with `success=false`, `write_committed=true`, and `validation_failed=true`. Service errors after the committed `put_batch`, such as database close or backup-retention errors, retain `write_committed=true`. This is not a normally retryable error: the frontend adopts the revision and any created player tags, marks the local state as written, removes the already written mounts from the queue, and shows an error with a backup notice. It must not display normal success and must not release the save button for an unchanged retry — even if processing of optional mount details fails afterwards.

A database call that raises after its batch reached the log is a different outcome: the WAL may already be durable even though `put`/`put_batch` did not return. `WriteState` records this at the call itself, before any exception translation, from the writer's `last_write_reached_log()`; databases without that evidence count as reached. Player saves, workspace saves and direct mount creation raise `WriteOutcomeUnknownError` at this boundary. Their APIs return HTTP 500 with `write_outcome_unknown=true`, `reload_required=true`, `error_phase="write"` and the retained `backup_file`, without claiming either a confirmed commit or a rollback. The frontend blocks further writes until reload, keeps the draft and pending mounts, and does not adopt a revision or mark the state clean. Confirmation prompts must not retry such a response. A known final gate rejection (`WriteNotAttemptedError`) and failures before the first append, such as a denied log creation, size limits or sequence refusals, use the ordinary pre-write rejection contract and keep their own message, including permission hints; their backup is retained. Import and state transfer have their own verified rollback contracts.

This distinction matters for mount-only batches: they do not change the player revision, so revision checking alone cannot prevent a duplicate actor after an ambiguous result. The reload requirement protects the shipped UI; the API is not an idempotency-key protocol and third-party clients must also respect the outcome field. Regression tests exercise real durable WAL writes followed by bookkeeping failures and check the resulting API and browser behavior.

The mount write receipt reads actor and `digp` values back immediately after the atomic batch and compares them byte-exactly with the final write plan. It independently decodes the stored Float32 `Pos`, checks it against the plan, and derives the expected chunk index from those stored coordinates. Preview generation and footprint checks use the same storable coordinates, including after placement adjustments. Non-finite values, Float32 overflow, and rounded coordinates outside the supported chunk range are rejected before writing. This is a targeted write-set check; a full world diff is neither required nor part of the save path.

Equine templates must be unowned and unequipped, with no conflicting dimension, active fall, tame, rider, leash, target, breeding, or death state in the checked fields. Nonempty or malformed `LinksTag` data and conflicting active tame/equipment definitions exclude a template. Clones start on the ground with motion and fall distance reset. They retain unknown passive data while identity and the requested horse profile are replaced.

The finished clone must meet the same minimum size and tag count as the post-write check. An incomplete clone or missing template triggers synthetic creation in automatic mode and aborts explicit cloning before the write. Allocation reserves actor keys, conflicting stored `UniqueID` values and orphaned chunk references. Post-validation checks placement, tame and owner values/types, exact definitions, absent actor links, and empty equipment. These checks do not establish complete in-game semantics for arbitrary unknown entity fields.

The direct `/api/mount/create` path also performs its initial player checks through the readonly database adapter. It opens the mutating adapter only after the backup succeeds, so a failed backup leaves the original database files untouched.

## Database reads and player-directory caching

Readonly database access validates SST block CRC32C before decompression and rejects invalid uint64 varints and file handles outside the table. Stored and expanded blocks are limited to 64 MiB; MANIFEST and relevant WAL input share a 256 MiB budget per reader. These are input limits, not a guarantee of total process memory usage. Larger inputs fail explicitly.

A reader of a world with up to 256 tables holds all of them open from reading the MANIFEST until it closes, while the process-wide table budget allows: half the process's open-file limit, at most 1,024 table files for all readers and writers together. Other readers, and writers, whose exclusive access keeps engines out, open tables on demand and keep up to 64 open, fewer while the budget runs short. Each still gets at least 24, beyond the budget if need be; the other half of the file limit leaves room for that. Table files are read unbuffered, so a held file costs a descriptor but no buffer.

After replaying the logs, opening checks that CURRENT and the MANIFEST are unchanged. LevelDB records every flush and compaction there before it deletes a log or table, so a reader that holds its tables reads one state of the world, even while a running server compacts it. The server may delete or replace the files meanwhile: open handles still read them on POSIX and, through delete sharing, on Windows; their disk space is freed when the reader closes.

With the Minecraft client 1.26.52 on Windows and the editor on CPython 3.12.14, a reader held a world of 130 tables while the client played it: the client compacted the world and deleted 48 of the held tables at once, no obsolete table was left behind, and the reader read the same content at the end as at opening.

A reader that opens tables on demand detects changes but reads no fixed state. Tables of levels above 0 are scanned one after another when their MANIFEST key ranges are disjoint, as LevelDB guarantees, and are otherwise merged table by table. A table closed for the budget and read again must keep its size, modification time and file identity. LevelDB never rewrites a table or reuses its file number, so a table that compaction removed while the reader ran fails the read instead of mixing two world states. A rewrite that keeps all three values goes unnoticed.

A table, log or MANIFEST missing after CURRENT or the MANIFEST changed counts as a change; without that change it is damage, and other file errors such as missing permissions are reported as they are. Loading reports a change with its own message and asks to load the world again. The reader does not lock against concurrent external writes.

Finding a world's players reads every record. Each application worker shares one bounded `PlayerDirectory` across its catalog-bound services, retaining lists for at most eight worlds. Item-catalog updates preserve these lists because discovery depends on database contents rather than item rules. Each service still binds its own catalog when parsing or editing selected players. The directory is not persisted.

A cached list is keyed by the reader's parsed MANIFEST/WAL digests and the number, file identity, size and modification time of every live table. Opened tables contribute their descriptor identity even if their paths refer to replacement files; tables opened on demand must match the identity captured for the token. Held descriptors are checked before cache lookup and after discovery. A changed file or indeterminate state cannot publish a cached list. A matching fresh reader reuses the list with labels localized for the current request.

An ordinary save to one existing recognizable player can update the list using the writer's verified `CommittedDbChange`. Its expected token is derived from the original state and committed WAL bytes, never from an unrelated later observation. External writes, recovery, restore, unknown-key edits and combined writes require discovery again. Writers offer no ordinary reader cache token.

Known player keys are validated directly from the selected record; unfamiliar keys must also belong to the bounded discovery result. Saves always reread the selected bytes and check the revision through the locked writer. Cached metadata does not authorize writes or replace backup, server-status or concurrency checks. If post-write directory maintenance fails, a durable save remains committed. See [the writer design](leveldb-writer.md#player-list-after-saves).

SST internal keys only admit value and deletion entry types. Point lookups and iteration must agree on the newest version, including tombstones. Files in deeper levels have disjoint internal-key ranges, but versions of the same user key may span adjacent files; MANIFEST insertion order must not decide which version a point lookup returns. The locked writer's revision recheck remains necessary even after a successful readonly load.

Only the newest relevant WAL enables recovery of a truncated physical payload or a CRC-damaged physical record ending exactly at EOF. Incomplete payloads must still fit within their declared 32 KiB block. This recovery discards the entire unfinished logical batch, logs a warning, and leaves the database files untouched. An unfinished logical fragment composed of otherwise valid physical records is also ignored in MANIFEST and older WAL files, matching native recovery; it is not exposed as a partial batch. The reader does not scan past CRC-damaged blocks. Native-engine comparisons cover intact earlier writes, overwritten and deleted keys, fragmented batches, and the service's list/load paths; this is not an interactive Minecraft recovery test.

## Backups and restore

Preview and retention check `db/CURRENT`, the active MANIFEST, table references and write logs. Before deleting older backups, rotation checks table blocks and reuses results for unchanged tables. If a deletion may have removed the last key, rotation needs space for a temporary copy to verify the remaining data. Restore independently reads the staged database before replacing the world.

Before publication or retention cleanup, newly created backups must pass the same archive validation as restore: the installation's uncompressed-size limit (default 1 GiB) and 50,000 entries, including directories, plus the existing path checks. The Backup Manager persists the size limit separately in `data/backup_settings.json`; an explicit `MCBE_BACKUP_MAX_UNCOMPRESSED_MIB` operator override takes precedence and cannot be changed through the API. Both accept whole MiB in the range 1–1,048,576. Invalid explicit settings fail rather than silently changing the policy. Exceeding a limit aborts backup creation and any dependent write; it must not publish an unusable recovery copy or prune older backups. Temporary archives are removed on failure.

Backup creation checks the source size and member count before opening its ZIP writer. LevelDB tables (`.ldb`, `.sst`) are stored without recompression, since Bedrock already deflates their blocks; all other members are deflated, and every member keeps its ZIP CRC. Restore validates archive headers before CRC decompression and checks additional disk space for the immutable source, pre-restore backup and staging world before creating those copies. Requirements sharing a filesystem are added together. Estimates include ZIP overhead and a reserve of max(64 MiB, 5%); these are preflight estimates, not disk reservations. Mid-operation I/O errors go through the staging cleanup and rollback handling.

All backup kinds use the shared `backup_consistency.source_snapshot()` check inside the world lock. The first metadata snapshot precedes metadata collection and ZIP creation; the second follows CRC verification and must match before the temporary ZIP can be published. A final comparison after archive synchronization and publication also detects source changes during those steps. A changed or unreadable source rejects the new archive before retention and before a dependent workflow can open its mutating database or replace a world. Failed cleanup is attached to the original error. The manual API also retains its outer source checks and final server gates. These are metadata comparisons, not content hashes or atomic filesystem snapshots; a fully stopped world remains required.

Restore binds the target world to the snapshot taken before its pre-restore safety backup and compares it again immediately before the first directory rename. Extracted files are flushed and synchronized before the swap, followed by their containing directories from children to parents where supported. File synchronization failures and supported directory synchronization failures abort while the current world remains in place. On POSIX, staging preserves each existing path’s owner, group and access mode; Linux access/default ACLs are retained without inheriting broader staging permissions. Paths present only in the archive use the nearest existing directory’s owner, group and default ACL, or its access mode when no default ACL exists. Inherited ACL permissions remain independent of the parent’s access mode, with executable bits removed from regular files and the parent’s setgid bit retained on directories. Minimal ACLs represented by the filesystem as mode bits follow the same rules. Permission or ownership-copy failures abort before the first rename. ZIP metadata does not define the target’s access policy. A different unprivileged editor UID cannot assume the server’s ownership merely through write access; full restore support requires a shared unprivileged identity. Windows keeps its existing filesystem behavior.

Directory transaction errors preserve the journal and rollback state when the swap is unresolved. The restore API then answers HTTP 500 with `code=restore_outcome_unknown`, `write_outcome_unknown=true` and `reload_required=true` instead of a rejection, together with any retained `pre_restore_backup`, `cleanup_warning` and `source_snapshot_path`. Its message keeps the cause, including the folder of the original world when moving it back failed, and includes a recovery command for that world with `--confirm-server-stopped`, because startup recovery stays deferred while the server status is unknown, as it is without `MCBE_SERVER_HOST`. The browser runtime uses `python -m mcbe_editor.restore_recovery`; the frozen desktop uses its bundled `--recover` command with the active `--data-dir`. Both enforce the same write gates (see [recovery instructions](../SECURITY.md#interrupted-restores)).

Recovery synchronizes a completed replacement rename before removing the original world directory. `tests/test_restore_durability.py` checks these failure boundaries and recoverability. An external change during extraction aborts the restore, preserving the changed world and the safety backup. Invalid ZIP-comment metadata must fall back to the existing filename/legacy classification without breaking listing or retention for other archives.

The completed temporary ZIP is `fsync`ed before either publication path. The exclusive-copy fallback also flushes and synchronizes its new target. Newly created parent-directory entries and the publication directory are synchronized where supported. Windows skips directory synchronization; POSIX only ignores explicitly unsupported operations, while permission and I/O errors propagate and block dependent writes. An existing target is never replaced or removed on a naming collision. Storage hardware and filesystems still determine the ultimate power-loss guarantees.

Run the opt-in synthetic ZIP64 roundtrip with `MCBE_RUN_LARGE_BACKUP_TESTS=1 python -m pytest tests/test_backup_settings.py -k real_zip64 -q`. It writes more than 2 GiB, performs a service-level restore including its pre-restore backup, and compares SHA-256 digests. Allow at least 7 GiB of free temporary storage. The ordinary suite simulates insufficient space, separate/same filesystems and an ENOSPC extraction failure without filling a real disk.

## Request and response failures

A body-read failure, malformed or empty JSON, a response without a boolean `success`, or a success body paired with an unsuccessful HTTP status cannot establish whether a write committed. The API client marks these responses as unreadable. The save controller treats them as connection failures, including after confirmation retries; with staged mounts it blocks further saves until reload. Import, migration and restore also require a reload after an unreadable or uncertain write response. A valid backend rejection with `success=false` remains retryable unless it explicitly reports a committed or unconfirmed write or requires a reload. `reload_required=true` is authoritative even without another outcome flag. Incoming malformed JSON and requests exceeding the JSON decoder's nesting limit receive HTTP 400 before their operation handler runs.

## Revision, presence, and write gates

- `base_revision`, `session_id`, `server_guard_epoch`, and `server_guard_token` must remain present on every network attempt.
- A stale `base_revision` is rejected by the backend.
- On a presence conflict, the frontend asks the user. After consent, the same payload is re-sent with `confirm_presence_conflict=true`; on decline, the dirty state remains.
- With unknown server status, the frontend asks the user. After consent, the same payload is re-sent with `confirm_unknown_server_status=true`.
- A confirmed unknown status is not a permanent override: if the server is detected as online during a repeated or final check, the operation remains blocked. The frontend may carry the confirmation once into the matching presence-conflict retry, not into a later independent operation. Responses reporting a committed, uncertain or unreadable write, or `reload_required=true`, cannot trigger an unknown-status retry or retain confirmation for a presence retry.
- A server is online when it answers the RakNet unconnected ping on UDP `MCBE_SERVER_PORT`, or `GET /v1/join` with 2xx over TCP on the same port (NetherNet). Both probes run concurrently; the first online answer wins. Other HTTP answers, such as a reverse proxy's 502 while the server is down, and silent or refused ports leave the status unknown.
- The player and workspace endpoints check the write gate before service execution and again immediately before the LevelDB write.
- The page polls `/api/server_status` every 10 seconds. The header badge and the status overview under Tools show the same effective gate: the polled one, overridden by read-only mode and by a loaded player the server guard made read-only. Each applied answer redraws the overview when it changed. Its writing tile counts a blocked gate as an error and read-only mode as intended. An unknown status, also after a failed check, counts as a notice and reads "after confirmation", because writing proceeds once the user confirms that the server is stopped. The copied status text uses the same gate. Only the technical details of the diagnostics show the snapshot of their last load.
- A changed or missing `server_guard_token` between preview/load and save blocks the operation. The backend checks it when accepting the request and again at the final LevelDB write boundary.
- Successful responses update `currentPlayerRevision` from `player_revision`, if present.
### Detecting external player changes

The 10-second presence poll also notices a loaded player that changed outside the editor, for example in Minecraft. Loading returns a world fingerprint taken before reading: name, size and modification time of CURRENT, the MANIFEST files, the logs and level.dat, without file contents. The poll sends that baseline and the fingerprint of the previous poll. Once the world differs from the baseline and stayed the same over one poll, the backend reads only the player's record and returns its revision; while a program keeps changing the world, no check runs. It reads only when the world lock is free; while a load or save holds it, a later poll tries again. A load or save that starts during the check waits for it, as for any read: the check opens a reader of the whole world.

When that revision differs from `currentPlayerRevision`, the page shows a lasting error in the header's status area, as for a player the server guard made read-only, and once a toast. Both offer to reload the player; in the status list the button stays as long as the error. Reloading asks first when there are unsaved changes, and keeps the world and the current view. The error and the toast go away once the reloaded player or another world, player or revision is loaded; a reload offered before that does not load anything else.

Responses arriving while the page saves or loads, belonging to another world, player or revision, or answering an older poll after a newer one, are ignored. The error does not block editing; the backend's `base_revision` check remains the protection.

## Frontend state and asynchronous operations

The change-history view shares the header's undo/redo controller and edit guards. Action descriptions identify the next undo or redo step and the corresponding session entry. The session log retains up to 80 events with their original player and world labels; clearing it does not modify drafts or undo/redo stacks. Time and message equality do not merge distinct actions. The unsaved-change indicator compares the current state to the loaded or saved snapshot independently of the number of editing steps. Saving or loading establishes a new undo baseline; the session log remains available until cleared or the page reloads.

Player resets, export-only selection and list refreshes invalidate pending player loads. A late list response must not automatically select a player after the user changed context. Each player-load overlay belongs to its request; invalidating it closes that overlay without allowing an old completion to close a newer one. Clearing the loaded view, selecting an export-only player or refreshing only the player list does not release an existing reload-required write lock. A successful player load or an explicit successful world load, including an empty world, releases that lock; a failed load keeps it. Unknown server-status confirmation cannot override this protection.

Selecting a diagnostic-only player requires the same dirty-state confirmation as other player switches. During player loading, the shared edit guard must prevent keyboard, clipboard, undo and form actions from modifying the outgoing state. The load's busy state must be released on success, failure or invalidation without releasing a newer request's guard.

Controls retain the current player's intrinsic NBT protection and the current undo/redo availability independently of a temporary load or save lock. Renderers update that intrinsic state even while blocked; releasing the lock restores the latest state and tooltip. The lock makes the app area inert, which drops the keyboard focus inside it. Releasing the lock returns the focus to the element last focused in the app area, or to the one rendered in its place with the same ID, slot or player key, unless another element or an open dialog has the focus. If that element is no longer shown, for example after the view changed, the focus lands at the start of the active view (`data-view-landing`), or of the shown column when a narrow layout hides that view; a disabled element keeps the focus where it is. Confirmation dialogs and the help return the focus to the element that had it when they opened.

Save completions also recheck the player and world after presence updates and in error handlers. A context change must not apply the old operation's revision, history, backup list or reload requirement to the new view. Status messages retain a known failed post-validation or confirmed no-op even when a later presence request fails. Starting another save request after confirmation discards the previous response as evidence of that new request's outcome.

Import responses and conflict retries also retain their confirmed target while checking the current world, player, revision, import selection and unsaved edits before updating the view. The import refresh checks the original loaded context before refreshing the player list, then expects the empty player key and revision produced by that list's own reset. Only a successful, still-current list refresh may load the target player. A failed reload is reported separately from the already completed import and requires a reload before further writes; a changed view is not forcibly reloaded. Known import errors retain their rollback warning, backup name and severity even after a context change. Import and migration honor an explicit `reload_required=true` without starting an automatic refresh or confirmation retry.

Restore responses and their reload steps remain bound to the original world and expected player context across asynchronous boundaries. A restore answer with `reload_required` clears the loaded player and the player list while that context is still current, and does not reload the world. A confirmed restore followed by a failed list or player reload requires a reload before further writes. Because restore replaces the entire world, a newer player view in that same world is also locked when the restore committed or its outcome is uncertain, without replacing that newer view. A view in another world is left untouched. Scan-path changes report server rejections and transport failures through the existing error UI instead of continuing the success refresh; failed toggle operations restore the checkbox state.

Inventory drops require a strict internal payload and the ID of the currently active drag. The source map and item, world, and player must still match. Drag end, an accepted/rejected drop, and inventory redraws invalidate the context. Plain text and payloads from earlier drags cannot modify inventory state. Normal move/copy and equipment rules remain shared with keyboard and clipboard operations.

Section copying retains the original target's missing-tag confirmation flags. Copying statistics uses the source's protection flags and `stat_fields_unreadable` metadata to skip missing, opaque and non-finite display fallbacks. Position and dimension are copied together only when both source values are readable. Skipped values retain the target's state and produce a warning; the source's protection status does not replace the target's protection status.

Import and migration rollback recheck the target through the same locked write session used to restore it. A newer external record is neither overwritten nor deleted. A target already restored to its original bytes requires no further write. These locks complement the server-status gate; they cannot detect every running Linux Bedrock server.

## Protected and preserved NBT data

Items with an unsupported ID format or count are read-only. An oversized stack may move with its original count. The editor tracks its source across inventory, equipment, ender chest and nested containers. Copies must meet the current stack limit.

XP progress must satisfy `0 <= xp < 1` both before and after Float32 conversion. Root tags and synchronized attributes receive the same rounded value; an input that rounds to `1.0` is rejected.

Ability edits leave boolean ability tags, legacy aliases and the other fields of the `minecraft:movement` attribute untouched; an echoed speed keeps its stored bits and tag type. Non-finite or out-of-range ability speeds remain protected instead of being replaced with display defaults. Populated item/effect lists with non-compound elements are protected; empty inventory and ender chest lists retain their declared element type on an unchanged save, so no backup or write is needed.

Item serialization removes pure frontend metadata:

- `protected_nbt_summary`
- `preserved_nbt_summary`
- `nbt_view`
- `protected_nbt_dropped`
- `previous_name`
- `special_nbt_defaulted`
- `special_nbt_requirement`
- `root_equipment_source_tag`
- `root_equipment_source_index`

`root_equipment_read_only` is not removed wholesale: read-only root echo items are already filtered out beforehand; if the flag nevertheless reaches the backend, the stray copy is rejected there.

For items with original NBT that must be preserved, these rules continue to apply:

- External source references to another player or another world are preserved.
- Same-world external player items actually used as NBT bases are recorded by player key, container, slot, item name, and preservation digest. After the backup and database reopen, those exact sources must still match before the final write.
- External source collection includes items destined for writable root equipment. Writable root equipment remains an available copy source when its player has no Inventory tag.
- Source references to the same player are only accepted if they still match the clean snapshot.
- During a repair, the clean inventory and ender chest snapshots are searched.
- A repaired source is only used on exactly one unambiguous match.
- Unknown or future hidden NBT data is preserved through section omission and backend merge.
- Unchanged display strings retain their original tags and encoded bytes, including when another field on the item changes. Lore line breaks are normalized only in newly entered or changed lines, after resolving the original item.
- Unknown Name/Lore child types remain preserved and cannot be replaced through normal text edits. Their display representations must still be JSON-safe.
- Unknown durability and authoritative nested entity-variant tag types must not be replaced through ordinary durability or bucket-variant edits. Unchanged and unrelated edits retain those fields byte-for-byte.
- Newly entered or changed display text uses literal UTF-8. A visible `␛x41` is user text, not an instruction to write byte `0x41`; existing escaped raw-byte strings retain their original codec behavior.
- Preservation digests include the wire bytes of opaque fields, including declared empty-list types, raw strings/names and floating-point bit patterns. Even a reorder inside an opaque compound invalidates a copied source. Editable display text, counts and durability values retain their existing exemptions; empty Lore with an incompatible element type and empty enchantment list types remain preservation-relevant.
- The editor checks saved enchantments by ID and level on the resolved source item. Incompatible entries can be retained or removed individually. Changing other entries does not require removing them.
- Known IDs with invalid levels or multiple occurrences across `ench` and `enchantments` are read-only. The response includes `locked_enchantment_ids` for these IDs and shows the first valid level if one exists. Writes derive locks from the original NBT. All occurrences of a locked ID, including any visible level, are covered by the provenance digest.
- Opaque inventory/ender chest lists must not be replaced.

## Required regression tests

Before changes to the save behavior, at least these areas must stay green:

```bash
python -m pytest \
  tests/test_frontend_save_payload_logic.py \
  tests/test_frontend_save_controller.py \
  tests/test_workspace_save.py \
  tests/test_service.py \
  tests/test_nbt_safety.py
```

Also relevant are the structural script-order tests in `tests/test_dirty_world_indicator.py`, the unknown-server-gate tests, and the mount write tests.

Cross-player copy coverage must include a source change injected during `create_backup()`: the save is rejected before `put`/`putBatch`, the target remains unchanged, and the unused backup is removed.

## Villager profession and trade tier

Career changes use the existing signed villager preview and central save transaction. They require an unambiguous modern adult actor, a lossless NBT round trip, matching actor/index revisions, and supported Vanilla profession, definition and trade-table data. Active behavior packs, an enabled `experiments.villager_trades_rebalance`, or unreadable world rules disable only career editing. These conditions are checked again before the write, including a combined player/villager transaction.

The final world revision and career-rule checks run after the adapter's own write gate and immediately before its storage call. This catches metadata or pack changes during that gate. The condition is bound to one write operation; a rejection preserves its original error, removes the unused backup and consumes that operation without attempting a database write.

A tier-only change owns `TradeTier` and `TradeExperience` and preserves the complete `Offers` compound. Vanilla thresholds are 0, 10, 70, 150 and 250 villager XP. A previously experienced trader demoted to Novice retains at least 1 XP so the editor does not inadvertently remove its experience-backed profession preference.

Existing recipes must have readable tier values, valid nonempty `buyA` and `sell` stack envelopes, and a supported optional `buyB`. A missing secondary input, an empty compound or an explicit zero-count air stack is accepted as empty. Item variants, enchantments and other original metadata are preserved without normalization. These checks do not certify that previously edited recipes match a Vanilla trade table; a tier change does not repair their contents.

An actual profession change also owns `Variant`, `PreferredProfession`, `TradeTablePath`, `definitions` and `Offers`. It reconciles the known Vanilla profession/behavior/scheduler groups and removes the old offers for Minecraft to regenerate. The preview describes the reset and the required workstation. It does not invent trade recipes or alter village assignments, world blocks, actor identities, chunk indexes, biome/skin data, discounts or `Riches`.

The composer copies this complete field set when combining career, health, name and supply previews for one actor; it never replaces a previously composed actor with an older full-record blob. A second career preview for that actor is rejected. Existing backup, writer lock, final gate and independent reopen validation apply unchanged.

References: [Mojang villager definitions, v1.26.60.5](https://github.com/Mojang/bedrock-samples/blob/v1.26.60.5/behavior_pack/entities/villager_v2.json), [trade-tier thresholds](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/tradetablereference/examples/tradetablecomponents/tradetier), and [experience-dependent preferred profession](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/entityreference/examples/entitycomponents/minecraftcomponent_dweller). [Engine coverage](engine-checks.md#villager-career-and-trade-offer-suite) distinguishes persisted data checks from gameplay validation.
