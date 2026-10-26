# Planning in Trilium: the day note, Caius and the daily brief

How a day's tasks are laid out in Trilium, what Caius does with them, and where the daily brief fits. Written 2026-10-26 from Shawn's decisions that day and from three Trilium notes that hold the method: **Caius** (`2eVBmualsBrS`, the cascade and its rules), **Time Management** (`PPRBKVBR8xnd`, the four rules) and the August planning chat **Review Tasks and Balance Workload** (`htK2RqJTO1kj`, headers and capacity). The specs under `docs/superpowers/` predate the move to Trilium; where they disagree with this note, this note wins.

## The method, as Shawn wrote it in Trilium

- **The cascade.** Someday → Planning ahead (future month notes) → Orbit (this month's note, the committed set) → Week (pulled from the month) → Today (pulled from the week). Pull down only: if it isn't in the month, it doesn't get a week slot.
- **One fate on close.** When a period ends, every unchecked item gets exactly one fate: pulled into the next period, pushed to its project note, parked in a future month, or dropped as `[-]` with a reason. Nothing stays in a closed note. "Oops, couldn't do it" is fine; silently never doing it is not. (This replaces the Phase 0 spec's "incomplete tasks stay put".)
- **Work in order.** The active slate is small and real; everything else waits its turn.
- **Actions are tasks** (Time Management, rule 1). Anything to do goes to a gathering point that's processed daily, then becomes a task.
- **Every task has an estimate** (rule 2), padded for context switching and wind-down. A best guess beats none.
- **Capacity** (August chat). About 4 to 5 hours of real task time on a workday once meetings are out, 180 to 240 minutes of planned work a day, 12 to 15 hours a week, and personal evenings of 45 to 60 minutes. Recharge (the Areas → Recharge book: 3D printing, arcade, TTRPGs) never reached the plan in August; the suggestion was one Recharge item a week and one small delight a day.

The Caius note still has an open task to "capture where Caius comes from". This file covers the parts Caius code needs; the method itself stays in Trilium.

## The day note

Top to bottom:

1. **Critical, if anything is.** An Important block (Trilium's admonition, stored as `<aside class="admonition important">`) holding the one or two tasks that must happen today. Most days have none.
2. **Tasks in priority order, under headers.** The order is the priority. The Top 3 are simply the first three live tasks after the critical block. Headers group them, and the vocabulary changes from day to day. Seen so far: Morning / Afternoon / Evening (when in the day), Foundation / Growth / Recharge (work, growth and fun), Important / Foundation / Growth in the August month note, and Work / Home / Chores in Week 31. Caius doesn't require any set; it reads whatever headers a day has.
3. **Suggested**, the last section. Things the daily brief (or anything else) thinks might be tasks. They aren't tasks until Shawn accepts them.

## How Caius reads it

- **Section.** Each task carries the nearest heading above it as its `section`. Known names get a kind: Morning / Afternoon / Evening are a `slot`; Foundation / Growth / Recharge are an `area` (this is the area axis decision D3 deferred). Any other heading is just a group label. This is a new axis next to horizon and project.
- **Critical.** A task inside an Important block counts as critical: importance tier 3, as if it carried `!!!`. Only the derived markdown Caius parses gets the token; nothing is written to the note.
- **Order.** Within a day: critical first, then document order. That gives "Top 3" without a field for it.
- **Suggested isn't the funnel.** Items under the Suggested heading are left out of every horizon and of capacity, and listed as a separate `suggested` lane for the day.
- **Estimates.** `~30m` tokens in the text, as in the grammar. A task without one counts as 30 minutes and is flagged, so the plan can ask for a guess.

## Writes (all HTML-level, with the edit guard `forward` uses)

| Command | Does |
|---|---|
| `forward` (built) | Moves a task to another day under the same header; the old copy becomes Rescheduled with a link |
| `add` | Adds a task to a day: under a named header, into the critical block, or under Suggested. Creates the day note from the template if needed and replaces the template's `[…]` placeholder on an untouched day |
| `accept` | Moves a Suggested item up under a header (or into the critical block), at a position in the order |
| `dismiss` | Removes a Suggested item ("that's a notice, not a task"). Nothing is marked; it's simply gone, and the brief won't suggest the same source again |
| `done`, `start`, `drop` | Set a task's state (Done, Doing, Cancelled with a reason) |

Every write re-reads the note just before saving and skips a note that changed meanwhile. Trilium has no compare-and-swap, so the guard narrows the race rather than closing it.

## The rituals

- **Daily planning** (morning). Look at today's note, the Suggested items, this week's open tasks and the overdue lane ("these slipped", including the 167 found on 2026-10-26). Accept or dismiss suggestions, pull in what fits the capacity, set the order and the critical block. Caius writes the day note.
- **Daily shutdown** (evening, or first thing the next morning). Every open task in today's note gets one fate: forward to a day, back up to the week or month, or drop with a reason. Nothing stays.
- **Weekly and monthly** close the same way at their grain.

These happen in conversation (Claude or Duet through Caius's MCP, once it exists) or in the Caius board. **Automatic** is a switch, off by default: when on, a scheduled run applies the obvious fates by itself, for example forwarding leftovers to tomorrow. That runs against "drops are explicit", which is why it is off.

## The daily brief's part

The brief reports; Caius owns the list.

- **Notices** stay in the brief: meetings, free time, a reply owed, what turned out to be done, what to read.
- **Suggested tasks** go to the day note's Suggested section through `caius add --section Suggested`, each with its source link (the email, the Jira key). The brief never writes above that section.
- **No duplicates.** The brief doesn't suggest something already open anywhere in the Journal with the same link or Jira key, or something Shawn dismissed before.
- **The plan comes from Caius.** The brief reads the day's list in order ("your first three are…"), the capacity, and the overdue count, instead of building its own plan table or Top 3.

## Still open

- Whether the Important **heading** (used in the August month note for time-sensitive items) should count as critical too, or only the Important block.
- How a week or month note is laid out, and whether Recharge gets a standing slot there.
- Where `dismiss` remembers what was dismissed, so the brief doesn't suggest it again (a label on the day note is the obvious place).
