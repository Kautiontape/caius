import { describe, it, expect } from 'vitest';
import { parseArgs, runTriliumDay } from '../src/cli.js';
import type { Etapi, EtapiNote } from '@caius/trilium';

describe('parseArgs — day', () => {
  it('takes exactly one of --date, --week, --month', () => {
    expect(parseArgs(['day', 'http://localhost:1', '--date', '2026-10-26'])).toEqual({ command: 'day', url: 'http://localhost:1', period: 'day', key: '2026-10-26' });
    expect(parseArgs(['day', 'u', '--week', '2026-W44'])).toMatchObject({ period: 'week', key: '2026-W44' });
    expect(parseArgs(['day', 'u', '--month', '2026-10'])).toMatchObject({ period: 'month', key: '2026-10' });
  });
  it('rejects missing, malformed and conflicting periods', () => {
    expect(parseArgs(['day', 'u'])).toHaveProperty('error');
    expect(parseArgs(['day', 'u', '--date', 'today'])).toHaveProperty('error');
    expect(parseArgs(['day', 'u', '--date', '2026-10-26', '--week', '2026-W44'])).toHaveProperty('error');
    expect(parseArgs(['day', '--date', '2026-10-26'])).toHaveProperty('error');
    expect(parseArgs(['day', 'u', '--date'])).toHaveProperty('error');
  });
});

describe('runTriliumDay', () => {
  const note: EtapiNote = {
    noteId: 'd', title: 'x', type: 'text', isProtected: false, parentNoteIds: [], childNoteIds: [],
    attributes: [{ type: 'label', name: 'dateNote', value: '2026-10-26' }], utcDateModified: '',
  };
  const api: Etapi = {
    async search(q) { return q === '#dateNote="2026-10-26"' ? [note] : []; },
    async note(id) { if (id === '_taskStates') throw new Error('absent'); return note; },
    async content() {
      return '<h3>Morning</h3><ul class="todo-list"><li data-list-item-id="e1"><label class="todo-list__label"><input type="checkbox" disabled="disabled"><span class="todo-list__label__description">Synthetic ~20m</span></label></li></ul>';
    },
    async putContent() { throw new Error('read-only'); },
    async calendarDay() { throw new Error('read-only'); },
  };
  it('prints the plan as JSON', async () => {
    const { output, exitCode } = await runTriliumDay({ url: 'u', period: 'day', key: '2026-10-26' }, undefined, new Date(2026, 9, 26), api);
    const v = JSON.parse(output);
    expect(exitCode).toBe(0);
    expect(v.noteId).toBe('d');
    expect(v.sections[0]).toMatchObject({ name: 'Morning', kind: 'slot', tasks: [{ listItemId: 'e1', text: 'Synthetic', estMinutes: 20 }] });
    expect(v.capacity.plannedMinutes).toBe(20);
  });
  it('gives noteId null for a day without a note', async () => {
    const { output } = await runTriliumDay({ url: 'u', period: 'day', key: '2026-10-30' }, undefined, new Date(2026, 9, 26), api);
    expect(JSON.parse(output).noteId).toBeNull();
  });
  it('needs a token when no client is injected', async () => {
    expect((await runTriliumDay({ url: 'u', period: 'day', key: '2026-10-26' }, undefined)).exitCode).toBe(2);
  });
});
