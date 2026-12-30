import React, { useState, useRef, useEffect } from 'react';
import { PageRoot, PageHeader, PageBody, GhostIconButton } from '../components/ui';
import { getThumbUrl } from '../services/storageService';
import toast from 'react-hot-toast';
import { Copy, Edit2, X, Image as ImageIcon, Library, Receipt, Share2 } from '../components/icons';
import { Artwork, Collection, editionLabel, stockOf } from '../types';
import { ArtworkFormModal } from './ArtworksView';
import { TypeDeleteDialog } from '../components/TypeDeleteDialog';
import { ZoomableImage } from '../components/ZoomableImage';
import { PreviewOnlyNote } from '../components/PreviewOnlyNote';
import { IfCan, useAppChrome } from '../components/Layout';
import { useBackClose } from '../hooks/useBackClose';
import { useInventorySettings } from '../services/inventorySettingsService';
import { statusOf, stockByLocation, stockLabel, syncCollections } from '../inventoryRules';
import { STATUS_TEXT, StockPanel } from './inventoryTools';

interface ArtworkDetailViewProps {
    artwork: Artwork;
    onClose: () => void;
    onUpdateArtwork: (artwork: Artwork) => void;
    onDeleteArtwork: (id: string) => void;
    /** Starts a tax invoice for this piece in Billing. */
    onSell?: (artwork: Artwork) => void;
    /** Makes a copy of this piece (the next of a series or edition) and opens it. */
    onDuplicate?: (artwork: Artwork) => void;
    collections?: Collection[];
    onUpdateCollection?: (collection: Collection) => unknown;
    /** The phone's bottom navigation, so another section is one tap away from here too. */
    dock?: React.ReactNode;
}

