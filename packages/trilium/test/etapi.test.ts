import { describe, it, expect, afterEach, vi } from 'vitest';
import { etapiClient, normalizeBaseUrl } from '../src/etapi.js';

afterEach(() => vi.unstubAllGlobals());

describe('base URL', () => {
  it('keeps plain http and https URLs, trims slashes, and defaults a bare host to https', () => {
    expect(normalizeBaseUrl('http://localhost:37840/')).toBe('http://localhost:37840');
    expect(normalizeBaseUrl('https://t.example')).toBe('https://t.example');
    expect(normalizeBaseUrl('t.example')).toBe('https://t.example');
  });

  it('calls the given http URL with the token in the Authorization header only', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ noteId: 'n', attributes: [] }), { status: 200 });
    });
    const api = etapiClient('http://localhost:37840', 'secret');
    await api.note('abc');
    await api.addLabel('abc', 'caiusDismissed', 'ZAP-1');
    await api.calendarWeek('2026-W44');
    expect(calls.map((c) => c.url)).toEqual([
      'http://localhost:37840/etapi/notes/abc',
      'http://localhost:37840/etapi/attributes',
      'http://localhost:37840/etapi/calendar/weeks/2026-W44',
    ]);
    expect(calls.every((c) => (c.init?.headers as Record<string, string>).Authorization === 'Bearer secret')).toBe(true);
    expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({ noteId: 'abc', type: 'label', name: 'caiusDismissed', value: 'ZAP-1', isInheritable: false });
    expect(calls.some((c) => c.url.includes('secret'))).toBe(false);
  });
});
