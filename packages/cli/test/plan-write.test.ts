import { describe, it, expect } from 'vitest';
import type { EtapiNote, PlanEtapi } from '@caius/trilium';
import { parseArgs, runTriliumPlanWrite } from '../src/cli.js';

describe('parseArgs — planning writes', () => {
  it('add', () => {
    expect(parseArgs(['add', 'http://localhost:1', '--date', '2026-10-27', '--section', 'Morning', '--text', 'Do it', '--source', 'ZAP-1', '--est', '30m', '--dry-run'])).toEqual({
      command: 'add', url: 'http://localhost:1', batch: null, dryRun: true, html: false,
      item: { date: '2026-10-27', section: 'Morning', text: 'Do it', source: 'ZAP-1', est: '30m' },
    });
    expect(parseArgs(['add', 'u', '--week', '2026-W44', '--critical', '--text', 't'])).toMatchObject({ item: { week: '2026-W44', critical: true, text: 't' } });
    expect(parseArgs(['add', 'u', '--month', '2026-10', '--suggested', '--text', 't'])).toMatchObject({ item: { month: '2026-10', suggested: true } });
  });
  it('accept, dismiss, done, start, drop', () => {
    expect(parseArgs(['accept', 'u', '--note', 'n', '--item', 'i', '--section', 'Work', '--position', '2'])).toMatchObject({ command: 'accept', item: { noteId: 'n', listItemId: 'i', section: 'Work', position: 2 } });
    expect(parseArgs(['accept', 'u', '--note', 'n', '--item', 'i', '--critical'])).toMatchObject({ item: { critical: true } });
    expect(parseArgs(['dismiss', 'u', '--note', 'n', '--item', 'i'])).toMatchObject({ command: 'dismiss', item: { noteId: 'n', listItemId: 'i' } });
    expect(parseArgs(['done', 'u', '--note', 'n', '--item', 'i'])).toMatchObject({ command: 'done' });
    expect(parseArgs(['start', 'u', '--note', 'n', '--item', 'i'])).toMatchObject({ command: 'start' });
    expect(parseArgs(['drop', 'u', '--note', 'n', '--item', 'i', '--reason', 'moot'])).toMatchObject({ command: 'drop', item: { reason: 'moot' } });
  });
  it('batch', () => {
    expect(parseArgs(['done', 'u', '--batch', '-'])).toMatchObject({ batch: '-', item: null });
    expect(parseArgs(['add', 'u', '--batch', 'f.json', '--dry-run', '--html'])).toMatchObject({ batch: 'f.json', html: true });
  });
  it('rejects missing, conflicting and foreign options', () => {
    for (const argv of [
      ['add', 'u', '--section', 'W', '--text', 't'],
      ['add', 'u', '--date', '2026-10-27', '--text', 't'],
      ['add', 'u', '--date', '2026-10-27', '--section', 'W', '--critical', '--text', 't'],
      ['add', 'u', '--date', '2026-10-27', '--section', 'W'],
      ['add', 'u', '--date', '2026-10-27', '--week', '2026-W44', '--section', 'W', '--text', 't'],
      ['accept', 'u', '--note', 'n', '--item', 'i'],
      ['accept', 'u', '--note', 'n', '--item', 'i', '--section', 'W', '--position', '0'],
      ['dismiss', 'u', '--note', 'n'],
      ['dismiss', 'u', '--note', 'n', '--item', 'i', '--reason', 'x'],
      ['drop', 'u', '--note', 'n', '--item', 'i'],
      ['done', 'u', '--batch', '-', '--note', 'n'],
      ['done', 'u', '--note', 'n', '--item', 'i', '--html'],
      ['done', '--note', 'n', '--item', 'i'],
    ]) expect(parseArgs(argv), argv.join(' ')).toHaveProperty('error');
  });
});

const task = (id: string, text: string, state = '') =>
  `<li data-list-item-id="${id}"${state}><label class="todo-list__label"><input type="checkbox" disabled="disabled"><span class="todo-list__label__description">${text}</span></label></li>`;

