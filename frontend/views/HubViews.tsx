// Invites opens its own space (SocialInvitesView).
import React from 'react';
import { useAppChrome } from '../components/Layout';
import { SocialSpace } from './SocialInvitesView';
import { handoff } from '../services/handoff';

/** Invites: WhatsApp and email invites in one place (SocialInvitesView). */
export const SocialView: React.FC = () => {
    const { navigate } = useAppChrome();
    // From a conversation: Contacts opens on that person.
    return <SocialSpace onContacts={id => { handoff.contactId = id; navigate('contacts'); }} />;
};
