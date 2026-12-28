import React, { useState, useMemo, useRef, useEffect } from 'react';
import { askConfirm } from '../components/askConfirm';
import { Search, ArrowLeft, User, Users, MessageCircle, Plus, X, Edit2, Check, Pin, Archive, MoreVertical, Reply, Loader2, Trash2, AlertCircle, Lock, SmilePlus } from '../components/icons';
import { SearchBar } from '../components/SearchBar';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { PageRoot, PageHeader, PageBody, PrimaryIconButton, ToggleRow } from '../components/ui';
import { Conversation, ConversationDetails, Message, MessageTag, MessageReplyTo, MessageAttachment, UserProfile } from '../types';
import { FullScreenPortal } from '../components/FullScreenPortal';
import { TypeDeleteDialog } from '../components/TypeDeleteDialog';
import { useMemberNames } from '../hooks/useMemberNames';
import { useStickToBottom } from '../hooks/useStickToBottom';
import toast from 'react-hot-toast';
import { IfCan } from '../components/Layout';
import { CountBadge, useInbox } from '../hooks/useInbox';
import { chatDayLabel, withDayDividers } from './chat/DayDivider';
import { ImageViewer, type ViewedImage } from './chat/ImageViewer';
import { MediaSheet } from './chat/MediaSheet';
import { realtimeService } from '../services/realtimeService';
import { messageChangeRefusal } from '../chatReactions';
import { ForwardSheet, Holdable, MessageActionMenu, MessageInfoSheet, ReactionChips, ReactionsSheet, ReadTicks } from './chat/MessageReactions';
import { ChatComposer, MessageBubble, messagePreview, messageTime } from './chat/MessageParts';

interface MessagingViewProps {
    conversations: Conversation[];
    messages: Message[];
    teamMembers: UserProfile[];
    currentUserId: string;
    /** Admins can create private rooms (closed groups only their members see). */
    isAdmin?: boolean;
    onSendMessage: (conversationId: string, text: string, tags: MessageTag[], replyTo?: MessageReplyTo, attachment?: MessageAttachment, forwarded?: boolean) => void;
    /** Resend a message the server never accepted. */
    onRetryMessage?: (messageId: string) => void;
    /** Your reaction to a message; null takes it back. */
    onReactToMessage?: (messageId: string, emoji: string | null) => void;
    /** Edit your own message's words; null deletes it for everyone. */
    onChangeMessage?: (messageId: string, text: string | null) => void;
    /** Messages you have now seen (the chat is open on screen). */
    onMarkMessagesRead?: (messageIds: string[]) => void;
    /** A chat to open (a notification was tapped); onOpenedConversation once it is. */
    openConversationId?: string;
    onOpenedConversation?: () => void;
    onCreateConversation: (participantId: string, details?: ConversationDetails) => Promise<Conversation>;
    onCreateGroup: (participantIds: string[], groupName: string, details?: ConversationDetails, isPrivate?: boolean) => Promise<Conversation>;
    onUpdateConversationDetails: (conversationId: string, details: ConversationDetails) => void;
    onUpdateGroup?: (conversationId: string, groupName: string, participantIds: string[], details?: ConversationDetails) => void;
    onTogglePinConversation: (conversationId: string) => void;
    onToggleArchiveConversation: (conversationId: string) => void;
    onDeleteConversation?: (conversationId: string) => void;
}

/** "Stock group" → SG, "inquiry" → IN: a group's avatar, so the list doesn't repeat one icon. */
const groupInitials = (name: string): string => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return 'G';
    return (words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : words[0].slice(0, 2)).toUpperCase();
};

/** ", 3 unread" for a label; nothing when all are read. */
const unreadNote = (n: number): string => (n ? `, ${n} unread` : '');

