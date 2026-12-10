import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Ban, Camera, FileText, Forward, Headphones, Images, Loader2, Paperclip, Send, Tag, X } from 'lucide-react';
import storageService, { getThumbUrl } from '../../services/storageService';
import { openBlob, saveBlob } from '../../services/saveFile';
import { PdfViewer } from '../../components/PdfViewer';
import { usePdfFirstPage } from '../../components/CatalogCover';
import { usePhotoCapture } from '../../hooks/usePhotoCapture';
import { pastedFiles, safeExtension } from '../../fileTypes';
import type { Message, MessageAttachment, MessageReplyTo, MessageTag } from '../../types';
import { mentionQueryAt, withLinksAndMentions } from './mentions';

/** The message bubble and the message bar every chat uses: team chats
 *  (group and one-to-one) and inquiry chats look and type the same. */

export const TAG_COLORS: Record<MessageTag, string> = {
    'General': 'neu-inset text-gray-600 dark:text-gray-400',
    'Urgent': 'neu-inset text-red-600 dark:text-red-400',
    'Follow-up': 'bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400',
    'Artwork': 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400',
    'Inquiry': 'bg-yellow-50 dark:bg-yellow-900/20 text-yellow-600 dark:text-yellow-400',
    'Invoice': 'bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400',
};

export const ALL_TAGS: MessageTag[] = ['General', 'Urgent', 'Follow-up', 'Artwork', 'Inquiry', 'Invoice'];

/** A message in one line: its text, else what it carries. */
export const messagePreview = (msg: { text?: string; attachment?: MessageAttachment }): string => {
    if (msg.text) return msg.text;
    if (!msg.attachment) return '';
    return msg.attachment.type === 'image' ? '📷 Photo' : `📎 ${msg.attachment.name}`;
};

/** How far a file's download has got; `total` is 0 when the server didn't say its size. */
export type Download = { url: string; done: number; total: number };

/** A file as a blob, reporting each chunk as it arrives. */
async function download(url: string, onChunk: (done: number, total: number) => void): Promise<Blob> {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error('Could not download the file');
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let done = 0;
    for (;;) {
        const part = await reader.read();
        if (part.done) break;
        chunks.push(part.value);
        done += part.value.length;
        onChunk(done, total);
    }
    return new Blob(chunks as BlobPart[], { type: res.headers.get('Content-Type') ?? '' });
}

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

/** "Downloading 42%" with a bar, as WhatsApp shows it on the file. */
export const DownloadBar: React.FC<{ progress: Download }> = ({ progress: { done, total: size } }) => {
    // A compressed text file reports its compressed size: past it, say only what has arrived.
    const total = done <= size ? size : 0;
    return (
    <output className="block">
        <span className="block text-[10px] text-[var(--neu-text-dim)]">
            Downloading {total ? `${Math.floor((done / total) * 100)}% of ${mb(total)}` : mb(done)}
        </span>
        <span className="block h-1 mt-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
            <span className={`block h-full bg-gold-500 ${total ? '' : 'w-1/3 animate-pulse'}`} style={total ? { width: `${(done / total) * 100}%` } : undefined} />
        </span>
    </output>
    );
};

/** Tapping a sent file: it downloads first, showing how far it has got (`progress`), then
 *  a PDF opens in the app's own viewer, as in Catalogs (phones have none); other files open
 *  or save. Fetched as a blob, like catalog PDFs: installed apps block popups.
 *  Render `viewer` wherever the hook is used. */
export function useOpenFile(): { open: (file: MessageAttachment) => void; viewer: React.ReactNode; progress: Download | null } {
    const [pdf, setPdf] = useState<{ file: MessageAttachment; blob: Blob } | null>(null);
    const [progress, setProgress] = useState<Download | null>(null);
    const busy = useRef(false);
    const open = async (file: MessageAttachment) => {
        if (busy.current) return; // one download at a time; a second tap waits for the first
        busy.current = true;
        setProgress({ url: file.url, done: 0, total: 0 });
        try {
            const blob = await download(file.url, (done, total) => setProgress({ url: file.url, done, total }));
            if (safeExtension(file.name) === 'pdf') setPdf({ file, blob });
            else await openBlob(blob, file.name);
        } catch (e) {
            if ((e as Error).name !== 'AbortError') toast.error((e as Error).message || 'Could not open the file');
        } finally {
            busy.current = false;
            setProgress(null);
        }
    };
    const save = (p: NonNullable<typeof pdf>) => saveBlob(p.blob, p.file.name).catch((e: Error) => {
        if (e.name !== 'AbortError') toast.error(e.message || 'Could not save the file');
    });
    return {
        open: file => void open(file),
        progress,
        viewer: pdf && <PdfViewer url={pdf.file.url} data={pdf.blob} name={pdf.file.name} onClose={() => setPdf(null)} onDownload={() => void save(pdf)} />,
    };
}

