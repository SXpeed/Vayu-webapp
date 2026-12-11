// App-wide search: one box over the records already on the device.

import type { Artwork, Catalog, Collection, Contact, Inquiry, Invoice, ViewState } from './types';

export type HitKind = 'artwork' | 'contact' | 'inquiry' | 'invoice' | 'collection' | 'catalog';

export interface Hit {
    kind: HitKind;
    id: string;
    title: string;
    detail: string;
}

export interface SearchData {
    artworks: readonly Artwork[];
    contacts: readonly Contact[];
    inquiries: readonly Inquiry[];
    invoices: readonly Invoice[];
    collections: readonly Collection[];
    catalogs: readonly Catalog[];
}

/** The screen each kind of record lives on (for role checks and opening it). */
export const HIT_VIEW: Record<HitKind, ViewState> = {
    artwork: 'artworks', contact: 'contacts', inquiry: 'inquiry', invoice: 'invoice', collection: 'collections', catalog: 'catalogs',
};

export const HIT_GROUP: Record<HitKind, string> = {
    artwork: 'Inventory', contact: 'Contacts', inquiry: 'Inquiries', invoice: 'Billing', collection: 'Collections', catalog: 'Catalogs',
};

/** Lower case, accents and spacing removed, so "Meera  Kapoor" finds "meera kapoor" and digits find "98200 12345". */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const digits = (s: string) => s.replace(/\D/g, '');

/** Every word typed appears somewhere in the record (phone numbers also match without spaces). */
function matches(words: string[], fields: (string | undefined)[]): boolean {
    const text = fold(fields.filter(Boolean).join(' '));
    const nums = digits(text);
    return words.every(w => text.includes(w) || (digits(w).length >= 3 && digits(w) === w.replace(/\s/g, '') && nums.includes(digits(w))));
}

/** Up to `per` matches of each kind the person may open, in a fixed order. */
export function searchAll(query: string, data: SearchData, mayOpen: (view: ViewState) => boolean, per = 6): Hit[] {
    const words = fold(query).split(' ').filter(Boolean);
    if (!words.length) return [];
    const out: Hit[] = [];
    const add = <T,>(kind: HitKind, list: readonly T[], fields: (x: T) => (string | undefined)[], hit: (x: T) => Omit<Hit, 'kind'>) => {
        if (!mayOpen(HIT_VIEW[kind])) return;
        let n = 0;
        for (const x of list) {
            if (n >= per) break;
            if (matches(words, fields(x))) { out.push({ kind, ...hit(x) }); n++; }
        }
    };
    add('artwork', data.artworks, a => [a.title, a.artist, a.customId, a.medium, a.location],
        a => ({ id: a.id, title: a.title || 'Untitled', detail: [a.artist, a.customId, a.status].filter(Boolean).join(' · ') }));
    add('contact', data.contacts, c => [c.name, c.phone, c.email, ...(c.phones ?? []), ...(c.emails ?? [])],
        c => ({ id: c.id, title: c.name || c.phone, detail: [c.phone, c.email].filter(Boolean).join(' · ') }));
    add('inquiry', data.inquiries, i => [i.customerName, i.customerPhone, i.customerEmail, i.inquiryNumber, i.notes],
        i => ({ id: i.id, title: i.customerName || i.inquiryNumber, detail: [i.inquiryNumber, i.status].filter(Boolean).join(' · ') }));
    add('invoice', data.invoices, d => [d.number, d.party?.name, d.party?.phone, d.party?.gstin],
        d => ({ id: d.id, title: d.number || 'Draft', detail: [d.party?.name, d.status].filter(Boolean).join(' · ') }));
    add('collection', data.collections, c => [c.name, c.description], c => ({ id: c.id, title: c.name, detail: `${c.artworkIds.length} pieces` }));
    add('catalog', data.catalogs, c => [c.name, c.description], c => ({ id: c.id, title: c.name, detail: `${c.artworkIds.length} pieces` }));
    return out;
}
