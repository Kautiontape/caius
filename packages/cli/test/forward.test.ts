import { describe, it, expect } from 'vitest';
import type { Etapi, EtapiNote } from '@caius/trilium';
import { diffSummary, parseArgs, runTriliumForward } from '../src/cli.js';

describe('parseArgs — forward', () => {
  it('parses a single item', () => {
    expect(parseArgs(['forward', 'https://t.example', '--note', 'n1', '--item', 'e1', '--to', '2026-10-27', '--dry-run'])).toEqual({
      command: 'forward',
      url: 'https://t.example',
      item: { noteId: 'n1', listItemId: 'e1', to: '2026-10-27' },
      batch: null,
      dryRun: true,
      html: false,
    });
  });
  it('parses a batch from a file or stdin', () => {
    expect(parseArgs(['forward', 'https://t.example', '--batch', '-'])).toMatchObject({ batch: '-', item: null, dryRun: false });
    expect(parseArgs(['forward', 'https://t.example', '--batch', 'x.json', '--dry-run', '--html'])).toMatchObject({ batch: 'x.json', html: true });
  });
  it('rejects missing, malformed and conflicting options', () => {
    expect(parseArgs(['forward'])).toHaveProperty('error');
    expect(parseArgs(['forward', 'u', '--note', 'n', '--item', 'e'])).toHaveProperty('error');
    expect(parseArgs(['forward', 'u', '--note', 'n', '--item', 'e', '--to', 'tomorrow'])).toHaveProperty('error');
    expect(parseArgs(['forward', 'u', '--batch', '-', '--note', 'n'])).toHaveProperty('error');
    expect(parseArgs(['forward', 'u', '--batch', '-', '--html'])).toHaveProperty('error');
    expect(parseArgs(['forward', 'u', '--batch'])).toHaveProperty('error');
  });
});

describe('diffSummary', () => {
  it('keeps only what changed between the common head and tail', () => {
    expect(diffSummary('<p>a</p><p>b</p><p>c</p>', '<p>a</p><p>b</p><p>X</p><p>b2</p><p>c</p>')).toEqual({ removed: '', added: '<p>X</p><p>b2</p>' });
  });
});

const item = (id: string, text: string) =>
  `<li data-list-item-id="${id}"><label class="todo-list__label"><input type="checkbox" disabled="disabled"><span class="todo-list__label__description">${text}</span></label></li>`;

function fake() {
  const html: Record<string, string> = {
    mon: `<h2>☑️ Tasks</h2><ul class="todo-list">${item('eone', 'Synthetic task')}</ul>`,
    tue: '<h2>☑️ Tasks</h2><ul class="todo-list"></ul>',
  };
  const day = (noteId: string, date: string): EtapiNote => ({
    noteId, title: date, type: 'text', isProtected: false, parentNoteIds: [], childNoteIds: [],
    attributes: [{ type: 'label', name: 'dateNote', value: date }], utcDateModified: '',
  });
  const notes = { mon: day('mon', '2026-10-26'), tue: day('tue', '2026-10-27') } as Record<string, EtapiNote>;
  const puts: string[] = [];
  const api: Etapi = {
    async search(q) { return Object.values(notes).filter((n) => q.includes(n.attributes[0]!.value)); },
    async note(id) { if (id === '_taskStates') throw new Error('absent'); return notes[id]!; },
    async content(id) { return html[id] ?? ''; },
    async putContent(id, body) { puts.push(id); html[id] = body; },
    async calendarDay(date) { return Object.values(notes).find((n) => n.attributes[0]!.value === date)!; },
  };
  return { api, html, puts };
}

describe('runTriliumForward', () => {
  const single = { url: 'u', item: { noteId: 'mon', listItemId: 'eone', to: '2026-10-27' }, batch: null, dryRun: false, html: false };

  it('needs a token unless an api is injected', async () => {
    expect(await runTriliumForward(single, undefined, async () => '')).toEqual({ output: 'TRILIUM_ETAPI_TOKEN is not set', exitCode: 2 });
  });

  it('forwards one item and prints a JSON result per item', async () => {
    const f = fake();
    const { output, exitCode } = await runTriliumForward(single, undefined, async () => '', f.api);
    expect(exitCode).toBe(0);
    expect(JSON.parse(output)).toEqual([{ noteId: 'mon', listItemId: 'eone', to: '2026-10-27', status: 'moved' }]);
    expect(f.puts).toEqual(['tue', 'mon']);
  });

  it('dry run writes nothing and prints a diff summary, or full HTML with --html', async () => {
    const f = fake();
    const dry = await runTriliumForward({ ...single, dryRun: true }, undefined, async () => '', f.api);
    const [r] = JSON.parse(dry.output);
    expect(f.puts).toEqual([]);
    expect(r).toMatchObject({ status: 'moved', dryRun: true });
    expect(r.changes[0]).toMatchObject({ role: 'target', noteId: 'tue' });
    expect(r.changes[0].added).toContain('Synthetic task');
    expect(r.changes[0].before).toBeUndefined();
    const full = await runTriliumForward({ ...single, dryRun: true, html: true }, undefined, async () => '', f.api);
    expect(JSON.parse(full.output)[0].changes[0].before).toBe(f.html.tue);
  });

  it('reads a batch and reports skips', async () => {
    const f = fake();
    const batch = JSON.stringify([
      { noteId: 'mon', listItemId: 'eone', to: '2026-10-27' },
      { noteId: 'mon', listItemId: 'eone', to: '2026-10-27' },
      { noteId: 'mon', listItemId: 'enope', to: '2026-10-27' },
    ]);
    const { output } = await runTriliumForward({ ...single, item: null, batch: '-' }, undefined, async () => batch, f.api);
    expect(JSON.parse(output).map((r: { status: string; reason?: string }) => r.reason ?? r.status)).toEqual(['moved', 'already_moved', 'not_found']);
  });

  it('rejects bad batch input and exits 1 when an item fails', async () => {
    const f = fake();
    expect((await runTriliumForward({ ...single, item: null, batch: 'x' }, undefined, async () => '{', f.api)).exitCode).toBe(2);
    expect((await runTriliumForward({ ...single, item: null, batch: 'x' }, undefined, async () => '{}', f.api)).exitCode).toBe(2);
    f.api.note = async () => { throw new Error('boom'); };
    const r = await runTriliumForward(single, undefined, async () => '', f.api);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.output)[0]).toMatchObject({ status: 'failed', error: 'boom' });
  });
});