/** Tapping a quoted reply: scroll to the original (each row carries data-msg-id) and flash it, as on WhatsApp. */
export function jumpToMessage(id: string, from: HTMLElement): void {
    // Search the tapped quote's own thread: the team chat also renders a hidden desktop copy.
    const thread = from.closest('[data-msg-id]')?.parentElement ?? document;
    const row = thread.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`);
    if (!row) {
        toast('That message isn’t showing here (deleted, or hidden by a search).');
        return;
    }
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    row.animate([{ backgroundColor: 'rgba(212, 175, 55, 0.28)' }, { backgroundColor: 'rgba(212, 175, 55, 0)' }], { duration: 1600, delay: reduced ? 0 : 300, easing: 'ease-out' });
}

export const messageTime =(timestamp: number) => new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A sent file in its bubble. A PDF shows its first page above its name, as on WhatsApp;
 *  the box keeps its height while the page is drawn, so the chat doesn't jump. */
const FileCard: React.FC<{ file: MessageAttachment; onOpen: () => void; progress: Download | null }> = ({ file, onOpen, progress }) => {
    const holder = useRef<HTMLButtonElement>(null);
    const ext = safeExtension(file.name);
    const page = usePdfFirstPage(ext === 'pdf' ? file.url : undefined, holder);
    return (
        <button ref={holder} type="button" onClick={onOpen} aria-label={`Open ${file.name}`}
            className={`block mb-2 neu-inset rounded-xl overflow-hidden text-left active-scale ${ext === 'pdf' ? 'w-56 max-w-full' : 'w-full'}`}>
            {ext === 'pdf' && (
                page?.objectUrl
                    ? <img src={page.objectUrl} alt="" className="block w-full h-32 object-cover object-top bg-white" />
                    : <span className={`flex w-full h-32 items-center justify-center text-[var(--neu-text-dim)] ${page ? '' : 'animate-pulse'}`}><FileText size={28} strokeWidth={1.25} /></span>
            )}
            <span className="flex items-center gap-2 p-2">
                <FileText size={18} className="text-gold-700 dark:text-gold-300 shrink-0" />
                <span className="min-w-0 flex-1">
                    <span className="block text-[11px] truncate">{file.name}</span>
                    {progress
                        ? <DownloadBar progress={progress} />
                        : <span className="block text-[10px] uppercase tracking-wider text-[var(--neu-text-dim)]">{ext || 'File'}</span>}
                </span>
            </span>
        </button>
    );
};

/** Who removed it, as WhatsApp says it. Rows from before deleted_by count as the sender's. */
const deletedLabel = (msg: { senderId: string; deletedBy?: string }, isMe: boolean): string => {
    if (msg.deletedBy && msg.deletedBy !== msg.senderId) return 'This message was deleted by an admin';
    return isMe ? 'You deleted this message' : 'This message was deleted';
};

type ChatMessage = Pick<Message, 'senderId' | 'text' | 'tags' | 'replyTo' | 'attachment'> & Partial<Pick<Message, 'editedAt' | 'deletedAt' | 'deletedBy' | 'forwarded'>>;

export const MessageBubble: React.FC<{
    msg: ChatMessage;
    isMe: boolean;
    senderName: string;
    replySenderName: string;
    onOpenImage: () => void;
    /** Bottom-right corner: the time and ticks, or a retry button. */
    meta: React.ReactNode;
    /** Chat members' names, so `@Name` in the text is highlighted. */
    mentionNames?: string[];
}> = ({ msg, isMe, senderName, replySenderName, onOpenImage, meta, mentionNames = [] }) => {
    const file = useOpenFile();
    const name = !isMe && (
        <p className="text-[11px] font-bold uppercase tracking-widest mb-1 text-gold-700 dark:text-gold-300">{senderName}</p>
    );
    if (msg.deletedAt) return (
        <div className={`px-3.5 py-2.5 ${isMe ? 'neu-bubble-out' : 'neu-bubble-in'}`}>
            {name}
            <p className="text-[13px] italic text-[var(--neu-text-dim)] flex items-center gap-1.5"><Ban size={13} /> {deletedLabel(msg, isMe)}</p>
            <div className="flex justify-end mt-1.5">{meta}</div>
        </div>
    );
    return (
    <div className={`px-3.5 py-2.5 ${isMe ? 'neu-bubble-out' : 'neu-bubble-in'}`}>
        {file.viewer}
        {name}
        {msg.forwarded && (
            <p className="text-[11px] italic text-[var(--neu-text-dim)] mb-1 flex items-center gap-1"><Forward size={11} /> Forwarded</p>
        )}
        {msg.replyTo && (
            <button
                type="button"
                onClick={e => msg.replyTo && jumpToMessage(msg.replyTo.id, e.currentTarget)}
                aria-label={`Go to the message from ${replySenderName}`}
                className="block w-full text-left mb-2 pl-2.5 pr-2 py-1.5 neu-inset rounded-xl border-l-2 border-gold-500 cursor-pointer active-scale"
            >
                <span className="block text-[11px] font-bold text-gold-700 dark:text-gold-300">{replySenderName}</span>
                <span className="block text-[11px] line-clamp-1 text-[var(--neu-text-dim)]">{msg.replyTo.text}</span>
            </button>
        )}
        {msg.attachment && (
            msg.attachment.type === 'image' ? (
                <button
                    type="button"
                    onClick={onOpenImage}
                    aria-label={`Open photo ${msg.attachment.name}`}
                    className="block mb-2 rounded-xl overflow-hidden active-scale cursor-zoom-in"
                >
                    <img loading="lazy" decoding="async" src={getThumbUrl(msg.attachment.url)} alt={msg.attachment.name} className="rounded-xl max-w-full max-h-48 object-cover" />
                </button>
            ) : (
                <FileCard file={msg.attachment} progress={file.progress} onOpen={() => msg.attachment && file.open(msg.attachment)} />
            )
        )}
        {msg.text && <p className="text-[13px] leading-relaxed">{withLinksAndMentions(msg.text, mentionNames)}</p>}
        <div className="flex items-center justify-between mt-1.5 gap-2">
            {msg.tags.length > 0 && (
                <div className="flex gap-1 flex-wrap">
                    {msg.tags.map(tag => (
                        <span key={tag} className={`text-[7px] px-1.5 py-0.5 rounded-[3px] font-bold uppercase tracking-wider ${TAG_COLORS[tag]}`}>{tag}</span>
                    ))}
                </div>
            )}
            {msg.editedAt ? (
                <span className="ml-auto flex items-center gap-1.5">
                    <span className="text-[11px] italic text-[var(--neu-text-dim)]">Edited</span>{meta}
                </span>
            ) : meta}
        </div>
    </div>
    );
};

/** The bar under a chat: tags, reply preview, photos/files and the text box.
 *  Give it `key={chat id}` so switching chats starts with an empty bar. */
export const ChatComposer: React.FC<{
    replyingTo: MessageReplyTo | null;
    onCancelReply: () => void;
    /** Several attachments per send (each extra one becomes its own message). */
    multiple?: boolean;
    onSend: (text: string, tags: MessageTag[], attachments: MessageAttachment[]) => void;
    /** Who `@` can tag (not including yourself). */
    mentionNames?: string[];
    /** Called as the person types (the caller throttles). */
    onTyping?: () => void;
    /** Editing one of your messages: its words fill the bar and Send saves them instead. */
    editing?: { id: string; text: string } | null;
    onSaveEdit?: (text: string) => void;
    onCancelEdit?: () => void;
}> = ({ replyingTo, onCancelReply, multiple = false, onSend, mentionNames = [], onTyping, editing, onSaveEdit, onCancelEdit }) => {
    const [text, setText] = useState('');
    const editingId = editing?.id;
    useEffect(() => {
        if (!editingId) return;
        setText(editing?.text ?? '');
        requestAnimationFrame(() => textRef.current?.focus());
        // eslint-disable-next-line react-hooks/exhaustive-deps -- fill once per message picked, not on every sync of it
    }, [editingId]);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);
    const textRef = useRef<HTMLTextAreaElement>(null);
    const mentionMatches = mentionQuery === null ? [] : mentionNames
        .filter(n => n.toLowerCase().includes(mentionQuery.toLowerCase())).slice(0, 6);

    // Swap the typed `@query` before the caret for `@Full Name `.
    const insertMention = (name: string) => {
        const box = textRef.current;
        const caret = box?.selectionStart ?? text.length;
        const start = caret - (mentionQuery?.length ?? 0) - 1;
        const next = `${text.slice(0, start)}@${name} ${text.slice(caret)}`;
        setText(next);
        setMentionQuery(null);
        const pos = start + name.length + 2;
        requestAnimationFrame(() => { box?.focus(); box?.setSelectionRange(pos, pos); });
    };
    const [selectedTags, setSelectedTags] = useState<Set<MessageTag>>(new Set());
    const [showTagPicker, setShowTagPicker] = useState(false);
    const [showAttachMenu, setShowAttachMenu] = useState(false);
    const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
    const [uploadingCount, setUploadingCount] = useState(0);
    const isUploading = uploadingCount > 0;
    const fileInputRef = useRef<HTMLInputElement>(null);

    const toggleTag = (tag: MessageTag) => {
        const next = new Set(selectedTags);
        if (next.has(tag)) next.delete(tag);
        else next.add(tag);
        setSelectedTags(next);
    };

    // Files upload to R2: inline data URLs of phone photos exceed D1's row size limit.
    const upload = async (picked: File[]) => {
        const files = multiple ? picked : picked.slice(0, 1);
        setUploadingCount(count => count + files.length);
        const results = await Promise.allSettled(files.map(file => storageService.upload(file)));
        const uploaded: MessageAttachment[] = [];
        results.forEach((result, i) => {
            if (result.status === 'fulfilled') {
                uploaded.push({ type: files[i].type.startsWith('image/') ? 'image' : 'file', url: result.value.url, name: files[i].name });
            } else {
                console.error('Upload failed:', result.reason);
            }
        });
        if (uploaded.length < files.length) toast.error('Upload failed. Please try again.');
        setAttachments(prev => {
            if (multiple) return [...prev, ...uploaded];
            return uploaded.length ? uploaded : prev;
        });
        setUploadingCount(count => count - files.length);
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (files.length > 0) void upload(files);
    };

    // The attach menu picks the kind, as WhatsApp does; '' takes any file.
    const pick = (accept: string) => {
        setShowAttachMenu(false);
        if (!fileInputRef.current) return;
        fileInputRef.current.accept = accept;
        fileInputRef.current.click();
    };

    // Ctrl/Cmd+V of a screenshot, a copied image or a copied file attaches it.
    const handlePaste = (e: React.ClipboardEvent) => {
        const files = pastedFiles(e.clipboardData);
        if (files.length === 0) return;
        e.preventDefault();
        void upload(files);
    };

    // Camera button: snap a photo and attach it straight away.
    const camera = usePhotoCapture(photos => { void upload(photos); });

    const canSend = !!text.trim() || attachments.length > 0;
    const handleSend = () => {
        if (editing) {
            // An unchanged edit just closes; the caller checks an emptied one.
            if (text.trim() !== editing.text) onSaveEdit?.(text.trim()); else onCancelEdit?.();
            setText('');
            return;
        }
        if (!canSend) return;
        onSend(text.trim(), Array.from(selectedTags), attachments);
        setText('');
        setMentionQuery(null);
        setSelectedTags(new Set());
        setShowTagPicker(false);
        setAttachments([]);
    };

    return (
        <>
            {showTagPicker && (
                <div className="px-3 py-2 animate-fade-in">
                    <div className="flex gap-1.5 flex-wrap">
                        {ALL_TAGS.map(tag => (
                            <button
                                key={tag}
                                onClick={() => toggleTag(tag)}
                                className={`text-[11px] px-2.5 py-1 rounded-full font-bold uppercase tracking-wider transition-all active-scale ${selectedTags.has(tag)
                                    ? 'neu-raised-sm neu-btn text-gold-700 dark:text-gold-300'
                                    : TAG_COLORS[tag]
                                    }`}
                            >
                                {tag}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {showAttachMenu && (
                <div className="px-3 py-2 flex gap-2 animate-fade-in">
                    {([
                        ['Document', FileText, ''],
                        ['Photos & videos', Images, 'image/*,video/*'],
                        ['Audio', Headphones, 'audio/*'],
                    ] as const).map(([label, Icon, accept]) => (
                        <button
                            key={label}
                            type="button"
                            onClick={() => pick(accept)}
                            className="flex-1 flex flex-col items-center gap-1 py-2 neu-raised-sm neu-btn rounded-lg text-[11px] text-gray-700 dark:text-gray-200 active-scale"
                        >
                            <Icon size={18} className="text-gold-700 dark:text-gold-300" />
                            {label}
                        </button>
                    ))}
                </div>
            )}

            {/* Bottom padding follows the iPhone home indicator so the bar is
                never cropped, even with reply/tag previews stacked */}
            <div className="px-3 pt-[9px] transition-colors" style={{ paddingBottom: 'calc(9px + var(--safe-bottom-tucked))' }}>
                {editing && (
                    <div className="flex items-center justify-between gap-2 mb-2 pl-3 pr-2 py-1.5 neu-raised-sm neu-btn rounded-lg border-l-2 border-gold-500 animate-fade-in">
                        <div className="min-w-0">
                            <p className="text-[11px] font-bold text-gold-700 dark:text-gold-300">Editing message</p>
                            <p className="text-[11px] text-gray-700 dark:text-gray-300 truncate">{editing.text}</p>
                        </div>
                        <button onClick={() => { setText(''); onCancelEdit?.(); }} aria-label="Cancel edit" className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 shrink-0 active-scale">
                            <X size={14} />
                        </button>
                    </div>
                )}
                {replyingTo && !editing && (
                    <div className="flex items-center justify-between gap-2 mb-2 pl-3 pr-2 py-1.5 neu-raised-sm neu-btn rounded-lg border-l-2 border-gold-500 animate-fade-in">
                        <div className="min-w-0">
                            <p className="text-[11px] font-bold text-gold-700 dark:text-gold-300">Replying to {replyingTo.senderName}</p>
                            <p className="text-[11px] text-gray-700 dark:text-gray-300 truncate">{replyingTo.text}</p>
                        </div>
                        <button onClick={onCancelReply} aria-label="Cancel reply" className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 shrink-0 active-scale">
                            <X size={14} />
                        </button>
                    </div>
                )}
                {(attachments.length > 0 || isUploading) && (
                    <div className="flex items-center gap-2 mb-2 p-2 neu-raised-sm neu-btn rounded-lg animate-fade-in overflow-x-auto no-scrollbar">
                        {attachments.map(attachment => (
                            <div key={attachment.url} className="relative shrink-0">
                                {attachment.type === 'image' ? (
                                    <img loading="lazy" decoding="async" src={getThumbUrl(attachment.url)} alt={attachment.name} className="w-12 h-12 rounded-[4px] object-cover" />
                                ) : (
                                    <div className="w-12 h-12 rounded-[4px] neu-inset flex flex-col items-center justify-center text-gray-700 dark:text-gray-300 px-1">
                                        <Paperclip size={14} />
                                        <span className="text-[7px] truncate w-full text-center mt-0.5">{attachment.name}</span>
                                    </div>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setAttachments(prev => prev.filter(a => a.url !== attachment.url))}
                                    aria-label={`Remove ${attachment.name}`}
                                    className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center active-scale"
                                >
                                    <X size={9} />
                                </button>
                            </div>
                        ))}
                        {Array.from({ length: uploadingCount }, (_, i) => (
                            <div key={`uploading-${i}`} className="w-12 h-12 rounded-[4px] neu-inset flex items-center justify-center text-gray-400 shrink-0">
                                <Loader2 size={14} className="animate-spin" />
                            </div>
                        ))}
                    </div>
                )}
                {mentionMatches.length > 0 && (
                    <div role="listbox" aria-label="Tag someone" className="mb-2 p-1 neu-raised-sm rounded-lg animate-fade-in">
                        {mentionMatches.map((name, i) => (
                            <button
                                key={name}
                                type="button"
                                role="option"
                                aria-selected={i === 0}
                                // Keep focus (and the phone keyboard) in the text box.
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => insertMention(name)}
                                className={`block w-full text-left px-3 py-2 rounded-md text-xs text-gray-800 dark:text-gray-100 active-scale ${i === 0 ? 'neu-inset' : ''}`}
                            >
                                @{name}
                            </button>
                        ))}
                    </div>
                )}
                {selectedTags.size > 0 && (
                    <div className="flex gap-1 mb-2 flex-wrap">
                        {Array.from(selectedTags).map(tag => (
                            <span key={tag} className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider flex items-center gap-1 ${TAG_COLORS[tag]}`}>
                                {tag}
                                <button onClick={() => toggleTag(tag)} aria-label={`Remove tag ${tag}`} className="hover:opacity-70"><X size={8} /></button>
                            </span>
                        ))}
                    </div>
                )}
                <div className="flex items-center gap-2">
                    <button
                        onClick={() => setShowTagPicker(!showTagPicker)}
                        aria-label="Tags"
                        className={`p-2.5 rounded-full transition-colors active-scale shrink-0 ${showTagPicker ? 'neu-raised-sm neu-btn text-gold-700 dark:text-gold-300' : 'text-gray-600 dark:text-gray-300'}`}
                    >
                        <Tag size={18} />
                    </button>
                    <button
                        type="button"
                        onClick={camera.openCamera}
                        disabled={isUploading}
                        aria-label="Take photo"
                        className="neu-icon-btn-lg text-gray-600 dark:text-gray-300 active-scale disabled:opacity-60"
                    >
                        <Camera size={18} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowAttachMenu(!showAttachMenu)}
                        disabled={isUploading}
                        aria-label="Attach"
                        aria-expanded={showAttachMenu}
                        className="neu-icon-btn-lg text-gray-600 dark:text-gray-300 active-scale disabled:opacity-60"
                    >
                        {isUploading ? <Loader2 size={18} className="animate-spin" /> : <Paperclip size={18} />}
                    </button>
                    <input type="file" multiple={multiple} ref={fileInputRef} className="hidden" onChange={handleFileChange} />
                    {camera.inputs}
                    {/* A one-line textarea, not an input: Chrome on Android never puts
                        its autofill bar (passwords, cards, addresses) over a textarea. */}
                    <textarea
                        ref={textRef}
                        rows={1}
                        value={text}
                        onChange={e => {
                            setText(e.target.value);
                            setMentionQuery(mentionQueryAt(e.target.value, e.target.selectionStart));
                            if (e.target.value && !editing) onTyping?.();
                        }}
                        onKeyDown={e => {
                            // While the tag list is open, Enter/Tab tag the top name and Escape closes it.
                            if (mentionMatches.length > 0 && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); insertMention(mentionMatches[0]); return; }
                            if (mentionMatches.length > 0 && e.key === 'Escape') { e.preventDefault(); setMentionQuery(null); return; }
                            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
                        }}
                        onBlur={() => setMentionQuery(null)}
                        onPaste={handlePaste}
                        placeholder="Type a message..."
                        enterKeyHint="send"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        data-form-type="other"
                        data-1p-ignore
                        className="neu-field flex-1 min-w-0 text-xs [field-sizing:content] max-h-28 overflow-y-auto no-scrollbar"
                    />
                    <button
                        onClick={handleSend}
                        disabled={!canSend && !editing}
                        aria-label={editing ? 'Save edit' : 'Send'}
                        className={`p-2.5 rounded-full transition-all active-scale shrink-0 ${canSend ? 'neu-accent' : 'bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-300'}`}
                    >
                        <Send size={18} />
                    </button>
                </div>
            </div>
        </>
    );
};
