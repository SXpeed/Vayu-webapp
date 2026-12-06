import React, { useState, useRef, useEffect } from 'react';
import { PageRoot, PageHeader, PageBody, Card, SectionTitle } from '../components/ui';
import { getThumbUrl } from '../services/storageService';
import toast from 'react-hot-toast';
import { Edit2, X, Image as ImageIcon, Library, Receipt, Share2 } from 'lucide-react';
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
    collections?: Collection[];
    onUpdateCollection?: (collection: Collection) => unknown;
}

export const ArtworkDetailView: React.FC<ArtworkDetailViewProps> = ({ artwork, onClose, onUpdateArtwork, onDeleteArtwork, onSell, collections = [], onUpdateCollection }) => {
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
    const actionTile = 'flex-1 min-w-0 neu-raised-sm neu-btn rounded-2xl h-[4.25rem] flex flex-col items-center justify-center gap-1.5 text-[12px] font-medium text-[var(--neu-text)] active-scale';

    return (
        <div className="absolute inset-0 bg-[var(--neu-bg)] z-[60] flex flex-col animate-fade-in-up">
            <PageRoot width="wide">
                <PageHeader title={artwork.title || 'Untitled'} subtitle={artistLine || undefined} onBack={onClose} />
                <PageBody className="text-[var(--neu-text)] space-y-3 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:gap-6 lg:items-start">
                    {/* Photos: an inset frame, dots over it, thumbnails under it */}
                    <div className="space-y-2.5 lg:sticky lg:top-0">
                        <div className="neu-card p-2">
                            <div className="relative neu-inset rounded-[1.25rem] overflow-hidden aspect-[4/5] sm:aspect-[4/3] max-h-[62dvh] w-full">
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
                                                className="w-full h-full snap-center shrink-0 p-5 border-none bg-transparent cursor-zoom-in flex items-center justify-center"
                                            >
                                                <img
                                                    src={url}
                                                    // The tile's picture morphs into this one (Atelier style; appStyle.ts).
                                                    style={idx === 0 ? { viewTransitionName: 'at-art' } : undefined}
                                                    alt={`${artwork.title} - ${idx + 1}`}
                                                    loading={idx === 0 ? 'eager' : 'lazy'}
                                                    decoding="async"
                                                    className="max-w-full max-h-full object-contain rounded-lg shadow-[0_18px_36px_-16px_rgba(0,0,0,0.45)]"
                                                />
                                            </button>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="absolute inset-0 flex items-center justify-center text-[var(--neu-text-dim)]">
                                        <ImageIcon size={48} strokeWidth={1} />
                                    </div>
                                )}
                                {imageCount > 0 && <PreviewOnlyNote src={shownUrl} />}
                                {imageCount > 1 && (
                                    <span className="absolute bottom-3 left-1/2 -translate-x-1/2 neu-status px-2.5 py-1.5 flex items-center gap-1.5" aria-hidden="true">
                                        {artwork.imageUrls.slice(0, 8).map((url, idx) => (
                                            <span key={url} className={`block h-1.5 rounded-full transition-all duration-300 ${idx === activeImageIndex ? 'w-4 bg-[var(--neu-gold)]' : 'w-1.5 bg-[var(--neu-text-dim)] opacity-40'}`} />
                                        ))}
                                    </span>
                                )}
                            </div>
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
                                        className={`shrink-0 w-14 h-14 rounded-xl overflow-hidden neu-inset transition-opacity ${idx === activeImageIndex ? 'ring-2 ring-[var(--neu-gold)]' : 'opacity-60'}`}
                                    >
                                        <img src={getThumbUrl(url)} alt="" loading="lazy" className="w-full h-full object-contain" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="space-y-3 lg:space-y-4">
                        {/* Price, where it stands, and what to do with it */}
                        <Card>
                            <div className="flex items-start justify-between gap-3">
                                <p className="text-[1.75rem] leading-none font-semibold tabular-nums text-[var(--neu-gold)]">
                                    ₹{artwork.price.toLocaleString('en-IN')}
                                    {artwork.plusGst && <span className="ml-1.5 text-xs font-normal text-[var(--neu-text-dim)]">+ GST</span>}
                                </p>
                                <span className={`neu-status shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium ${statusClass}`}>
                                    <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden="true" />
                                    {status.name}
                                </span>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-1.5 text-[11.5px] text-[var(--neu-text-dim)]">
                                <span className="neu-inset rounded-full px-2.5 py-1 tabular-nums">{stockOf(artwork)} in stock</span>
                                {artwork.customId && <span className="neu-inset rounded-full px-2.5 py-1 uppercase tracking-[0.08em]">{artwork.customId}</span>}
                                {where && <span className="neu-inset rounded-full px-2.5 py-1">{where}</span>}
                            </div>
                            <div className="mt-4 flex gap-2.5">
                                <button type="button" onClick={() => { void handleShare(); }} className={actionTile}>
                                    <Share2 size={17} className="text-[var(--neu-gold)]" />Share
                                </button>
                                <IfCan section="inventory">
                                    <button type="button" onClick={() => setIsEditing(true)} className={actionTile}>
                                        <Edit2 size={17} className="text-[var(--neu-gold)]" />Edit
                                    </button>
                                </IfCan>
                                {canSell && onSell && (
                                    <IfCan section="invoices">
                                        <button type="button" onClick={() => onSell(artwork)} className={actionTile}>
                                            <Receipt size={17} className="text-[var(--neu-gold)]" />Sell
                                        </button>
                                    </IfCan>
                                )}
                            </div>
                        </Card>

                        {details.length > 0 && (
                            <Card>
                                <SectionTitle>Details</SectionTitle>
                                <dl className="grid grid-cols-2 gap-2">
                                    {details.map(d => (
                                        <div key={d.label} className="neu-inset rounded-xl px-3 py-2.5 min-w-0">
                                            <dt className="text-[10.5px] uppercase tracking-[0.1em] text-[var(--neu-text-dim)]">{d.label}</dt>
                                            <dd className="mt-0.5 text-[13.5px] font-medium break-words">{d.value}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </Card>
                        )}

                        {inCollections.length > 0 && (
                            <Card>
                                <SectionTitle>Collections</SectionTitle>
                                <div className="flex flex-wrap gap-2">
                                    {inCollections.map(c => (
                                        <span key={c.id} className="neu-pill inline-flex items-center gap-1.5"><Library size={12} aria-hidden="true" />{c.name}</span>
                                    ))}
                                </div>
                            </Card>
                        )}

                        <StockPanel artwork={artwork} onUpdateArtwork={onUpdateArtwork} />

                        {artwork.description && (
                            <Card>
                                <SectionTitle>{artwork.descriptionTitle || 'About this piece'}</SectionTitle>
                                <p className="text-sm leading-relaxed whitespace-pre-wrap">{artwork.description}</p>
                            </Card>
                        )}
                    </div>
                </PageBody>
            </PageRoot>

            {/* Full Screen Image Viewer */}
            {isFullScreen && artwork.imageUrls.length > 0 && (
                <div className="absolute inset-0 z-[100] bg-[var(--neu-bg)] flex flex-col animate-fade-in overflow-hidden">

                    <div className="px-3 pb-2 z-20 flex justify-between items-center" style={{ paddingTop: 'calc(1rem + var(--safe-top))' }}>
                        <div className="w-9"></div>
                        {artwork.imageUrls.length > 1 ? (
                            <span className="neu-status px-3 py-1 text-[11px] font-medium tracking-widest text-[var(--neu-text-dim)]">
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
