import { Contact, ContactTag } from '../types';

import { apiCall as call } from './apiClient';

export interface ImportResult { ids: string[]; duplicates: { id: string; contactId: string }[] }

export const contactService = {
    async getContacts(): Promise<Contact[]> {
        return call<Contact[]>('/contacts');
    },

    async saveContact(contact: Contact): Promise<Contact> {
        return call<Contact>('/contacts', {
            method: 'POST',
            body: JSON.stringify(contact),
        });
    },

    /**
     * Sends 500 at a time (the server's cap per request). `ids`: rows saved;
     * `duplicates`: rows skipped and the contact each matched. Filled as it
     * goes, so a caller still has the batches done before a failure.
     */
    async importContacts(contacts: Contact[], out: ImportResult = { ids: [], duplicates: [] }): Promise<ImportResult> {
        for (let i = 0; i < contacts.length; i += 500) {
            const res = await call<ImportResult>('/contacts/import', {
                method: 'POST',
                body: JSON.stringify({ contacts: contacts.slice(i, i + 500) }),
            });
            out.ids.push(...res.ids);
            out.duplicates.push(...res.duplicates);
        }
        return out;
    },

    /** The server's copy back: its updatedAt is what the next edit must send. */
    async updateContact(contact: Contact): Promise<Contact> {
        return call<Contact>(`/contacts/${contact.id}`, {
            method: 'PUT',
            body: JSON.stringify(contact),
        });
    },

    async bulkTags(contactIds: string[], add: string[], remove: string[]): Promise<void> {
        await call('/contacts/bulk-tags', { method: 'POST', body: JSON.stringify({ contactIds, add, remove }) });
    },

    getTags(): Promise<ContactTag[]> {
        return call<ContactTag[]>('/contact-tags');
    },

    saveTag(tag: { id?: string; name: string; color: string }): Promise<ContactTag> {
        return call<ContactTag>(tag.id ? `/contact-tags/${tag.id}` : '/contact-tags', {
            method: tag.id ? 'PUT' : 'POST',
            body: JSON.stringify(tag),
        });
    },

    async deleteTag(id: string): Promise<void> {
        await call(`/contact-tags/${id}`, { method: 'DELETE' });
    },

    async deleteContact(id: string): Promise<void> {
        await call<{ success: boolean }>(`/contacts/${id}`, {
            method: 'DELETE',
        });
    },
};