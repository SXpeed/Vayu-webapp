// Which chat notifications a device clears: those whose message I have read (hooks/useInbox.tsx).
//
//   node --test frontend/tests/chatNotifications.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { chatNotificationRead, countUnreadChats } = await load('hooks/useInbox.tsx');

test('a group message stays unread for me after another member reads it', () => {
    const conversations = [{ id: 'g1', participantIds: ['admin', 'staff', 'other'] }];
    const messages = [
        { id: 'm1', conversationId: 'g1', senderId: 'staff', readBy: { other: 1 }, status: 'read' },
        { id: 'm2', conversationId: 'g1', senderId: 'staff', readBy: { admin: 1 }, status: 'read' },
        { id: 'm3', conversationId: 'g1', senderId: 'staff', status: 'read' }, // from before receipts
    ];
    assert.equal(countUnreadChats(conversations, messages, 'admin').get('g1'), 1);
});

test('a chat notification goes once its message is read by me, and only then', () => {
    const messages = [
        { id: 'm1', conversationId: 'c1', senderId: 'staff', readBy: { admin: 1 } },
        { id: 'm2', conversationId: 'c1', senderId: 'staff', readBy: { other: 1 } },
        { id: 'm3', conversationId: 'c2', senderId: 'staff', status: 'read' },
        // A group message another member read: the server sets status 'read' for everyone.
        { id: 'm4', conversationId: 'c1', senderId: 'staff', readBy: { other: 1 }, status: 'read' },
    ];
    assert.equal(chatNotificationRead('conv-c1', { messageId: 'm1' }, messages, 'admin'), true);
    assert.equal(chatNotificationRead('conv-c1', { messageId: 'm2' }, messages, 'admin'), false);
    assert.equal(chatNotificationRead('conv-c1', { messageId: 'm4' }, messages, 'admin'), false);
    assert.equal(chatNotificationRead('conv-c2', { messageId: 'm3' }, messages, 'admin'), true);
    // Not synced yet, from before message ids were sent, or not a chat: stays.
    assert.equal(chatNotificationRead('conv-c1', { messageId: 'm9' }, messages, 'admin'), false);
    assert.equal(chatNotificationRead('conv-c1', {}, messages, 'admin'), false);
    assert.equal(chatNotificationRead('inquiry-i1', { messageId: 'm1' }, messages, 'admin'), false);
});
