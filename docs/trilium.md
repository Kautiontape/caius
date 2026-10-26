# Caius on Trilium

Caius reads Shawn's Trilium Journal over ETAPI instead of an Obsidian vault on disk. The parser (`core`) and the horizon rules (`resolve`) are unchanged; `packages/trilium` turns notes into the same `{ path, text, mtime }` documents a vault walk produces, and `scanDocs` indexes them. Scanning is read-only; the only writes are `caius forward` and the planning writes (below). The Obsidian version is on the `obsidian` branch.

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

## Reading a day: sections, critical, Suggested

Every task gets a `section` (the nearest heading above it) and a `sectionKind`: `slot` for Morning, Afternoon, Evening; `area` for Foundation, Growth, Recharge; otherwise `group`. Names match ignoring case, emoji and spacing. Tasks inside an Important block are critical: the derived markdown gets a trailing `!!!` (tier 3), and nothing is written back. Tasks under the `Suggested` heading lose their checkbox in the text the scanner sees, so they never reach a horizon or capacity. `open-trilium` keeps its old fields and adds `section`, `sectionKind`, `critical` and `rank` (position in the note's order: critical first, then document order) per task, plus a top-level `suggested` list for the Suggested lane.

```sh
caius day <url> (--date YYYY-MM-DD | --week YYYY-Www | --month YYYY-MM)
```

Read-only JSON for one note; a note that doesn't exist gives `noteId: null` and is never created.

```json
{
  "period": "day", "key": "2026-10-27", "noteId": "abc123",
  "critical": [{ "noteId": "abc123", "listItemId": "e1…", "state": "open", "text": "Send the report", "estMinutes": 60, "parent": null, "section": "Tasks", "critical": true }],
  "sections": [{ "name": "Morning", "kind": "slot", "tasks": [ /* same task shape, all states, document order */ ] }],
  "top3": [ /* first three live top-level tasks after the critical block */ ],
  "suggested": [ /* open items under Suggested */ ],
  "dismissed": ["ZAP-123"],
  "capacity": { "plannedMinutes": 150, "estimatedCount": 4, "unestimatedCount": 2, "unestimatedMinutes": 60,
                "totalMinutes": 210, "target": { "min": 180, "max": 240 }, "horizons": { "today": 6 } }
}
```

`state` is `open`, `in_progress`, `done`, `cancelled` or `tombstone` (Rescheduled). Task `text` keeps links as markdown. See `trilium-planning.md` for how week and month notes differ.

## Planning writes

All of these use the same shape as `forward`: positions found with node-html-parser, edits spliced into the original HTML, a re-read guard before each PUT (a changed note is skipped as `edited`), `--dry-run` that writes nothing and never calls the calendar endpoints (add `--html` for full before/after HTML), and `--batch <file|->` with a JSON list. Output is a JSON list with one result per item: `status` is `added`, `accepted`, `dismissed`, `updated` or `skipped` (with a `reason`) or `failed` (with an `error`). Exit 1 if any failed, 2 for bad arguments. Note content is sent as `text/plain` (the server's body parser ignores `text/html`).

```sh
caius add <url> (--date D | --week W | --month M) (--section NAME | --critical | --suggested) --text TEXT [--source KEY_OR_URL] [--est 30m]
caius accept <url> --note N --item I (--section NAME | --critical) [--position K]
caius dismiss <url> --note N --item I
caius done <url> --note N --item I
caius start <url> --note N --item I
caius drop <url> --note N --item I --reason TEXT
# each also: [--batch <file|->] [--dry-run [--html]]
```

Batch items use the long names: `add` takes `{"date"|"week"|"month", "section"|"critical"|"suggested", "text", "source", "est"}`; `accept` `{noteId, listItemId, section|critical, position}`; the others `{noteId, listItemId, reason}`.

- **add** puts the task under the matching header (created above Suggested if missing), into the Important block (created at the top) or under Suggested (created last). If the note is missing (and not a dry run) it is created through the calendar endpoint. The template's `[…]` placeholder is replaced by the first real task. `--source` becomes a link (a Jira key links to `https://zeroedin.atlassian.net/browse/KEY`, and a key already in the text is linked in place); `--est` is written last as `~30m`.
- **accept** moves a Suggested item up, keeping its id; `--position` is 1-based in the destination list, default the end. **dismiss** removes a Suggested item and adds the label `#caiusDismissed=<key>` first, then saves. Both refuse (`not_suggested`) anything not under Suggested, which also makes a second run harmless.
- **done** checks the box and clears any state; **start** sets Doing (`data-trilium-task-state` from `_taskStates`, title "Doing"); **drop** sets Cancelled (box checked, title "Cancelled") with the reason as a trailing `<em>`, and cancels live sub-items too. Repeats are `already_done`, `already_doing`, `already_cancelled`; closed tasks are `not_live`.
- **Dedupe.** A task's keys are its Jira keys and links, else a hash of its text. `add` skips (`duplicate`) when a live task anywhere in the Journal, or an open Suggested item on the same note, shares a key, and skips (`dismissed`) when a key is dismissed on that note. Running the same `add` twice writes once.
- `forward` now keeps a Doing task Doing in the copy, and into an untouched template day replaces the `[…]` placeholder instead of adding a list above it. It also never picks the critical block or Suggested as the "first list".
- Label searches quote the value (`#dateNote="2026-10-26"`); Trilium reads a bare date as arithmetic and finds nothing.
- The client takes the base URL from the command line (plain `http://localhost:…` works) and the token from `TRILIUM_ETAPI_TOKEN`. Week and month notes are created with `GET /etapi/calendar/weeks/<YYYY-Www>` and `/months/<YYYY-MM>`.

## First scan (2026-10-26)

149 notes, 933 tasks (204 live), no crashes and no integrity flags. Live funnel: overdue 174, today 6, orbit 16, planning_ahead 8. Of the 174 overdue, 7 reappear in a later note (all closed there); the other 167 are open items on 28 past day notes since July and 21 on past week notes, never carried forward or closed.

Trilium's list-item ids don't repeat across days (1 of 776), so there's no cross-day task identity to reconcile on; `^id` stays unused.

## Not done yet

- Polling for changed notes instead of `fs.watch`, so `serve` can run against Trilium.
- The MCP server (`my_day`, `my_week`, `my_month`, `overdue`, `explain`).
- Editing a task's text or estimate in place. `packages/write` edits markdown lines in place; Trilium stores HTML, so a write must change the one `<li>`, never round-trip the note through markdown. `forward` and the planning writes are the model.
- `<section class="include-note">` content isn't followed.
