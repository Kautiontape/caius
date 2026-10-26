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
  addTasks,
  acceptTasks,
  dismissTasks,
  setStates,
  type AddRequest,
  type AcceptRequest,
  type ItemRequest,
  type StateAction,
  suggestedTasks,
  PERIODS,
  TRILIUM_CONFIG,
  type PeriodKind,
  type Etapi,
  type PlanEtapi,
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

export type PlanWriteCommand = 'add' | 'accept' | 'dismiss' | 'done' | 'start' | 'drop';

export interface TriliumPlanWriteArgs {
  command: PlanWriteCommand;
  url: string;
  /** One request from the flags; null when --batch is used. */
  item: AddRequest | AcceptRequest | ItemRequest | null;
  /** File path, or '-' for stdin, holding a JSON list of requests. */
  batch: string | null;
  dryRun: boolean;
  html: boolean;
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
  'caius add <url> (--date D | --week W | --month M) (--section NAME | --critical | --suggested) --text TEXT [--source KEY_OR_URL] [--est 30m]  |  ' +
  'caius accept <url> --note N --item I (--section NAME | --critical) [--position K]  |  caius dismiss <url> --note N --item I  |  ' +
  'caius done|start <url> --note N --item I  |  caius drop <url> --note N --item I --reason TEXT  (all: [--batch <file|->] [--dry-run [--html]])  |  ' +
  'caius forward <url> (--note <id> --item <listItemId> --to YYYY-MM-DD | --batch <file|->) [--dry-run [--html]]  |  caius serve <vault> [--port <n>]';

const FORWARD_USAGE = 'forward needs --note <id> --item <listItemId> --to YYYY-MM-DD, or --batch <file|->';

export function parseArgs(
  argv: string[],
): ScanArgs | TriliumScanArgs | TriliumOpenArgs | TriliumForwardArgs | TriliumDayArgs | TriliumPlanWriteArgs | ServeArgs | ParseError {
  const [command, ...rest] = argv;
  if (!command) return { error: USAGE };
  const writes = ['add', 'accept', 'dismiss', 'done', 'start', 'drop'];
  const commands = ['scan', 'scan-trilium', 'open-trilium', 'day', 'forward', ...writes, 'serve'];
  if (!commands.includes(command)) {
    return { error: `unknown command "${command}" (expected: ${commands.join(' | ')})` };
  }
  if (command === 'forward') return parseForward(rest);
  if (command === 'day') return parseDay(rest);
  if (writes.includes(command)) return parsePlanWrite(command as PlanWriteCommand, rest);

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

const PLAN_VALUE_FLAGS: Record<string, string> = {
  '--note': 'noteId', '--item': 'listItemId', '--date': 'date', '--week': 'week', '--month': 'month', '--section': 'section',
  '--text': 'text', '--source': 'source', '--est': 'est', '--position': 'position', '--reason': 'reason', '--batch': 'batch',
};
const PLAN_BOOL_FLAGS: Record<string, string> = { '--critical': 'critical', '--suggested': 'suggested', '--dry-run': 'dryRun', '--html': 'html' };
const PLAN_ALLOWED: Record<PlanWriteCommand, string[]> = {
  add: ['date', 'week', 'month', 'section', 'critical', 'suggested', 'text', 'source', 'est'],
  accept: ['noteId', 'listItemId', 'section', 'critical', 'position'],
  dismiss: ['noteId', 'listItemId'],
  done: ['noteId', 'listItemId'],
  start: ['noteId', 'listItemId'],
  drop: ['noteId', 'listItemId', 'reason'],
};

function parsePlanWrite(command: PlanWriteCommand, rest: string[]): TriliumPlanWriteArgs | ParseError {
  let url: string | undefined;
  const v: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (PLAN_VALUE_FLAGS[a]) {
      const val = rest[++i];
      if (val === undefined) return { error: `${a} requires a value` };
      v[PLAN_VALUE_FLAGS[a]!] = val;
    } else if (PLAN_BOOL_FLAGS[a]) v[PLAN_BOOL_FLAGS[a]!] = true;
    else if (!url && !a.startsWith('--')) url = a;
    else return { error: `unexpected argument "${a}"` };
  }
  if (!url) return { error: `${command} requires a Trilium URL` };
  const dryRun = v.dryRun === true;
  const html = v.html === true;
  if (html && !dryRun) return { error: '--html only applies with --dry-run' };
  const fields = Object.keys(v).filter((k) => !['dryRun', 'html', 'batch'].includes(k));
  if (v.batch !== undefined) {
    if (fields.length) return { error: '--batch cannot be combined with other request options' };
    return { command, url, item: null, batch: v.batch as string, dryRun, html };
  }
  const bad = fields.find((k) => !PLAN_ALLOWED[command].includes(k));
  if (bad) return { error: `${command} does not take --${bad === 'noteId' ? 'note' : bad === 'listItemId' ? 'item' : bad}` };
  let item: AddRequest | AcceptRequest | ItemRequest;
  if (command === 'add') {
    const p = periodFromFlags(v as { date?: string });
    if ('error' in p) return p;
    if (typeof v.text !== 'string' || !v.text.trim()) return { error: 'add needs --text' };
    if ([v.section !== undefined, v.critical === true, v.suggested === true].filter(Boolean).length !== 1) {
      return { error: 'add needs exactly one of --section NAME, --critical, --suggested' };
    }
    item = { [({ day: 'date', week: 'week', month: 'month' } as const)[p.period]]: p.key, text: v.text } as unknown as AddRequest;
    for (const k of ['section', 'critical', 'suggested', 'source', 'est'] as const) if (v[k] !== undefined) (item as unknown as Record<string, unknown>)[k] = v[k];
  } else {
    if (typeof v.noteId !== 'string' || typeof v.listItemId !== 'string') return { error: `${command} needs --note <id> --item <listItemId>, or --batch <file|->` };
    item = { noteId: v.noteId, listItemId: v.listItemId };
    if (command === 'accept') {
      if ([v.section !== undefined, v.critical === true].filter(Boolean).length !== 1) return { error: 'accept needs exactly one of --section NAME, --critical' };
      if (v.section !== undefined) (item as AcceptRequest).section = v.section as string;
      if (v.critical) (item as AcceptRequest).critical = true;
      if (v.position !== undefined) {
        const k = Number(v.position);
        if (!Number.isInteger(k) || k < 1) return { error: '--position must be 1 or more' };
        (item as AcceptRequest).position = k;
      }
    }
    if (command === 'drop') {
      if (typeof v.reason !== 'string' || !v.reason.trim()) return { error: 'drop needs --reason TEXT' };
      (item as ItemRequest).reason = v.reason;
    }
  }
  return { command, url, item, batch: null, dryRun, html };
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

/**
 * Run one of the planning writes (add, accept, dismiss, done, start, drop) for one request
 * or a JSON batch. Same output and exit codes as `forward`.
 */
export async function runTriliumPlanWrite(
  args: Pick<TriliumPlanWriteArgs, 'command' | 'url' | 'item' | 'batch' | 'dryRun' | 'html'>,
  token: string | undefined,
  readBatch: (source: string) => Promise<string>,
  api?: PlanEtapi,
  now: Date = new Date(),
): Promise<{ output: string; exitCode: number }> {
  if (!api && !token) return { output: 'TRILIUM_ETAPI_TOKEN is not set', exitCode: 2 };
  let requests: unknown[];
  if (args.item) requests = [args.item];
  else {
    try {
      const parsed: unknown = JSON.parse(await readBatch(args.batch ?? '-'));
      if (!Array.isArray(parsed)) throw new Error('expected a JSON list');
      requests = parsed;
    } catch (e) {
      return { output: `bad batch input: ${e instanceof Error ? e.message : String(e)}`, exitCode: 2 };
    }
  }
  const client = api ?? etapiClient(args.url, token!);
  const opts = { dryRun: args.dryRun };
  const c = args.command;
  const results: { status: string }[] =
    c === 'add' ? await addTasks(client, requests as AddRequest[], { ...opts, now })
    : c === 'accept' ? await acceptTasks(client, requests as AcceptRequest[], opts)
    : c === 'dismiss' ? await dismissTasks(client, requests as ItemRequest[], opts)
    : await setStates(client, c as StateAction, requests as ItemRequest[], opts);
  const shown = results.map((r) => presentResult(r as ForwardResult, args.html));
  return { output: JSON.stringify(shown, null, 2), exitCode: results.some((r) => r.status === 'failed') ? 1 : 0 };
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
  if (!('changes' in r) || !r.changes) return r;
  const changes = r.changes.map((c) => {
    if (c.before === undefined || c.after === undefined) return c;
    if (html) return c;
    const { before, after, ...rest } = c;
    return { ...rest, ...(c.unchanged ? {} : diffSummary(before, after)) };
  });
  return { ...r, changes };
}
