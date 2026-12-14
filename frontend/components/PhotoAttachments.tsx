import React, { useRef, useState } from 'react';
import { useBackClose } from '../hooks/useBackClose';
import { Camera, Image as ImageIcon, Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import storageService, { getThumbUrl } from '../services/storageService';
import { usePhotoCapture } from '../hooks/usePhotoCapture';
import { FullScreenPortal } from './FullScreenPortal';

interface PhotoAttachmentsProps {
    readonly urls: string[];
    /** Receives the URLs of photos that finished uploading. */
    readonly onAdd: (urls: string[]) => void;
    /** When set, each photo shows a remove button. */
    readonly onRemove?: (url: string) => void;
    readonly onUploadingChange?: (uploading: boolean) => void;
}

/**
 * Photo strip: the photos, then small "Camera" and "Gallery" tiles to add more.
 * Photos upload as soon as they're captured; tap one to view it full screen.
 */
export const PhotoAttachments: React.FC<PhotoAttachmentsProps> = ({ urls, onAdd, onRemove, onUploadingChange }) => {
    const [uploadingCount, setUploadingCount] = useState(0);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    useBackClose(previewUrl !== null, () => setPreviewUrl(null));
    // Batches can overlap (snap a photo while the last one uploads), so the
    // in-flight count lives in a ref rather than a state updater.
    const pendingRef = useRef(0);

    const uploadFiles = async (files: File[]) => {
        pendingRef.current += files.length;
        setUploadingCount(pendingRef.current);
        onUploadingChange?.(true);

        const results = await Promise.allSettled(files.map(file => storageService.upload(file)));
        const uploaded = results.flatMap(r => (r.status === 'fulfilled' ? [r.value.url] : []));
        const failed = results.length - uploaded.length;
        if (uploaded.length > 0) onAdd(uploaded);
        if (failed === 1) toast.error('A photo failed to upload. Please try again.');
        else if (failed > 1) toast.error(`${failed} photos failed to upload. Please try again.`);

        pendingRef.current -= files.length;
        setUploadingCount(pendingRef.current);
        if (pendingRef.current === 0) onUploadingChange?.(false);
    };

    const { openCamera, openGallery, inputs } = usePhotoCapture((files) => { void uploadFiles(files); }, { multiple: true });

    // One row: the photos, then two small tiles to add more (camera, or several from the gallery).
    const tile = 'w-16 h-16 shrink-0 rounded-xl';
    const addTile = `${tile} home-tile border border-dashed border-[var(--neu-line)] flex flex-col items-center justify-center gap-1 text-[11px] font-medium text-[var(--neu-text)] active-scale`;
    return (
        <div>
            <div className="flex gap-2 flex-wrap">
                {urls.map((url, index) => (
                    <div key={url} className={`relative ${tile}`}>
                        <button
                            type="button"
                            onClick={() => setPreviewUrl(url)}
                            className="w-full h-full rounded-xl overflow-hidden ring-1 ring-[var(--neu-line)] active-scale"
                            aria-label={`View photo ${index + 1}`}
                        >
                            <img loading="lazy" decoding="async" src={getThumbUrl(url)} alt="" className="w-full h-full object-cover" />
                        </button>
                        {onRemove && (
                            <button
                                type="button"
                                onClick={() => onRemove(url)}
                                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center active-scale"
                                aria-label={`Remove photo ${index + 1}`}
                            >
                                <X size={12} />
                            </button>
                        )}
                    </div>
                ))}
                {Array.from({ length: uploadingCount }, (_, i) => (
                    <div key={`uploading-${i}`} className={`${tile} home-tile flex items-center justify-center text-[var(--neu-text-dim)]`}>
                        <Loader2 size={18} className="animate-spin" />
                    </div>
                ))}
                <button type="button" onClick={openCamera} className={addTile} title="Take a photo (tap again for each shot)">
                    <Camera size={18} className="text-blue-600 dark:text-blue-400" /> Camera
                </button>
                <button type="button" onClick={openGallery} className={addTile} title="Pick one or several photos">
                    <ImageIcon size={18} className="text-violet-600 dark:text-violet-400" /> Gallery
                </button>
            </div>
            {inputs}

            {previewUrl && (
                <FullScreenPortal>
                    <div className="absolute inset-0 z-[80] bg-black/95 flex items-center justify-center animate-fade-in">
                        <button
                            type="button"
                            onClick={() => setPreviewUrl(null)}
                            className="absolute inset-0 w-full h-full cursor-default"
                            aria-label="Close photo"
                        />
                        <img src={previewUrl} alt="" className="relative max-w-full max-h-full object-contain pointer-events-none" />
                        <button
                            type="button"
                            onClick={() => setPreviewUrl(null)}
                            className="absolute top-[calc(1rem+var(--safe-top))] right-4 w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center active-scale"
                            aria-label="Close photo"
                        >
                            <X size={20} />
                        </button>
                    </div>
                </FullScreenPortal>
            )}
        </div>
    );
};
