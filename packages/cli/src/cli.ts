// `caius scan <vault> [--db <path>]`, `caius scan-trilium <url> [--db <path>]`,
// `caius open-trilium <url>` and `caius forward <url> …`
// — orchestration, kept free of process I/O
// so it is directly testable. main.ts is the thin argv/console wrapper.

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { scanVault, scanDocs, writeIndex } from '@caius/index';
import { DEFAULT_CONFIG } from '@caius/resolve';
import {
  etapiClient,
  forwardTasks,
  loadJournal,
  openTasks,
  readPlan,
  suggestedTasks,
  PERIODS,
  TRILIUM_CONFIG,
  type PeriodKind,
  type Etapi,
  type ForwardRequest,
  type ForwardResult,
} from '@caius/trilium';
import { formatReport } from './report.js';

export interface ScanArgs {
  command: 'scan';
  vault: string;
  db: string;
}

export interface TriliumScanArgs {
  command: 'scan-trilium';
  url: string;
  db: string;
}

export interface TriliumOpenArgs {
  command: 'open-trilium';
  url: string;
}

export interface TriliumForwardArgs {
  command: 'forward';
  url: string;
  /** One item from --note/--item/--to; null when --batch is used. */
  item: ForwardRequest | null;
  /** File path, or '-' for stdin, holding a JSON list of {noteId, listItemId, to}. */
  batch: string | null;
  dryRun: boolean;
  /** Dry run only: include each note's full before/after HTML instead of a diff summary. */
  html: boolean;
}

export interface TriliumDayArgs {
  command: 'day';
  url: string;
  period: PeriodKind;
  key: string;
}

export interface ServeArgs {
  command: 'serve';
  vault: string;
  port: number;
}

export interface ParseError {
  error: string;
}

const DEFAULT_DB = 'caius.db';
const DEFAULT_PORT = 7777;
const USAGE =
  'usage: caius scan <vault> [--db <path>]  |  caius scan-trilium <url> [--db <path>]  |  caius open-trilium <url>  |  ' +
  'caius day <url> (--date YYYY-MM-DD | --week YYYY-Www | --month YYYY-MM)  |  ' +
  'caius forward <url> (--note <id> --item <listItemId> --to YYYY-MM-DD | --batch <file|->) [--dry-run [--html]]  |  caius serve <vault> [--port <n>]';

const FORWARD_USAGE = 'forward needs --note <id> --item <listItemId> --to YYYY-MM-DD, or --batch <file|->';

export function parseArgs(
  argv: string[],
): ScanArgs | TriliumScanArgs | TriliumOpenArgs | TriliumForwardArgs | TriliumDayArgs | ServeArgs | ParseError {
  const [command, ...rest] = argv;
  if (!command) return { error: USAGE };
  const commands = ['scan', 'scan-trilium', 'open-trilium', 'day', 'forward', 'serve'];
  if (!commands.includes(command)) {
    return { error: `unknown command "${command}" (expected: ${commands.join(' | ')})` };
  }
  if (command === 'forward') return parseForward(rest);
  if (command === 'day') return parseDay(rest);

  let vault: string | undefined;
  let db = DEFAULT_DB;
  let port = DEFAULT_PORT;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--db' && (command === 'scan' || command === 'scan-trilium')) {
      const v = rest[++i];
      if (!v) return { error: '--db requires a path' };
      db = v;
    } else if (a === '--port' && command === 'serve') {
      const v = rest[++i];
      if (!v || Number.isNaN(Number(v))) return { error: '--port requires a number' };
      port = Number(v);
    } else if (!vault) {
      vault = a;
    } else {
      return { error: `unexpected argument "${a}"` };
    }
  }
  if (command === 'scan-trilium' || command === 'open-trilium') {
    if (!vault) return { error: `${command} requires a Trilium URL` };
    return command === 'scan-trilium' ? { command, url: vault, db } : { command, url: vault };
  }
  if (!vault) return { error: `${command} requires a vault path` };
  return command === 'scan' ? { command: 'scan', vault, db } : { command: 'serve', vault, port };
}