export const MessagingView: React.FC<MessagingViewProps> = ({ conversations, messages, teamMembers, currentUserId, isAdmin = false, onSendMessage, onRetryMessage, onReactToMessage, onChangeMessage, onMarkMessagesRead, openConversationId, onOpenedConversation, onCreateConversation, onCreateGroup, onUpdateConversationDetails, onUpdateGroup, onTogglePinConversation, onToggleArchiveConversation, onDeleteConversation }) => {
    // Desktop shows the thread inline beside the list; phones open it as a
    // full-screen overlay. That's a choice of component, not just of styling.
    const isDesktop = useIsDesktop();
    const [selectedConv, setSelectedConv] = useState<Conversation | null>(null);
    const { unreadChats } = useInbox();
    const [searchQuery, setSearchQuery] = useState('');
    const [showNewChat, setShowNewChat] = useState(false);
    const [showArchived, setShowArchived] = useState(false);
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [editingGroup, setEditingGroup] = useState<Conversation | null>(null);
    const [deleteConvId, setDeleteConvId] = useState<string | null>(null);

    React.useEffect(() => {
        const handlePopState = (e: PopStateEvent) => {
            if (e.state?.modal !== 'message') {
                setSelectedConv(null);
            }
        };
        globalThis.addEventListener('popstate', handlePopState);
        return () => globalThis.removeEventListener('popstate', handlePopState);
    }, []);

    const handleConvClick = (conv: Conversation) => {
        setSelectedConv(conv);
        globalThis.history.pushState({ view: 'messaging', modal: 'message' }, '');
    };

    // A tapped notification's chat opens as soon as it is here (a sync may
    // still be bringing it in).
    React.useEffect(() => {
        if (!openConversationId) return;
        const conv = conversations.find(c => c.id === openConversationId);
        if (!conv) return;
        if (selectedConv?.id !== conv.id) handleConvClick(conv);
        onOpenedConversation?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openConversationId, conversations]);

    const handleCloseModal = () => {
        if (globalThis.history.state?.modal === 'message') {
            globalThis.history.back();
        } else {
            setSelectedConv(null);
        }
    };

    const onlineMembers = useMemo(() => teamMembers.filter(m => m.isOnline && m.id !== currentUserId), [teamMembers, currentUserId]);

    // Private rooms first, then ordinary groups.
    const groupConversations = useMemo(
        () => conversations.filter(c => c.isGroup).sort((a, b) => Number(!!b.isPrivate) - Number(!!a.isPrivate)),
        [conversations],
    );
    /** Rename, change members, delete: for a private room only its creator or an admin in it (the server enforces this too). */
    const canManage = (conv: Conversation) =>
        !conv.isPrivate || conv.createdBy === currentUserId || (isAdmin && conv.participantIds.includes(currentUserId));
    const deletingPrivate = !!deleteConvId && !!conversations.find(c => c.id === deleteConvId)?.isPrivate;

    const resolveName = useMemberNames(teamMembers);
    const participantName = (conv: Conversation, idx: number) =>
        resolveName(conv.participantIds[idx], conv.participantNames[idx]);

    const matchesSearch = (c: Conversation) => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return c.participantIds.some((_, i) => participantName(c, i).toLowerCase().includes(q)) || c.lastMessage.toLowerCase().includes(q);
    };

    // Admins also sync other people's 1-on-1 chats; those aren't theirs to list (they'd show under the wrong name).
    const directChats = useMemo(
        () => conversations.filter(c => !c.isGroup && c.participantIds.includes(currentUserId)),
        [conversations, currentUserId]
    );
    const pinnedConversations = useMemo(
        () => directChats.filter(c => !c.isArchived && c.isPinned && matchesSearch(c)),
        [directChats, searchQuery]
    );
    const filteredConversations = useMemo(
        () => directChats.filter(c => !c.isArchived && !c.isPinned && matchesSearch(c)),
        [directChats, searchQuery]
    );
    const archivedConversations = useMemo(
        () => directChats.filter(c => c.isArchived),
        [directChats]
    );

    const getOtherParticipant = (conv: Conversation) => {
        if (conv.isGroup) {
            return { name: conv.groupName || 'Group', id: conv.id };
        }
        const idx = conv.participantIds.indexOf(currentUserId);
        const otherIdx = idx === 0 ? 1 : 0;
        const hasOther = otherIdx < conv.participantIds.length;
        return {
            name: participantName(conv, hasOther ? otherIdx : 0),
            id: conv.participantIds[otherIdx] || conv.participantIds[0],
        };
    };

    const getConvDisplayName = (conv: Conversation) => {
        if (conv.isGroup) return conv.groupName || 'Group';
        return getOtherParticipant(conv).name;
    };

    // Chats you are in, to forward into (archived too: WhatsApp lists those).
    const forwardTargets = conversations
        .filter(c => c.participantIds.includes(currentUserId))
        .map(c => ({ id: c.id, name: getConvDisplayName(c), isGroup: c.isGroup }));

    const getMemberOnlineStatus = (memberId: string) => {
        const member = teamMembers.find(m => m.id === memberId);
        return member?.isOnline || false;
    };

    const formatTime = (timestamp: number) => {
        const diff = Date.now() - timestamp;
        if (diff < 60000) return 'Just now';
        if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
        if (diff < 86400000) return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return new Date(timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    };

    const renderConversationRow = (conv: Conversation, index: number) => {
        const other = getOtherParticipant(conv);
        const isOnline = getMemberOnlineStatus(other.id);
        const isMenuOpen = openMenuId === conv.id;
        const displayName = getConvDisplayName(conv);
        const unread = unreadChats.get(conv.id) ?? 0;
        const unreadText = unread ? `, ${unread} unread` : '';
        // On desktop the thread sits beside the list, so the open conversation
        // has to read as selected — pressed in, with a gold edge marker.
        const isSelected = isDesktop && selectedConv?.id === conv.id;
        return (
            <div key={conv.id} className="relative">
                <div
                    className={`relative w-full text-left rounded-2xl p-3 flex items-center gap-2 animate-fade-in-up cursor-pointer active-scale ${isSelected ? 'neu-inset' : 'neu-raised'} ${unread && !isSelected ? 'unread-card' : ''}`}
                    style={{ animationDelay: `${index * 45}ms` }}
                >
                    {isSelected && (
                        <span className="absolute left-0 top-1/2 -translate-y-1/2 h-8 w-[3px] rounded-r-full bg-gold-500 z-[2]" />
                    )}
                    {/* Row tap target; inner action buttons sit above it (z-[2]). */}
                    <button
                        type="button"
                        onClick={() => { setOpenMenuId(null); handleConvClick(conv); }}
                        aria-label={`Open conversation with ${displayName}${unreadText}`}
                        className="absolute inset-0 z-[1] w-full h-full rounded-lg cursor-pointer"
                    />
                    <div className="relative shrink-0">
                        <div className="w-11 h-11 rounded-full neu-inset flex items-center justify-center text-brand-900 dark:text-gold-400">
                            <User size={20} />
                        </div>
                        {isOnline && (
                            <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-white dark:border-[#1e1e1e]"></div>
                        )}
                    </div>
                    <div className="flex-1 min-w-0">
                        {(conv.isPinned || conv.title) && (
                            <div className="flex items-center gap-1">
                                {conv.isPinned && <Pin size={12} className="text-gold-500 shrink-0" />}
                                {conv.title && (
                                    <p className="text-[11px] font-bold text-gold-700 dark:text-gold-300 uppercase tracking-widest truncate">{conv.title}</p>
                                )}
                            </div>
                        )}
                        <div className="flex justify-between items-baseline">
                            <h3 className={`font-serif text-gray-900 dark:text-gray-100 text-sm truncate ${unread ? 'font-semibold' : ''}`}>{displayName}</h3>
                            <span className="text-[11px] text-gray-600 dark:text-gray-300 shrink-0 ml-2">{formatTime(conv.lastMessageTime)}</span>
                        </div>
                        <p className="text-[11px] text-gray-700 dark:text-gray-300 mt-0.5 line-clamp-1 font-light">{conv.lastMessage}</p>
                    </div>
                    <CountBadge count={unread} className="shrink-0" />
                    <button type="button" aria-label="Conversation options"
                        onClick={(e) => { e.stopPropagation(); setOpenMenuId(isMenuOpen ? null : conv.id); }}
                        className="relative z-[2] neu-icon-btn-sm text-gray-600 dark:text-gray-300 active-scale"
                    >
                        <MoreVertical size={16} />
                    </button>
                </div>
                {isMenuOpen && (
                    <div className="absolute right-10 top-1/2 -translate-y-1/2 z-20 rounded-2xl p-1.5 bg-[var(--neu-bg-hi)] border border-[var(--home-glass-line)] shadow-[0_16px_40px_-12px_rgba(0,0,0,0.3)] animate-scale-in flex flex-col min-w-[170px]">
                        {conv.isGroup && onUpdateGroup && (
                            <button
                                onClick={(e) => { e.stopPropagation(); setOpenMenuId(null); setEditingGroup(conv); }}
                                className="w-full flex items-center gap-2.5 px-1.5 py-1.5 rounded-xl text-[13.5px] font-medium text-[var(--neu-text)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
                            >
                                <span className="w-7 h-7 shrink-0 rounded-lg home-tint-blue flex items-center justify-center"><Edit2 size={14} /></span> Edit group
                            </button>
                        )}
                        <button
                            onClick={(e) => { e.stopPropagation(); onTogglePinConversation(conv.id); setOpenMenuId(null); }}
                            className="w-full flex items-center gap-2.5 px-1.5 py-1.5 rounded-xl text-[13.5px] font-medium text-[var(--neu-text)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
                        >
                            <span className="w-7 h-7 shrink-0 rounded-lg home-tint-amber flex items-center justify-center"><Pin size={14} /></span> {conv.isPinned ? 'Unpin' : 'Pin'}
                        </button>
                        <button
                            onClick={(e) => { e.stopPropagation(); onToggleArchiveConversation(conv.id); setOpenMenuId(null); }}
                            className="w-full flex items-center gap-2.5 px-1.5 py-1.5 rounded-xl text-[13.5px] font-medium text-[var(--neu-text)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
                        >
                            <span className="w-7 h-7 shrink-0 rounded-lg home-tint-violet flex items-center justify-center"><Archive size={14} /></span> {conv.isArchived ? 'Unarchive' : 'Archive'}
                        </button>
                        {conv.isArchived && onDeleteConversation && (
                            <button
                                onClick={(e) => { e.stopPropagation(); setDeleteConvId(conv.id); setOpenMenuId(null); }}
                                className="w-full flex items-center gap-2.5 px-1.5 py-1.5 rounded-xl text-[13.5px] font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors whitespace-nowrap"
                            >
                                <span className="w-7 h-7 shrink-0 rounded-lg home-tint-rose flex items-center justify-center"><Trash2 size={14} /></span> Delete
                            </button>
                        )}
                    </div>
                )}
            </div>
        );
    };

    return (
        <PageRoot width="full">
            {/* Desktop is master-detail: the conversation list keeps a fixed
                column on the left and the open thread renders beside it, so a
                wide screen isn't three-quarters empty. Phones keep the list →
                full-screen-thread flow. */}
            <div className="flex-1 min-h-0 flex">
            <div className="flex flex-col min-h-0 w-full lg:w-[26rem] lg:shrink-0 lg:border-r lg:border-gray-200/70 dark:lg:border-white/5">
            {/* Header */}
            <PageHeader
                className="lg:px-5 lg:pt-5"
                title="Messages"
                actions={(
                    <IfCan section="messages"><PrimaryIconButton onClick={() => setShowNewChat(true)} label="New chat" icon={<Plus size={16} />} /></IfCan>
                )}
            >
                <SearchBar value={searchQuery} onChange={setSearchQuery} placeholder="Search messages..." />
            </PageHeader>

            <PageBody space="md" scrollClassName="lg:px-5">
                {/* Group Chats */}
                {/* Groups: one card, hairline rows (the gold-bordered tiles read as a stack of warnings). */}
                {groupConversations.length > 0 && (
                    <div className="animate-fade-in-up">
                    <h2 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest mb-3 px-1">Groups</h2>
                    <ul className="neu-card px-1.5 py-1">
                        {groupConversations.map((group) => {
                            const name = group.groupName || 'Group';
                            const unread = unreadChats.get(group.id) ?? 0;
                            const isSelected = isDesktop && selectedConv?.id === group.id;
                            return (
                            <li key={group.id} className={`relative border-b border-[var(--neu-line)] last:border-b-0 ${isSelected ? 'neu-inset rounded-xl' : ''} ${unread && !isSelected ? 'unread-card rounded-xl' : ''}`}>
                                <div className="relative w-full px-2 py-2.5 flex items-center gap-3 text-left cursor-pointer">
                                    {/* Row tap target; inner action buttons sit above it (z-[2]). */}
                                    <button
                                        type="button"
                                        onClick={() => { setOpenMenuId(null); handleConvClick(group); }}
                                        aria-label={`Open ${group.isPrivate ? 'private room' : 'group'} ${name}${unreadNote(unread)}`}
                                        className="absolute inset-0 z-[1] w-full h-full rounded-xl cursor-pointer"
                                    />
                                    <span className="relative w-11 h-11 shrink-0 rounded-full neu-inset flex items-center justify-center font-serif text-[15px] text-[var(--neu-text)]">
                                        {groupInitials(name)}
                                        {group.isPrivate && (
                                            <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-[var(--neu-bg-hi)] ring-1 ring-[var(--neu-line)] flex items-center justify-center text-[var(--neu-text-dim)]" aria-label="Private room">
                                                <Lock size={12} />
                                            </span>
                                        )}
                                    </span>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex justify-between items-baseline gap-2">
                                            <h3 className={`font-serif text-gray-900 dark:text-gray-100 text-sm truncate ${unread ? 'font-semibold' : ''}`}>{name}</h3>
                                            {group.lastMessageTime ? <span className="text-[11px] text-gray-600 dark:text-gray-300 shrink-0">{formatTime(group.lastMessageTime)}</span> : null}
                                        </div>
                                        <p className="text-[12px] text-gray-600 dark:text-gray-400 mt-0.5 line-clamp-1">
                                            <span className="inline-flex items-center gap-1 mr-1.5 text-[var(--neu-text-dim)]"><Users size={12} aria-hidden />{group.participantIds.length}</span>
                                            {group.lastMessage || 'No messages yet'}
                                        </p>
                                    </div>
                                    <CountBadge count={unread} className="shrink-0" />
                                    {canManage(group) && (
                                        <button type="button" aria-label={group.isPrivate ? 'Private room options' : 'Group options'}
                                            onClick={(e) => { e.stopPropagation(); setOpenMenuId(openMenuId === group.id ? null : group.id); }}
                                            className="relative z-[2] -mr-1 w-9 h-9 rounded-full flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white active-scale"
                                        >
                                            <MoreVertical size={16} />
                                        </button>
                                    )}
                                </div>
                                {openMenuId === group.id && canManage(group) && (
                                    <div className="absolute right-10 top-1/2 -translate-y-1/2 z-20 rounded-2xl p-1.5 bg-[var(--neu-bg-hi)] border border-[var(--home-glass-line)] shadow-[0_16px_40px_-12px_rgba(0,0,0,0.3)] animate-scale-in flex flex-col min-w-[170px]">
                                        {onUpdateGroup && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); setOpenMenuId(null); setEditingGroup(group); }}
                                                className="w-full flex items-center gap-2.5 px-1.5 py-1.5 rounded-xl text-[13.5px] font-medium text-[var(--neu-text)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
                                            >
                                                <span className="w-7 h-7 shrink-0 rounded-lg home-tint-blue flex items-center justify-center"><Edit2 size={14} /></span> {group.isPrivate ? 'Edit room' : 'Edit group'}
                                            </button>
                                        )}
                                        {onDeleteConversation && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); setDeleteConvId(group.id); setOpenMenuId(null); }}
                                                className="w-full flex items-center gap-2.5 px-1.5 py-1.5 rounded-xl text-[13.5px] font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors whitespace-nowrap"
                                            >
                                                <span className="w-7 h-7 shrink-0 rounded-lg home-tint-rose flex items-center justify-center"><Trash2 size={14} /></span> Delete
                                            </button>
                                        )}
                                    </div>
                                )}
                            </li>
                            );
                        })}
                    </ul>
                    </div>
                )}

                {/* Online Members */}
                {onlineMembers.length > 0 && (
                    <div className="animate-fade-in-up" style={{ animationDelay: '60ms' }}>
                        <h2 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest mb-3 px-1">Online Now</h2>
                        <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
                            {onlineMembers.map((member) => (
                                <div key={member.id} className="flex flex-col items-center gap-1.5 shrink-0">
                                    <div className="relative">
                                        <div className="w-12 h-12 rounded-full neu-inset flex items-center justify-center text-brand-900 dark:text-gold-400 border-2 border-green-400 dark:border-green-500">
                                            <User size={20} />
                                        </div>
                                        <div className="absolute bottom-0 right-0 w-3 h-3 bg-green-500 rounded-full border-2 border-white dark:border-[#121212]"></div>
                                    </div>
                                    <span className="text-[11px] text-gray-600 dark:text-gray-400 font-medium text-center w-14 truncate">{member.name.split(' ')[0]}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Pinned Conversations */}
                {pinnedConversations.length > 0 && (
                    <div className="animate-fade-in-up" style={{ animationDelay: '60ms' }}>
                        <h2 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest mb-3 px-1 flex items-center gap-1">
                            <Pin size={12} /> Pinned
                        </h2>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-2 md:space-y-0">
                            {pinnedConversations.map((conv, index) => renderConversationRow(conv, index))}
                        </div>
                    </div>
                )}

                {/* Conversations List */}
                <div>
                    <h2 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest mb-3 px-1 animate-fade-in-up" style={{ animationDelay: '60ms' }}>Conversations</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-2 md:space-y-0">
                        {filteredConversations.map((conv, index) => renderConversationRow(conv, index))}
                        {filteredConversations.length === 0 && pinnedConversations.length === 0 && (
                            <div className="text-center text-gray-600 dark:text-gray-300 mt-10 text-sm space-y-3">
                                <p>{searchQuery ? 'No chats match your search.' : 'No chats yet.'}</p>
                                {!searchQuery && <IfCan section="messages"><button type="button" className="neu-button neu-button-primary min-h-11 px-5" onClick={() => setShowNewChat(true)}>Start a chat</button></IfCan>}
                            </div>
                        )}
                    </div>
                </div>

                {/* Archived Link */}
                {archivedConversations.length > 0 && (
                    <button
                        onClick={() => setShowArchived(true)}
                        className="w-full text-center text-[11px] font-medium text-gray-600 dark:text-gray-300 uppercase tracking-wider py-2 flex items-center justify-center gap-1.5 active-scale"
                    >
                        <Archive size={12} /> Archived ({archivedConversations.length})
                    </button>
                )}
            </PageBody>
            </div>

            {/* Detail pane (desktop only) */}
            <div className="hidden lg:flex flex-1 min-w-0">
                {selectedConv ? (() => {
                    const liveConv = conversations.find(c => c.id === selectedConv.id) ?? selectedConv;
                    return (
                        <ChatDetailModal
                            inline
                            key={liveConv.id}
                            conversation={liveConv}
                            messages={messages.filter(m => m.conversationId === liveConv.id)}
                            resolveName={resolveName}
                            currentUserId={currentUserId}
                            otherParticipant={getOtherParticipant(liveConv)}
                            isOnline={getMemberOnlineStatus(getOtherParticipant(liveConv).id)}
                            onClose={handleCloseModal}
                            onSendMessage={onSendMessage}
                            onRetryMessage={onRetryMessage}
                            onReactToMessage={onReactToMessage}
                            onChangeMessage={onChangeMessage}
                            forwardTargets={forwardTargets}
                            isAdmin={isAdmin}
                            onMarkMessagesRead={onMarkMessagesRead}
                            onUpdateConversationDetails={onUpdateConversationDetails}
                        />
                    );
                })() : (
                    <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
                        <div className="w-14 h-14 rounded-full neu-inset flex items-center justify-center text-gray-500 dark:text-gray-400 mb-4">
                            <MessageCircle size={24} />
                        </div>
                        <p className="font-serif text-base text-gray-700 dark:text-gray-200">Select a conversation</p>
                        <p className="text-xs text-gray-600 dark:text-gray-400 font-light mt-1 max-w-xs">
                            Pick a chat on the left, or start a new one with the + button.
                        </p>
                    </div>
                )}
            </div>
            </div>

            {/* Archived Conversations */}
            {showArchived && (
                <FullScreenPortal>
                    <div className="neu-sheet z-50 animate-fade-in-up">
                        <div className="flex items-center gap-3 p-3 pt-[calc(1.75rem+var(--safe-top))] z-10">
                            <button onClick={() => setShowArchived(false)} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale">
                                <ArrowLeft size={20} />
                            </button>
                            <h2 className="text-base font-serif text-gray-900 dark:text-white">Archived</h2>
                        </div>
                        <div className="flex-1 overflow-y-auto p-3 grid grid-cols-1 md:grid-cols-2 gap-2 md:space-y-0 no-scrollbar">
                            {archivedConversations.map((conv, index) => renderConversationRow(conv, index))}
                            {archivedConversations.length === 0 && (
                                <div className="text-center text-gray-600 dark:text-gray-300 mt-10 font-light text-sm">
                                    No archived conversations.
                                </div>
                            )}
                        </div>
                    </div>
                </FullScreenPortal>
            )}

            {/* Chat Detail overlay — phones only (desktop renders it inline) */}
            {selectedConv && !isDesktop && (() => {
                const liveConv = conversations.find(c => c.id === selectedConv.id) ?? selectedConv;
                return (
                    <FullScreenPortal>
                        <ChatDetailModal
                            conversation={liveConv}
                            messages={messages.filter(m => m.conversationId === liveConv.id)}
                            resolveName={resolveName}
                            currentUserId={currentUserId}
                            otherParticipant={getOtherParticipant(liveConv)}
                            isOnline={getMemberOnlineStatus(getOtherParticipant(liveConv).id)}
                            onClose={handleCloseModal}
                            onSendMessage={onSendMessage}
                            onRetryMessage={onRetryMessage}
                            onReactToMessage={onReactToMessage}
                            onChangeMessage={onChangeMessage}
                            forwardTargets={forwardTargets}
                            isAdmin={isAdmin}
                            onMarkMessagesRead={onMarkMessagesRead}
                            onUpdateConversationDetails={onUpdateConversationDetails}
                        />
                    </FullScreenPortal>
                );
            })()}

            {/* Edit Group Modal */}
            {editingGroup && onUpdateGroup && (
                <FullScreenPortal>
                    <EditGroupModal
                        conversation={editingGroup}
                        teamMembers={teamMembers.filter(m => m.id !== currentUserId)}
                        onClose={() => setEditingGroup(null)}
                        onSave={(groupName, participantIds, details) => {
                            onUpdateGroup(editingGroup.id, groupName, participantIds, details);
                            setEditingGroup(null);
                        }}
                    />
                </FullScreenPortal>
            )}

            {/* New Chat Modal */}
            {showNewChat && (
                <FullScreenPortal>
                    <NewChatModal
                        teamMembers={teamMembers.filter(m => m.id !== currentUserId)}
                        onClose={() => setShowNewChat(false)}
                        onSelectMember={async (memberId, details) => {
                            try {
                                const conv = await onCreateConversation(memberId, details);
                                setShowNewChat(false);
                                handleConvClick(conv);
                            } catch { /* the reason is already shown; keep the picker open */ }
                        }}
                        canCreatePrivate={isAdmin}
                        onCreateGroup={async (participantIds, groupName, details, isPrivate) => {
                            try {
                                const conv = await onCreateGroup(participantIds, groupName, details, isPrivate);
                                setShowNewChat(false);
                                handleConvClick(conv);
                            } catch { /* the reason is already shown; keep the picker open */ }
                        }}
                    />
                </FullScreenPortal>
            )}

            <TypeDeleteDialog
                isOpen={!!deleteConvId}
                title={deletingPrivate ? 'Delete private room' : 'Delete conversation'}
                itemName={deletingPrivate ? 'this private room' : 'this conversation'}
                message={deletingPrivate ? 'its messages are deleted for everyone and not kept anywhere' : 'all of its messages are archived for admin review'}
                onClose={() => setDeleteConvId(null)}
                onConfirm={() => {
                    if (deleteConvId && onDeleteConversation) onDeleteConversation(deleteConvId);
                    setDeleteConvId(null);
                }}
            />
        </PageRoot>
    );
};

// ─── Chat Detail ────────────────────────────────────────

/** How long someone shows as typing after their last ping. */
const TYPING_SHOWN_MS = 4000;

interface ChatDetailModalProps {
    conversation: Conversation;
    messages: Message[];
    resolveName: (id: string | undefined, storedName?: string) => string;
    currentUserId: string;
    otherParticipant: { name: string; id: string };
    isOnline: boolean;
    onClose: () => void;
    onSendMessage: (conversationId: string, text: string, tags: MessageTag[], replyTo?: MessageReplyTo, attachment?: MessageAttachment, forwarded?: boolean) => void;
    /** Resend a message the server never accepted. */
    onRetryMessage?: (messageId: string) => void;
    onReactToMessage?: (messageId: string, emoji: string | null) => void;
    onChangeMessage?: (messageId: string, text: string | null) => void;
    /** Other chats a message can be forwarded to. */
    forwardTargets: { id: string; name: string; isGroup?: boolean }[];
    /** Admins may delete anyone's message in a chat they are in. */
    isAdmin?: boolean;
    onMarkMessagesRead?: (messageIds: string[]) => void;
    onUpdateConversationDetails: (conversationId: string, details: ConversationDetails) => void;
    /** Rendered as the right-hand pane of the desktop master-detail layout
     *  rather than as an overlay sheet over the whole app. */
    inline?: boolean;
}

/** The line under a chat's name: who is typing, else Online / Offline / how many members. */
function chatStatus(conversation: Conversation, isOnline: boolean, typingNames: string[]): { text: string; color: string } {
    if (typingNames.length > 0) {
        let text = 'typing…';
        if (conversation.isGroup) text = typingNames.length === 1 ? `${typingNames[0]} is typing…` : `${typingNames.length} people are typing…`;
        return { text, color: 'text-gold-700 dark:text-gold-300' };
    }
    const color = isOnline ? 'text-green-500' : 'text-gray-600 dark:text-gray-300';
    if (conversation.isGroup) return { text: `${conversation.participantIds.length} members`, color };
    return { text: isOnline ? 'Online' : 'Offline', color };
}

const ChatDetailModal: React.FC<ChatDetailModalProps> = ({ conversation, messages, resolveName, currentUserId, otherParticipant, isOnline, onClose, onSendMessage, onRetryMessage, onReactToMessage, onChangeMessage, forwardTargets, isAdmin = false, onMarkMessagesRead, onUpdateConversationDetails, inline = false }) => {
    // Quoted replies store the sender's name at reply time; resolve it through
    // the original message so placeholders and renames show correctly.
    const replySenderName = (replyTo: MessageReplyTo) => {
        const original = messages.find(m => m.id === replyTo.id);
        return original ? resolveName(original.senderId, original.senderName) : resolveName(undefined, replyTo.senderName);
    };
    const [isEditingDetails, setIsEditingDetails] = useState(false);
    const [replyingTo, setReplyingTo] = useState<MessageReplyTo | null>(null);
    const [showSearch, setShowSearch] = useState(false);
    const [chatSearchQuery, setChatSearchQuery] = useState('');
    const [detailsForm, setDetailsForm] = useState<ConversationDetails>({
        title: conversation.title || '',
        reason: conversation.reason || '',
        note: conversation.note || '',
    });
    // Opens on the latest message and stays there through late photos, syncing
    // messages and the keyboard — unless the reader scrolls up into history.
    const { scrollerRef, contentRef, scrollToLatest } = useStickToBottom(conversation.id);

    // The hold menu, and the two sheets it leads to (by message id, so they
    // follow the live message as reactions and reads come in).
    const [menu, setMenu] = useState<{ msg: Message; anchor: DOMRect } | null>(null);
    const [reactionsOf, setReactionsOf] = useState<string | null>(null);
    const [infoOf, setInfoOf] = useState<string | null>(null);
    /** A photo opened full screen from a message. */
    const [viewing, setViewing] = useState<ViewedImage | null>(null);
    const [showMedia, setShowMedia] = useState(false);
    const isMember = conversation.participantIds.includes(currentUserId);
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
    const [forwarding, setForwarding] = useState<Message | null>(null);

    // Typing: others' pings show for a few seconds; ours go out at most every
    // 2.5 s (the hub drops faster ones and counts them toward its rate limit).
    const [typers, setTypers] = useState<Record<string, number>>({});
    useEffect(() => realtimeService.subscribe(e => {
        if (e.type !== 'typing' || e.conversationId !== conversation.id || e.userId === currentUserId) return;
        setTypers(t => ({ ...t, [e.userId]: Date.now() }));
    }), [conversation.id, currentUserId]);
    useEffect(() => {
        if (Object.keys(typers).length === 0) return;
        const timer = setTimeout(() => setTypers(t => Object.fromEntries(Object.entries(t).filter(([, at]) => Date.now() - at < TYPING_SHOWN_MS))), 1000);
        return () => clearTimeout(timer);
    }, [typers]);
    // Their message arriving ends their typing.
    const lastSender = messages.at(-1)?.senderId;
    useEffect(() => {
        if (!lastSender) return;
        setTypers(t => {
            if (!(lastSender in t)) return t;
            const rest = { ...t };
            delete rest[lastSender];
            return rest;
        });
    }, [lastSender, messages.length]);
    const lastTypingSent = useRef(0);
    const sendTyping = () => {
        if (!isMember || Date.now() - lastTypingSent.current < 2500) return;
        lastTypingSent.current = Date.now();
        realtimeService.sendTyping(conversation.id);
    };

    const deleteMessage = async (msg: Message) => {
        const whose = msg.senderId === currentUserId ? 'this message' : `${resolveName(msg.senderId, msg.senderName)}'s message`;
        if ((await askConfirm(`Delete ${whose} for everyone?`, { confirm: 'Delete', danger: true }))) onChangeMessage?.(msg.id, null);
    };
    const forwardTo = (chatId: string) => {
        if (!forwarding) return;
        onSendMessage(chatId, forwarding.text, [], undefined, forwarding.attachment, true);
        toast.success(`Forwarded to ${forwardTargets.find(c => c.id === chatId)?.name ?? 'chat'}`);
    };

    // Seen: while this chat is on screen, tell the server which messages from
    // others you have now read (each once). Old history is not reported, only
    // the latest 100, so opening a long chat stays one small request.
    const reported = useRef(new Set<string>());
    useEffect(() => {
        if (!onMarkMessagesRead || !isMember) return;
        const report = () => {
            if (document.visibilityState !== 'visible') return;
            const unseen = messages.filter(m => m.senderId !== currentUserId && m.status !== 'failed'
                && !m.readBy?.[currentUserId] && !reported.current.has(m.id));
            if (unseen.length === 0) return;
            for (const m of unseen) reported.current.add(m.id);
            onMarkMessagesRead(unseen.slice(-100).map(m => m.id));
        };
        report();
        document.addEventListener('visibilitychange', report);
        return () => document.removeEventListener('visibilitychange', report);
    }, [messages, currentUserId, isMember, onMarkMessagesRead]);

    const copyText = (text: string) => {
        navigator.clipboard?.writeText(text)
            .then(() => toast.success('Copied'))
            .catch(() => toast.error('Could not copy'));
    };

    useEffect(() => {
        setDetailsForm({
            title: conversation.title || '',
            reason: conversation.reason || '',
            note: conversation.note || '',
        });
        setReplyingTo(null);
        setShowSearch(false);
        setChatSearchQuery('');
    }, [conversation.id]);

    const handleSaveDetails = () => {
        onUpdateConversationDetails(conversation.id, {
            title: detailsForm.title?.trim() || undefined,
            reason: detailsForm.reason?.trim() || undefined,
            note: detailsForm.note?.trim() || undefined,
        });
        setIsEditingDetails(false);
    };

    const handleSend = (text: string, tags: MessageTag[], attachments: MessageAttachment[]) => {
        const [first, ...rest] = attachments;
        const replyTo = replyingTo ?? undefined;
        scrollToLatest();
        setReplyingTo(null);
        // As in inquiries: the text and first file go together, each extra file follows as its own message, in order.
        void (async () => {
            await onSendMessage(conversation.id, text, tags, replyTo, first);
            for (const attachment of rest) {
                await onSendMessage(conversation.id, '', tags, undefined, attachment); // NOSONAR: files arrive in the order they were picked
            }
        })();
    };

    const displayedMessages = useMemo(() => {
        if (!chatSearchQuery.trim()) return messages;
        const q = chatSearchQuery.toLowerCase();
        return messages.filter(m => m.text.toLowerCase().includes(q));
    }, [messages, chatSearchQuery]);

    const { text: statusText, color: statusTextColor } = chatStatus(conversation, isOnline, Object.keys(typers).map(id => resolveName(id)));

    // Rows are memoised so typing in the message box (state on this
    // component) doesn't rebuild every bubble of a long thread per keystroke.
    const participantIds = conversation.participantIds;
    const memberNames = useMemo(() => participantIds.map(id => resolveName(id)).filter(n => n !== 'Team member'), [participantIds, resolveName]);
    const myName = resolveName(currentUserId);
    const messageRows = useMemo(() => withDayDividers(displayedMessages, (msg) => {
        const isMe = msg.senderId === currentUserId;
        const openMenu = (target: HTMLElement) => {
            if (msg.status === 'failed' || msg.deletedAt) return;
            setMenu({ msg, anchor: target.getBoundingClientRect() });
        };
        const senderName = resolveName(msg.senderId, msg.senderName);
        const bubble = (
            <MessageBubble
                msg={msg}
                isMe={isMe}
                senderName={senderName}
                mentionNames={memberNames}
                replySenderName={msg.replyTo ? replySenderName(msg.replyTo) : ''}
                onOpenImage={() => msg.attachment && setViewing({ url: msg.attachment.url, name: msg.attachment.name, caption: `${isMe ? 'You' : senderName} · ${chatDayLabel(msg.timestamp)}, ${messageTime(msg.timestamp)}` })}
                meta={isMe && msg.status === 'failed' ? (
                    <button
                        type="button"
                        onClick={() => onRetryMessage?.(msg.id)}
                        className="flex items-center gap-1 text-[11px] font-semibold shrink-0 ml-auto text-red-600 dark:text-red-400 active-scale"
                    >
                        <AlertCircle size={12} /> Not sent · Tap to retry
                    </button>
                ) : (
                    <span className="flex items-center gap-1 text-[11px] shrink-0 ml-auto text-[var(--neu-text-dim)]">
                        {messageTime(msg.timestamp)}
                        {isMe && <ReadTicks msg={msg} participantIds={participantIds} />}
                    </span>
                )}
            />
        );
        // The bubble, held for the menu, with its reactions hanging under it.
        const held = (
            <div className={`max-w-[80%] min-w-0 flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                <Holdable onHold={openMenu} className="max-w-full">{bubble}</Holdable>
                <ReactionChips reactions={msg.reactions} currentUserId={currentUserId} isMe={isMe} onOpen={() => setReactionsOf(msg.id)} />
            </div>
        );
        const replyButton = !msg.deletedAt && (
            <button
                onClick={() => setReplyingTo({ id: msg.id, senderName, text: msg.text || (msg.attachment ? msg.attachment.name : '') })}
                aria-label="Reply"
                className="p-1.5 mb-1 text-[var(--neu-text-dim)] hover:text-gold-600 dark:hover:text-gold-400 transition-colors shrink-0 active-scale"
            >
                <Reply size={14} />
            </button>
        );
        // With a mouse there is no hold: a smiley beside the message opens the
        // same menu (right-click does too).
        const reactButton = isMember && msg.status !== 'failed' && !msg.deletedAt && (
            <button
                type="button"
                onClick={e => openMenu(e.currentTarget.parentElement ?? e.currentTarget)}
                aria-label="React or more"
                className="hidden lg:block p-1.5 mb-1 text-[var(--neu-text-dim)] hover:text-gold-600 dark:hover:text-gold-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity shrink-0 active-scale"
            >
                <SmilePlus size={14} />
            </button>
        );
        return (
            <div key={msg.id} data-msg-id={msg.id} className={`group flex items-end gap-1.5 rounded-xl ${isMe ? 'justify-end' : 'justify-start'}`}>
                {isMe && reactButton}
                {!isMe && replyButton}
                {held}
                {isMe && replyButton}
                {!isMe && reactButton}
            </div>
        );
    }), [displayedMessages, messages, currentUserId, resolveName, onRetryMessage, participantIds, isMember, memberNames]);

    // The same windows the server enforces (it times them by arrival; this by sending, a moment earlier).
    const isMine = menu?.msg.senderId === currentUserId;
    const menuAge = menu ? Date.now() - menu.msg.timestamp : 0;
    const canEdit = !!onChangeMessage && messageChangeRefusal('edit', isMine, isAdmin, menuAge) === null;
    const canDelete = !!onChangeMessage && isMember && messageChangeRefusal('delete', isMine, isAdmin, menuAge) === null;
    const reactionsMsg = reactionsOf ? messages.find(m => m.id === reactionsOf) : undefined;
    const infoMsg = infoOf ? messages.find(m => m.id === infoOf) : undefined;

    const renderConversationDetails = () => {
        if (isEditingDetails) {
            return (
                <div className="py-3 space-y-2 animate-fade-in">
                    <input
                        value={detailsForm.title}
                        onChange={(e) => setDetailsForm(prev => ({ ...prev, title: e.target.value }))}
                        placeholder="Title"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="neu-field text-xs"
                    />
                    <input
                        value={detailsForm.reason}
                        onChange={(e) => setDetailsForm(prev => ({ ...prev, reason: e.target.value }))}
                        placeholder="Why are we starting this?"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="neu-field text-xs"
                    />
                    <textarea
                        value={detailsForm.note}
                        onChange={(e) => setDetailsForm(prev => ({ ...prev, note: e.target.value }))}
                        placeholder="Note"
                        rows={2}
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="neu-field text-xs"
                    />
                    <div className="flex justify-end gap-2 pt-1">
                        <button
                            onClick={() => setIsEditingDetails(false)}
                            className="neu-button text-[11px] uppercase tracking-wider px-3 py-1.5"
                        >
                            Cancel
                        </button>
                        <button
                            onClick={handleSaveDetails}
                            className="text-[11px] font-medium uppercase tracking-wider text-gold-700 dark:text-gold-300 neu-inset px-3 py-1.5 rounded-lg flex items-center gap-1 transition-colors active-scale"
                        >
                            <Check size={12} /> Save
                        </button>
                    </div>
                </div>
            );
        }
        
        if (conversation.title || conversation.reason || conversation.note) {
            return (
                <div className="py-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        {conversation.title && (
                            <p className="text-xs font-serif text-gray-900 dark:text-white truncate">{conversation.title}</p>
                        )}
                        {conversation.reason && (
                            <p className="text-[11px] text-gray-700 dark:text-gray-300 mt-0.5">{conversation.reason}</p>
                        )}
                        {conversation.note && (
                            <p className="text-[11px] text-gray-600 dark:text-gray-300 mt-0.5 italic">{conversation.note}</p>
                        )}
                    </div>
                    <button
                        onClick={() => setIsEditingDetails(true)}
                        className="neu-icon-btn-sm text-gray-600 dark:text-gray-300 active-scale"
                    >
                        <Edit2 size={14} />
                    </button>
                </div>
            );
        }
        
        return (
            <button
                onClick={() => setIsEditingDetails(true)}
                className="py-2.5 w-full text-left text-[11px] font-medium text-gold-700 dark:text-gold-300 uppercase tracking-wider flex items-center gap-1.5 active-scale"
            >
                <Plus size={12} /> Add title, reason &amp; note
            </button>
        );
    };

    return (
        <div className={inline
            ? 'flex-1 min-w-0 h-full flex flex-col bg-[var(--neu-bg)] zoom-settle'
            : 'neu-sheet z-50 zoom-settle'}>
            {/* Chat Header */}
            <div className={`flex items-center gap-3 p-3 z-10 ${inline ? 'lg:px-5 lg:pt-5' : 'pt-[calc(1.75rem+var(--safe-top))]'}`}>
                {/* The list stays on screen beside this pane on desktop, so
                    there is nothing to go "back" to. */}
                {!inline && (
                    <button onClick={onClose} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale" aria-label="Back to conversations">
                        <ArrowLeft size={20} />
                    </button>
                )}
                <button type="button" onClick={() => setShowMedia(true)} aria-label="Media and docs in this chat" className="flex-1 min-w-0 flex items-center gap-3 text-left active-scale">
                <div className="relative">
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center ${conversation.isGroup ? 'bg-gold-500/10 dark:bg-gold-900/20 text-gold-700 dark:text-gold-300' : 'neu-inset text-brand-900 dark:text-gold-400'
                        }`}>
                        {conversation.isGroup ? <Users size={16} /> : <User size={16} />}
                    </div>
                    {!conversation.isGroup && isOnline && (
                        <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-white dark:border-[#1a1a1a]"></div>
                    )}
                </div>
                <div className="flex-1 min-w-0">
                    <h2 className="text-sm font-serif text-gray-900 dark:text-white truncate">{otherParticipant.name}</h2>
                    <p className={`text-[11px] uppercase tracking-widest font-medium ${statusTextColor}`}>
                        {statusText}
                    </p>
                </div>
                </button>
                <button
                    onClick={() => { setShowSearch(s => !s); setChatSearchQuery(''); }}
                    className={`p-2 rounded-full transition-colors active-scale shrink-0 ${showSearch ? 'neu-raised-sm neu-btn text-gold-700 dark:text-gold-300' : 'text-gray-700 dark:text-gray-300'}`}
                >
                    <Search size={18} />
                </button>
            </div>

            {/* In-chat Search */}
            {showSearch && (
                <div className="px-3 py-2 animate-fade-in">
                    <SearchBar value={chatSearchQuery} onChange={setChatSearchQuery} placeholder="Search in this chat..." />
                </div>
            )}

            {/* Conversation Details (title / reason / note) */}
            <div className="px-3">
                {renderConversationDetails()}
            </div>

            {/* Messages — the message bar is in flow right below, and this
                sheet covers the dock, so there's nothing at the bottom to clear
                (it used to reserve the dock's 6rem: a blank band above the bar). */}
            <div
                ref={scrollerRef}
                className={`flex-1 overflow-y-auto overscroll-contain p-4 md:p-6 no-scrollbar neu-scroll-fade w-full ${inline ? '' : 'lg:max-w-5xl lg:mx-auto'}`}
            >
                <div ref={contentRef} className="space-y-3.5">
                    {displayedMessages.length === 0 && chatSearchQuery.trim() && (
                        <div className="text-center text-gray-600 dark:text-gray-300 mt-10 font-light text-sm">
                            No messages match "{chatSearchQuery}".
                        </div>
                    )}
                    {messageRows}
                </div>
            </div>

            <ChatComposer key={conversation.id} mentionNames={memberNames.filter(n => n !== myName)} multiple replyingTo={replyingTo} onCancelReply={() => setReplyingTo(null)} onSend={handleSend}
                onTyping={sendTyping}
                editing={editing}
                onCancelEdit={() => setEditing(null)}
                onSaveEdit={text => {
                    const target = editing && messages.find(m => m.id === editing.id);
                    setEditing(null);
                    if (!target) return;
                    // Emptying a text-only message would leave a blank bubble: that is a delete.
                    if (!text && !target.attachment) deleteMessage(target);
                    else onChangeMessage?.(target.id, text);
                }} />

            {menu && (
                <MessageActionMenu
                    anchor={menu.anchor}
                    isMe={menu.msg.senderId === currentUserId}
                    myReaction={messages.find(m => m.id === menu.msg.id)?.reactions?.[currentUserId]}
                    canReact={isMember && !!onReactToMessage}
                    hasText={!!menu.msg.text}
                    preview={messagePreview(menu.msg)}
                    onReact={emoji => onReactToMessage?.(menu.msg.id, emoji)}
                    onReply={() => setReplyingTo({ id: menu.msg.id, senderName: resolveName(menu.msg.senderId, menu.msg.senderName), text: menu.msg.text || (menu.msg.attachment ? menu.msg.attachment.name : '') })}
                    onCopy={() => copyText(menu.msg.text)}
                    onInfo={menu.msg.senderId === currentUserId ? () => setInfoOf(menu.msg.id) : undefined}
                    onForward={() => setForwarding(menu.msg)}
                    onEdit={canEdit ? () => { setReplyingTo(null); setEditing({ id: menu.msg.id, text: menu.msg.text }); } : undefined}
                    onDelete={canDelete ? () => deleteMessage(menu.msg) : undefined}
                    onClose={() => setMenu(null)}
                />
            )}
            {forwarding && <ForwardSheet chats={forwardTargets.filter(c => c.id !== conversation.id)} onPick={forwardTo} onClose={() => setForwarding(null)} />}
            {reactionsMsg?.reactions && (
                <ReactionsSheet
                    reactions={reactionsMsg.reactions}
                    currentUserId={currentUserId}
                    resolveName={resolveName}
                    onRemoveMine={() => onReactToMessage?.(reactionsMsg.id, null)}
                    onClose={() => setReactionsOf(null)}
                />
            )}
            {showMedia && <MediaSheet messages={messages} currentUserId={currentUserId} resolveName={resolveName} onOpenImage={setViewing} onClose={() => setShowMedia(false)} />}
            {viewing && <ImageViewer image={viewing} onClose={() => setViewing(null)} />}
            {infoMsg && (
                <MessageInfoSheet msg={infoMsg} participantIds={participantIds} resolveName={resolveName} onClose={() => setInfoOf(null)} />
            )}
        </div>
    );
};

// ─── New Chat Modal ────────────────────────────────────────

interface EditGroupModalProps {
    conversation: Conversation;
    teamMembers: UserProfile[];
    onClose: () => void;
    onSave: (groupName: string, participantIds: string[], details: ConversationDetails) => void;
}

const EditGroupModal: React.FC<EditGroupModalProps> = ({ conversation, teamMembers, onClose, onSave }) => {
    const [groupName, setGroupName] = useState(conversation.groupName || '');
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(conversation.participantIds));
    const [title, setTitle] = useState(conversation.title || '');
    const [reason, setReason] = useState(conversation.reason || '');
    const [note, setNote] = useState(conversation.note || '');

    useEffect(() => {
        setGroupName(conversation.groupName || '');
        setSelectedIds(new Set(conversation.participantIds));
        setTitle(conversation.title || '');
        setReason(conversation.reason || '');
        setNote(conversation.note || '');
    }, [conversation.id]);

    const toggleMember = (id: string) => {
        const next = new Set(selectedIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelectedIds(next);
    };

    const canSave = groupName.trim().length > 0 && selectedIds.size >= 2;

    return (
        <div className="neu-sheet z-[60] animate-fade-in-up">
            <div className="flex justify-between items-center p-3 pt-[calc(1.75rem+var(--safe-top))] z-10">
                <button onClick={onClose} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale">
                    <X size={20} />
                </button>
                <h2 className="text-base font-serif text-gray-900 dark:text-white">Edit Group</h2>
                <div className="w-9"></div>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-5 no-scrollbar">
                <div>
                    <label htmlFor="edit-group-name" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Group Name</label>
                    <input
                        id="edit-group-name"
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                        placeholder="e.g. Sales Team"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        className="neu-field"
                    />
                </div>
                <div>
                    <div className="flex items-center justify-between mb-3 px-1">
                        <h3 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest">Members</h3>
                        <span className="text-[11px] neu-inset px-2 py-0.5 rounded text-gray-600 dark:text-gray-300 uppercase tracking-wider">{selectedIds.size} selected</span>
                    </div>
                    <div className="space-y-2">
                        {teamMembers.map((member, index) => {
                            const isSelected = selectedIds.has(member.id);
                            return (
                                <button
                                    type="button"
                                    key={member.id}
                                    onClick={() => toggleMember(member.id)}
                                    className={`w-full text-left rounded-lg shadow-sm p-3 flex items-center gap-3 border animate-fade-in-up cursor-pointer active-scale ${isSelected ? "border-gold-500 bg-gold-50/50 dark:bg-gold-900/10" : "neu-raised border-gray-100 dark:border-gray-800"}`}
                                    style={{ animationDelay: `${index * 45}ms` }}
                                >
                                    <div className="relative">
                                        <div className="w-11 h-11 rounded-full neu-inset flex items-center justify-center text-brand-900 dark:text-gold-400">
                                            <User size={20} />
                                        </div>
                                        {member.isOnline && (
                                            <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-white dark:border-[#1e1e1e]"></div>
                                        )}
                                    </div>
                                    <div className="flex-1">
                                        <h3 className="font-serif text-gray-900 dark:text-gray-100 text-sm">{member.name}</h3>
                                        <p className={"text-[11px] uppercase tracking-widest font-medium " + (member.isOnline ? "text-green-500" : "text-gray-600 dark:text-gray-300")}>
                                            {member.isOnline ? "Online" : "Offline"}
                                        </p>
                                    </div>
                                    <div className={"w-5 h-5 rounded-full flex items-center justify-center transition-colors shrink-0 " + (isSelected ? "neu-check-on" : "neu-check")}>
                                        {isSelected && <Check size={12} />}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div>
                    <label htmlFor="create-announcement-title" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Title</label>
                    <input
                        id="create-announcement-title"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="e.g. End of Month Sales"
                        autoComplete="off"
                        className="neu-field"
                    />
                </div>
                <div>
                    <label htmlFor="create-announcement-reason" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Why are we starting this?</label>
                    <input
                        id="create-announcement-reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g. To hit our targets"
                        autoComplete="off"
                        className="neu-field"
                    />
                </div>
                <div>
                    <label htmlFor="create-announcement-note" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Note</label>
                    <textarea
                        id="create-announcement-note"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Any additional details..."
                        rows={3}
                        className="neu-field"
                    />
                </div>

                <button
                    onClick={() => canSave && onSave(groupName.trim(), Array.from(selectedIds), { title: title.trim() || undefined, reason: reason.trim() || undefined, note: note.trim() || undefined })}
                    disabled={!canSave}
                    className={"w-full rounded-lg py-3 text-sm font-medium tracking-wide transition-colors shadow-md active-scale " + (canSave ? "neu-raised-sm neu-btn text-gold-700 dark:text-gold-300" : "bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-300")}
                >
                    Save Changes
                </button>
            </div>
        </div>
    );
};
interface NewChatModalProps {
    teamMembers: UserProfile[];
    onClose: () => void;
    onSelectMember: (memberId: string, details?: ConversationDetails) => void;
    onCreateGroup: (participantIds: string[], groupName: string, details: ConversationDetails, isPrivate: boolean) => void;
    /** Admins may make the group a private room. */
    canCreatePrivate?: boolean;
}

const NewChatModal: React.FC<NewChatModalProps> = ({ teamMembers, onClose, onSelectMember, onCreateGroup, canCreatePrivate = false }) => {
    const [mode, setMode] = useState<'direct' | 'group'>('direct');
    const [startingId, setStartingId] = useState<string | null>(null);
    const [formData, setFormData] = useState<ConversationDetails>({ title: '', reason: '', note: '' });
    const [groupName, setGroupName] = useState('');
    const [selectedGroupMemberIds, setSelectedGroupMemberIds] = useState<Set<string>>(new Set());
    const [isPrivate, setIsPrivate] = useState(false);

    // 1-on-1 chats start immediately on member tap — no title/reason form beforehand.
    const handleSelectMember = (member: UserProfile) => {
        if (startingId) return; // guard against double-tap while the conversation is created
        setStartingId(member.id);
        onSelectMember(member.id);
    };

    const toggleGroupMember = (memberId: string) => {
        const newSet = new Set(selectedGroupMemberIds);
        if (newSet.has(memberId)) newSet.delete(memberId);
        else newSet.add(memberId);
        setSelectedGroupMemberIds(newSet);
    };

    const canCreateGroup = groupName.trim().length > 0 && selectedGroupMemberIds.size > 0;

    const handleCreateGroup = () => {
        if (!canCreateGroup) return;
        onCreateGroup(Array.from(selectedGroupMemberIds), groupName.trim(), {
            title: formData.title?.trim() || undefined,
            reason: formData.reason?.trim() || undefined,
            note: formData.note?.trim() || undefined,
        }, canCreatePrivate && isPrivate);
    };

    const groupTitle = isPrivate ? 'New Private Room' : 'New Group';
    const headerTitle = mode === 'group' ? groupTitle : 'New Message';

    return (
        <div className="neu-sheet z-[60] animate-fade-in-up">
            <div className="flex justify-between items-center p-3 pt-[calc(1.75rem+var(--safe-top))] z-10">
                <button
                    onClick={onClose}
                    className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale"
                >
                    <X size={20} />
                </button>
                <h2 className="text-base font-serif text-gray-900 dark:text-white">
                    {headerTitle}
                </h2>
                <div className="w-9"></div>
            </div>

            <div className="px-3 pb-2.5 flex gap-2">
                    <button
                        onClick={() => setMode('direct')}
                        className={`flex-1 py-2 rounded-lg text-[11px] font-bold uppercase tracking-widest transition-all active-scale ${mode === 'direct'
                            ? 'neu-inset text-gold-700 dark:text-gold-300'
                            : 'neu-raised-sm neu-btn text-gray-700 dark:text-gray-300'
                            }`}
                    >
                        Direct Message
                    </button>
                    <button
                        onClick={() => setMode('group')}
                        className={`flex-1 py-2 rounded-lg text-[11px] font-bold uppercase tracking-widest transition-all active-scale ${mode === 'group'
                            ? 'neu-inset text-gold-700 dark:text-gold-300'
                            : 'neu-raised-sm neu-btn text-gray-700 dark:text-gray-300'
                            }`}
                    >
                        New Group
                    </button>
                </div>

            {mode === 'direct' && (
                <div className="flex-1 overflow-y-auto p-3 space-y-2 no-scrollbar">
                    <h3 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest mb-3 px-1">Team Members</h3>
                    {teamMembers.length === 0 ? (
                        <div className="text-center py-16 px-6 animate-fade-in">
                            <div className="w-16 h-16 rounded-full neu-inset flex items-center justify-center mx-auto mb-4 text-gray-600 dark:text-gray-300">
                                <Users size={28} />
                            </div>
                            <p className="text-sm font-serif text-gray-700 dark:text-gray-200 mb-1.5">No team members yet</p>
                            <p className="text-xs text-gray-600 dark:text-gray-300 font-light leading-relaxed">
                                Ask an admin to add team members from the User Management screen so you can start messaging.
                            </p>
                        </div>
                    ) : teamMembers.map((member, index) => (
                        <button
                            type="button"
                            key={member.id}
                            onClick={() => handleSelectMember(member)}
                            className="w-full text-left neu-raised rounded-2xl p-3 flex items-center gap-3 animate-fade-in-up cursor-pointer active-scale"
                            style={{ animationDelay: `${index * 45}ms` }}
                        >
                            <div className="relative">
                                <div className="w-11 h-11 rounded-full neu-inset flex items-center justify-center text-brand-900 dark:text-gold-400">
                                    <User size={20} />
                                </div>
                                {member.isOnline && (
                                    <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-white dark:border-[#1e1e1e]"></div>
                                )}
                            </div>
                            <div className="flex-1">
                                <h3 className="font-serif text-gray-900 dark:text-gray-100 text-sm">{member.name}</h3>
                                <p className={`text-[11px] uppercase tracking-widest font-medium ${member.isOnline ? 'text-green-500' : 'text-gray-600 dark:text-gray-300'}`}>
                                    {member.isOnline ? 'Online' : 'Offline'}
                                </p>
                            </div>
                            {startingId === member.id
                                ? <Loader2 size={18} className="text-gray-600 dark:text-gray-300 animate-spin" />
                                : <MessageCircle size={18} className="text-gray-600 dark:text-gray-300" />}
                        </button>
                    ))}
                </div>
            )}

            {mode === 'group' && (
                <div className="flex-1 overflow-y-auto p-3 space-y-5 no-scrollbar">
                    <div>
                        <label htmlFor="create-group-name" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Group Name</label>
                        <input
                            id="create-group-name"
                            value={groupName}
                            onChange={(e) => setGroupName(e.target.value)}
                            placeholder="e.g. Sales Team"
                            className="neu-field"
                        />
                    </div>

                    {canCreatePrivate && (
                        <ToggleRow
                            icon={<Lock size={16} />}
                            title="Private room"
                            description="Only the people you add can see it, including other admins. Only you, or an admin you add, can change or delete it."
                            checked={isPrivate}
                            onChange={() => setIsPrivate(v => !v)}
                        />
                    )}

                    <div>
                        <div className="flex items-center justify-between mb-3 px-1">
                            <h3 className="text-[11px] font-bold text-gray-900 dark:text-gray-100 uppercase tracking-widest">Add Members</h3>
                            <span className="text-[11px] neu-inset px-2 py-0.5 rounded text-gray-600 dark:text-gray-300 uppercase tracking-wider">{selectedGroupMemberIds.size} selected</span>
                        </div>
                        <div className="space-y-2">
                            {teamMembers.length === 0 ? (
                                <div className="text-center py-12 px-6 animate-fade-in">
                                    <p className="text-sm font-serif text-gray-700 dark:text-gray-200 mb-1.5">No team members to add</p>
                                    <p className="text-xs text-gray-600 dark:text-gray-300 font-light leading-relaxed">
                                        Ask an admin to add team members first.
                                    </p>
                                </div>
                            ) : teamMembers.map((member, index) => {
                                const isSelected = selectedGroupMemberIds.has(member.id);
                                return (
                                    <button
                                        type="button"
                                        key={member.id}
                                        onClick={() => toggleGroupMember(member.id)}
                                        className={`w-full text-left rounded-lg shadow-sm p-3 flex items-center gap-3 border animate-fade-in-up cursor-pointer active-scale ${isSelected ? 'border-gold-500 bg-gold-50/50 dark:bg-gold-900/10' : 'neu-raised border-gray-100 dark:border-gray-800'
                                            }`}
                                        style={{ animationDelay: `${index * 45}ms` }}
                                    >
                                        <div className="relative">
                                            <div className="w-11 h-11 rounded-full neu-inset flex items-center justify-center text-brand-900 dark:text-gold-400">
                                                <User size={20} />
                                            </div>
                                            {member.isOnline && (
                                                <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-white dark:border-[#1e1e1e]"></div>
                                            )}
                                        </div>
                                        <div className="flex-1">
                                            <h3 className="font-serif text-gray-900 dark:text-gray-100 text-sm">{member.name}</h3>
                                            <p className={`text-[11px] uppercase tracking-widest font-medium ${member.isOnline ? 'text-green-500' : 'text-gray-600 dark:text-gray-300'}`}>
                                                {member.isOnline ? 'Online' : 'Offline'}
                                            </p>
                                        </div>
                                        <div className={`w-5 h-5 rounded-full flex items-center justify-center transition-colors shrink-0 ${isSelected ? 'neu-check-on' : 'neu-check'
                                            }`}>
                                            {isSelected && <Check size={12} />}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div>
                        <label htmlFor="create-group-title" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Title</label>
                        <input
                            id="create-group-title"
                            value={formData.title}
                            onChange={(e) => setFormData(prev => ({ ...prev, title: e.target.value }))}
                            placeholder="What's this conversation about?"
                            className="neu-field"
                        />
                    </div>
                    <div>
                        <label htmlFor="create-group-reason" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Why are we starting this?</label>
                        <input
                            id="create-group-reason"
                            value={formData.reason}
                            onChange={(e) => setFormData(prev => ({ ...prev, reason: e.target.value }))}
                            placeholder="Reason for reaching out"
                            className="neu-field"
                        />
                    </div>
                    <div>
                        <label htmlFor="create-group-note" className="block text-[11px] font-medium text-gray-700 dark:text-gray-300 mb-1.5 uppercase tracking-wider">Note</label>
                        <textarea
                            id="create-group-note"
                            value={formData.note}
                            onChange={(e) => setFormData(prev => ({ ...prev, note: e.target.value }))}
                            placeholder="Any extra context (optional)"
                            rows={3}
                            className="neu-field"
                        />
                    </div>

                    <button
                        onClick={handleCreateGroup}
                        disabled={!canCreateGroup}
                        className={`w-full rounded-lg py-3 text-sm font-medium tracking-wide transition-colors shadow-md active-scale ${canCreateGroup
                            ? 'neu-raised-sm neu-btn text-gold-700 dark:text-gold-300'
                            : 'bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                            }`}
                    >
                        Create Group
                    </button>
                </div>
            )}
        </div>
    );
};
