import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { askConfirm } from '../components/askConfirm';
import { Contact, ContactTag, Inquiry, NewContact } from '../types';
import { FullScreenPortal } from '../components/FullScreenPortal';
import { TypeDeleteDialog } from '../components/TypeDeleteDialog';
import toast from 'react-hot-toast';
import { Users, UserPlus, Trash2, X, Phone, Mail, Loader2, Edit2, Copy, Plus, Tags, CheckSquare, Square, Search, Send, FileDown, FileUp } from 'lucide-react';
import { SearchBar } from '../components/SearchBar';
import { PageRoot, PageHeader, PageBody, PrimaryIconButton, GhostIconButton, EmptyState } from '../components/ui';
import { IfCan, useAppChrome } from '../components/Layout';
import { contactService } from '../services/contactService';
import { contactWithKey, emailKey, phoneKey } from '../contactKeys';
import { useInbox } from '../hooks/useInbox';
import { realtimeService } from '../services/realtimeService';
import { currentWorkspace } from '../services/workspace';
import { handoff } from '../services/handoff';
import { saveBlobNow } from '../services/saveFile';
import { useBackClose } from '../hooks/useBackClose';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useDragSelect } from '../hooks/useDragSelect';

interface ContactsViewProps {
    contacts: Contact[];
    inquiries: Inquiry[];
    onAddContact: (contact: NewContact) => Promise<void>;
    onUpdateContact: (contact: Contact) => Promise<void>;
    onImportContacts: (list: NewContact[]) => Promise<{ imported: number; duplicates: ImportDuplicate[] }>;
    onDeleteContact: (id: string) => void;
}

type SourceFilter = 'all' | Contact['source'];
type SortOrder = 'name' | 'added' | 'contacted';

/** Rows per CSV import; the app sends them to the server 500 at a time. */
const MAX_IMPORT = 5000;

/** A CSV row the import skipped, and the contact that already has its phone or email. */
export interface ImportDuplicate { row: Contact; contactId: string }

const isNonEmptyCell = (cell: string): boolean => cell !== '';

/** Minimal CSV parser — handles quoted cells with embedded commas/newlines. */
interface CsvState { inQuotes: boolean; cell: string; row: string[]; rows: string[][] }

function endCell(st: CsvState): void {
    st.row.push(st.cell.trim());
    st.cell = '';
}

function endRow(st: CsvState): void {
    endCell(st);
    if (st.row.some(isNonEmptyCell)) st.rows.push(st.row);
    st.row = [];
}

/** A quote: inside a quoted cell a doubled quote is an escaped quote; otherwise it opens or closes quoting. */
function takeQuote(st: CsvState, next: string): number {
    if (st.inQuotes && next === '"') {
        st.cell += '"';
        return 1;
    }
    st.inQuotes = !st.inQuotes;
    return 0;
}

/** One character of the file; gives how many following characters it used too (an escaped quote, or \r\n). */
function takeChar(st: CsvState, ch: string, next: string): number {
    if (ch === '"') return takeQuote(st, next);
    if (st.inQuotes) { st.cell += ch; return 0; }
    if (ch === ',') { endCell(st); return 0; }
    if (ch === '\r' || ch === '\n') {
        endRow(st);
        return ch === '\r' && next === '\n' ? 1 : 0;
    }
    st.cell += ch;
    return 0;
}

function parseCsv(text: string): string[][] {
    const st: CsvState = { inQuotes: false, cell: '', row: [], rows: [] };
    for (let i = 0; i < text.length; i++) i += takeChar(st, text[i], text[i + 1] ?? '');
    endRow(st);
    return st.rows;
}