export const ArtworkDetailView: React.FC<ArtworkDetailViewProps> = ({ artwork, onClose, onUpdateArtwork, onDeleteArtwork, onSell, onDuplicate, collections = [], onUpdateCollection, dock }) => {
    const [activeImageIndex, setActiveImageIndex] = useState(0);
    const [isEditing, setIsEditing] = useState(false);
    const [isFullScreen, setIsFullScreen] = useState(false);
    useBackClose(isFullScreen, () => setIsFullScreen(false));

    const mainCarouselRef = useRef<HTMLDivElement>(null);
    const fullScreenCarouselRef = useRef<HTMLDivElement>(null);

    const { can } = useAppChrome();
    const canFile = !!onUpdateCollection && can('collections', 'edit');
    const handleSaveEdit = (updatedData: Omit<Artwork, 'id' | 'createdAt'>, collectionIds?: string[]) => {
        if (canFile && onUpdateCollection && collectionIds) syncCollections(artwork.id, collectionIds, collections, onUpdateCollection);
        onUpdateArtwork({
            ...updatedData,
            id: artwork.id,
            createdAt: artwork.createdAt
        });
        setIsEditing(false);
    };

    const [confirmOpen, setConfirmOpen] = useState(false);

    const handleDelete = () => {
        setConfirmOpen(true);
    };



    const artistLine = [artwork.artist, artwork.artworkYear].filter(Boolean).join(', ');

    const settings = useInventorySettings();
    const status = statusOf(artwork, settings);
    const statusClass = STATUS_TEXT[status.color];
    const where = stockLabel(stockByLocation(artwork, settings), settings, false);

    const imageCount = artwork.imageUrls.length;

    // The first photo opens as the tile's small picture (already on the device) and turns
    // into the full one once that can be drawn, so nothing pops in while the page opens.
    const firstUrl = artwork.imageUrls[0];
    const [fullUrl, setFullUrl] = useState('');
    useEffect(() => {
        if (!firstUrl) return;
        let current = true;
        const full = new Image();
        full.src = firstUrl;
        full.decode().then(() => { if (current) setFullUrl(firstUrl); }).catch(() => { /* the small one stays */ });
        return () => { current = false; };
    }, [firstUrl]);

    /** Dots are tappable: scroll the carousel; its onScroll syncs the index. */
    const goToImage = (idx: number) => {
        const el = mainCarouselRef.current;
        if (el) el.scrollTo({ left: idx * el.clientWidth, behavior: 'smooth' });
    };

    // Only what is filled in: an empty field says nothing worth a row.
    const specs = [
        { label: 'Medium', value: artwork.medium },
        { label: 'Dimensions', value: artwork.dimensions },
        { label: 'Location', value: where },
    ].filter(x => x.value?.trim());
    const details = [
        { label: 'Medium', value: artwork.medium },
        { label: 'Dimensions', value: artwork.dimensions },
        { label: 'Edition', value: editionLabel(artwork.edition) },
        { label: 'Location', value: where },
    ].filter(x => x.value?.trim());

    const priceText = `₹${artwork.price.toLocaleString('en-IN')}${artwork.plusGst ? ' + GST' : ''}`;

    // The photo on screen, fetched ahead: iPhones refuse to share once an
    // await has passed after the tap, so the file must be ready at the tap.
    const shareFile = useRef<File | null>(null);
    const shownUrl = artwork.imageUrls[activeImageIndex] ?? artwork.imageUrls[0];
    useEffect(() => {
        shareFile.current = null;
        if (!shownUrl || !navigator.canShare) return;
        let current = true;
        fetch(shownUrl)
            .then(r => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
            .then(blob => {
                const file = new File([blob], `${artwork.title || 'artwork'}.${blob.type.split('/')[1] || 'jpg'}`, { type: blob.type || 'image/jpeg' });
                if (current && navigator.canShare({ files: [file] })) shareFile.current = file;
            })
            .catch(() => { /* shares the text without the photo */ });
        return () => { current = false; };
    }, [shownUrl, artwork.title]);

    const handleShare = async () => {
        const text = [artwork.title, artistLine, priceText, ...specs.map(s => `${s.label}: ${s.value}`)].filter(Boolean).join('\n');
        try {
            if (navigator.share) {
                await navigator.share(shareFile.current ? { files: [shareFile.current], title: artwork.title, text } : { title: artwork.title, text });
            } else {
                await navigator.clipboard.writeText(text);
                toast.success('Details copied');
            }
        } catch (e) {
            if ((e as Error).name !== 'AbortError') toast.error('Could not share');
        }
    };

    const canSell = !!onSell && artwork.status === 'Available' && stockOf(artwork) > 0;
    const inCollections = collections.filter(c => c.artworkIds.includes(artwork.id));
    const stockLine = [`${stockOf(artwork)} in stock`, where].filter(Boolean).join(' · ');

    return (
        <div data-artwork-detail className="absolute inset-0 z-[60] flex flex-col">
            <PageRoot width="wide" className="bg-[var(--neu-bg)]">
                <PageHeader title={artwork.title || 'Untitled'} subtitle={artistLine || undefined} onBack={onClose}
                    actions={
                        <IfCan section="inventory">
                            {onDuplicate && <GhostIconButton label="Duplicate this piece" onClick={() => onDuplicate(artwork)} icon={<Copy size={18} />} />}
                            <GhostIconButton label="Edit" onClick={() => setIsEditing(true)} icon={<Edit2 size={18} />} />
                        </IfCan>
                    } />
                <PageBody className="text-[var(--neu-text)] space-y-2.5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1.4fr)_minmax(20rem,1fr)] lg:gap-6 lg:items-start">
                    {/* Photos: one frame, as tall as the screen allows on a computer; thumbnails under it */}
                    <div className="space-y-2.5 lg:sticky lg:top-0">
                        <div className="relative home-glass rounded-2xl overflow-hidden aspect-[4/5] max-h-[60dvh] sm:aspect-[4/3] lg:aspect-auto lg:max-h-none lg:h-[calc(100dvh-13rem)] lg:min-h-[22rem] w-full">
                            {imageCount > 0 ? (
                                <div
                                    ref={mainCarouselRef}
                                    className="absolute inset-0 flex overflow-x-auto snap-x snap-mandatory no-scrollbar"
                                    onScroll={(e) => {
                                        const el = e.target as HTMLElement;
                                        setActiveImageIndex(Math.round(el.scrollLeft / el.clientWidth));
                                    }}
                                >
                                    {artwork.imageUrls.map((url, idx) => (
                                        <button
                                            key={url}
                                            type="button"
                                            onClick={() => setIsFullScreen(true)}
                                            aria-label="View full screen"
                                            className="w-full h-full snap-center shrink-0 p-3 sm:p-5 border-none bg-transparent cursor-zoom-in flex items-center justify-center"
                                        >
                                            <img
                                                // 0.1x: the small picture is laid out as if ten times its size, so it fills the frame like the full photo.
                                                {...(idx === 0 && fullUrl !== url ? { srcSet: `${getThumbUrl(url)} 0.1x` } : { src: url })}
                                                // Going back, this shrinks into the tile's picture (appStyle.ts).
                                                style={idx === 0 ? { viewTransitionName: 'at-art' } : undefined}
                                                alt={`${artwork.title} - ${idx + 1}`}
                                                loading={idx === 0 ? 'eager' : 'lazy'}
                                                decoding={idx === 0 ? 'sync' : 'async'}
                                                className="max-w-full max-h-full object-contain rounded-lg shadow-[0_18px_36px_-16px_rgba(0,0,0,0.45)]"
                                            />
                                        </button>
                                    ))}
                                </div>
                            ) : (
                                <div className="absolute inset-0 flex items-center justify-center text-[var(--neu-text-dim)]">
                                    <ImageIcon size={48} />
                                </div>
                            )}
                            {imageCount > 0 && <PreviewOnlyNote src={shownUrl} />}
                            {imageCount > 1 && (
                                <span className="absolute top-3 right-3 rounded-full bg-black/45 text-white px-2.5 py-1 text-[12px] font-medium tabular-nums" aria-hidden="true">
                                    {activeImageIndex + 1} / {imageCount}
                                </span>
                            )}
                        </div>
                        {imageCount > 1 && (
                            <div className="flex gap-2 overflow-x-auto no-scrollbar px-1 py-1">
                                {artwork.imageUrls.map((url, idx) => (
                                    <button
                                        key={url}
                                        type="button"
                                        onClick={() => goToImage(idx)}
                                        aria-label={`Image ${idx + 1} of ${imageCount}`}
                                        aria-current={idx === activeImageIndex ? 'true' : undefined}
                                        className={`shrink-0 w-14 h-14 lg:w-16 lg:h-16 rounded-xl overflow-hidden tile-backdrop transition-opacity ${idx === activeImageIndex ? 'ring-2 ring-[var(--neu-gold)]' : 'opacity-60 ring-1 ring-[var(--neu-line)]'}`}
                                    >
                                        <img src={getThumbUrl(url)} alt="" loading="lazy" className="w-full h-full object-contain" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="space-y-2.5">
                        {/* One surface, like an inquiry: parts split by a hairline, facts one per line. */}
                        <section className="home-glass rounded-2xl overflow-hidden">
                            <div className="px-3.5 pt-3.5 pb-3">
                                <div className="flex items-center justify-between gap-3">
                                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium neu-status ${statusClass}`}>
                                        <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden="true" />
                                        {status.name}
                                    </span>
                                    {artwork.customId && <span className="text-[12px] text-[var(--neu-text-dim)] tabular-nums truncate">{artwork.customId}</span>}
                                </div>
                                <p className="mt-2.5 text-[1.75rem] leading-none font-semibold tabular-nums text-[var(--neu-gold)]">
                                    ₹{artwork.price.toLocaleString('en-IN')}
                                    {artwork.plusGst && <span className="ml-1.5 text-[12px] font-normal text-[var(--neu-text-dim)]">+ GST</span>}
                                </p>
                                <p className="mt-1.5 text-[13px] text-[var(--neu-text-dim)]">{stockLine}</p>
                            </div>

                            {(details.length > 0 || inCollections.length > 0) && (
                                <dl className="px-3.5 py-2 border-t border-[var(--neu-line)]">
                                    {details.map(d => (
                                        <div key={d.label} className="flex items-start gap-2 py-1.5 text-[13.5px]">
                                            <dt className="w-[5.5rem] shrink-0 text-[12.5px] text-[var(--neu-text-dim)] pt-px">{d.label}</dt>
                                            <dd className="min-w-0 break-words text-[var(--neu-text)]">{d.value}</dd>
                                        </div>
                                    ))}
                                    {inCollections.length > 0 && (
                                        <div className="flex items-start gap-2 py-1.5 text-[13.5px]">
                                            <dt className="w-[5.5rem] shrink-0 text-[12.5px] text-[var(--neu-text-dim)] pt-0.5">Collections</dt>
                                            <dd className="min-w-0 flex flex-wrap gap-1.5">
                                                {inCollections.map(c => (
                                                    <span key={c.id} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium home-tint-amber"><Library size={12} aria-hidden="true" />{c.name}</span>
                                                ))}
                                            </dd>
                                        </div>
                                    )}
                                </dl>
                            )}

                            {artwork.description && (
                                <div className="px-3.5 py-3 border-t border-[var(--neu-line)]">
                                    <p className="text-[12.5px] text-[var(--neu-text-dim)]">{artwork.descriptionTitle || 'About this piece'}</p>
                                    <p className="mt-0.5 text-[13.5px] leading-relaxed text-[var(--neu-text)] whitespace-pre-wrap">{artwork.description}</p>
                                </div>
                            )}

                            {/* What to do with it */}
                            <div className="px-3.5 py-3 border-t border-[var(--neu-line)] flex gap-2">
                                {canSell && onSell && (
                                    <IfCan section="invoices">
                                        <button type="button" onClick={() => onSell(artwork)}
                                            className="flex-1 h-10 rounded-full neu-accent flex items-center justify-center gap-1.5 text-[13px] font-semibold active-scale">
                                            <Receipt size={15} /> Sell
                                        </button>
                                    </IfCan>
                                )}
                                <button type="button" onClick={() => { void handleShare(); }}
                                    className="flex-1 h-10 rounded-full home-tint-blue flex items-center justify-center gap-1.5 text-[13px] font-semibold active-scale">
                                    <Share2 size={15} /> Share
                                </button>
                            </div>
                        </section>

                        <StockPanel artwork={artwork} onUpdateArtwork={onUpdateArtwork} />
                    </div>
                </PageBody>
            </PageRoot>
            {/* This page covers the shell's phone dock, so it carries one: under its own pop-ups, as on every screen. */}
            {dock}

            {/* Full Screen Image Viewer */}
            {isFullScreen && artwork.imageUrls.length > 0 && (
                <div className="absolute inset-0 z-[100] bg-[var(--neu-bg)] flex flex-col animate-fade-in overflow-hidden">

                    <div className="px-3 pb-2 z-20 flex justify-between items-center" style={{ paddingTop: 'calc(1rem + var(--safe-top))' }}>
                        <div className="w-9"></div>
                        {artwork.imageUrls.length > 1 ? (
                            <span className="neu-status px-3 py-1 text-[12px] font-medium tracking-widest text-[var(--neu-text-dim)]">
                                {activeImageIndex + 1} / {artwork.imageUrls.length}
                            </span>
                        ) : <div />}
                        <button
                            onClick={() => setIsFullScreen(false)}
                            aria-label="Close"
                            className="neu-icon-btn neu-btn active-scale"
                        >
                            <X size={16} />
                        </button>
                    </div>

                    <div
                        ref={fullScreenCarouselRef}
                        className="flex-1 w-full h-full flex overflow-x-auto snap-x snap-mandatory no-scrollbar pb-[calc(72px+var(--safe-bottom-ui))] lg:pb-4 relative z-10"
                        onScroll={(e) => {
                            const scrollLeft = (e.target as HTMLElement).scrollLeft;
                            const width = (e.target as HTMLElement).clientWidth;
                            setActiveImageIndex(Math.round(scrollLeft / width));
                        }}
                    >
                        {artwork.imageUrls.map((url, idx) => (
                            <div key={url} className="w-full h-full snap-center shrink-0 p-3 flex items-center justify-center relative">
                                <ZoomableImage
                                    src={url}
                                    alt={`${artwork.title} - ${idx + 1}`}
                                    className="max-w-full max-h-full object-contain drop-shadow-2xl"
                                />
                            </div>
                        ))}
                    </div>


                </div>
            )}

            {isEditing && (
                <ArtworkFormModal
                    initialData={artwork}
                    collections={canFile ? collections : undefined}
                    onClose={() => setIsEditing(false)}
                    onSave={handleSaveEdit}
                    onDelete={handleDelete}
                />
            )}

            <TypeDeleteDialog
                isOpen={confirmOpen}
                title="Delete artwork"
                itemName={artwork.title}
                message="it will be archived for admin review"
                onClose={() => setConfirmOpen(false)}
                onConfirm={() => {
                    onDeleteArtwork(artwork.id);
                    setConfirmOpen(false);
                    onClose(); // Close the detail view after deletion
                }}
            />
        </div>
    );
};
