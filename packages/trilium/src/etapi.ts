// Minimal read-only ETAPI client: search, note metadata, note content. Nothing
// here can write. The token travels only in the Authorization header.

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
  };
}

export function label(note: EtapiNote, name: string): string | undefined {
  return note.attributes.find((a) => a.type === 'label' && a.name === name)?.value;
}
