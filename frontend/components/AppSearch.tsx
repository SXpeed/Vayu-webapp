import React, { useMemo, useState } from 'react';
import { BookOpen, FileText, Image, Inbox, Library, Search, Users } from 'lucide-react';
import { HIT_GROUP, searchAll, type Hit, type HitKind, type SearchData } from '../appSearch';
import type { ViewState } from '../types';
import { Sheet } from './Sheet';

/** Anything in the app can ask for the search box (sidebar, More sheet). */
export const SEARCH_EVENT = 'vayu:search';
export const openAppSearch = () => globalThis.dispatchEvent(new Event(SEARCH_EVENT));

const ICON: Record<HitKind, React.ElementType> = { artwork: Image, contact: Users, inquiry: Inbox, invoice: FileText, collection: Library, catalog: BookOpen };

/** One box over inventory, contacts, inquiries, bills, collections and catalogs. */
export const AppSearch: React.FC<{ data: SearchData; mayOpen: (view: ViewState) => boolean; onPick: (hit: Hit) => void; onClose: () => void }> = ({ data, mayOpen, onPick, onClose }) => {
    const [query, setQuery] = useState('');
    const hits = useMemo(() => searchAll(query, data, mayOpen), [query, data, mayOpen]);
    const groups = useMemo(() => {
        const by = new Map<HitKind, Hit[]>();
        for (const h of hits) by.set(h.kind, [...(by.get(h.kind) ?? []), h]);
        return [...by];
    }, [hits]);
    return (
        <Sheet label="Search" onClose={onClose} className="min-h-[60dvh] lg:min-h-0" width="lg:w-[min(36rem,92vw)]">
            <div className="sticky top-0 z-10 bg-inherit rounded-t-3xl px-4 pt-4 pb-3">
                <label className="flex items-center gap-2 neu-inset rounded-full px-4 h-12">
                    <Search size={18} aria-hidden="true" className="text-[var(--neu-text-dim)] shrink-0" />
                    <span className="sr-only">Search everything</span>
                    <input autoFocus type="search" enterKeyHint="search" value={query} onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && hits[0]) onPick(hits[0]); }}
                        placeholder="Search everything" className="flex-1 min-w-0 bg-transparent outline-none" />
                </label>
            </div>
            <div className="px-2 pb-3">
                {!query.trim() && <p className="px-3 py-6 text-center text-[13px] text-[var(--neu-text-dim)]">Pieces, people, inquiries, bills, collections and catalogs.</p>}
                {query.trim() && !hits.length && <p className="px-3 py-6 text-center text-[13px] text-[var(--neu-text-dim)]">Nothing matches “{query.trim()}”.</p>}
                {groups.map(([kind, list]) => {
                    const Icon = ICON[kind];
                    return (
                        <section key={kind} className="mb-2">
                            <h2 className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--neu-text-dim)]">{HIT_GROUP[kind]}</h2>
                            <ul>
                                {list.map(h => (
                                    <li key={h.id}>
                                        <button type="button" onClick={() => onPick(h)}
                                            className="w-full min-h-[52px] flex items-center gap-3 px-3 py-2 rounded-xl text-left hover:bg-[var(--ink-hover)] focus-visible:bg-[var(--ink-hover)]">
                                            <Icon size={18} aria-hidden="true" className="shrink-0 text-[var(--neu-text-dim)]" />
                                            <span className="min-w-0">
                                                <span className="block truncate text-[14px] font-medium">{h.title}</span>
                                                {h.detail && <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{h.detail}</span>}
                                            </span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    );
                })}
            </div>
        </Sheet>
    );
};
