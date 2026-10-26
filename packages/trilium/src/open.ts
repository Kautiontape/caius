// The live (open or in-progress) tasks of a scanned Journal, each with the
// Trilium note it sits in, for callers outside Caius (the daily brief) that
// need "what's still open, and where" without reading the index.

import type { ScanResult } from '@caius/index';
import type { TriliumDoc } from './journal.js';

export interface OpenTask {
  noteId: string;
  /** The period the note belongs to: 2026-10-26, 2026-W44 or 2026-10. */
  period: string;
  path: string;
  line: number;
  /** The `<li data-list-item-id>` to pass to `caius forward`; null if the item has none. */
  listItemId: string | null;
  state: 'open' | 'in_progress';
  horizon: string | null;
  text: string;
  /** The parent task's text, when this is a sub-item. */
  parent: string | null;
}

export function openTasks(docs: TriliumDoc[], result: ScanResult): OpenTask[] {
  const noteIdByPath = new Map(docs.map((d) => [d.path, d.noteId]));
  const idsByPath = new Map(docs.map((d) => [d.path, d.itemIds]));
  const textByRowid = new Map(result.tasks.map((t) => [t.rowid, t.text]));
  return result.tasks
    .filter((t) => t.live)
    .map((t) => ({
      noteId: noteIdByPath.get(t.file) ?? '',
      period: t.file.match(/^Journal\/\w+\/([^/]+?)(?:\.md|\/)/)?.[1] ?? '',
      path: t.file,
      line: t.line,
      listItemId: idsByPath.get(t.file)?.get(t.line) ?? null,
      state: t.state as OpenTask['state'],
      horizon: t.horizon,
      text: t.text,
      parent: t.parentRowid === null ? null : (textByRowid.get(t.parentRowid) ?? null),
    }));
}
