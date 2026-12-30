import React, { useState, useRef, useEffect, useMemo } from 'react';
import { askConfirm } from '../components/askConfirm';
import { Plus, Image as ImageIcon, X, Trash2, Loader2, Camera, ImagePlus, Star, CheckSquare, Check, FileDown, FileUp } from '../components/icons';
import { SearchBar } from '../components/SearchBar';
import { PageRoot, PageHeader, PageBody, PrimaryIconButton, GhostIconButton, EmptyState, Button, Select, Field, SectionTitle } from '../components/ui';
import { Artwork, Collection, Edition, stockOf } from '../types';
import toast from 'react-hot-toast';
import storageService, { getThumbUrl } from '../services/storageService';
import { fileKeyOf } from '../services/workspace';
import { IfCan, useAppChrome } from '../components/Layout';
import { TypeDeleteDialog } from '../components/TypeDeleteDialog';
import { downloadCsv } from './attendance/attendanceUtils';
import { inventoryRows, planImport, readInventoryCsv, readInventoryTable, skippedNote, type ImportedArtwork } from './inventoryCsv';
import { readXlsx } from './inventoryXlsx';
import { useDragSelect } from '../hooks/useDragSelect';
import { useBackClose } from '../hooks/useBackClose';
import { useInventorySettings } from '../services/inventorySettingsService';
import { defaultLocation, marginOf, syncCollections, statusOf, stockByLocation, stockLabel, totalOf, type StatusDef } from '../inventoryRules';
import { AddToCollectionModal, BulkMoveModal, BulkPriceModal, BulkStatusModal, STATUS_TEXT } from './inventoryTools';


interface ArtworksViewProps {
    artworks: Artwork[];
    onAddArtwork: (artwork: Omit<Artwork, 'id' | 'createdAt'>) => Promise<Artwork>;
    onUpdateArtwork: (artwork: Artwork) => unknown;
    onArtworkClick: (artwork: Artwork) => void;
    onDeleteArtwork?: (id: string) => unknown;
    collections?: Collection[];
    onUpdateCollection?: (collection: Collection) => unknown;
}

/** An .xlsx import waiting for a yes: each new or changed artwork with the photos it brings. */
interface PendingImport {
    items: { key: string; row: ImportedArtwork | Artwork; isNew: boolean; photos: File[] }[];
    notes: string[];
}

const SORTS = {
    newest: { label: 'Newest', by: (a: Artwork, b: Artwork) => b.createdAt - a.createdAt },
    oldest: { label: 'Oldest', by: (a: Artwork, b: Artwork) => a.createdAt - b.createdAt },
    priceHigh: { label: 'Price, high', by: (a: Artwork, b: Artwork) => b.price - a.price },
    priceLow: { label: 'Price, low', by: (a: Artwork, b: Artwork) => a.price - b.price },
    stock: { label: 'Most stock', by: (a: Artwork, b: Artwork) => stockOf(b) - stockOf(a) },
    title: { label: 'Title A–Z', by: (a: Artwork, b: Artwork) => a.title.localeCompare(b.title) },
} as const;
type SortKey = keyof typeof SORTS;
type BulkDialog = 'move' | 'status' | 'price' | 'collection' | 'delete' | null;

