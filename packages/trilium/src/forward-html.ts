// Pure HTML transforms for forwarding a task between Trilium day notes.
//
// Day notes are CKEditor HTML, so a forward edits that HTML directly (never a
// markdown round trip). node-html-parser finds elements and gives each its
// source range; every change is then spliced into the original string, so all
// markup we don't touch stays byte-for-byte as Trilium stored it.

import { randomBytes } from 'node:crypto';
import { parse, HTMLElement } from 'node-html-parser';
import type { StateSymbols } from './markdown.js';

export type ItemProblem = 'not_found' | 'not_live' | 'already_moved';

export interface MarkOptions {
  /** Note id of the day the task moves to (the reference link points here). */
  targetNoteId: string;
  /** Link text, e.g. "Tuesday 27" (see dayLabel). */
  targetLabel: string;
  states: StateSymbols;
  /** The Rescheduled state's id and title; Shawn's are `_rescheduled` / "Rescheduled". */
  stateId?: string;
  stateTitle?: string;
}

export interface CopyOptions {
  sourceNoteId: string;
  /** Link text for the "from …" back link, e.g. "Monday 26". */
  sourceLabel: string;
  states: StateSymbols;
  newId?: () => string;
}

export type MarkResult = { ok: true; html: string } | { ok: false; reason: ItemProblem; scheduledTo: string[] };
export type InsertResult =
  | { ok: true; html: string; section: string | null }
  | { ok: false; reason: ItemProblem; scheduledTo: string[] };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_STATE_ID = '_rescheduled';
const DEFAULT_STATE_TITLE = 'Rescheduled';
const NEW_SECTION = '<h2>☑️ Tasks</h2>';

/** "2026-10-27" → "Tuesday 27". */
export function dayLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