function csvEscape(value: string): string {
    return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

const SOURCE_LABELS: Record<Contact['source'], string> = { inquiry: 'Inquiry', manual: 'Added', import: 'Imported' };

type CsvColumnMap = { name: number; phone: number; email: number; notes: number };

/** Map CSV header labels to column indexes, falling back to Name,Phone,Email,Notes order. */
function detectCsvColumns(header: string[]): CsvColumnMap {
    const indexOf = (label: string, fallback: number) =>
        header.includes(label) ? header.indexOf(label) : fallback;
    return {
        name: indexOf('name', 0),
        phone: indexOf('phone', 1),
        email: indexOf('email', 2),
        notes: indexOf('notes', 3),
    };
}

/** Read contact rows from parsed CSV; skips the header row when present. A cell may hold several values split by ";". */
function readCsvContacts(rows: string[][]): NewContact[] {
    if (rows.length === 0) return [];
    const header = rows[0].map(c => c.toLowerCase());
    const hasHeader = header.includes('name') || header.includes('phone') || header.includes('email');
    const map = hasHeader ? detectCsvColumns(header) : { name: 0, phone: 1, email: 2, notes: 3 };
    const split = (cell: string | undefined) => (cell ?? '').split(';').map(v => v.trim()).filter(Boolean);
    const out: NewContact[] = [];
    for (let i = hasHeader ? 1 : 0; i < rows.length; i++) {
        const r = rows[i];
        const phones = split(r[map.phone]);
        const emails = split(r[map.email]);
        const name = r[map.name] || '';
        if (!name && phones.length === 0 && emails.length === 0) continue;
        out.push({ name: name || phones[0] || emails[0], phone: phones[0] ?? '', email: emails[0], phones, emails, notes: r[map.notes] || undefined, source: 'import' });
    }
    return out;
}

// Static class names, so Tailwind keeps them.
export const TAG_COLORS: Record<string, string> = {
    gray: 'bg-gray-500/15 text-gray-700 dark:text-gray-300',
    gold: 'bg-gold-500/15 text-gold-700 dark:text-gold-300',
    red: 'bg-red-500/15 text-red-700 dark:text-red-300',
    orange: 'bg-orange-500/15 text-orange-700 dark:text-orange-300',
    green: 'bg-green-500/15 text-green-700 dark:text-green-300',
    teal: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
    blue: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
    purple: 'bg-purple-500/15 text-purple-700 dark:text-purple-300',
    pink: 'bg-pink-500/15 text-pink-700 dark:text-pink-300',
};

const TagChip: React.FC<{ tag: ContactTag; onRemove?: () => void }> = ({ tag, onRemove }) => (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${TAG_COLORS[tag.color] ?? TAG_COLORS.gray}`}>
        {tag.name}
        {onRemove && (
            <button type="button" onClick={onRemove} aria-label={`Remove tag ${tag.name}`} className="-mr-1 opacity-70 hover:opacity-100">
                <X size={12} />
            </button>
        )}
    </span>
);

const phonesOf = (c: Contact) => c.phones ?? [c.phone].filter(Boolean);
const emailsOf = (c: Contact) => c.emails ?? [c.email ?? ''].filter(Boolean);
const displayName = (c: Contact) => c.name || phonesOf(c)[0] || emailsOf(c)[0] || 'No name';
/** The A–Z heading a contact files under: its first letter, or # for numbers and symbols. */
const initialOf = (c: Contact): string => {
    const ch = displayName(c).trim().charAt(0).toUpperCase();
    return /[A-Z]/.test(ch) ? ch : '#';
};
/** Up to two initials ("Abhishek Basu" → AB), so the avatars down a lettered list differ. */
const initialsOf = (c: Contact): string => {
    const words = (c.name ?? '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return initialOf(c);
    return (words[0].charAt(0) + (words.length > 1 ? words[words.length - 1].charAt(0) : '')).toUpperCase();
};
/** A steady colour per person (from their name), so a long list isn't one colour. */
const AVATAR_TINTS = ['home-tint-blue', 'home-tint-green', 'home-tint-amber', 'home-tint-rose', 'home-tint-violet', 'home-tint-teal'];
const tintOf = (c: Contact): string => {
    let h = 0;
    for (const ch of displayName(c)) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
    return AVATAR_TINTS[h % AVATAR_TINTS.length];
};
/** "1 duplicate", "3 duplicates". */
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const dateText = (at?: number) => (at ? new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error(`Couldn't copy the ${what.toLowerCase()}`));
};

const PAGE = 60;

/** Where numbers typed without a country code are from (the server uses the same). */
const country = () => currentWorkspace()?.country ?? undefined;

export const ContactsView: React.FC<ContactsViewProps> = ({ contacts, inquiries, onAddContact, onUpdateContact, onImportContacts, onDeleteContact }) => {
    const { can, navigate } = useAppChrome();
    const canEdit = can('contacts', 'edit');
    const isDesktop = useIsDesktop();
    const [searchQuery, setSearchQuery] = useState('');
    const query = useDeferredValue(searchQuery);
    const [source, setSource] = useState<SourceFilter>('all');
    const [tagFilter, setTagFilter] = useState<Set<string>>(new Set());
    const [sort, setSort] = useState<SortOrder>('name');
    const [shown, setShown] = useState(PAGE);
    // Invites hands over the person a WhatsApp conversation is with: open on them.
    const [open, setOpen] = useState<Contact | 'new' | null>(() => {
        const id = handoff.contactId;
        handoff.contactId = undefined;
        return (id && contacts.find(c => c.id === id)) || null;
    });
    const [selecting, setSelecting] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
    const [showTags, setShowTags] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [duplicates, setDuplicates] = useState<ImportDuplicate[] | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // The organisation's tags (server: /contact-tags).
    const [tags, setTags] = useState<ContactTag[]>([]);
    const loadTags = useCallback(() => {
        contactService.getTags().then(setTags).catch(() => { /* offline: tags show again once back */ });
    }, []);
    useEffect(() => {
        loadTags();
        // Someone else changed the tags, or the socket reconnected after missing some.
        return realtimeService.subscribe(event => {
            if (event.type === 'invalidate' && (event.events.length === 0 || event.events.some(e => e.entity === 'contact_tag'))) loadTags();
        });
    }, [loadTags]);
    const tagById = useMemo(() => new Map(tags.map(t => [t.id, t])), [tags]);
    const tagCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const c of contacts) for (const t of c.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
        return counts;
    }, [contacts]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        const qKey = phoneKey(q, country());
        const list = contacts.filter(c => {
            if (source !== 'all' && c.source !== source) return false;
            for (const t of tagFilter) if (!c.tags?.includes(t)) return false;
            if (!q) return true;
            return c.name.toLowerCase().includes(q)
                || phonesOf(c).some(p => p.toLowerCase().includes(q) || (qKey !== null && phoneKey(p, country()) === qKey))
                || emailsOf(c).some(e => e.toLowerCase().includes(q))
                || (c.notes ?? '').toLowerCase().includes(q)
                || SOURCE_LABELS[c.source].toLowerCase().includes(q)
                || (c.tags ?? []).some(t => tagById.get(t)?.name.toLowerCase().includes(q));
        });
        const order: Record<SortOrder, (a: Contact, b: Contact) => number> = {
            name: (a, b) => displayName(a).localeCompare(displayName(b), undefined, { sensitivity: 'base' }),
            added: (a, b) => b.createdAt - a.createdAt,
            contacted: (a, b) => (b.lastInteractionAt ?? 0) - (a.lastInteractionAt ?? 0),
        };
        return list.sort(order[sort]);
    }, [contacts, query, source, tagFilter, sort, tagById]);

    useEffect(() => setShown(PAGE), [query, source, tagFilter, sort]);

    // Long press starts selecting (editors only, like the Select button); in select mode, slide down the list to pick many.
    const dragPick = useDragSelect('contacts', {
        selecting, selected, setSelected,
        onLongPress: canEdit ? id => { setSelecting(true); setSelected(new Set([id])); } : undefined,
    });
    const toggle = (set: Set<string>, id: string) => {
        const next = new Set(set);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    };

    const bulkTag = async (tagId: string, add: boolean) => {
        const ids = [...selected];
        try {
            await contactService.bulkTags(ids, add ? [tagId] : [], add ? [] : [tagId]);
            toast.success(`${add ? 'Tagged' : 'Untagged'} ${ids.length} contact${ids.length === 1 ? '' : 's'}`);
        } catch (e) {
            toast.error(`Tags not changed: ${(e as Error).message}`);
        }
    };

    const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // allow re-selecting the same file
        if (!file) return;
        setIsImporting(true);
        let list: NewContact[];
        try {
            list = readCsvContacts(parseCsv(await file.text()));
        } catch (err) {
            console.error('CSV import failed:', err);
            toast.error('Import failed — could not read the file as CSV');
            setIsImporting(false);
            return;
        }
        try {
            if (list.length === 0) {
                toast.error('No valid rows — each row needs a name, phone or email');
                return;
            }
            if (list.length > MAX_IMPORT) {
                toast.error(`This file has ${list.length.toLocaleString('en-IN')} contacts. Import up to ${MAX_IMPORT.toLocaleString('en-IN')} at a time — split the file.`);
                return;
            }
            const { imported, duplicates: dups } = await onImportContacts(list);
            const skippedNote = dups.length ? `, skipped ${plural(dups.length, 'duplicate')}` : '';
            toast.success(`Imported ${imported} contact${imported === 1 ? '' : 's'}${skippedNote}`);
            if (dups.length) setDuplicates(dups);
        } catch (err) {
            console.error('CSV import failed:', err);
            toast.error(`Import stopped: ${(err as Error).message}. Importing the same file again skips the ones already saved.`);
        } finally {
            setIsImporting(false);
        }
    };

    const handleExport = () => {
        const header = 'Name,Phone,Email,Tags,Source,Notes';
        const lines = filtered.map(c => [
            c.name, phonesOf(c).join('; '), emailsOf(c).join('; '),
            (c.tags ?? []).map(t => tagById.get(t)?.name).filter(Boolean).join('; '),
            SOURCE_LABELS[c.source], c.notes || '',
        ].map(csvEscape).join(','));
        const blob = new Blob(['﻿' + header + '\n' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
        saveBlobNow(blob, `contacts_${new Date().toISOString().slice(0, 10)}.csv`);
        toast.success(`Exported ${filtered.length} contact${filtered.length === 1 ? '' : 's'}`);
    };

    const chip = (active: boolean) => `shrink-0 px-3 py-1.5 rounded-full text-[11px] font-bold uppercase tracking-widest transition-colors active-scale ${active
        ? 'neu-inset text-gold-700 dark:text-gold-300'
        : 'neu-raised-sm neu-btn text-gray-700 dark:text-gray-300'}`;

    return (
        <PageRoot>
            <PageHeader
                title="Contacts"
                actions={(
                    <>
                        <GhostIconButton onClick={handleExport} label="Export these contacts as CSV" text="Export" icon={<FileDown size={16} />} disabled={filtered.length === 0} />
                        <IfCan section="contacts"><GhostIconButton onClick={() => fileInputRef.current?.click()} label="Import contacts from CSV" text="Import" icon={isImporting ? <Loader2 size={16} className="animate-spin" /> : <FileUp size={16} />} disabled={isImporting} /></IfCan>
                        <GhostIconButton onClick={() => setShowTags(true)} label="Manage tags" text="Tags" icon={<Tags size={16} />} />
                        <IfCan section="contacts"><PrimaryIconButton onClick={() => setOpen('new')} label="Add contact" icon={<UserPlus size={16} />} /></IfCan>
                        <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={handleImportFile} />
                    </>
                )}
            >
                <SearchBar value={searchQuery} onChange={setSearchQuery} placeholder="Search name, phone, email, tag…" />
                <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                    {(['all', 'inquiry', 'manual', 'import'] as SourceFilter[]).map(id => (
                        <button key={id} onClick={() => setSource(id)} aria-pressed={source === id} className={chip(source === id)}>
                            {id === 'all' ? 'All' : SOURCE_LABELS[id]}
                        </button>
                    ))}
                    {tags.map(t => (
                        <button key={t.id} onClick={() => setTagFilter(prev => toggle(prev, t.id))} aria-pressed={tagFilter.has(t.id)} className={chip(tagFilter.has(t.id))}>
                            {t.name} <span className="font-normal opacity-70">{tagCounts.get(t.id) ?? 0}</span>
                        </button>
                    ))}
                </div>
            </PageHeader>

            <PageBody space="md">
                <div className="flex items-center gap-2 text-[11px] text-[var(--neu-text-dim)]">
                    <span className="flex-1">{filtered.length} contact{filtered.length === 1 ? '' : 's'}</span>
                    <label className="flex items-center gap-1.5">
                        <span className="sr-only">Sort</span>
                        <select value={sort} onChange={e => setSort(e.target.value as SortOrder)} className="!w-auto bg-transparent text-[11px] uppercase tracking-wider text-gray-700 dark:text-gray-300">
                            <option value="name">A–Z</option>
                            <option value="added">Newest</option>
                            <option value="contacted">Last contacted</option>
                        </select>
                    </label>
                    {canEdit && (
                        <button type="button" onClick={() => { setSelecting(s => !s); setSelected(new Set()); }} className="uppercase tracking-wider text-gray-700 dark:text-gray-300 px-2 py-1">
                            {selecting ? 'Done' : 'Select'}
                        </button>
                    )}
                </div>

                {selecting && (
                    <div className="neu-card p-3 flex flex-wrap items-center gap-2 text-[12px]">
                        <button type="button" onClick={() => setSelected(new Set(filtered.map(c => c.id)))} className="underline-offset-2 hover:underline">Select all {filtered.length}</button>
                        <span className="text-[var(--neu-text-dim)]">· {selected.size} selected</span>
                        {selected.size > 0 && tags.length > 0 && (
                            <>
                                <select
                                    value=""
                                    onChange={e => { if (e.target.value) void bulkTag(e.target.value, true); }}
                                    className="neu-field !w-auto !py-1 text-[12px]"
                                    aria-label="Add a tag to the selected contacts"
                                >
                                    <option value="">Add tag…</option>
                                    {tags.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                                </select>
                                <select
                                    value=""
                                    onChange={e => { if (e.target.value) void bulkTag(e.target.value, false); }}
                                    className="neu-field !w-auto !py-1 text-[12px]"
                                    aria-label="Remove a tag from the selected contacts"
                                >
                                    <option value="">Remove tag…</option>
                                    {tags.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                                </select>
                            </>
                        )}
                        {tags.length === 0 && <button type="button" onClick={() => setShowTags(true)} className="text-gold-700 dark:text-gold-300">Create a tag first</button>}
                        {selected.size > 0 && can('social', 'edit') && (
                            <button type="button" onClick={() => { handoff.inviteContactIds = [...selected]; navigate('social'); }} className="flex items-center gap-1 text-gold-700 dark:text-gold-300">
                                <Send size={14} aria-hidden /> Send invite
                            </button>
                        )}
                        {selected.size > 0 && (
                            <button type="button" onClick={() => setConfirmBulkDelete(true)} className="ml-auto flex items-center gap-1 text-red-600 dark:text-red-400">
                                <Trash2 size={14} aria-hidden /> Delete {selected.size}
                            </button>
                        )}
                    </div>
                )}
                <TypeDeleteDialog
                    isOpen={confirmBulkDelete}
                    title="Delete contacts"
                    itemName={`${selected.size} contact${selected.size === 1 ? '' : 's'}`}
                    message="they will be archived for admin review; their inquiries stay"
                    onClose={() => setConfirmBulkDelete(false)}
                    onConfirm={() => {
                        // shortcut: one request per contact, fine for hundreds; add a bulk endpoint if thousands get deleted at once.
                        for (const id of selected) onDeleteContact(id);
                        toast.success(`Deleted ${selected.size} contact${selected.size === 1 ? '' : 's'}`);
                        setConfirmBulkDelete(false);
                        setSelected(new Set());
                        setSelecting(false);
                    }}
                />

                {/* Phone: one address-book list with A–Z headings. Desktop: cards read left to right like Inquiries; letter breaks there left half-empty rows. */}
                <ul className={isDesktop ? 'grid grid-cols-2 xl:grid-cols-3 gap-3' : 'neu-card px-1 py-1'}>
                    {filtered.slice(0, shown).map((contact, i, list) => {
                        const isSelected = selected.has(contact.id);
                        const letter = initialOf(contact);
                        const heading = !isDesktop && sort === 'name' && (i === 0 || initialOf(list[i - 1]) !== letter) ? letter : null;
                        const phone = phonesOf(contact)[0];
                        const email = emailsOf(contact)[0];
                        const selectWord = isSelected ? 'Unselect' : 'Select';
                        return (
                            <React.Fragment key={contact.id}>
                            {heading && <li aria-hidden className="px-3 pt-2.5 pb-1 text-[11px] font-semibold tracking-[0.14em] text-[var(--neu-gold)]">{heading}</li>}
                            <li {...dragPick(contact.id)} className={`relative flex items-center gap-3 min-h-[60px] ${isDesktop ? 'neu-raised rounded-2xl p-3' : 'px-2.5 py-2 border-b border-[var(--neu-line)] last:border-b-0'}`}>
                                <button
                                    type="button"
                                    onClick={() => (selecting ? setSelected(prev => toggle(prev, contact.id)) : setOpen(contact))}
                                    aria-label={`${selecting ? selectWord : 'Open'} ${displayName(contact)}`}
                                    className="absolute inset-0 rounded-[inherit]"
                                />
                                {selecting
                                    ? <span className="w-10 h-10 flex items-center justify-center shrink-0 text-gold-600 dark:text-gold-400">{isSelected ? <CheckSquare size={18} /> : <Square size={18} />}</span>
                                      : <span className={`w-10 h-10 rounded-full ${tintOf(contact)} flex items-center justify-center font-semibold text-[13px] shrink-0`}>{initialsOf(contact)}</span>}
                                <div className="flex-1 min-w-0 pointer-events-none">
                                    <div className="flex items-baseline gap-2">
                                        <h3 className="flex-1 min-w-0 font-semibold text-[15px] leading-snug text-[var(--neu-text)] truncate">{displayName(contact)}</h3>
                                        {!!contact.lastInteractionAt && <span className="shrink-0 text-[11px] text-[var(--neu-text-dim)] tabular-nums">{dateText(contact.lastInteractionAt)}</span>}
                                    </div>
                                    <p className="text-[12px] text-[var(--neu-text-dim)] truncate tabular-nums">
                                        {[phone, email].filter(Boolean).join(' · ') || SOURCE_LABELS[contact.source]}
                                    </p>
                                    {(contact.tags?.length ?? 0) > 0 && (
                                        <div className="mt-1 flex flex-wrap gap-1">
                                            {contact.tags!.map(t => tagById.get(t)).filter((t): t is ContactTag => !!t).map(t => <TagChip key={t.id} tag={t} />)}
                                        </div>
                                    )}
                                </div>
                                {!selecting && phone && (
                                    <a href={`tel:${phone}`} aria-label={`Call ${displayName(contact)}`} className="relative neu-icon-btn neu-btn active-scale text-[var(--neu-gold)] shrink-0">
                                        <Phone size={16} />
                                    </a>
                                )}
                                {/* Same right edge on every row, call button or not. */}
                                {!selecting && !phone && <span aria-hidden className="neu-icon-btn invisible shrink-0" />}
                            </li>
                            </React.Fragment>
                        );
                    })}
                </ul>
                {filtered.length > shown && (
                    <button type="button" onClick={() => setShown(s => s + PAGE)} className="w-full py-3 text-[12px] uppercase tracking-wider text-gray-700 dark:text-gray-300">
                        Show more ({filtered.length - shown})
                    </button>
                )}
                {filtered.length === 0 && (
                    <EmptyState
                        icon={<Users size={24} />}
                        title={contacts.length === 0 ? 'No contacts yet' : 'No matches'}
                        message={contacts.length === 0
                            ? 'People who send an inquiry are saved here by their phone or email. You can also add contacts or import a CSV.'
                            : 'No contacts match your search or filters.'}
                    />
                )}
            </PageBody>

            {/* Before ContactSheet, so a contact opened from the list shows on top of it. */}
            {duplicates && <ImportDuplicates duplicates={duplicates} contacts={contacts} onOpen={setOpen} onClose={() => setDuplicates(null)} />}
            {open && (
                <ContactSheet
                    contact={open === 'new' ? null : contacts.find(c => c.id === open.id) ?? open}
                    contacts={contacts}
                    inquiries={inquiries}
                    tags={tags}
                    canEdit={canEdit}
                    onClose={() => setOpen(null)}
                    onOpenOther={c => setOpen(c)}
                    onAdd={onAddContact}
                    onUpdate={onUpdateContact}
                    onDelete={onDeleteContact}
                />
            )}
            {showTags && <TagManager tags={tags} counts={tagCounts} canEdit={canEdit} onChanged={loadTags} onClose={() => setShowTags(false)} />}
        </PageRoot>
    );
};

/**
 * A sheet from the bottom on phones (like every other panel there), a centred
 * card on computers; a tap outside it closes it like the ✕.
 */
const Popup = React.forwardRef<HTMLDivElement, { label: string; width: string; onClose: () => void; children: React.ReactNode }>(
    ({ label, width, onClose, children }, ref) => (
        <dialog open aria-modal="true" aria-label={label}
            className="absolute inset-0 flex items-end lg:items-center justify-center pt-[calc(1rem+var(--safe-top))] lg:p-4 lg:pb-[calc(1rem+var(--safe-bottom-ui,0px))] backdrop-blur-[5px]"
            style={{ backgroundColor: 'rgba(15, 17, 22, 0.45)' }}
        >
            <button type="button" tabIndex={-1} aria-label="Close" onClick={onClose} className="absolute inset-0 w-full h-full cursor-default" />
            <div
                ref={ref}
                className="relative neu-raised rounded-t-3xl lg:rounded-3xl bg-[var(--neu-bg)] w-full max-h-full flex flex-col overflow-hidden sheet-in pb-[var(--safe-bottom-ui,0px)] lg:pb-0"
                style={{ maxWidth: width }}
            >
                {children}
            </div>
        </dialog>
    ),
);

/** Closes on Escape and on phone Back; focuses the sheet's first control. */
function useSheetKeys(onClose: () => void) {
    const ref = useRef<HTMLDivElement>(null);
    const latest = useRef(onClose);
    latest.current = onClose;
    useBackClose(true, onClose);
    // Once, on opening: onClose changes as soon as the form has edits, and re-running this
    // moved focus to the close button after the first letter typed (a space then pressed it).
    useEffect(() => {
        ref.current?.querySelector<HTMLElement>('button, input')?.focus();
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);
    return ref;
}

interface Draft { name: string; phones: string[]; emails: string[]; notes: string; tags: string[] }

const draftOf = (c: Contact | null): Draft => ({
    name: c?.name ?? '',
    phones: c ? [...phonesOf(c)] : [''],
    emails: c ? [...emailsOf(c)] : [''],
    notes: c?.notes ?? '',
    tags: [...(c?.tags ?? [])],
});

const clean = (list: string[]) => list.map(v => v.trim()).filter(Boolean);

type Problem = { text: string; other?: Contact };

/** The list with one entry changed, or removed (null). */
function withValueAt(list: string[], index: number, value: string | null): string[] {
    if (value === null) return list.filter((_, i) => i !== index);
    return list.map((v, i) => (i === index ? value : v));
}

/** What a draft saves: trimmed, empty entries dropped, the first phone and email as the main ones. */
function savedFields(draft: Draft) {
    const phones = clean(draft.phones);
    const emails = clean(draft.emails);
    return { name: draft.name.trim(), phones, emails, notes: draft.notes.trim() || undefined, tags: draft.tags, phone: phones[0] ?? '', email: emails[0] };
}

/** One number or address: not valid, or already someone else's. */
function valueProblem(value: string, key: string | null, what: string, others: Contact[]): Problem | null {
    if (!key) return { text: `"${value}" doesn't look like ${what}.` };
    const other = contactWithKey(others, key, country());
    return other ? { text: `${displayName(other)} already has ${value}.`, other } : null;
}

/** Problems shown before saving; the server checks the same again. */
function draftProblems(draft: Draft, others: Contact[]): Problem[] {
    const out: (Problem | null)[] = [];
    if (!draft.name.trim()) out.push({ text: 'Add a name.' });
    if (clean(draft.phones).length === 0 && clean(draft.emails).length === 0) out.push({ text: 'Add a phone number or an email.' });
    for (const p of clean(draft.phones)) out.push(valueProblem(p, phoneKey(p, country()), 'a phone number', others));
    for (const e of clean(draft.emails)) out.push(valueProblem(e, emailKey(e), 'an email address', others));
    return out.filter((p): p is Problem => p !== null);
}

/** The organisation's tags, each switched on or off for this contact. */
const TagPicker: React.FC<{ tags: ContactTag[]; selected: string[]; onChange: (next: string[]) => void }> = ({ tags, selected, onChange }) => {
    if (tags.length === 0) return null;
    return (
        <fieldset>
            <legend className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Tags</legend>
            <div className="flex flex-wrap gap-1.5">
                {tags.map(t => {
                    const on = selected.includes(t.id);
                    const look = on ? TAG_COLORS[t.color] ?? TAG_COLORS.gray : 'neu-raised-sm neu-btn text-gray-600 dark:text-gray-300';
                    return (
                        <button key={t.id} type="button" aria-pressed={on}
                            onClick={() => onChange(on ? selected.filter(x => x !== t.id) : [...selected, t.id])}
                            className={`rounded-full px-2.5 py-1 text-[12px] font-medium ${look}`}>
                            {t.name}
                        </button>
                    );
                })}
            </div>
        </fieldset>
    );
};

/** What stops the contact being saved, with a way to open a clashing contact. */
const ProblemList: React.FC<{ problems: Problem[]; onOpenOther: (c: Contact) => void }> = ({ problems, onOpenOther }) => {
    if (problems.length === 0) return null;
    return (
        <ul className="text-[12px] text-red-700 dark:text-red-300 space-y-1" aria-live="polite">
            {problems.map(({ text, other }) => (
                <li key={text}>
                    {text} {other && <button type="button" onClick={() => onOpenOther(other)} className="underline">Open {displayName(other)}</button>}
                </li>
            ))}
        </ul>
    );
};

/** A phone number or address that opens in its app, with a copy button. */
const ContactRow: React.FC<{ icon: React.ReactNode; value: string; href: string; what: string }> = ({ icon, value, href, what }) => (
    <div className="flex items-center gap-3 text-sm text-gray-700 dark:text-gray-300">
        <a href={href} className="flex-1 min-w-0 flex items-center gap-3 truncate hover:text-gold-600 dark:hover:text-gold-400">{icon}<span className="truncate tabular-nums">{value}</span></a>
        <button type="button" onClick={() => copy(value, what)} aria-label={`Copy ${value}`} className="neu-icon-btn-sm shrink-0 text-gray-500"><Copy size={14} /></button>
    </div>
);

/** A saved contact as read: ways to reach them, tags, notes and their inquiries. */
const ContactDetails: React.FC<{
    contact: Contact; tags: ContactTag[]; related: Inquiry[];
    onOpenInquiry: (id: string) => void;
}> = ({ contact, tags, related, onOpenInquiry }) => {
    const tagById = new Map(tags.map(t => [t.id, t]));
    const shownTags = (contact.tags ?? []).map(t => tagById.get(t)).filter((t): t is ContactTag => !!t);
    return (
        <>
            <section className="space-y-2.5">
                {phonesOf(contact).map(p => <ContactRow key={p} icon={<Phone size={14} className="text-gold-500 shrink-0" />} value={p} href={`tel:${p}`} what="Phone number" />)}
                {emailsOf(contact).map(e => <ContactRow key={e} icon={<Mail size={14} className="text-gold-500 shrink-0" />} value={e} href={`mailto:${e}`} what="Email" />)}
            </section>
            {shownTags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {shownTags.map(t => <TagChip key={t.id} tag={t} />)}
                </div>
            )}
            {contact.notes && <p className="text-[13px] whitespace-pre-wrap text-gray-700 dark:text-gray-300">{contact.notes}</p>}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] text-[var(--neu-text-dim)]">
                <dt>Source</dt><dd>{SOURCE_LABELS[contact.source]}</dd>
                <dt>Added</dt><dd>{dateText(contact.createdAt)}{contact.createdByName ? ` by ${contact.createdByName}` : ''}</dd>
                {!!contact.lastInteractionAt && <><dt>Last inquiry</dt><dd>{dateText(contact.lastInteractionAt)}</dd></>}
            </dl>
            <section>
                <h3 className="text-[11px] font-bold uppercase tracking-widest text-gray-900 dark:text-gray-100 mb-2">Inquiries ({related.length})</h3>
                {related.length === 0 && <p className="text-[12px] text-[var(--neu-text-dim)]">None yet.</p>}
                <ul className="space-y-1.5">
                    {related.map(i => (
                        <li key={i.id}>
                            <button type="button" onClick={() => onOpenInquiry(i.id)}
                                className="w-full neu-raised-sm neu-btn rounded-xl px-3 py-2 flex items-center gap-2 text-left text-[13px] text-gray-900 dark:text-gray-100">
                                <Search size={12} className="shrink-0 text-gold-600 dark:text-gold-400" />
                                <span className="flex-1 min-w-0 truncate">{i.inquiryNumber} · {i.status}</span>
                                <span className="shrink-0 text-[11px] text-[var(--neu-text-dim)]">{dateText(i.date)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </section>
        </>
    );
};

const sheetTitle = (contact: Contact | null, editing: boolean): string => {
    if (!contact) return 'New contact';
    return editing ? 'Edit contact' : displayName(contact);
};

/** The sheet's top bar: close (or cancel editing), the title, and Save or Edit. */
const SheetBar: React.FC<{
    title: string; editing: boolean; canEdit: boolean; saveDisabled: boolean;
    onBack: (() => void) | null; onClose: () => void; onSave: () => void; onEdit: () => void;
}> = ({ title, editing, canEdit, saveDisabled, onBack, onClose, onSave, onEdit }) => (
    <div className="flex justify-between items-center gap-2 p-3">
        <button onClick={onBack ?? onClose}
            className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale shrink-0" aria-label={onBack ? 'Cancel editing' : 'Close'}>
            <X size={20} />
        </button>
        <h2 className="flex-1 min-w-0 text-center text-base font-serif text-gray-900 dark:text-white truncate">{title}</h2>
        {editing ? (
            <button type="button" onClick={onSave} disabled={saveDisabled}
                className="shrink-0 text-gold-700 dark:text-gold-300 font-medium px-2 py-2 uppercase tracking-wider text-xs disabled:opacity-40">
                Save
            </button>
        ) : (
            canEdit && <button type="button" onClick={onEdit} aria-label="Edit contact" className="neu-icon-btn text-gray-700 dark:text-gray-300 shrink-0"><Edit2 size={18} /></button>
        )}
    </div>
);

/** One contact: its details and history, edited in place. `contact` null: a new one. */
const ContactSheet: React.FC<{
    contact: Contact | null;
    contacts: Contact[];
    inquiries: Inquiry[];
    tags: ContactTag[];
    canEdit: boolean;
    onClose: () => void;
    onOpenOther: (c: Contact) => void;
    onAdd: (c: NewContact) => Promise<void>;
    onUpdate: (c: Contact) => Promise<void>;
    onDelete: (id: string) => void;
}> = ({ contact, contacts, inquiries, tags, canEdit, onClose, onOpenOther, onAdd, onUpdate, onDelete }) => {
    const [editing, setEditing] = useState(contact === null);
    const [draft, setDraft] = useState<Draft>(() => draftOf(contact));
    const [confirmDelete, setConfirmDelete] = useState(false);
    const { openLink } = useInbox();
    const dirty = editing && JSON.stringify(draft) !== JSON.stringify(draftOf(contact));

    const requestClose = useCallback(async () => {
        if (dirty && !(await askConfirm('Discard your changes to this contact?', { confirm: 'Discard', danger: true }))) return;
        onClose();
    }, [dirty, onClose]);
    const ref = useSheetKeys(requestClose);

    const related = useMemo(
        () => (contact ? inquiries.filter(i => i.contactId === contact.id).sort((a, b) => b.date - a.date) : []),
        [contact, inquiries],
    );

    const problems = useMemo(() => draftProblems(draft, contacts.filter(c => c.id !== contact?.id)), [draft, contacts, contact]);

    const save = async () => {
        if (problems.length > 0) return;
        const fields = savedFields(draft);
        if (contact) {
            await onUpdate({ ...contact, ...fields });
            setEditing(false);
        } else {
            await onAdd({ ...fields, source: 'manual' });
            onClose();
        }
    };

    const setList = (field: 'phones' | 'emails', index: number, value: string | null) =>
        setDraft(d => ({ ...d, [field]: withValueAt(d[field], index, value) }));

    const listEditor = (field: 'phones' | 'emails', label: string, type: string, placeholder: string) => (
        <fieldset>
            <legend className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">{label}</legend>
            <div className="space-y-2">
                {draft[field].map((value, i) => (
                    <div key={i} className="flex gap-2" /* NOSONAR: rows are edited in place; a value-based key would drop focus while typing */>
                        <input type={type} value={value} onChange={e => setList(field, i, e.target.value)} placeholder={placeholder}
                            aria-label={`${label} ${i + 1}`} autoComplete="off" spellCheck={false} className="neu-field flex-1" />
                        <button type="button" onClick={() => setList(field, i, null)} aria-label={`Remove ${label.toLowerCase()} ${i + 1}`} className="neu-icon-btn shrink-0 text-gray-500">
                            <X size={16} />
                        </button>
                    </div>
                ))}
                <button type="button" onClick={() => setDraft(d => ({ ...d, [field]: [...d[field], ''] }))} className="flex items-center gap-1.5 text-[12px] text-gold-700 dark:text-gold-300">
                    <Plus size={14} /> Add {field === 'phones' ? 'phone number' : 'email'}
                </button>
            </div>
        </fieldset>
    );

    const title = sheetTitle(contact, editing);

    return (
        <FullScreenPortal>
            <Popup ref={ref} label={title} width="560px" onClose={requestClose}>
                <SheetBar title={title} editing={editing} canEdit={canEdit} saveDisabled={problems.length > 0}
                    onBack={editing && contact ? () => { setDraft(draftOf(contact)); setEditing(false); } : null}
                    onClose={requestClose} onSave={() => void save()} onEdit={() => setEditing(true)} />

                <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-4 pt-1 space-y-5">
                    {editing ? (
                        <>
                            <div>
                                <label htmlFor="contact-name" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Name</label>
                                <input id="contact-name" value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder="Full name" autoComplete="off" spellCheck={false} className="neu-field" />
                            </div>
                            {listEditor('phones', 'Phone', 'tel', '+91 98765 43210')}
                            {listEditor('emails', 'Email', 'email', 'name@example.com')}
                            <div>
                                <label htmlFor="contact-notes" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Notes</label>
                                <textarea id="contact-notes" value={draft.notes} onChange={e => setDraft(d => ({ ...d, notes: e.target.value }))} rows={3} className="neu-field" />
                            </div>
                            <TagPicker tags={tags} selected={draft.tags} onChange={next => setDraft(d => ({ ...d, tags: next }))} />
                            {dirty && <ProblemList problems={problems} onOpenOther={onOpenOther} />}
                            {contact && canEdit && (
                                <button type="button" onClick={() => setConfirmDelete(true)} className="neu-button neu-button-danger w-full">
                                    <Trash2 size={14} /> Delete contact
                                </button>
                            )}
                        </>
                    ) : contact && (
                        <ContactDetails contact={contact} tags={tags} related={related}
                            onOpenInquiry={id => { onClose(); openLink({ view: 'inquiry', inquiryId: id }); }} />
                    )}
                </div>
            </Popup>
            <TypeDeleteDialog
                isOpen={confirmDelete}
                title="Delete contact"
                itemName={contact ? displayName(contact) : ''}
                message="it will be archived for admin review; its inquiries stay"
                onClose={() => setConfirmDelete(false)}
                onConfirm={() => {
                    if (contact) onDelete(contact.id);
                    setConfirmDelete(false);
                    onClose();
                    toast.success('Contact deleted');
                }}
            />
        </FullScreenPortal>
    );
};

/** The organisation's tags: create, rename, recolour, delete. */
const TagManager: React.FC<{
    tags: ContactTag[];
    counts: Map<string, number>;
    canEdit: boolean;
    onChanged: () => void;
    onClose: () => void;
}> = ({ tags, counts, canEdit, onChanged, onClose }) => {
    const ref = useSheetKeys(onClose);
    const [name, setName] = useState('');
    const [color, setColor] = useState('gold');
    const [busy, setBusy] = useState(false);
    const [deleting, setDeleting] = useState<ContactTag | null>(null);

    const run = async (work: () => Promise<unknown>, done: string) => {
        setBusy(true);
        try {
            await work();
            toast.success(done);
            onChanged();
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <FullScreenPortal>
            <Popup ref={ref} label="Tags" width="480px" onClose={onClose}>
                <div className="flex justify-between items-center p-3">
                    <button onClick={onClose} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale" aria-label="Close"><X size={20} /></button>
                    <h2 className="text-base font-serif text-gray-900 dark:text-white">Tags</h2>
                    <div className="w-9" />
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-4 pt-1 space-y-4">
                    {canEdit && (
                        <form className="neu-card p-3 space-y-3" onSubmit={e => {
                            e.preventDefault();
                            if (name.trim()) void run(() => contactService.saveTag({ name, color }).then(() => setName('')), 'Tag created');
                        }}>
                            <div className="flex gap-2">
                                <input value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder="New tag, e.g. Architect" aria-label="New tag name" className="neu-field flex-1" />
                                <button type="submit" disabled={busy || !name.trim()} className="neu-raised-sm neu-btn rounded-xl px-4 text-[12px] uppercase tracking-wider text-gold-700 dark:text-gold-300 disabled:opacity-40">Add</button>
                            </div>
                            <ColorPicker value={color} onChange={setColor} />
                        </form>
                    )}
                    <ul className="space-y-2">
                        {tags.map(t => (
                            <TagRow key={t.id} tag={t} count={counts.get(t.id) ?? 0} canEdit={canEdit} busy={busy}
                                onSave={(n, c) => run(() => contactService.saveTag({ id: t.id, name: n, color: c }), 'Tag saved')}
                                onDelete={() => setDeleting(t)} />
                        ))}
                        {tags.length === 0 && <li className="py-10 text-center text-sm text-[var(--neu-text-dim)]">No tags yet. Tags like "VIP Client" or "Architect" help you find people later.</li>}
                    </ul>
                </div>
            </Popup>
            <TypeDeleteDialog
                isOpen={!!deleting}
                title="Delete tag"
                itemName={deleting?.name ?? ''}
                message="it comes off every contact; the contacts stay"
                onClose={() => setDeleting(null)}
                onConfirm={() => {
                    const tag = deleting;
                    setDeleting(null);
                    if (tag) void run(() => contactService.deleteTag(tag.id), 'Tag deleted');
                }}
            />
        </FullScreenPortal>
    );
};

/** The rows an import skipped, each with the saved contact that already has its phone or email. */
const ImportDuplicates: React.FC<{
    duplicates: ImportDuplicate[];
    contacts: Contact[];
    onOpen: (c: Contact) => void;
    onClose: () => void;
}> = ({ duplicates, contacts, onOpen, onClose }) => {
    const ref = useSheetKeys(onClose);
    const byId = useMemo(() => new Map(contacts.map(c => [c.id, c])), [contacts]);
    const count = duplicates.length;
    return (
        <FullScreenPortal>
            <Popup ref={ref} label="Duplicates skipped" width="520px" onClose={onClose}>
                <div className="flex justify-between items-center p-3">
                    <button onClick={onClose} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale" aria-label="Close"><X size={20} /></button>
                    <h2 className="text-base font-serif text-gray-900 dark:text-white">{count} duplicate{count === 1 ? '' : 's'} skipped</h2>
                    <div className="w-9" />
                </div>
                <p className="px-4 pb-2 text-[12px] text-[var(--neu-text-dim)]">
                    These rows weren't imported: their phone number or email is already saved. Tap a name to open the saved contact.
                </p>
                <ul className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pb-4 space-y-2">
                    {duplicates.map(({ row, contactId }) => {
                        const saved = byId.get(contactId);
                        const values = [...(row.phones ?? []), ...(row.emails ?? [])].join(' · ');
                        return (
                            <li key={row.id} className="neu-card p-3 text-sm">
                                <div className="font-medium text-gray-900 dark:text-white truncate">{row.name}</div>
                                {values && <div className="text-[12px] text-[var(--neu-text-dim)] truncate">{values}</div>}
                                <div className="mt-1 text-[12px] text-[var(--neu-text-dim)]">
                                    Already saved as{' '}
                                    {saved
                                        ? <button type="button" onClick={() => onOpen(saved)} className="font-medium text-gold-700 dark:text-gold-300 underline-offset-2 hover:underline">{displayName(saved)}</button>
                                        : 'a contact not loaded on this device yet'}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            </Popup>
        </FullScreenPortal>
    );
};

const ColorPicker: React.FC<{ value: string; onChange: (c: string) => void }> = ({ value, onChange }) => (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Tag colour">
        {Object.keys(TAG_COLORS).map(c => (
            <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} onClick={() => onChange(c)}
                className={`w-7 h-7 rounded-full ${TAG_COLORS[c]} ${value === c ? 'ring-2 ring-offset-2 ring-gold-500 ring-offset-[var(--neu-bg)]' : ''}`} />
        ))}
    </div>
);

const TagRow: React.FC<{
    tag: ContactTag; count: number; canEdit: boolean; busy: boolean;
    onSave: (name: string, color: string) => Promise<void>; onDelete: () => void;
}> = ({ tag, count, canEdit, busy, onSave, onDelete }) => {
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState(tag.name);
    const [color, setColor] = useState(tag.color);
    if (editing) {
        return (
            <li className="neu-card p-3 space-y-3">
                <input value={name} onChange={e => setName(e.target.value)} maxLength={40} aria-label="Tag name" className="neu-field" />
                <ColorPicker value={color} onChange={setColor} />
                <div className="flex justify-end gap-3 text-[12px] uppercase tracking-wider">
                    <button type="button" onClick={() => { setEditing(false); setName(tag.name); setColor(tag.color); }}>Cancel</button>
                    <button type="button" disabled={busy || !name.trim()} onClick={() => void onSave(name, color).then(() => setEditing(false))} className="text-gold-700 dark:text-gold-300 disabled:opacity-40">Save</button>
                </div>
            </li>
        );
    }
    return (
        <li className="neu-card px-3 py-2.5 flex items-center gap-2">
            <TagChip tag={tag} />
            <span className="flex-1 text-[12px] text-[var(--neu-text-dim)]">{count} contact{count === 1 ? '' : 's'}</span>
            {canEdit && (
                <>
                    <button type="button" onClick={() => setEditing(true)} aria-label={`Edit tag ${tag.name}`} className="neu-icon-btn-sm text-gray-500"><Edit2 size={14} /></button>
                    <button type="button" onClick={onDelete} aria-label={`Delete tag ${tag.name}`} className="neu-icon-btn-sm text-gray-500"><Trash2 size={14} /></button>
                </>
            )}
        </li>
    );
};