/** The period flag shared by `day` and `add`: exactly one of --date, --week, --month. */
export function periodFromFlags(v: { date?: string; week?: string; month?: string }): { period: PeriodKind; key: string } | ParseError {
  const given = (['day', 'week', 'month'] as const).filter((p) => v[{ day: 'date', week: 'week', month: 'month' }[p] as 'date'] !== undefined);
  if (given.length !== 1) return { error: 'give exactly one of --date YYYY-MM-DD, --week YYYY-Www, --month YYYY-MM' };
  const period = given[0]!;
  const key = v[{ day: 'date', week: 'week', month: 'month' }[period] as 'date']!;
  if (!PERIODS[period].pattern.test(key)) return { error: `--${period === 'day' ? 'date' : period} must be ${PERIODS[period].shape}` };
  return { period, key };
}

function parseDay(rest: string[]): TriliumDayArgs | ParseError {
  let url: string | undefined;
  const v: { date?: string; week?: string; month?: string } = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--date' || a === '--week' || a === '--month') {
      const val = rest[++i];
      if (!val) return { error: `${a} requires a value` };
      v[a.slice(2) as 'date'] = val;
    } else if (!url && !a.startsWith('--')) url = a;
    else return { error: `unexpected argument "${a}"` };
  }
  if (!url) return { error: 'day requires a Trilium URL' };
  const p = periodFromFlags(v);
  if ('error' in p) return p;
  return { command: 'day', url, ...p };
}

function parseForward(rest: string[]): TriliumForwardArgs | ParseError {
  let url: string | undefined;
  const v: { note?: string; item?: string; to?: string; batch?: string } = {};
  let dryRun = false;
  let html = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const key = a === '--note' ? 'note' : a === '--item' ? 'item' : a === '--to' ? 'to' : a === '--batch' ? 'batch' : null;
    if (key) {
      const val = rest[++i];
      if (!val) return { error: `${a} requires a value` };
      v[key] = val;
    } else if (a === '--dry-run') dryRun = true;
    else if (a === '--html') html = true;
    else if (!url && !a.startsWith('--')) url = a;
    else return { error: `unexpected argument "${a}"` };
  }
  if (!url) return { error: 'forward requires a Trilium URL' };
  if (html && !dryRun) return { error: '--html only applies with --dry-run' };
  const single = v.note !== undefined || v.item !== undefined || v.to !== undefined;
  if (v.batch !== undefined) {
    if (single) return { error: '--batch cannot be combined with --note/--item/--to' };
    return { command: 'forward', url, item: null, batch: v.batch, dryRun, html };
  }
  if (!v.note || !v.item || !v.to) return { error: FORWARD_USAGE };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.to)) return { error: '--to must be YYYY-MM-DD' };
  return { command: 'forward', url, item: { noteId: v.note, listItemId: v.item, to: v.to }, batch: null, dryRun, html };
}

export function runScan(
  args: { vault: string; db: string },
  now: Date = new Date(),
): { output: string; exitCode: number } {
  const vault = resolve(args.vault);
  if (!existsSync(vault) || !statSync(vault).isDirectory()) {
    return { output: `Vault not found: ${args.vault}`, exitCode: 2 };
  }

  const started = Date.now();
  const result = scanVault(vault, DEFAULT_CONFIG, now);
  writeIndex(args.db, result, Math.floor(started / 1000));
  const elapsed = Date.now() - started;

  const lines = [
    formatReport(result.report, args.vault),
    `  Index:    ${args.db} (${elapsed} ms)`,
  ];
  return { output: lines.join('\n'), exitCode: 0 };
}

/** Read-only scan of a Trilium Journal over ETAPI. `api` is injectable for tests. */
export async function runTriliumScan(
  args: { url: string; db: string },
  token: string | undefined,
  now: Date = new Date(),
  api?: Etapi,
): Promise<{ output: string; exitCode: number }> {
  if (!api && !token) return { output: 'TRILIUM_ETAPI_TOKEN is not set', exitCode: 2 };
  const started = Date.now();
  const load = await loadJournal(api ?? etapiClient(args.url, token!));
  const result = scanDocs(load.docs, TRILIUM_CONFIG, now);
  writeIndex(args.db, result, Math.floor(started / 1000));
  const elapsed = Date.now() - started;

  const { protected: prot, brief, nonText } = load.skipped;
  const lines = [
    formatReport(result.report, args.url),
    `  Skipped:  ${prot} protected, ${brief} morning brief, ${nonText} non-text notes`,
    `  Index:    ${args.db} (${elapsed} ms)`,
  ];
  return { output: lines.join('\n'), exitCode: 0 };
}

