# Caius on Trilium

Caius reads Shawn's Trilium Journal over ETAPI instead of an Obsidian vault on disk. The parser (`core`) and the horizon rules (`resolve`) are unchanged; `packages/trilium` turns notes into the same `{ path, text, mtime }` documents a vault walk produces, and `scanDocs` indexes them. Read-only: the ETAPI client has no write calls. The Obsidian version is on the `obsidian` branch.

## Run it

```sh
pnpm build
TRILIUM_ETAPI_TOKEN=… node --use-system-ca packages/cli/dist/main.js scan-trilium https://trilium.yuffie.ts.net --db trilium.db
```

`--use-system-ca` is needed on jenova because Trilium's certificate comes from the yuffie root CA, which is in the system store but not Node's. In a container, mount `yuffie-root-ca.crt` and set `NODE_EXTRA_CA_CERTS`, as Trilium's own compose file does. Don't pass `--db caius.db`: that's the Obsidian index.

## Notes become paths

Periodic notes are found by label under the `#calendarRoot` note and named by the label's value, so the date-relative horizon works as it did for Obsidian's periodic folders (`TRILIUM_CONFIG` in `packages/trilium/src/config.ts`):

| Trilium | Path | Current / future / past |
|---|---|---|
| `#dateNote=2026-10-26` | `Journal/Daily/2026-10-26.md` | today / week / overdue |
| `#weekNote=2026-W44` | `Journal/Weekly/2026-W44.md` | week / orbit / overdue |
| `#monthNote=2026-10` | `Journal/Monthly/2026-10.md` | orbit / planning_ahead / overdue |

Trilium's week labels are ISO weeks, the same as Caius's. A periodic note's direct children that aren't periodic themselves count as part of that period, at `Journal/Daily/2026-10-26/2026-10-26 <title>.md`. Skipped: protected notes, non-text notes, and anything labelled `#morningBrief` (the daily brief's own notes, whose lists aren't tasks). Each document keeps its `noteId` for later links and writes.

## Task states

Day notes use CKEditor todo lists. The Trilium fork stores extra states as `data-trilium-task-state` on the `<li>`, defined by the notes under `_taskStates`, each with a `markdownSymbol`. `htmlToMarkdown` follows the fork's own markdown export: the state's symbol if there is one, otherwise the checkbox (`x` or space). The live symbols are read from `_taskStates` at scan time; Shawn's are none ` `, Doing `/`, Done `x`, Rescheduled `>` (id `_rescheduled`), Cancelled `-` and Maybe `?`. The first five are exactly Caius's states. Maybe stays outside the grammar (decision D1), so `[?]` items aren't indexed.

Two differences from the fork's export, both for the parser: text isn't markdown-escaped (so `[>]` typed into a plain list is still a marker, and `~2h` stays a token), and a nested list sits directly under its parent line.

## First scan (2026-10-26)

149 notes, 933 tasks (204 live), no crashes and no integrity flags. Live funnel: overdue 174, today 6, orbit 16, planning_ahead 8. Of the 174 overdue, 7 reappear in a later note (all closed there); the other 167 are open items on 28 past day notes since July and 21 on past week notes, never carried forward or closed.

Trilium's list-item ids don't repeat across days (1 of 776), so there's no cross-day task identity to reconcile on; `^id` stays unused.

## Not done yet

- Polling for changed notes instead of `fs.watch`, so `serve` can run against Trilium.
- The MCP server (`my_day`, `my_week`, `my_month`, `overdue`, `explain`).
- Writes. `packages/write` edits markdown lines in place; Trilium stores HTML, so a write must change the one `<li>` (its state attribute or checkbox), never round-trip the note through markdown.
- `<section class="include-note">` content isn't followed.
