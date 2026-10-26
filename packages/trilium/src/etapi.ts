// Minimal ETAPI client: search, note metadata, note content, and two writes used
// only by `forward`: putContent (raw HTML, stored as-is) and calendarDay (which
// creates the day note from the Journal template if it's missing). The token
// travels only in the Authorization header.

export interface EtapiAttribute {
  type: 'label' | 'relation';
  name: string;
  value: string;
}

export interface EtapiNote {
  noteId: string;
  title: string;
  type: string;
  isProtected: boolean;
  parentNoteIds: string[];
  childNoteIds: string[];
  attributes: EtapiAttribute[];
  utcDateModified: string;
}

export interface Etapi {
  search(query: string, ancestorNoteId?: string): Promise<EtapiNote[]>;
  note(noteId: string): Promise<EtapiNote>;
  content(noteId: string): Promise<string>;
  /** Replace a note's content with raw HTML (no markdown conversion). */
  putContent(noteId: string, html: string): Promise<void>;
  /** The day note for YYYY-MM-DD; Trilium creates it if it doesn't exist yet. */
  calendarDay(date: string): Promise<EtapiNote>;
}

export function etapiClient(baseUrl: string, token: string): Etapi {
  const root = `${baseUrl.replace(/\/+$/, '')}/etapi`;
  const get = async (path: string): Promise<Response> => {
    const res = await fetch(`${root}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`ETAPI ${path.split('?')[0]}: HTTP ${res.status}`);
    return res;
  };
  return {
    async search(query, ancestorNoteId) {
      const params = new URLSearchParams({ search: query, fastSearch: 'true' });
      if (ancestorNoteId) params.set('ancestorNoteId', ancestorNoteId);
      const body = (await (await get(`/notes?${params}`)).json()) as { results: EtapiNote[] };
      return body.results;
    },
    async note(noteId) {
      return (await (await get(`/notes/${encodeURIComponent(noteId)}`)).json()) as EtapiNote;
    },
    async content(noteId) {
      return (await get(`/notes/${encodeURIComponent(noteId)}/content`)).text();
    },
    async putContent(noteId, html) {
      const path = `/notes/${encodeURIComponent(noteId)}/content`;
      const res = await fetch(`${root}${path}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html; charset=utf-8' },
        body: html,
      });
      if (!res.ok) throw new Error(`ETAPI PUT /notes/:id/content: HTTP ${res.status}`);
    },
    async calendarDay(date) {
      return (await (await get(`/calendar/days/${encodeURIComponent(date)}`)).json()) as EtapiNote;
    },
  };
}

export function label(note: EtapiNote, name: string): string | undefined {
  return note.attributes.find((a) => a.type === 'label' && a.name === name)?.value;
}