function fake() {
  const note: EtapiNote = { noteId: 'd', title: 'x', type: 'text', isProtected: false, parentNoteIds: [], childNoteIds: [], attributes: [{ type: 'label', name: 'dateNote', value: '2026-10-26' }], utcDateModified: '' };
  const state = { html: `<h3>Work</h3><ul class="todo-list">${task('e1', 'Synthetic')}</ul><h2>Suggested</h2><ul class="todo-list">${task('es', 'Maybe')}</ul>`, puts: 0, labels: [] as string[] };
  const api: PlanEtapi = {
    async search(q) {
      if (q === '#calendarRoot') return [{ ...note, noteId: 'root', attributes: [{ type: 'label', name: 'calendarRoot', value: '' }] }];
      return q.startsWith('#dateNote=') && !q.includes('2026-10-26') ? [] : [note];
    },
    async note(id) { if (id === '_taskStates') throw new Error('absent'); return note; },
    async content() { return state.html; },
    async putContent(_id, h) { state.puts++; state.html = h; },
    async calendarDay() { throw new Error('no calendar on a dry run'); },
    async calendarWeek() { throw new Error('x'); },
    async calendarMonth() { throw new Error('x'); },
    async addLabel(_id, n, v) { state.labels.push(`${n}=${v}`); },
  };
  return { api, state };
}
const none = async () => '';
const now = new Date(2026, 9, 26);

describe('runTriliumPlanWrite', () => {
  it('start / done / drop one item', async () => {
    const f = fake();
    const r = await runTriliumPlanWrite({ command: 'start', url: 'u', item: { noteId: 'd', listItemId: 'e1' }, batch: null, dryRun: false, html: false }, undefined, none, f.api, now);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.output)[0]).toMatchObject({ status: 'updated', state: 'doing' });
    expect(f.state.html).toContain('data-trilium-task-state="doing"');
  });
  it('dry run prints a diff summary and writes nothing', async () => {
    const f = fake();
    const r = await runTriliumPlanWrite({ command: 'dismiss', url: 'u', item: { noteId: 'd', listItemId: 'es' }, batch: null, dryRun: true, html: false }, undefined, none, f.api, now);
    const out = JSON.parse(r.output)[0];
    expect(out).toMatchObject({ status: 'dismissed', dryRun: true });
    expect(out.changes[0].removed).toContain('Maybe');
    expect(f.state.puts).toBe(0);
    expect(f.state.labels).toEqual([]);
  });
  it('add a task and accept from a batch', async () => {
    const f = fake();
    await runTriliumPlanWrite({ command: 'add', url: 'u', item: { date: '2026-10-26', section: 'Work', text: 'New one', est: '15m' }, batch: null, dryRun: false, html: false }, undefined, none, f.api, now);
    expect(f.state.html).toContain('New one ~15m');
    const r = await runTriliumPlanWrite({ command: 'accept', url: 'u', item: null, batch: '-', dryRun: false, html: false }, undefined, async () => JSON.stringify([{ noteId: 'd', listItemId: 'es', section: 'Work', position: 1 }]), f.api, now);
    expect(JSON.parse(r.output)[0].status).toBe('accepted');
    expect(f.state.html.indexOf('Maybe')).toBeLessThan(f.state.html.indexOf('Synthetic'));
  });
  it('exits 1 on a failure, 2 on bad batch or no token', async () => {
    const f = fake();
    f.api.putContent = async () => { throw new Error('HTTP 500'); };
    const failing = await runTriliumPlanWrite({ command: 'done', url: 'u', item: { noteId: 'd', listItemId: 'e1' }, batch: null, dryRun: false, html: false }, undefined, none, f.api, now);
    expect(failing.exitCode).toBe(1);
    expect((await runTriliumPlanWrite({ command: 'done', url: 'u', item: null, batch: '-', dryRun: false, html: false }, undefined, async () => '{}', f.api)).exitCode).toBe(2);
    expect((await runTriliumPlanWrite({ command: 'done', url: 'u', item: { noteId: 'd', listItemId: 'e1' }, batch: null, dryRun: false, html: false }, undefined, none)).exitCode).toBe(2);
  });
});