export const ArtworksView: React.FC<ArtworksViewProps> = ({ artworks, onAddArtwork, onUpdateArtwork, onArtworkClick, onDeleteArtwork, collections = [], onUpdateCollection }) => {
    const settings = useInventorySettings();
    const { can } = useAppChrome();
    const [isAdding, setIsAdding] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
    const importInputRef = useRef<HTMLInputElement>(null);
    const [searchQuery, setSearchQuery] = useState('');
    /** Pieces whose first photo failed to load: shown with a placeholder instead of an empty box. */
    const [brokenPhotos, setBrokenPhotos] = useState<Set<string>>(new Set());
    const [statusFilter, setStatusFilter] = useState('All');
    const [locationFilter, setLocationFilter] = useState('All');
    const [sort, setSort] = useState<SortKey>('newest');
    const [selecting, setSelecting] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [dialog, setDialog] = useState<BulkDialog>(null);
    useBackClose(selecting && !dialog, () => { setSelecting(false); setSelected(new Set()); });

    const activeLocations = settings.locations.filter(l => !l.archived);
    const q = searchQuery.trim().toLowerCase();
    const filteredArtworks = useMemo(() => artworks.filter(art => {
        if (statusFilter !== 'All' && statusOf(art, settings).id !== statusFilter) return false;
        if (locationFilter !== 'All' && !stockByLocation(art, settings)[locationFilter]) return false;
        if (!q) return true;
        const where = stockLabel(stockByLocation(art, settings), settings, false);
        return [art.title, art.customId, art.artist, art.medium, where].some(v => v?.toLowerCase().includes(q));
    }).sort(SORTS[sort].by), [artworks, statusFilter, locationFilter, q, sort, settings]);
    const unitsShown = filteredArtworks.reduce((n, a) => n + (locationFilter === 'All' ? stockOf(a) : stockByLocation(a, settings)[locationFilter] ?? 0), 0);
    const picked = artworks.filter(a => selected.has(a.id));

    const handleExport = () => downloadCsv(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, inventoryRows(selecting && picked.length ? picked : filteredArtworks, settings, can('costs')));

    const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // the same file can be chosen again
        if (!file) return;
        setIsImporting(true);
        try {
            if (/\.xlsx$/i.test(file.name)) { await previewXlsx(file); return; }
            const { artworks: rows, skipped, unknownLocations } = readInventoryCsv(await file.text(), settings);
            const { adds, updates } = planImport(artworks, rows, [], settings);
            const note = skippedNote(skipped) + unknownNote(unknownLocations);
            if (adds.length + updates.length === 0) {
                toast.error(`Nothing to import: no new or changed artworks.${note}`);
                return;
            }
            const existing = updates.length === 1 ? 'artwork' : 'artworks';
            if (!(await askConfirm(`Add ${adds.length} new and update ${updates.length} existing ${existing}?${note}`))) return;
            for (const row of adds) await onAddArtwork({ ...row, imageUrls: [] }); // NOSONAR: in file order
            for (const art of updates) await onUpdateArtwork(art); // NOSONAR
            toast.success(`Imported: ${adds.length} added, ${updates.length} updated`);
        } catch (err) {
            toast.error((err as Error).message || 'Could not read the file as CSV');
        } finally {
            setIsImporting(false);
        }
    };

    const previewXlsx = async (file: File) => {
        const sheet = await readXlsx(await file.arrayBuffer());
        const { artworks: rows, skipped, rows: rowNumbers, unknownLocations } = readInventoryTable(sheet.table, sheet.rowNumbers, settings);
        const photos = rowNumbers.map(n => sheet.pictures.get(n) ?? []);
        const { adds, updates, addFrom, updateFrom, takesPhotos } = planImport(artworks, rows, photos.map(p => p.length), settings);
        const items = [
            ...adds.map((row, i) => ({ key: `add${i}`, row, isNew: true, photos: photos[addFrom[i]] })),
            ...updates.map((row, i) => ({ key: `update${i}`, row, isNew: false, photos: takesPhotos[i] ? photos[updateFrom[i]] : [] })),
        ];
        const used = new Set(rowNumbers);
        const offRows = [...sheet.pictures].filter(([n]) => !used.has(n)).reduce((sum, [, p]) => sum + p.length, 0);
        const kept = updates.filter((_, i) => !takesPhotos[i] && photos[updateFrom[i]].length).length;
        const noPhoto = adds.filter((_, i) => !photos[addFrom[i]].length).length;
        const notes = [
            skippedNote(skipped).trim(),
            unknownNote(unknownLocations).trim(),
            noPhoto ? `${count(noPhoto, 'new artwork has', 'new artworks have')} no photo in the sheet.` : '',
            offRows ? `${count(offRows, "picture isn't", "pictures aren't")} on an artwork's row and will be left out.` : '',
            sheet.unusable ? `${count(sheet.unusable, 'picture is', 'pictures are')} in a format the app can't show (use JPG or PNG).` : '',
            kept ? `${count(kept, 'existing artwork already has', 'existing artworks already have')} photos; theirs are kept.` : '',
        ].filter(Boolean);
        if (items.length === 0) { toast.error(`Nothing to import: no new or changed artworks. ${notes.join(' ')}`); return; }
        setPendingImport({ items, notes });
    };

    const runImport = async ({ items }: PendingImport) => {
        setPendingImport(null);
        setIsImporting(true);
        const total = items.reduce((n, it) => n + it.photos.length, 0);
        const progress = toast.loading(total ? `Uploading photos 0 of ${total}` : 'Importing…');
        let done = 0, failed = 0;
        try {
            // Photos upload three at a time; each artwork keeps its photos in sheet order (a failed one is left out).
            const urls: (string | null)[][] = items.map(it => it.photos.map(() => null));
            const queue = items.flatMap((it, i) => it.photos.map((photo, j) => ({ photo, i, j })));
            const worker = async () => {
                for (let next = queue.shift(); next; next = queue.shift()) {
                    try { urls[next.i][next.j] = (await storageService.upload(next.photo)).url; } catch { failed++; } // NOSONAR: each of the three workers uploads one photo at a time
                    toast.loading(`Uploading photos ${++done} of ${total}`, { id: progress });
                }
            };
            await Promise.all([worker(), worker(), worker()]);
            for (const [i, { row, isNew }] of items.entries()) {
                const imageUrls = urls[i].filter((u): u is string => !!u);
                if (isNew) await onAddArtwork({ ...row, imageUrls }); // NOSONAR: saved in file order
                else await onUpdateArtwork(imageUrls.length ? { ...(row as Artwork), imageUrls } : row as Artwork); // NOSONAR: saved in file order
            }
            const adds = items.filter(it => it.isNew).length;
            const lost = failed ? lostNote(failed) : '';
            toast[failed ? 'error' : 'success'](`Imported: ${adds} added, ${items.length - adds} updated, ${done - failed} photos.${lost}`, { id: progress });
        } catch (err) {
            toast.error((err as Error).message || 'The import stopped part way', { id: progress });
        } finally {
            setIsImporting(false);
        }
    };

    // ── Bulk edit: each piece goes through the same save as an edit ────────
    const endSelect = () => { setSelecting(false); setSelected(new Set()); setDialog(null); };
    // Long press starts selecting; in select mode, slide across tiles to pick many (hooks/useDragSelect.ts).
    const dragPick = useDragSelect('inventory', {
        selecting, selected, setSelected,
        onLongPress: id => { setSelecting(true); setSelected(new Set([id])); },
    });
    const toggle = (id: string) => setSelected(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });
    const seen = (a: Artwork) => ({ status: a.status, quantity: stockOf(a) });
    const applyAll = async (change: (a: Artwork) => Artwork | null, done: (changed: number, skipped: number) => string) => {
        let changed = 0, skipped = 0;
        for (const a of picked) {
            const next = change(a);
            if (next) { await onUpdateArtwork(next); changed++; } else skipped++; // NOSONAR: one at a time, like an import
        }
        toast.success(done(changed, skipped));
        endSelect();
    };
    const pieces = (n: number) => count(n, 'piece', 'pieces');
    const bulkMove = (to: string) => {
        const name = settings.locations.find(l => l.id === to)?.name ?? '';
        void applyAll(a => {
            const total = totalOf(stockByLocation(a, settings));
            if (total === 0 || stockByLocation(a, settings)[to] === total) return null;
            return { ...a, stock: { [to]: total }, quantity: total, stockNote: `Moved to ${name}`, stockSeen: seen(a) };
        }, (n, s) => `Moved ${pieces(n)} to ${name}${aside(s, 'had nothing to move')}`);
    };
    const bulkStatus = (st: StatusDef) => void applyAll(a => {
        const stock = st.behaves === 'Sold' ? {} : stockByLocation(a, settings);
        if (st.behaves === 'Available' && totalOf(stock) === 0) return null;
        return { ...a, status: st.behaves, statusLabel: st.id === st.behaves ? '' : st.id, stock, quantity: totalOf(stock), stockSeen: seen(a) };
    }, (n, s) => `${pieces(n)} now ${st.name}${aside(s, 'left: nothing in stock')}`);
    const bulkPrice = (price: (old: number) => number) => void applyAll(a => ({ ...a, price: price(a.price), stockSeen: seen(a) }), n => `Price changed on ${pieces(n)}`);
    const bulkCollection = (c: Collection) => {
        const ids = [...new Set([...c.artworkIds, ...picked.map(a => a.id)])];
        void onUpdateCollection?.({ ...c, artworkIds: ids });
        toast.success(`Added to ${c.name}`);
        endSelect();
    };
    const bulkDelete = async () => {
        for (const a of picked) await onDeleteArtwork?.(a.id); // NOSONAR: one at a time
        toast.success(`Deleted ${pieces(picked.length)}`);
        endSelect();
    };

    return (
        <PageRoot>
            <PageHeader
                title="Inventory"
                // Pieces first: on a phone the four header buttons leave room for about one figure.
                subtitle={`${filteredArtworks.length} ${filteredArtworks.length === 1 ? 'piece' : 'pieces'} · ${unitsShown} units`}
                actions={<>
                    <GhostIconButton onClick={handleExport} label="Export these artworks as CSV" text="Export" icon={<FileDown size={16} />} disabled={filteredArtworks.length === 0} />
                    <IfCan section="inventory">
                        <GhostIconButton onClick={() => (selecting ? endSelect() : setSelecting(true))} label={selecting ? 'Stop selecting' : 'Select artworks to edit together'} text={selecting ? 'Done' : 'Select'} icon={<CheckSquare size={16} />} />
                        <GhostIconButton onClick={() => importInputRef.current?.click()} label="Import artworks from CSV or Excel (.xlsx, with photos)" text="Import" icon={isImporting ? <Loader2 size={16} className="animate-spin" /> : <FileUp size={16} />} disabled={isImporting} />
                        <input ref={importInputRef} type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="CSV or Excel file to import" onChange={e => { void handleImport(e); }} />
                        <PrimaryIconButton onClick={() => setIsAdding(true)} label="Add artwork" icon={<Plus size={16} />} />
                    </IfCan>
                </>}
            >
                <SearchBar value={searchQuery} onChange={setSearchQuery} placeholder="Search title, artist, code" />
                <div className="flex items-center gap-2">
                    <Select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label="Filter by status" className="flex-1 min-w-0 sm:flex-none sm:!w-44 !text-[13px] !py-2">
                        <option value="All">Status</option>
                        {settings.statuses.filter(s => !s.archived).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </Select>
                    {activeLocations.length > 1 && (
                        <Select value={locationFilter} onChange={e => setLocationFilter(e.target.value)} aria-label="Filter by location" className="flex-1 min-w-0 sm:flex-none sm:!w-44 !text-[13px] !py-2">
                            <option value="All">Place</option>
                            {activeLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                        </Select>
                    )}
                    <Select value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sort artworks" className="flex-1 min-w-0 sm:flex-none sm:!w-40 !text-[13px] !py-2">
                        {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
                    </Select>
                </div>
            </PageHeader>

            {/* List */}
            <PageBody columns="gallery">
                {filteredArtworks.map((artwork: Artwork, index: number) => {
                    const status = statusOf(artwork, settings);
                    const stock = stockByLocation(artwork, settings);
                    const where = activeLocations.length > 1 ? stockLabel(stock, settings) : '';
                    // Captioned like a gallery wall label: title, then artist and year, then medium and size.
                    const artistLine = [artwork.artist, artwork.artworkYear].filter(Boolean).join(', ');
                    const materials = [artwork.medium, artwork.dimensions].filter(Boolean).join(', ');
                    const imageCount = artwork.imageUrls.length;
                    const isPicked = selected.has(artwork.id);
                    const pick = dragPick(artwork.id);

                    return (
                        <button
                            key={artwork.id}
                            {...pick}
                            type="button"
                            onClick={() => (selecting ? toggle(artwork.id) : onArtworkClick(artwork))}
                            aria-pressed={selecting ? isPicked : undefined}
                            className={`neu-tile neu-tile-interactive w-full animate-fade-in-up cursor-pointer active-scale ${isPicked ? 'ring-2 ring-[var(--neu-gold)]' : ''}`}
                            style={{ ...pick.style, animationDelay: `${Math.min(index, 12) * 45}ms` }}
                        >
                            {/* Photo, set into the card */}
                            <div className="neu-picture-well neu-picture-well-sm tile-backdrop w-full aspect-[4/3] rounded-2xl">
                                {imageCount > 0 && !brokenPhotos.has(artwork.id) ? (
                                    <img data-art-thumb={artwork.id} loading="lazy" decoding="async" src={getThumbUrl(artwork.imageUrls[0])} alt={artwork.title} className="w-full h-full object-contain p-2"
                                        onError={() => setBrokenPhotos(prev => new Set(prev).add(artwork.id))} />
                                ) : (
                                    <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-[var(--tile-icon)]">
                                        <ImageIcon size={28} aria-hidden="true" />
                                        <span className="text-[12px]">{imageCount > 0 ? 'Photo didn’t load' : 'No photo'}</span>
                                    </div>
                                )}
                                <span className={`neu-chip-float top-2 left-2 ${STATUS_TEXT[status.color]}`}>
                                    <span className="w-1.5 h-1.5 rounded-full bg-current" />
                                    {status.name}
                                </span>
                                {selecting && (
                                    <span className={`absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center ${isPicked ? 'bg-[var(--neu-gold)] text-[var(--neu-bg-hi)] ring-2 ring-[var(--neu-bg-hi)]' : 'neu-chip-float !static border border-[var(--neu-line)]'}`} aria-hidden="true">
                                        {isPicked && <Check size={14} />}
                                    </span>
                                )}
                                <span className="neu-chip-float bottom-2 left-2 text-[var(--neu-text)] tabular-nums">Qty {stockOf(artwork)}</span>
                                {imageCount > 1 && (
                                    <span className="neu-chip-float bottom-2 right-2 text-[var(--neu-text)]">
                                        <ImageIcon size={12} /> {imageCount}
                                    </span>
                                )}
                            </div>

                            <div className="flex-1 flex flex-col px-1.5 pt-3 pb-1 min-w-0">
                                <h3 className="font-serif text-[15px] leading-snug text-[var(--neu-text)] line-clamp-2">{artwork.title}</h3>
                                {artistLine && <p className="mt-1 text-[13px] text-[var(--neu-text)] truncate">{artistLine}</p>}
                                {materials && <p className="mt-0.5 text-[12px] text-[var(--neu-text-dim)] truncate">{materials}</p>}
                                {where && <p className="mt-0.5 text-[12px] text-[var(--neu-text-dim)] truncate">{where}</p>}
                                <div className="mt-auto pt-2.5 flex items-baseline justify-between gap-2">
                                    <p className="text-sm font-semibold text-[var(--neu-gold)] whitespace-nowrap">
                                        ₹{artwork.price.toLocaleString('en-IN')}
                                        {artwork.plusGst && <span className="ml-1 text-[12px] font-medium text-[var(--neu-text-dim)]">+GST</span>}
                                    </p>
                                    {artwork.customId && <p className="text-[12px] text-[var(--neu-text-dim)] truncate min-w-0">{artwork.customId}</p>}
                                </div>
                            </div>
                        </button>
                    );
                })}
                {/* Room to scroll the last row out from under the selection toolbar. */}
                {selecting && <div className="col-span-full h-36" aria-hidden="true" />}
                {filteredArtworks.length === 0 && (
                    <EmptyState
                        icon={<ImageIcon size={24} />}
                        title="No artworks found"
                        message={artworks.length === 0 ? 'Add your first artwork with the + button above.' : 'Try another search or filter.'}
                    />
                )}
            </PageBody>

            {selecting && (
                <div role="toolbar" aria-label="Edit selected artworks" className="fixed inset-x-0 z-40 px-3 bottom-[calc(5.5rem+var(--safe-bottom-ui))] lg:bottom-6 flex justify-center pointer-events-none">
                    <div className="neu-raised rounded-2xl p-2 flex flex-wrap items-center justify-center gap-1.5 pointer-events-auto max-w-3xl">
                        <span className="px-2 text-sm text-[var(--neu-text)] tabular-nums">{selected.size} selected</span>
                        <Button onClick={() => setSelected(selected.size === filteredArtworks.length ? new Set() : new Set(filteredArtworks.map(a => a.id)))}>
                            {selected.size === filteredArtworks.length && selected.size > 0 ? 'None' : 'All'}
                        </Button>
                        <Button disabled={!selected.size} onClick={() => setDialog('move')}>Move</Button>
                        <Button disabled={!selected.size} onClick={() => setDialog('status')}>Status</Button>
                        <Button disabled={!selected.size} onClick={() => setDialog('price')}>Price</Button>
                        {onUpdateCollection && can('collections', 'edit') && <Button disabled={!selected.size} onClick={() => setDialog('collection')}>Collection</Button>}
                        <Button disabled={!selected.size} onClick={handleExport}>Export</Button>
                        {onDeleteArtwork && <Button variant="danger" disabled={!selected.size} onClick={() => setDialog('delete')}>Delete</Button>}
                        <Button onClick={endSelect} aria-label="Stop selecting"><X size={14} /></Button>
                    </div>
                </div>
            )}
            {dialog === 'move' && <BulkMoveModal count={picked.length} onClose={() => setDialog(null)} onMove={bulkMove} />}
            {dialog === 'status' && <BulkStatusModal count={picked.length} onClose={() => setDialog(null)} onSet={bulkStatus} />}
            {dialog === 'price' && <BulkPriceModal count={picked.length} onClose={() => setDialog(null)} onSet={bulkPrice} />}
            {dialog === 'collection' && <AddToCollectionModal count={picked.length} collections={collections} onClose={() => setDialog(null)} onAdd={bulkCollection} />}
            <TypeDeleteDialog isOpen={dialog === 'delete'} onClose={() => setDialog(null)} title="Delete artworks" itemName={pieces(picked.length)}
                message="They go to the deleted items, where an admin can restore them." onConfirm={() => { void bulkDelete(); }} />

            {/* Add Modal */}
            {isAdding && (
                <ArtworkFormModal
                    onClose={() => setIsAdding(false)}
                    collections={onUpdateCollection && can('collections', 'edit') ? collections : undefined}
                    onSave={async (newArt, collectionIds) => {
                        setIsAdding(false);
                        const saved = await onAddArtwork(newArt);
                        if (onUpdateCollection && collectionIds) syncCollections(saved.id, collectionIds, collections, onUpdateCollection);
                    }}
                />
            )}
            {pendingImport && <ImportPreview pending={pendingImport} onCancel={() => setPendingImport(null)} onConfirm={() => { void runImport(pendingImport); }} />}
        </PageRoot>
    );
};

/** "3 pictures are", "1 picture is". */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** " (2 had nothing to move)", or nothing. */
const aside = (n: number, why: string) => (n ? ` (${n} ${why})` : '');
const lostNote = (n: number) => {
    const them = n === 1 ? 'it' : 'them';
    return ` ${count(n, 'photo', 'photos')} couldn't be uploaded; add ${them} by hand.`;
};

/** " "Qty: Garage" names no location and was left out." */
function unknownNote(names: string[]): string {
    if (!names.length) return '';
    const one = names.length === 1;
    const columns = names.map(n => '"Qty: ' + n + '"').join(', ');
    return ` ${columns} ${one ? 'names no location and was' : 'name no location and were'} left out. Add ${one ? 'it' : 'them'} in Inventory settings first.`;
}

/** Each row with the photo(s) it brings, so a picture on the wrong row is caught before anything is saved. */
const ImportPreview: React.FC<{ pending: PendingImport; onCancel: () => void; onConfirm: () => void }> = ({ pending, onCancel, onConfirm }) => {
    useBackClose(true, onCancel);
    const thumbs = useMemo(() => new Map(pending.items.map(it => [it, it.photos.map(f => URL.createObjectURL(f))])), [pending]);
    useEffect(() => () => thumbs.forEach(urls => urls.forEach(u => URL.revokeObjectURL(u))), [thumbs]);
    const adds = pending.items.filter(it => it.isNew).length;
    return (
        <div className="neu-sheet z-50 grow-in">
            <div className="flex justify-between items-center p-3" style={{ paddingTop: 'calc(1rem + var(--safe-top))' }}>
                <button onClick={onCancel} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale" aria-label="Cancel import">
                    <X size={20} />
                </button>
                <h2 className="text-base font-serif text-gray-900 dark:text-white">Check the import</h2>
                <button onClick={onConfirm} className="text-gold-700 dark:text-gold-300 font-medium px-2 py-2 text-xs active-scale">
                    Import
                </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 no-scrollbar space-y-3">
                <p className="text-sm text-[var(--neu-text)]">{adds} new, {pending.items.length - adds} updated. Check each photo is on the right artwork.</p>
                {pending.notes.map(n => <p key={n} className="text-xs text-[var(--neu-text-dim)]">{n}</p>)}
                <ul className="space-y-2">
                    {pending.items.map(it => (
                        <li key={it.key} className="neu-card flex items-center gap-3 p-2">
                            <div className="flex gap-1 shrink-0">
                                {thumbs.get(it)?.length
                                    ? thumbs.get(it)!.slice(0, 3).map(u => <img key={u} src={u} alt="" className="w-12 h-12 object-cover rounded-md" />)
                                    : <div className="w-12 h-12 rounded-md flex items-center justify-center text-[var(--neu-text-dim)]" aria-label="No photo"><ImageIcon size={18} /></div>}
                            </div>
                            <div className="min-w-0">
                                <p className="text-sm text-[var(--neu-text)] truncate">{it.row.title}</p>
                                <p className="text-[12px] text-[var(--neu-text-dim)] truncate">
                                    {[it.row.customId, it.isNew ? 'New' : 'Update', it.photos.length > 3 ? `${it.photos.length} photos` : ''].filter(Boolean).join(' · ')}
                                </p>
                            </div>
                        </li>
                    ))}
                </ul>
            </div>
        </div>
    );
};

export interface ArtworkFormModalProps {
    initialData?: Artwork;
    onClose: () => void;
    /** collectionIds: the collections it should be in, when `collections` was given. */
    onSave: (artwork: Omit<Artwork, 'id' | 'createdAt'>, collectionIds?: string[]) => void;
    onDelete?: () => void;
    /** Offers to put the piece in any of these (or take it out). */
    collections?: Collection[];
}

export const ArtworkFormModal: React.FC<ArtworkFormModalProps> = ({ initialData, onClose, onSave, onDelete, collections }) => {
    useBackClose(true, onClose);
    const [collectionIds, setCollectionIds] = useState<string[]>(() =>
        (initialData ? (collections ?? []).filter(c => c.artworkIds.includes(initialData.id)).map(c => c.id) : []));
    const [formData, setFormData] = useState({
        title: initialData?.title || '',
        artist: initialData?.artist || '',
        artworkYear: initialData?.artworkYear || '',
        customId: initialData?.customId || '',
        descriptionTitle: initialData?.descriptionTitle || '',
        description: initialData?.description || '',
        dimensions: initialData?.dimensions || '',
        medium: initialData?.medium || '',
        price: initialData?.price?.toString() || '',
        plusGst: initialData?.plusGst || false,
        gstRate: initialData?.gstRate,
        imageUrls: initialData?.imageUrls ?? []
    });
    const settings = useInventorySettings();
    const { can } = useAppChrome();
    const [statusId, setStatusId] = useState(() => (initialData ? statusOf(initialData, settings).id : 'Available'));
    // Units per location as typed; a new piece starts with one at the default location.
    const [units, setUnits] = useState<Record<string, string>>(() => {
        const stock = initialData ? stockByLocation(initialData, settings) : { [defaultLocation(settings).id]: 1 };
        return Object.fromEntries(Object.entries(stock).map(([id, n]) => [id, String(n)]));
    });
    const [costText, setCostText] = useState(initialData?.costPrice ? String(initialData.costPrice) : '');
    const status = settings.statuses.find(s => s.id === statusId) ?? statusOf({ status: 'Available' }, settings);
    const shownLocations = settings.locations.filter(l => !l.archived || Number(units[l.id]) > 0);
    const stock = Object.fromEntries(Object.entries(units).map(([id, t]) => [id, Math.max(0, Math.floor(Number(t) || 0))]).filter(([, n]) => (n as number) > 0)) as Record<string, number>;
    const total = status.behaves === 'Sold' ? 0 : totalOf(stock);
    // initialData follows sync while the form is open; this keeps what it opened with.
    const [stockSeen] = useState(() => initialData && { status: initialData.status, quantity: stockOf(initialData) });
    const [isEdition, setIsEdition] = useState(!!initialData?.edition);
    const [edition, setEdition] = useState<Edition>(initialData?.edition ?? { size: '' });
    const editionField = (key: keyof Edition) => (e: React.ChangeEvent<HTMLInputElement>) =>
        setEdition(prev => ({ ...prev, [key]: e.target.value }));

    const [isUploading, setIsUploading] = useState(false);

    const cameraInputRef = useRef<HTMLInputElement>(null);
    const galleryInputRef = useRef<HTMLInputElement>(null);

    const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (status.behaves === 'Available' && total === 0) {
            toast.error(`Add how many are in stock, or choose a status other than ${status.name}.`);
            return;
        }
        // Sold holds no stock.
        const saved = status.behaves === 'Sold' ? {} : stock;
        onSave({
            ...formData,
            status: status.behaves,
            statusLabel: status.id === status.behaves ? '' : status.id,
            stock: saved,
            quantity: totalOf(saved),
            location: stockLabel(saved, settings, false),
            price: Number(formData.price) || 0,
            // 0 says "no rate" to the server (absent would keep the stored one).
            gstRate: formData.gstRate ?? 0,
            // Without "change" the server keeps the stored cost; the copy on this device keeps it too.
            costPrice: can('costs', 'edit') ? Math.max(0, Number(costText) || 0) : initialData?.costPrice,
            edition: isEdition ? edition : undefined,
            stockSeen,
        }, collections ? collectionIds : undefined);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const { name, value, type } = e.target;
        if (type === 'checkbox') {
            const checked = (e.target as HTMLInputElement).checked;
            setFormData(prev => ({ ...prev, [name]: checked }));
        } else {
            setFormData(prev => ({ ...prev, [name]: value }));
        }
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        // Reset input value so the same file can be selected again if needed
        void uploadFiles([...(e.target.files ?? [])]).finally(() => { e.target.value = ''; });
    };

    const [dragging, setDragging] = useState(false);
    const dropProps = {
        onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDragging(true); },
        onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); },
        onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setDragging(false);
            const files = [...e.dataTransfer.files];
            const images = files.filter(f => f.type.startsWith('image/'));
            if (images.length < files.length) toast.error('Only photos can be added here.');
            if (!isUploading) void uploadFiles(images);
        },
    };

    const uploadFiles = async (files: File[]) => {
        if (!files.length) return;
        setIsUploading(true);
        // One at a time, so the photos keep the order they were picked in.
        for (const file of files) {
            try {
                const result = await storageService.upload(file);
                setFormData(prev => ({ ...prev, imageUrls: [...prev.imageUrls, result.url] }));
            } catch (error) {
                console.error('Upload failed:', error);
                toast.error(`Couldn't upload ${file.name}. Please try again.`);
            }
        }
        setIsUploading(false);
    };

    const handleRemoveImage = async (indexToRemove: number) => {
        const urlToRemove = formData.imageUrls[indexToRemove];
        // Only attempt R2 deletion for R2-hosted files (not legacy data URLs)
        const key = urlToRemove ? fileKeyOf(urlToRemove) : null;
        if (key) {
            try {
                await storageService.delete(key);
            } catch (error) {
                console.error('Failed to delete from R2:', error);
            }
        }
        setFormData(prev => ({
            ...prev,
            imageUrls: prev.imageUrls.filter((_, index) => index !== indexToRemove)
        }));
    };

    const handleSetAsCover = (indexToCover: number) => {
        if (indexToCover === 0) return;
        setFormData(prev => {
            const newImageUrls = [...prev.imageUrls];
            const coverImage = newImageUrls.splice(indexToCover, 1)[0];
            newImageUrls.unshift(coverImage);
            return {
                ...prev,
                imageUrls: newImageUrls
            };
        });
    };

    // The GST picker: a rate from the card, "+ GST" without a rate (older pieces), or none.
    let gstValue = '';
    if (formData.gstRate) gstValue = String(formData.gstRate);
    else if (formData.plusGst) gstValue = 'plus';
    const gstOptions = [...new Set([...settings.gstRates, ...(formData.gstRate ? [formData.gstRate] : [])])].sort((a, b) => a - b);
    const setGst = (v: string) => setFormData(prev => ({ ...prev, gstRate: Number(v) || undefined, plusGst: v !== '' }));
    const margin = marginOf(Number(formData.price), Number(costText));
    const pickable = (collections ?? []).filter(c => !collectionIds.includes(c.id));
    const tile = 'aspect-square rounded-2xl flex flex-col items-center justify-center gap-1.5 text-[12px] font-medium active-scale disabled:opacity-60 transition-colors';

    return (
        <div className="neu-sheet z-50 grow-in" {...dropProps}>
            <div className="flex justify-between items-center gap-2 p-3" style={{ paddingTop: 'calc(1rem + var(--safe-top))' }}>
                <button type="button" onClick={onClose} aria-label="Close" className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale">
                    <X size={20} />
                </button>
                <h2 className="text-base font-serif text-gray-900 dark:text-white">{initialData ? 'Edit artwork' : 'New artwork'}</h2>
                <div className="flex items-center gap-2">
                    {initialData && onDelete && (
                        <button type="button" onClick={onDelete} aria-label="Delete artwork" className="neu-icon-btn text-red-500 active-scale">
                            <Trash2 size={18} />
                        </button>
                    )}
                    <Button type="submit" form="add-art-form" variant="primary" className="!py-1.5 !px-4 text-xs">Save</Button>
                </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 lg:p-6 no-scrollbar relative">
                <form id="add-art-form" onSubmit={handleSubmit} className="max-w-2xl mx-auto w-full flex flex-col gap-4 pb-10">

                    {/* Photos: tiles, then Camera and Upload; drop photos anywhere on the sheet. */}
                    <section className={`neu-card p-4 lg:p-5 transition-shadow ${dragging ? 'ring-2 ring-gold-400' : ''}`}>
                        <SectionTitle actions={formData.imageUrls.length > 0 && <span className="text-[12px] text-[var(--neu-text-dim)]">{formData.imageUrls.length} · first is the cover</span>}>Photos</SectionTitle>
                        {formData.imageUrls.length === 0 && !isUploading && (
                            <div className="mb-3 flex items-center gap-3 text-[var(--neu-text-dim)]">
                                <span className="w-10 h-10 rounded-xl home-tint-gold flex items-center justify-center shrink-0"><ImagePlus size={18} /></span>
                                <p className="text-[13px]">{dragging ? 'Drop the photos to add them' : 'Add a few photos. Drag them here, take one, or upload.'}</p>
                            </div>
                        )}
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
                            {formData.imageUrls.map((url: string, idx: number) => (
                                <div key={url} className="relative aspect-square rounded-2xl overflow-hidden tile-backdrop animate-scale-in">
                                    <img loading="lazy" decoding="async" src={getThumbUrl(url)} alt={`Photo ${idx + 1}`} className="w-full h-full object-contain p-1" />
                                    <button type="button" onClick={() => { void handleRemoveImage(idx); }} aria-label={`Remove photo ${idx + 1}`}
                                        className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center backdrop-blur-sm active-scale">
                                        <X size={14} />
                                    </button>
                                    {idx === 0 ? (
                                        <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 bg-black/60 text-white text-[12px] px-2 py-0.5 rounded-full backdrop-blur-sm">
                                            <Star size={11} className="fill-current" /> Cover
                                        </span>
                                    ) : (
                                        <button type="button" onClick={() => handleSetAsCover(idx)} aria-label={`Make photo ${idx + 1} the cover`}
                                            className="absolute bottom-1.5 left-1.5 w-7 h-7 rounded-full bg-black/45 text-white flex items-center justify-center backdrop-blur-sm active-scale">
                                            <Star size={13} />
                                        </button>
                                    )}
                                </div>
                            ))}
                            {isUploading ? (
                                <div className={`${tile} neu-inset text-[var(--neu-text-dim)]`}>
                                    <Loader2 size={22} className="animate-spin" /> Uploading…
                                </div>
                            ) : (
                                <>
                                    <button type="button" onClick={() => cameraInputRef.current?.click()} className={`${tile} home-tint-blue`}>
                                        <Camera size={22} /> Camera
                                    </button>
                                    <button type="button" onClick={() => galleryInputRef.current?.click()} className={`${tile} home-tint-gold`}>
                                        <ImagePlus size={22} /> Upload
                                    </button>
                                </>
                            )}
                        </div>
                    </section>

                    <section className="neu-card p-4 lg:p-5 space-y-4">
                        <Field label="Title *" htmlFor="artwork-title">
                            <input id="artwork-title" required name="title" value={formData.title} onChange={handleChange} className="neu-field text-base font-serif" placeholder="e.g. Starry Night" />
                        </Field>

                        <div className="grid grid-cols-2 gap-3">
                            <Field label="Price (₹) *" htmlFor="artwork-price">
                                <input id="artwork-price" required type="number" min="0" inputMode="decimal" name="price" value={formData.price} onChange={handleChange} className="neu-field" placeholder="0" />
                            </Field>
                            <Field label="GST" htmlFor="artwork-gst">
                                <select id="artwork-gst" value={gstValue} onChange={e => setGst(e.target.value)} className="neu-field">
                                    <option value="">No GST</option>
                                    {gstValue === 'plus' && <option value="plus">+ GST (no rate)</option>}
                                    {gstOptions.map(r => <option key={r} value={String(r)}>+ {r}% GST</option>)}
                                </select>
                            </Field>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <Field label="Dimensions" htmlFor="artwork-dimensions">
                                <input id="artwork-dimensions" name="dimensions" value={formData.dimensions} onChange={handleChange} className="neu-field" placeholder="24 x 36 in" />
                            </Field>
                            <Field label="Medium" htmlFor="artwork-medium">
                                <input id="artwork-medium" name="medium" value={formData.medium} onChange={handleChange} className="neu-field" placeholder="Oil on canvas" />
                            </Field>
                        </div>

                        {can('costs', 'edit') && (
                            <Field label="Cost price (₹)" htmlFor="artwork-cost"
                                hint={margin ? `Margin ₹${margin.amount.toLocaleString('en-IN')} (${margin.percent}%)` : undefined}>
                                <input id="artwork-cost" type="number" min="0" inputMode="decimal" value={costText} onChange={e => setCostText(e.target.value)} className="neu-field" placeholder="What it cost you" />
                            </Field>
                        )}

                        <div className="grid grid-cols-2 gap-3">
                            <Field label="Inventory ID" htmlFor="artwork-customid">
                                <input id="artwork-customid" name="customId" value={formData.customId} onChange={handleChange} className="neu-field" placeholder="ART-001" />
                            </Field>
                            <Field label="Status" htmlFor="artwork-status">
                                <select id="artwork-status" value={status.id} onChange={e => setStatusId(e.target.value)} className="neu-field">
                                    {settings.statuses.filter(s => !s.archived || s.id === status.id).map(s => (
                                        <option key={s.id} value={s.id}>{s.name}{s.id === s.behaves ? '' : ` (like ${settings.statuses.find(b => b.id === s.behaves)?.name ?? s.behaves})`}</option>
                                    ))}
                                </select>
                            </Field>
                        </div>

                        <div className="grid grid-cols-[2fr_1fr] gap-3">
                            <Field label="Artist" htmlFor="artwork-artist">
                                <input id="artwork-artist" name="artist" value={formData.artist} onChange={handleChange} className="neu-field" placeholder="e.g. Vincent van Gogh" />
                            </Field>
                            <Field label="Year" htmlFor="artwork-year">
                                <input id="artwork-year" name="artworkYear" value={formData.artworkYear} onChange={handleChange} className="neu-field" placeholder="1889" />
                            </Field>
                        </div>

                        <fieldset>
                            <legend className="neu-label">Quantity in stock{status.behaves === 'Sold' ? '' : ` · ${total} in all`}</legend>
                            {status.behaves === 'Sold' ? (
                                <p className="text-[12px] text-[var(--neu-text-dim)]">A sold piece holds no stock.</p>
                            ) : (
                                <div className="grid grid-cols-2 gap-2">
                                    {shownLocations.map(l => (
                                        <label key={l.id} className="flex items-center gap-2 min-w-0">
                                            <span className="text-[12px] text-[var(--neu-text)] truncate flex-1">{l.name}</span>
                                            <input type="number" min="0" step="1" inputMode="numeric" value={units[l.id] ?? ''} placeholder="0"
                                                onChange={e => setUnits(prev => ({ ...prev, [l.id]: e.target.value }))} className="neu-field w-20 text-right" aria-label={`Units at ${l.name}`} />
                                        </label>
                                    ))}
                                </div>
                            )}
                        </fieldset>

                        <div>
                            <Field label="Edition" htmlFor="artwork-edition">
                                <select id="artwork-edition" value={isEdition ? 'edition' : 'unique'} onChange={e => setIsEdition(e.target.value === 'edition')} className="neu-field">
                                    <option value="unique">Unique work</option>
                                    <option value="edition">Edition</option>
                                </select>
                            </Field>
                            {isEdition && (
                                <div className="grid grid-cols-3 gap-3 mt-3">
                                    <Field label="This copy" htmlFor="edition-number">
                                        <input id="edition-number" value={edition.number ?? ''} onChange={editionField('number')} className="neu-field" placeholder="3 or AP 1" />
                                    </Field>
                                    <Field label="Edition size *" htmlFor="edition-size">
                                        <input id="edition-size" required type="number" min="1" inputMode="numeric" value={edition.size} onChange={editionField('size')} className="neu-field" placeholder="10" />
                                    </Field>
                                    <Field label="Artist proofs" htmlFor="edition-proofs">
                                        <input id="edition-proofs" type="number" min="0" inputMode="numeric" value={edition.proofs ?? ''} onChange={editionField('proofs')} className="neu-field" placeholder="2" />
                                    </Field>
                                </div>
                            )}
                        </div>

                        {!!collections?.length && (
                            <Field label="Collections" htmlFor="artwork-collection">
                                <select id="artwork-collection" value="" disabled={pickable.length === 0}
                                    onChange={e => { const id = e.target.value; if (id) setCollectionIds(prev => [...prev, id]); }} className="neu-field">
                                    <option value="">{pickable.length ? 'Add to a collection…' : 'In every collection'}</option>
                                    {pickable.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </select>
                                {collectionIds.length > 0 && (
                                    <div className="mt-2 flex flex-wrap gap-2">
                                        {collectionIds.map(id => {
                                            const c = collections.find(x => x.id === id);
                                            return c && (
                                                <span key={id} className="neu-pill neu-pill-active !cursor-default !pr-1.5">
                                                    {c.name}
                                                    <button type="button" aria-label={`Remove from ${c.name}`} onClick={() => setCollectionIds(prev => prev.filter(x => x !== id))}
                                                        className="w-5 h-5 rounded-full flex items-center justify-center active-scale"><X size={12} /></button>
                                                </span>
                                            );
                                        })}
                                    </div>
                                )}
                            </Field>
                        )}

                        <Field label="Description title" htmlFor="artwork-description-title">
                            <input id="artwork-description-title" name="descriptionTitle" value={formData.descriptionTitle} onChange={handleChange} className="neu-field" placeholder="e.g. Provenance or Exhibition History" />
                        </Field>
                        <Field label="Description" htmlFor="artwork-description">
                            <textarea id="artwork-description" name="description" value={formData.description} onChange={handleChange} rows={3} className="neu-field" placeholder="Details about the artwork" />
                        </Field>
                    </section>
                </form>
            </div>

            <input type="file" accept="image/*" capture="environment" ref={cameraInputRef} className="hidden" onChange={handleFileChange} />
            <input type="file" accept="image/*" multiple ref={galleryInputRef} className="hidden" onChange={handleFileChange} />
        </div>
    );
};