/** Every live Journal task as JSON, with its note id and period. Read-only; no index written. */
export async function runTriliumOpen(
  args: { url: string },
  token: string | undefined,
  now: Date = new Date(),
  api?: Etapi,
): Promise<{ output: string; exitCode: number }> {
  if (!api && !token) return { output: 'TRILIUM_ETAPI_TOKEN is not set', exitCode: 2 };
  const load = await loadJournal(api ?? etapiClient(args.url, token!));
  const result = scanDocs(load.docs, TRILIUM_CONFIG, now);
  const output = { scanned: now.toISOString(), tasks: openTasks(load.docs, result), suggested: suggestedTasks(load.docs, now) };
  return { output: JSON.stringify(output, null, 2), exitCode: 0 };
}

/** One day, week or month note as a plan (JSON). Read-only; a missing note gives `noteId: null`. */
export async function runTriliumDay(
  args: Pick<TriliumDayArgs, 'url' | 'period' | 'key'>,
  token: string | undefined,
  now: Date = new Date(),
  api?: Etapi,
): Promise<{ output: string; exitCode: number }> {
  if (!api && !token) return { output: 'TRILIUM_ETAPI_TOKEN is not set', exitCode: 2 };
  const view = await readPlan(api ?? etapiClient(args.url, token!), args.period, args.key, now);
  return { output: JSON.stringify(view, null, 2), exitCode: 0 };
}

/** What differs between two HTML strings: the tags/text between their common head and tail. */
export function diffSummary(before: string, after: string): { removed: string; added: string } {
  const a = before.split(/(?=<)/);
  const b = after.split(/(?=<)/);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { removed: a.slice(head, a.length - tail).join(''), added: b.slice(head, b.length - tail).join('') };
}

/**
 * Forward tasks between Trilium day notes. One JSON result per item; with
 * `dryRun` nothing is written and each note's change is shown as a diff summary
 * (or full before/after HTML with `html`). Exit 1 if any item failed.
 * `readBatch` supplies the batch JSON text (file or stdin); `api` is injectable.
 */
export async function runTriliumForward(
  args: Pick<TriliumForwardArgs, 'url' | 'item' | 'batch' | 'dryRun' | 'html'>,
  token: string | undefined,
  readBatch: (source: string) => Promise<string>,
  api?: Etapi,
): Promise<{ output: string; exitCode: number }> {
  if (!api && !token) return { output: 'TRILIUM_ETAPI_TOKEN is not set', exitCode: 2 };
  let requests: ForwardRequest[];
  if (args.item) requests = [args.item];
  else {
    try {
      const parsed: unknown = JSON.parse(await readBatch(args.batch ?? '-'));
      if (!Array.isArray(parsed)) throw new Error('expected a JSON list');
      requests = parsed as ForwardRequest[];
    } catch (e) {
      return { output: `bad batch input: ${e instanceof Error ? e.message : String(e)}`, exitCode: 2 };
    }
  }
  const results = await forwardTasks(api ?? etapiClient(args.url, token!), requests, { dryRun: args.dryRun });
  const shown = results.map((r) => presentResult(r, args.html));
  return { output: JSON.stringify(shown, null, 2), exitCode: results.some((r) => r.status === 'failed') ? 1 : 0 };
}

function presentResult(r: ForwardResult, html: boolean): unknown {
  if (r.status !== 'moved' || !r.changes) return r;
  const changes = r.changes.map((c) => {
    if (c.before === undefined || c.after === undefined) return c;
    if (html) return c;
    const { before, after, ...rest } = c;
    return { ...rest, ...(c.unchanged ? {} : diffSummary(before, after)) };
  });
  return { ...r, changes };
}