export function newListItemId(): string {
  return `e${randomBytes(16).toString('hex')}`;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function apply(html: string, edits: Edit[]): string {
  let out = html;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

const elements = (el: HTMLElement): HTMLElement[] => el.childNodes.filter((n): n is HTMLElement => n instanceof HTMLElement);
const isHeading = (el: HTMLElement) => /^H[1-6]$/.test(el.tagName);
const isTodoList = (el: HTMLElement) => el.tagName === 'UL' && el.classList.contains('todo-list');
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

function findItem(root: HTMLElement, id: string): HTMLElement | undefined {
  return root.querySelectorAll('li').find((li) => li.getAttribute('data-list-item-id') === id);
}

function ownLabel(li: HTMLElement): HTMLElement | undefined {
  return elements(li).find((c) => c.tagName === 'LABEL');
}

function descriptionOf(li: HTMLElement): HTMLElement | undefined {
  return ownLabel(li)?.querySelector('span.todo-list__label__description') ?? undefined;
}

function isTask(li: HTMLElement): boolean {
  const parent = li.parentNode;
  return parent instanceof HTMLElement && isTodoList(parent) && !!ownLabel(li)?.querySelector('input[type=checkbox]');
}

/** Open or in progress: no state and unchecked, or a state whose symbol is ` ` or `/`. */
function isLive(li: HTMLElement, states: StateSymbols): boolean {
  if (!isTask(li)) return false;
  const state = li.getAttribute('data-trilium-task-state');
  if (state) {
    const symbol = states.get(state);
    return symbol === ' ' || symbol === '/';
  }
  return !ownLabel(li)!.querySelector('input[type=checkbox]')!.hasAttribute('checked');
}

/** Note ids the item's trailing "scheduled …" reference links point at. */
function scheduledTo(li: HTMLElement): string[] {
  const span = descriptionOf(li);
  if (!span) return [];
  return span
    .querySelectorAll('em a.reference-link')
    .map((a) => /^#root\/([^/?#]+)$/.exec(a.getAttribute('href') ?? '')?.[1])
    .filter((x): x is string => !!x);
}

/** The heading text above the item's top-level block, or null before any heading. */
function sectionOf(root: HTMLElement, li: HTMLElement): string | null {
  let top: HTMLElement = li;
  while (top.parentNode && top.parentNode !== root) top = top.parentNode as HTMLElement;
  const siblings = elements(root);
  for (let i = siblings.indexOf(top) - 1; i >= 0; i--) {
    if (isHeading(siblings[i]!)) return siblings[i]!.text.replace(/\s+/g, ' ').trim();
  }
  return null;
}

const attrRe = (name: string) => new RegExp(`\\s+${name}(?:=(?:"[^"]*"|'[^']*'|[^\\s>]+))?(?=[\\s>/])`);

/** Rewrite an `<li …>` open tag: optionally a new id, and the state/title attributes. */
function rewriteOpenTag(
  html: string,
  li: HTMLElement,
  change: { id?: string; state?: { id: string; title: string } | null },
): Edit {
  const start = li.range[0];
  const end = html.indexOf('>', start + 3 + li.rawAttrs.length) + 1;
  let tag = html.slice(start, end);
  if (change.state !== undefined) tag = tag.replace(attrRe('data-trilium-task-state'), '').replace(attrRe('title'), '');
  const extra = change.state ? ` data-trilium-task-state="${change.state.id}" title="${change.state.title}"` : '';
  tag = tag.replace(attrRe('data-list-item-id'), (m) => (change.id ? ` data-list-item-id="${change.id}"` : m) + extra);
  return { start, end, text: tag };
}

/** Set (or clear) the checked attribute on the item's own checkbox. */
function checkboxEdit(html: string, li: HTMLElement, checked: boolean): Edit | null {
  const input = ownLabel(li)?.querySelector('input[type=checkbox]');
  if (!input) return null;
  const [start, end] = input.range;
  const tag = html.slice(start, end);
  const has = /\schecked(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=[\s>/])/.test(tag);
  if (checked === has) return null;
  const text = checked
    ? tag.replace(/(type=(?:"checkbox"|'checkbox'|checkbox))/, '$1 checked="checked"')
    : tag.replace(/\schecked(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=[\s>/])/, '');
  return { start, end, text };
}

function spanEnd(html: string, span: HTMLElement): number {
  const at = span.range[1] - '</span>'.length;
  if (html.slice(at, span.range[1]) !== '</span>') throw new Error('unexpected markup after task text');
  return at;
}

const refLink = (noteId: string, label: string) => `<a class="reference-link" href="#root/${noteId}">${label}</a>`;

function liveDescendants(li: HTMLElement, states: StateSymbols): HTMLElement[] {
  return li.querySelectorAll('li').filter((d) => d !== li && isLive(d, states));
}

/** Check the lookup shared by both transforms; returns the item or why it can't move. */
function lookup(
  root: HTMLElement,
  id: string,
  states: StateSymbols,
  stateId: string,
): { li: HTMLElement } | { reason: ItemProblem; scheduledTo: string[] } {
  const li = findItem(root, id);
  if (!li) return { reason: 'not_found', scheduledTo: [] };
  if (li.getAttribute('data-trilium-task-state') === stateId) return { reason: 'already_moved', scheduledTo: scheduledTo(li) };
  if (!isLive(li, states)) return { reason: 'not_live', scheduledTo: [] };
  return { li };
}

/** What a caller needs to know about an item without changing anything. */
export function inspectItem(
  html: string,
  id: string,
  states: StateSymbols,
  stateId = DEFAULT_STATE_ID,
): { ok: true; text: string; section: string | null } | { ok: false; reason: ItemProblem; scheduledTo: string[] } {
  const root = parse(html, { comment: true });
  const found = lookup(root, id, states, stateId);
  if (!('li' in found)) return { ok: false, ...found };
  return { ok: true, text: descriptionOf(found.li)?.text.trim() ?? '', section: sectionOf(root, found.li) };
}

/**
 * Mark an item (and its still-live sub-items) Rescheduled: state attribute,
 * title, checked box, plus a trailing italic "scheduled Tuesday 27" note whose
 * link points at the target day.
 */
export function markRescheduled(html: string, id: string, opts: MarkOptions): MarkResult {
  const stateId = opts.stateId ?? DEFAULT_STATE_ID;
  const root = parse(html, { comment: true });
  const found = lookup(root, id, opts.states, stateId);
  if (!('li' in found)) return { ok: false, ...found };
  const { li } = found;
  const state = { id: stateId, title: opts.stateTitle ?? DEFAULT_STATE_TITLE };

  const edits: Edit[] = [];
  for (const item of [li, ...liveDescendants(li, opts.states)]) {
    edits.push(rewriteOpenTag(html, item, { state }));
    const box = checkboxEdit(html, item, true);
    if (box) edits.push(box);
  }
  const span = descriptionOf(li);
  if (span) {
    edits.push({
      start: spanEnd(html, span),
      end: spanEnd(html, span),
      text: ` <em>scheduled ${refLink(opts.targetNoteId, opts.targetLabel)}</em>`,
    });
  }
  return { ok: true, html: apply(html, edits) };
}

/** The item's HTML as a fresh open copy: new ids, no state, only open sub-items, "from …" link. */
function buildCopy(sourceHtml: string, li: HTMLElement, opts: CopyOptions): string {
  const snippet = sourceHtml.slice(li.range[0], li.range[1]);
  const copyRoot = parse(snippet, { comment: true });
  const top = elements(copyRoot)[0]!;
  const newId = opts.newId ?? newListItemId;
  const edits: Edit[] = [];

  const reset = (item: HTMLElement) => {
    edits.push(rewriteOpenTag(snippet, item, { id: newId(), state: null }));
    const box = checkboxEdit(snippet, item, false);
    if (box) edits.push(box);
    for (const list of elements(item).filter(isTodoList)) {
      const children = elements(list).filter((c) => c.tagName === 'LI');
      const kept = children.filter((c) => isLive(c, opts.states));
      if (!kept.length) {
        edits.push({ start: list.range[0], end: list.range[1], text: '' });
        continue;
      }
      for (const c of children) {
        if (kept.includes(c)) reset(c);
        else edits.push({ start: c.range[0], end: c.range[1], text: '' });
      }
    }
  };
  reset(top);

  const span = descriptionOf(top);
  if (span) {
    const at = spanEnd(snippet, span);
    edits.push({ start: at, end: at, text: ` ${refLink(opts.sourceNoteId, `from ${opts.sourceLabel}`)}` });
  }
  return apply(snippet, edits);
}

/**
 * Copy an item from the source note's HTML into the target note's HTML: under
 * the heading with the same name if the target has one, else the target's first
 * task list, else a new "☑️ Tasks" list at the end.
 */
export function insertCopy(targetHtml: string, sourceHtml: string, id: string, opts: CopyOptions & { stateId?: string }): InsertResult {
  const sourceRoot = parse(sourceHtml, { comment: true });
  const found = lookup(sourceRoot, id, opts.states, opts.stateId ?? DEFAULT_STATE_ID);
  if (!('li' in found)) return { ok: false, ...found };
  const section = sectionOf(sourceRoot, found.li);
  const item = buildCopy(sourceHtml, found.li, opts);
  return { ok: true, html: insertItem(targetHtml, item, section), section };
}

function appendToList(html: string, list: HTMLElement, item: string): string {
  const at = list.range[1] - '</ul>'.length;
  if (html.slice(at, list.range[1]) !== '</ul>') throw new Error('unexpected markup after task list');
  return html.slice(0, at) + item + html.slice(at);
}

const newList = (item: string) => `<ul class="todo-list">${item}</ul>`;

function insertItem(html: string, item: string, section: string | null): string {
  const root = parse(html, { comment: true });
  const top = elements(root);
  if (section) {
    const i = top.findIndex((e) => isHeading(e) && norm(e.text) === norm(section));
    if (i >= 0) {
      for (let j = i + 1; j < top.length && !isHeading(top[j]!); j++) {
        if (isTodoList(top[j]!)) return appendToList(html, top[j]!, item);
      }
      const at = top[i]!.range[1];
      return html.slice(0, at) + newList(item) + html.slice(at);
    }
  }
  const first = root.querySelectorAll('ul.todo-list')[0];
  if (first) return appendToList(html, first, item);
  return html + NEW_SECTION + newList(item);
}

/** True when the target already holds a copy made from this source note (a half-finished forward). */
export function hasCopy(targetHtml: string, sourceHtml: string, id: string, sourceNoteId: string): boolean {
  const source = findItem(parse(sourceHtml, { comment: true }), id);
  const sourceSpan = source && descriptionOf(source);
  if (!sourceSpan) return false;
  const body = sourceSpan.innerHTML;
  const suffix = new RegExp(`^ <a class="reference-link" href="#root/${sourceNoteId}">[^<]*</a>$`);
  return parse(targetHtml, { comment: true })
    .querySelectorAll('li')
    .some((li) => {
      const inner = descriptionOf(li)?.innerHTML;
      return inner !== undefined && inner.startsWith(body) && suffix.test(inner.slice(body.length));
    });
}
