// My Space: a Home tile, a short list of its items (items not built yet read
// "Coming soon", docs/IMPLEMENTATION_PLAN.md Step 8); Social opens its own
// space. Admin opens from the sidebar or Home's shield (components/AdminPanel.tsx).
import React, { useState } from 'react';
import { ClipboardList, Leaf, NotebookPen, Wallet } from 'lucide-react';
import { HubRow } from '../components/HubRow';
import { useBackClose } from '../hooks/useBackClose';
import { PageRoot, PageHeader, PageBody } from '../components/ui';
import { useAppChrome } from '../components/Layout';
import { TaskBoard } from './tasks/TaskList';
import { StaffRosterView } from './StaffRosterView';
import { ExpensesView } from './ExpensesView';
import { NotesView } from './NotesView';
import { SocialSpace } from './SocialInvitesView';
import { currentWorkspace } from '../services/workspace';
import { handoff } from '../services/handoff';
import { useBranding } from '../useBranding';
import type { CalendarEvent, UserProfile } from '../types';

interface Item { title: string; line: string; Icon: React.ElementType; onOpen?: () => void }

const Hub: React.FC<{ title: string; subtitle: string; items: (Item | false)[] }> = ({ title, subtitle, items }) => (
    <PageRoot>
        <PageHeader title={title} subtitle={subtitle} />
        <PageBody>
            <ul className="neu-card px-2 py-1">
                {items.filter((i): i is Item => !!i).map(({ title, line, Icon, onOpen }) => <HubRow key={title} title={title} line={line} icon={<Icon size={18} strokeWidth={1.5} />} onClick={onOpen} />)}
            </ul>
        </PageBody>
    </PageRoot>
);

export const MySpaceView: React.FC<{
    events: CalendarEvent[]; teamMembers: UserProfile[]; currentUserId: string; userName: string; onUpdateEvent: (ev: CalendarEvent) => void;
}> = ({ events, teamMembers, currentUserId, userName, onUpdateEvent }) => {
    const { can } = useAppChrome();
    const branding = useBranding();
    const [open, setOpen] = useState<'expenses' | 'tasks' | 'leave' | 'notes' | null>(null);
    const close = () => setOpen(null);
    useBackClose(open !== null, close);

    if (open === 'expenses') return <ExpensesView person={userName} workspace={currentWorkspace()?.name ?? branding.appName} onBack={close} />;
    if (open === 'leave') return <StaffRosterView initialView="requests" onBack={close} />;
    if (open === 'notes') return <NotesView onBack={close} />;
    if (open === 'tasks') {
        return (
            <PageRoot>
                <PageHeader title="My tasks" onBack={close} />
                <PageBody>
                    <TaskBoard events={events} teamMembers={teamMembers} currentUserId={currentUserId}
                        canEdit={can('calendar', 'edit')} onUpdateEvent={onUpdateEvent} initialFilter="mine" />
                </PageBody>
            </PageRoot>
        );
    }
    // Tasks live on calendar events and leave in the Staff roster, so each follows that section's access.
    return (
        <Hub title="My Space" subtitle="Your own work, claims and notes" items={[
            { title: 'Expenses', line: 'Record with receipts, share as a PDF', Icon: Wallet, onOpen: () => setOpen('expenses') },
            can('calendar') && { title: 'Tasks', line: 'Your to-do list from the calendar', Icon: ClipboardList, onOpen: () => setOpen('tasks') },
            can('schedule') && { title: 'Leave request', line: 'Ask for leave and see the decision', Icon: Leaf, onOpen: () => setOpen('leave') },
            { title: 'My Notes', line: 'Private notes only you can see', Icon: NotebookPen, onOpen: () => setOpen('notes') },
        ]} />
    );
};

/** Invites: WhatsApp and email invites in one place (SocialInvitesView). */
export const SocialView: React.FC = () => {
    const { navigate } = useAppChrome();
    // From a conversation: Contacts opens on that person.
    return <SocialSpace onContacts={id => { handoff.contactId = id; navigate('contacts'); }} />;
};
