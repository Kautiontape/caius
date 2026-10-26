# Caius on Trilium

Caius reads Shawn's Trilium Journal over ETAPI instead of an Obsidian vault on disk. The parser (`core`) and the horizon rules (`resolve`) are unchanged; `packages/trilium` turns notes into the same `{ path, text, mtime }` documents a vault walk produces, and `scanDocs` indexes them. Scanning is read-only; the only writes are `caius forward` (below). The Obsidian version is on the `obsidian` branch.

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

## Forwarding

`caius forward` moves a task from one day note to another the way Shawn does it by hand: the old item becomes Rescheduled (state `_rescheduled`, title "Rescheduled", box checked) with a trailing italic `scheduled Tuesday 27` that links to the new day, and an open copy appears on the target day with a `from Monday 26` link back. Nothing goes through markdown. `packages/trilium/src/forward-html.ts` parses the note HTML with `node-html-parser` for positions only and splices the changes into the original string, so every other byte of the note stays as Trilium stored it. Writes are `PUT /etapi/notes/<id>/content` with raw HTML.

### Finding the item

Each CKEditor `<li>` has a `data-list-item-id`, unique across the Journal. `htmlToMarkdownWithIds` records it per markdown line (a side map, `TriliumDoc.itemIds`; it never becomes a `^id`, so D5 doesn't see the old and new copies as duplicates), and `open-trilium` prints it as `listItemId` next to `noteId`. Use those two to target a forward. `listItemId` is `null` for items whose `<li>` has none (older notes, 87 of 188 live tasks on 2026-10-26) and for plain bullets; those can't be forwarded.

### Usage

```sh
export TRILIUM_ETAPI_TOKEN=…
caius forward <url> --note <noteId> --item <listItemId> --to YYYY-MM-DD [--dry-run [--html]]
caius forward <url> --batch <file|-> [--dry-run [--html]]   # JSON: [{"noteId": "…", "listItemId": "…", "to": "2026-10-27"}, …]
```

Output is a JSON list with one result per item, in order: `status: "moved"`, `"skipped"` with a `reason` (`not_found`, `not_live`, `already_moved`, `edited`, `same_day`, `bad_request`, `unreadable`) or `"failed"` with an `error`. Exit 1 if any item failed, 2 for bad arguments. A live item is open or Doing; closed, cancelled, Maybe and already-Rescheduled items are `not_live` or `already_moved`.

`--dry-run` makes no writes and never calls the calendar endpoint. Each result lists the two notes' changes as a diff summary (`removed` / `added` between the unchanged head and tail of the HTML), or the full `before` / `after` HTML with `--html`. If the target day has no note yet, the dry run says so and previews against an empty note.

### What gets written

- Target: a copy under the heading with the same name as the source's section (`<h2>`/`<h3>`, compared ignoring case and spacing), else the end of the first task list, else a new `<h2>☑️ Tasks</h2>` list at the end. The copy is open, has a fresh `e` + 32 hex id, and carries only open sub-items (also with fresh ids). The target day comes from `GET /etapi/calendar/days/<date>`, which creates it from the Journal template if missing.
- Source: the item and its still-live sub-items become Rescheduled; closed sub-items stay as they were.

### Safety

- Target first, then source, so a failure never leaves a task marked moved with no copy.
- Edit guard: each note is read, the new HTML built, then the note is read again just before its write. If it differs from the first read the write is dropped: a changed target skips the item as `edited` with nothing written; a changed source after the target was written is reported `failed`, and re-running finishes it.
- Idempotent: an item already Rescheduled is `already_moved` (the detail says whether it was for that day or another). A copy already in the target (recognised by identical text plus a `from` link to the source note) isn't duplicated; the run just marks the source.
- Items in a batch run one at a time, each re-reading fresh, so two items on the same notes don't trip each other's guard.
- The guard narrows the race, it can't close it: Trilium has no compare-and-swap, so an edit landing between the second read and the PUT is still lost.

Trilium re-renders reference links with the target note's title, so the link text written here (`Tuesday 27`, `from Monday 26`) matters only until the note is next opened in the editor.

## First scan (2026-10-26)

149 notes, 933 tasks (204 live), no crashes and no integrity flags. Live funnel: overdue 174, today 6, orbit 16, planning_ahead 8. Of the 174 overdue, 7 reappear in a later note (all closed there); the other 167 are open items on 28 past day notes since July and 21 on past week notes, never carried forward or closed.

Trilium's list-item ids don't repeat across days (1 of 776), so there's no cross-day task identity to reconcile on; `^id` stays unused.

## Not done yet

- Polling for changed notes instead of `fs.watch`, so `serve` can run against Trilium.
- The MCP server (`my_day`, `my_week`, `my_month`, `overdue`, `explain`).
- Other writes (completing, starting or editing a task). `packages/write` edits markdown lines in place; Trilium stores HTML, so a write must change the one `<li>`, never round-trip the note through markdown. `forward` is the first, and the model for the rest.
- `<section class="include-note">` content isn't followed.
