import { Conversation, Message, MessageStatus } from '../types';

import { apiCall as call } from './apiClient';

export const messagingService = {
    // ── Conversations ──────────────────────────────────────────────────

    async getConversations(): Promise<Conversation[]> {
        return call<Conversation[]>('/conversations');
    },

    async createConversation(conv: Conversation): Promise<Conversation> {
        return call<Conversation>('/conversations', {
            method: 'POST',
            body: JSON.stringify(conv),
        });
    },

    async updateConversation(conv: Conversation): Promise<Conversation> {
        return call<Conversation>(`/conversations/${conv.id}`, {
            method: 'PUT',
            body: JSON.stringify(conv),
        });
    },

    async deleteConversation(conversationId: string): Promise<void> {
        await call<{ success: boolean }>(`/conversations/${conversationId}`, {
            method: 'DELETE',
        });
    },

    // ── Messages ───────────────────────────────────────────────────────

    async getMessages(conversationId?: string): Promise<Message[]> {
        const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : '';
        return call<Message[]>(`/messages${query}`);
    },

    async sendMessage(msg: Message): Promise<Message> {
        return call<Message>('/messages', {
            method: 'POST',
            body: JSON.stringify(msg),
        });
    },

    async updateMessageStatus(messageId: string, status: MessageStatus): Promise<void> {
        await call<{ success: boolean }>(`/messages/${messageId}/status`, {
            method: 'PUT',
            body: JSON.stringify({ status }),
        });
    },

    /** Sets the signed-in person's reaction, or takes it back (null). Answers with the message as it now is. */
    async react(messageId: string, emoji: string | null): Promise<Message> {
        return call<Message>(`/messages/${encodeURIComponent(messageId)}/reaction`, {
            method: 'PUT',
            body: JSON.stringify({ emoji }),
        });
    },

    /** Your own message only. Both answer with the message as it now is. */
    async editMessage(messageId: string, text: string): Promise<Message> {
        return call<Message>(`/messages/${encodeURIComponent(messageId)}/text`, {
            method: 'PUT',
            body: JSON.stringify({ text }),
        });
    },

    async deleteMessage(messageId: string): Promise<Message> {
        return call<Message>(`/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
    },

    async batchUpdateStatus(messageIds: string[], status: MessageStatus): Promise<void> {
        await call<{ success: boolean }>('/messages/status-batch', {
            method: 'PUT',
            body: JSON.stringify({ messageIds, status }),
        });
    },
};