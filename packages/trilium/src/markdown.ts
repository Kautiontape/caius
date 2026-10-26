// Trilium text-note HTML → the markdown lines `@caius/core` parses.
//
// Mirrors the Trilium fork's own export rule (trilium-core export/markdown.ts,
// buildListItemFilter): a todo-list item's `data-trilium-task-state` picks its
// symbol, otherwise the checkbox does. Two differences, both for the parser's
// sake: text is not markdown-escaped (a literal `[>]` typed into a plain list
// stays a task marker, and `~`/`!` tokens stay tokens), and a nested list sits
// directly under its parent line with no blank line between.

import TurndownService from 'turndown';

/** Task state id (the `stateId` label) → its single-character markdown symbol. */
export type StateSymbols = ReadonlyMap<string, string>;

/** The fork's seeded custom states; used when the live `_taskStates` can't be read. */
export const DEFAULT_STATE_SYMBOLS: StateSymbols = new Map([
  ['doing', '/'],
  ['maybe', '?'],
  ['cancelled', '-'],
]);

const INDENT = '    '; // matches DEFAULT_CONFIG.indent.tab_width

export function htmlToMarkdown(html: string, states: StateSymbols = DEFAULT_STATE_SYMBOLS): string {
  const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-' });
  td.escape = (text: string) => text;

  td.addRule('listItem', {
    filter: 'li',
    replacement(content, node) {
      const li = node as HTMLElement;
      const parent = li.parentNode as HTMLElement | null;
      const body = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '')
        .replace(/\n{2,}/g, '\n')
        .replace(/\n/g, `\n${INDENT}`);

      let prefix = '- ';
      if (parent?.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start') ?? 1);
        prefix = `${start + Array.prototype.indexOf.call(parent.children, li)}. `;
      } else if (/\btodo-list\b/.test(parent?.getAttribute('class') ?? '')) {
        const state = li.getAttribute('data-trilium-task-state');
        const symbol = state ? states.get(state) : undefined;
        if (symbol) prefix = `- [${symbol}] `;
        else prefix = ownCheckboxChecked(li) ? '- [x] ' : '- [ ] ';
      }
      return `${prefix}${body}\n`;
    },
  });

  // A list directly inside a list item: no blank lines around it.
  td.addRule('nestedList', {
    filter: (node) => (node.nodeName === 'UL' || node.nodeName === 'OL') && node.parentNode?.nodeName === 'LI',
    replacement: (content) => `\n${content.replace(/\n+$/, '')}`,
  });

  return td.turndown(html);
}

/** The item's own checkbox (in its label), not one in a nested sub-list. */
function ownCheckboxChecked(li: HTMLElement): boolean {
  for (const child of Array.from(li.children)) {
    if (child.nodeName !== 'LABEL') continue;
    const input = child.querySelector('input[type=checkbox]');
    return input?.hasAttribute('checked') ?? false;
  }
  return false;
}
