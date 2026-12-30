// Social: invites on WhatsApp and by email through the workspace's own MSG91
// account. The home page has the headline figures and the Invites list
// (WhatsApp, Email, Replies, Templates, Who got the invites, Audience), each
// row opening its own page; Setup and keys is behind the header's gear. A new
// invite is four steps; an invite's page shows each person, with search,
// export, resend-to-failed and cancel.
// Server: social.ts, socialInbox.ts.
import { askConfirm } from '../components/askConfirm';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
    AlertCircle, AtSign, CalendarCheck, Check, CheckCheck, ChevronLeft, ChevronRight, CircleDashed, Copy, Download, FileText,
    Loader2, Mail, MailOpen, Megaphone, PenLine, PlugZap, Plus, RefreshCw, Repeat, RotateCcw, Search, Send, Settings, Tags, Trash2, UserCheck, UserX, Users, X,
    WhatsAppLogo,
} from '../components/icons';
import { useBackClose } from '../hooks/useBackClose';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { PageRoot, PageHeader, PageBody, GhostIconButton, PrimaryIconButton, Button, Card, SectionTitle, Field, Input, Pill, Badge, EmptyState, ToggleRow } from '../components/ui';
import { StatStrip } from '../components/StatStrip';
import { useAppChrome } from '../components/Layout';
import { contactService } from '../services/contactService';
import { saveBlob } from '../services/saveFile';
import { socialService, type Audience, type AudiencePerson, type EmailSender, type Msg91Connection, type Reach } from '../services/socialService';
import { handoff } from '../services/handoff';
import { currentWorkspace } from '../services/workspace';
import { toCsv } from '../invoicingReports';
import {
    ALL_CONTACTS, MEDIA_HEADERS, MEDIA_RULES, NAME_TOKEN, SAMPLE, STATUS_LABEL, filledBody, firstName, inviteProblem, readLabel, reached, sendSlots, templateTitle,
    type Channel, type Counts, type FieldValues, type Invite, type Prices, type Recipient, type RecipientStatus, type SocialTemplate,
} from '../socialRules';
import type { ContactTag } from '../types';
import {
    CHANNEL_ICON, CHANNEL_NAME, MediaPicker, Problem, Segmented, SlotInputs, TONE, TemplateForm, TemplatePage, TemplatePreview, TemplatesPanel, message, spinner,
} from './SocialTemplatesView';
import { PeopleTab } from './SocialPeopleView';
import { RepliesTab, ThreadPage } from './SocialRepliesView';

const fmt = (n: number) => n.toLocaleString('en-IN');
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');
const when = (ms: number) => new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const INVITE_LABEL = { scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent' };
const CHANNELS: Channel[] = ['whatsapp', 'email'];

const WORDS = {
    whatsapp: { word: 'messages', audience: 'WhatsApp messages', address: 'WhatsApp number', anAddress: 'a WhatsApp number', addressInput: 'tel', billing: 'WhatsApp charges for each message; MSG91 bills your account.' },
    email: { word: 'emails', audience: 'emails', address: 'email address', anAddress: 'an email address', addressInput: 'email', billing: 'MSG91 bills your account for each email.' },
} as const;

/** The Social home, and the page each of its rows opens (Setup and keys from the header's gear). */
type Page = 'home' | 'replies' | 'templates' | 'people' | 'audience' | 'settings';
const PAGES = new Set<Page>(['home', 'replies', 'templates', 'people', 'audience', 'settings']);
const PAGE_KEY = 'social-page';
/** The page last open on this device. */
function savedPage(): Page {
    try {
        const p = sessionStorage.getItem(PAGE_KEY) as Page | null;
        return p && PAGES.has(p) ? p : 'home';
    } catch { return 'home'; }
}

/** Where a new invite starts: a channel, template, tags and inputs already chosen ("Use again", "Invite this tag"). */
export interface Preset {
    channel?: Channel; templateId?: string; tagIds?: string[]; contactIds?: string[]; excludeIds?: string[]; values?: FieldValues; imageUrl?: string; name?: string;
    /** Changing a scheduled invite: its send time, and the invite the new one replaces. */
    sendAt?: number; replaces?: string;
}

type Overlay =
    | { kind: 'compose'; preset: Preset }
    | { kind: 'invite'; id: string }
    | { kind: 'newTemplate'; channel: Channel; from?: SocialTemplate }
    | { kind: 'template'; t: SocialTemplate }
    | { kind: 'thread'; phone: string };

/** What a channel still needs before invites can go: the MSG91 account, a WhatsApp number, or the email sender. */
function setupNeeded(channel: Channel, conn: Msg91Connection | null): string | null {
    if (!conn) return null;
    if (!conn.connected) return 'Connect your MSG91 account';
    if (channel === 'whatsapp' && !conn.number) return 'Connect a WhatsApp number in MSG91';
    if (channel === 'email' && !conn.email) return 'Set who your emails come from';
    return null;
}

const senderName = (conn: Msg91Connection | null) => (conn?.connected && conn.email ? `${conn.email.fromName} <${conn.email.from}>` : '');

/** Totals over invites that have gone out; a first invite with its resends counts each person once. */
function totalsOf(invites: Invite[]) {
    const done = invites.filter(i => i.status !== 'scheduled' && !i.parentId);
    const sum = (f: (c: Counts) => number) => done.reduce((s, i) => s + f(i.family ?? i.counts), 0);
    return { invites: done.length, people: sum(c => c.total), delivered: sum(c => reached(c, 'delivered')), read: sum(c => c.read), yes: sum(c => c.yes), failed: sum(c => c.failed) };
}

/* ------------------------------- Pieces ------------------------------- */

const ChannelIcon: React.FC<{ channel: Channel; size?: number }> = ({ channel, size = 15 }) => React.createElement(CHANNEL_ICON[channel], { size, strokeWidth: 1.6, 'aria-label': CHANNEL_NAME[channel] });

function inviteLine(i: Invite): string {
    if (i.status === 'scheduled') return `Goes out ${when(i.sendAt)} · ${fmt(i.counts.total)} people`;
    const coming = i.counts.yes ? ` · ${fmt(i.counts.yes)} coming` : '';
    return `${when(i.sendAt)} · ${fmt(i.counts.total)} people · ${pct(reached(i.counts, 'delivered'), i.counts.total)} delivered${coming}`;
}

const InviteRows: React.FC<{ invites: Invite[]; onOpen: (id: string) => void }> = ({ invites, onOpen }) => (
    <ul className="neu-card px-1.5 py-1 divide-y divide-[var(--neu-line)]">
        {invites.map(i => (
            <li key={i.id}>
                <button type="button" onClick={() => onOpen(i.id)} className="w-full flex items-center gap-3 px-2 py-2.5 text-left rounded-xl active-scale">
                    <span className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center ${i.channel === 'whatsapp' ? 'home-tint-green' : 'home-tint-blue'}`}><ChannelIcon channel={i.channel} /></span>
                    <span className="flex-1 min-w-0">
                        <span className="block font-medium text-[14px] leading-snug truncate text-[var(--neu-text)]">{i.name}</span>
                        <span className="block mt-0.5 text-[12px] text-[var(--neu-text-dim)] sm:truncate">{inviteLine(i)}</span>
                    </span>
                    <Badge className={TONE[i.status] ?? ''}>{INVITE_LABEL[i.status]}</Badge>
                    <ChevronRight size={16} className="shrink-0 text-[var(--neu-text-dim)]" aria-hidden />
                </button>
            </li>
        ))}
    </ul>
);

/* ------------------------------- Home ------------------------------- */

interface Step { done: boolean; title: string; line: string }

/** What is left to set up, in order; empty when everything is ready. */
function setupSteps(conn: Msg91Connection | null, approved: Record<Channel, number>): Step[] {
    const c = conn?.connected ? conn : null;
    return [
        { done: !!c, title: 'Connect MSG91', line: 'Paste your MSG91 auth key (with “IP security” off).' },
        { done: !!c?.number, title: 'WhatsApp number', line: 'Set up your WhatsApp Business number in MSG91.' },
        { done: !!c?.email, title: 'Email sender', line: 'Verify a domain in MSG91 → Email → Domains, then set it here.' },
        { done: approved.whatsapp + approved.email > 0, title: 'An approved template', line: 'Write one, or approve one in MSG91; it shows here by itself.' },
    ];
}

const SetupCard: React.FC<{ steps: Step[]; onSettings: () => void; isAdmin: boolean }> = ({ steps, onSettings, isAdmin }) => {
    const left = steps.filter(s => !s.done).length;
    if (!left) return null;
    // The steps speak MSG91; only an admin can act on them.
    if (!isAdmin) return <Card className="text-[13px] text-[var(--neu-text-dim)]">Invites aren’t fully set up yet. Ask an admin to finish the setup.</Card>;
    return (
        <Card className="space-y-3 text-[var(--neu-text)]">
            <SectionTitle actions={isAdmin ? <Button onClick={onSettings} icon={<PlugZap size={16} />}>Set up</Button> : undefined}>Getting ready · {steps.length - left} of {steps.length} done</SectionTitle>
            <ol className="space-y-2.5">
                {steps.map(s => (
                    <li key={s.title} className="flex items-start gap-2.5">
                        {s.done ? <Check size={16} className="mt-0.5 shrink-0 text-green-600 dark:text-green-400" aria-label="Done" /> : <CircleDashed size={16} className="mt-0.5 shrink-0 text-[var(--neu-text-dim)]" aria-label="To do" />}
                        <span className="min-w-0">
                            <span className={`block text-[14px] ${s.done ? 'text-[var(--neu-text-dim)] line-through' : 'text-gray-900 dark:text-white'}`}>{s.title}</span>
                            {!s.done && <span className="block text-[12px] text-[var(--neu-text-dim)]">{s.line}</span>}
                        </span>
                    </li>
                ))}
            </ol>
        </Card>
    );
};

const countBadge = (n: number, label: string) => (n > 0
    ? <span className="min-w-5 h-5 px-1.5 rounded-full bg-gold-500 text-[var(--neu-bg-hi)] text-[12px] font-semibold flex items-center justify-center" aria-label={`${n} ${label}`}>{n}</span>
    : null);

const SECTION_TITLE = 'text-[13px] font-semibold text-[var(--neu-text)] mb-2 px-1';

/** The home page's figures. Read is WhatsApp's only: email opens are counted only when pictures load, so they'd mislead. */
function hubStats(t: ReturnType<typeof totalsOf>, wa: ReturnType<typeof totalsOf>) {
    return [
        { label: 'Delivered', value: pct(t.delivered, t.people), sub: t.failed ? `${fmt(t.failed)} failed` : `${fmt(t.delivered)} people`, Icon: CheckCheck },
        { label: 'Read', value: pct(wa.read, wa.people), sub: `${fmt(wa.read)} people`, Icon: MailOpen },
        { label: 'Invited', value: fmt(t.people), sub: t.invites === 1 ? '1 invite' : `${fmt(t.invites)} invites`, Icon: Send },
        { label: 'Coming', value: fmt(t.yes), sub: 'RSVP yes', Icon: CalendarCheck },
    ];
}

const Hub: React.FC<{
    conn: Msg91Connection; invites: Invite[]; approved: Record<Channel, number>; isAdmin: boolean; unread: number; canSend: boolean;
    go: (p: Page) => void; openInvite: (id: string) => void; compose: () => void;
}> = ({ conn, invites, approved, isAdmin, unread, canSend, go, openInvite, compose }) => {
    const t = totalsOf(invites);
    // The hub's four doors: a tile each, two to a row on phones.
    const doors: { title: string; line: string; tint: string; icon: React.ReactNode; page: Page; badge?: React.ReactNode }[] = [
        { title: 'Replies', line: unread ? `${fmt(unread)} unread` : 'WhatsApp chats', tint: 'home-tint-green', icon: <WhatsAppLogo size={18} />, page: 'replies', badge: countBadge(unread, 'unread') },
        { title: 'Templates', line: `${fmt(approved.whatsapp + approved.email)} approved`, tint: 'home-tint-gold', icon: <FileText size={18} />, page: 'templates' },
        { title: 'Who got them', line: t.failed ? `${fmt(t.failed)} failed` : 'Delivery per person', tint: 'home-tint-blue', icon: <UserCheck size={18} />, page: 'people' },
        { title: 'Audience', line: 'Tags and opt-outs', tint: 'home-tint-violet', icon: <Users size={18} />, page: 'audience' },
    ];
    return (
        <div className="space-y-4">
            <SetupCard steps={setupSteps(conn, approved)} onSettings={() => go('settings')} isAdmin={isAdmin} />
            <StatStrip label="At a glance" cols="grid-cols-4" stats={hubStats(t, totalsOf(invites.filter(i => i.channel === 'whatsapp')))} />
            <nav aria-label="Invites pages" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {doors.map(d => (
                    <button key={d.page} type="button" onClick={() => go(d.page)}
                        className="neu-card p-3 flex items-center gap-2.5 text-left active-scale min-w-0">
                        <span className={`w-9 h-9 rounded-xl ${d.tint} flex items-center justify-center shrink-0`} aria-hidden>{d.icon}</span>
                        <span className="flex-1 min-w-0">
                            <span className="block text-[14px] font-semibold text-[var(--neu-text)] truncate">{d.title}</span>
                            <span className="block text-[12px] text-[var(--neu-text-dim)] truncate">{d.line}</span>
                        </span>
                        {d.badge}
                    </button>
                ))}
            </nav>
            <section>
                <h2 className={SECTION_TITLE}>Invites</h2>
                <InvitesList invites={invites} openInvite={openInvite} canSend={canSend} compose={compose} />
            </section>
        </div>
    );
};

/* ------------------------------- Invites list ------------------------------- */

type StateFilter = 'all' | Invite['status'];
type ChannelFilter = 'all' | Channel;
const PAGE = 30;

/** Every invite, searchable, by channel and state, a page at a time. */
const InvitesList: React.FC<{ invites: Invite[]; openInvite: (id: string) => void; canSend: boolean; compose: () => void }> = ({ invites, openInvite, canSend, compose }) => {
    const [channel, setChannel] = useState<ChannelFilter>('all');
    const [state, setState] = useState<StateFilter>('all');
    const [query, setQuery] = useState('');
    const [shownCount, setShownCount] = useState(PAGE);
    const q = query.trim().toLowerCase();
    const matching = invites.filter(i => (channel === 'all' || i.channel === channel) && (!q || `${i.name} ${templateTitle(i.templateName)} ${i.createdByName}`.toLowerCase().includes(q)));
    const shown = matching.filter(i => state === 'all' || i.status === state);
    const count = (s: StateFilter) => matching.filter(i => s === 'all' || i.status === s).length;
    if (!invites.length) {
        return <EmptyState icon={<Megaphone size={24} />} title="No invites sent yet" message="Pick a template, choose who gets it, and send now or later."
            action={canSend ? <Button variant="primary" className="mt-4" icon={<Plus size={16} />} onClick={compose}>New invite</Button> : undefined} />;
    }
    return (
        <div className="space-y-3">
            {/* Search, then channel and state as two small menus: one line on computers, two on phones. */}
            <div className="flex flex-wrap gap-2 items-center">
                <div className="relative w-full sm:w-auto sm:flex-1">
                    <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--neu-text-dim)] pointer-events-none" aria-hidden />
                    <Input type="text" aria-label="Search invites" placeholder="Search invites" value={query} onChange={e => { setQuery(e.target.value); setShownCount(PAGE); }} className="!pl-10" />
                </div>
                <select aria-label="Channel" value={channel} onChange={e => { setChannel(e.target.value as ChannelFilter); setShownCount(PAGE); }} className="neu-field !py-1.5 !w-auto !text-xs">
                    {(['all', ...CHANNELS] as ChannelFilter[]).map(c => <option key={c} value={c}>{c === 'all' ? 'Both channels' : CHANNEL_NAME[c]}</option>)}
                </select>
                <select aria-label="State" value={state} onChange={e => { setState(e.target.value as StateFilter); setShownCount(PAGE); }} className="neu-field !py-1.5 !w-auto !text-xs">
                    {(['all', 'scheduled', 'sending', 'sent'] as StateFilter[]).map(st => <option key={st} value={st}>{st === 'all' ? 'Any state' : INVITE_LABEL[st]} ({count(st)})</option>)}
                </select>
            </div>
            {shown.length
                ? <InviteRows invites={shown.slice(0, shownCount)} onOpen={openInvite} />
                : <EmptyState icon={<Send size={24} />} title="None match" message="Try another search or filter." />}
            {shown.length > shownCount && <Button block onClick={() => setShownCount(n => n + PAGE)}>Show more ({fmt(shown.length - shownCount)})</Button>}
        </div>
    );
};

/* ------------------------------- Audience tab ------------------------------- */

const AudienceTab: React.FC<{ canSend: boolean; isAdmin: boolean; ready: Record<Channel, boolean>; compose: (p: Preset) => void; onContacts: () => void }> = ({ canSend, isAdmin, ready, compose, onContacts }) => {
    const [reach, setReach] = useState<Reach | null>(null);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState('');
    const load = useCallback(async () => {
        setFailed(false);
        try { setReach(await socialService.reach()); } catch { setFailed(true); }
    }, []);
    useEffect(() => { void load(); }, [load]);
    if (failed) return <EmptyState title="Audience didn’t load" message="Check your connection and try again." action={<Button onClick={() => { void load(); }}>Try again</Button>} />;
    if (!reach) return spinner;
    const q = query.trim().toLowerCase();
    const optouts = reach.optouts.filter(o => !q || o.address.includes(q));
    const invite = (tagId: string, channel: Channel) => compose({ channel, tagIds: [tagId] });
    const allowAgain = async (address: string) => {
        if (!(await askConfirm(`Let ${address.includes('@') ? address : `+${address}`} get invites again? Only do this if they asked.`))) return;
        try { await socialService.allowAgain(address); toast.success('They can get invites again'); await load(); } catch (e) { toast.error(message(e)); }
    };
    const rows = [{ tagId: ALL_CONTACTS, name: 'All contacts', contacts: reach.totals.contacts, whatsapp: reach.totals.whatsapp, email: reach.totals.email }, ...reach.tags];
    return (
        <div className="space-y-4">
            <StatStrip label="Your audience" stats={[
                { label: 'Contacts', value: fmt(reach.totals.contacts), Icon: Users },
                { label: 'On WhatsApp', value: fmt(reach.totals.whatsapp), sub: 'With a number', Icon: CHANNEL_ICON.whatsapp },
                { label: 'By email', value: fmt(reach.totals.email), sub: 'With an address', Icon: CHANNEL_ICON.email },
                { label: 'Opted out', value: fmt(reach.totals.optedOut), sub: 'STOP or unsubscribe', Icon: UserX },
            ]} />
            <section className="space-y-2">
                <SectionTitle className="px-3" actions={<Button onClick={onContacts} icon={<Tags size={16} />}>Manage tags</Button>}>Who each tag reaches</SectionTitle>
                <p className="px-3 text-[12px] text-[var(--neu-text-dim)]">Invites go to contacts by tag. Keep a tag for people who agreed to hear from you, like “WhatsApp OK”.</p>
                {reach.totals.contacts ? (
                    <ul className="neu-card px-2 py-1">
                        {rows.map(t => (
                            <li key={t.tagId} className="task-row flex flex-col sm:flex-row sm:items-center gap-x-3 gap-y-2 px-2 py-2.5">
                                <span className="flex-1 min-w-0">
                                    <span className="block text-[14px] text-gray-900 dark:text-white truncate">{t.name}</span>
                                    <span className="block text-[12px] text-[var(--neu-text-dim)]">{fmt(t.contacts)} contacts · {fmt(t.whatsapp)} on WhatsApp · {fmt(t.email)} by email</span>
                                </span>
                                {canSend && (
                                    <span className="flex gap-2 shrink-0">
                                        {CHANNELS.filter(c => ready[c] && t[c] > 0).map(c => (
                                            <Button key={c} aria-label={`Invite “${t.name}” on ${CHANNEL_NAME[c]}`} onClick={() => invite(t.tagId, c)} icon={<Send size={14} />}>{CHANNEL_NAME[c]}</Button>
                                        ))}
                                    </span>
                                )}
                            </li>
                        ))}
                    </ul>
                ) : <EmptyState icon={<Tags size={24} />} title="No contacts yet" message="Add contacts, and tag the people you invite." action={<Button className="mt-4" onClick={onContacts}>Open Contacts</Button>} />}
            </section>
            <section className="space-y-2">
                <SectionTitle className="px-3">Opted out ({fmt(reach.optouts.length)})</SectionTitle>
                <p className="px-3 text-[12px] text-[var(--neu-text-dim)]">They replied STOP on WhatsApp or unsubscribed from an email, and are never sent another invite.</p>
                {reach.optouts.length > 8 && <Input type="text" aria-label="Search opted out" placeholder="Search a number or address" value={query} onChange={e => setQuery(e.target.value)} />}
                {!reach.optouts.length && <p className="px-3 text-[13px] text-[var(--neu-text-dim)]">Nobody so far.</p>}
                {optouts.length > 0 && (
                    <ul className="neu-card px-2 py-1 max-h-80 overflow-y-auto">
                        {optouts.map(o => (
                            <li key={o.address} className="task-row flex items-center gap-3 px-2 py-2">
                                <ChannelIcon channel={o.address.includes('@') ? 'email' : 'whatsapp'} size={14} />
                                <span className="flex-1 min-w-0 text-[13px] truncate">{o.address.includes('@') ? o.address : `+${o.address}`}</span>
                                <span className="text-[12px] text-[var(--neu-text-dim)]">{when(o.at)}</span>
                                {isAdmin && <Button onClick={() => { void allowAgain(o.address); }}>Allow again</Button>}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
};

/* ------------------------------- Settings tab ------------------------------- */

const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast.success('Copied'); } catch { toast.error('Could not copy. Select it and copy by hand.'); }
};

/** The address MSG91 sends delivery reports and replies to: one for WhatsApp and email. */
const WebhookCard: React.FC<{ url: string }> = ({ url }) => (
    <Card className="space-y-3 text-[var(--neu-text)]">
        <SectionTitle>Delivery updates</SectionTitle>
        <p className="text-[13px] text-[var(--neu-text-dim)]">Paste this address into MSG91 → Webhook (New), under WhatsApp (delivered, read, failed, inbound) and under Email (delivered, opened, failed, unsubscribed). Without it, invites stay at “Sending” and replies don’t show.</p>
        <p className="neu-value text-[12px] break-all">{url}</p>
        <Button icon={<Copy size={16} />} onClick={() => { void copy(url); }}>Copy address</Button>
        <p className="text-[12px] text-[var(--neu-text-dim)]">Keep it private: anyone with this address can report deliveries for your invites.</p>
    </Card>
);

/** Who emails come from: a domain verified in MSG91, an address on it, a name, and where replies go. */
const EmailSenderForm: React.FC<{ current: EmailSender | null; onSaved: (c: Msg91Connection) => void }> = ({ current, onSaved }) => {
    const [s, setS] = useState<EmailSender>(current ?? { domain: '', from: '', fromName: '', replyTo: '' });
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const set = (p: Partial<EmailSender>) => { setS(x => ({ ...x, ...p })); setProblem(''); };
    const save = async () => {
        setBusy(true);
        try { onSaved(await socialService.setEmailSender(s)); toast.success('Email sender saved'); } catch (e) { setProblem(message(e)); } finally { setBusy(false); }
    };
    return (
        <form className="neu-card p-4 lg:p-5 space-y-4 text-[var(--neu-text)]" onSubmit={e => { e.preventDefault(); void save(); }}>
            <SectionTitle>Email sender</SectionTitle>
            <p className="text-[13px] text-[var(--neu-text-dim)]">In MSG91 → Email → Domains, add your domain and finish its verification (the DNS records it lists). Then give it here.</p>
            <div className="grid sm:grid-cols-2 gap-3">
                <Field label="Sending domain" htmlFor="em-domain" hint="Verified in MSG91"><Input type="text" id="em-domain" value={s.domain} onChange={e => set({ domain: e.target.value })} autoComplete="off" placeholder="galleryvayu.com" /></Field>
                <Field label="From address" htmlFor="em-from" hint="On that domain"><Input id="em-from" type="email" value={s.from} onChange={e => set({ from: e.target.value })} placeholder={s.domain ? `invites@${s.domain}` : 'invites@yourgallery.com'} /></Field>
                <Field label="From name" htmlFor="em-name"><Input type="text" id="em-name" value={s.fromName} onChange={e => set({ fromName: e.target.value })} placeholder="Vayu Gallery" /></Field>
                <Field label="Replies go to (optional)" htmlFor="em-reply"><Input id="em-reply" type="email" value={s.replyTo} onChange={e => set({ replyTo: e.target.value })} /></Field>
            </div>
            <Problem>{problem}</Problem>
            <Button type="submit" variant="primary" disabled={busy} icon={busy ? <Loader2 size={16} className="animate-spin" /> : <AtSign size={16} />}>Save sender</Button>
        </form>
    );
};

const AccountForm: React.FC<{ conn: Msg91Connection | null; onChange: (c: Msg91Connection) => void }> = ({ conn, onChange }) => {
    const connected = conn?.connected ? conn : null;
    const [authKey, setAuthKey] = useState('');
    const [number, setNumber] = useState(connected?.number ?? '');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const run = async (work: () => Promise<Msg91Connection>, said: string) => {
        setBusy(true); setProblem('');
        try { onChange(await work()); setAuthKey(''); toast.success(said); } catch (e) { setProblem(message(e)); } finally { setBusy(false); }
    };
    return (
        <form className="neu-card p-4 lg:p-5 space-y-4 text-[var(--neu-text)]" onSubmit={e => { e.preventDefault(); void run(() => socialService.connect(authKey, number), 'MSG91 connected'); }}>
            <SectionTitle actions={connected ? <Badge className={TONE.approved}>Connected</Badge> : undefined}>MSG91 account</SectionTitle>
            <ol className="list-decimal pl-5 space-y-1 text-[13px] text-[var(--neu-text-dim)]">
                <li>Open MSG91 → Authkey, create a key and turn off its “IP security”.</li>
                <li>For WhatsApp, set up your WhatsApp Business number in MSG91 (Meta verifies the business).</li>
                <li>Paste the key here.</li>
            </ol>
            <div className="grid sm:grid-cols-2 gap-3">
                <Field label="MSG91 auth key" htmlFor="wa-key" hint={connected ? 'Saved. Leave empty to keep it.' : 'Stored encrypted. Never shown again.'}>
                    <Input id="wa-key" type="password" autoComplete="off" value={authKey} onChange={e => setAuthKey(e.target.value)} />
                </Field>
                <Field label="WhatsApp number (optional)" htmlFor="wa-number" hint={connected && !connected.number ? 'None on this account: email only.' : 'Empty: the one on your MSG91 account.'}>
                    <Input id="wa-number" type="tel" inputMode="tel" value={number} onChange={e => setNumber(e.target.value)} />
                </Field>
            </div>
            <Problem>{problem}</Problem>
            <div className="flex flex-col sm:flex-row gap-2">
                <Button type="submit" variant="primary" className="sm:flex-1" disabled={busy || (!connected && authKey.trim().length < 10)}
                    icon={busy ? <Loader2 size={16} className="animate-spin" /> : <PlugZap size={16} />}>{connected ? 'Save' : 'Connect'}</Button>
                {connected && (
                    <Button type="button" variant="danger" className="sm:flex-1" disabled={busy} icon={<Trash2 size={16} />}
                        onClick={async () => { if ((await askConfirm('Disconnect MSG91? Invites still sending will fail.', { confirm: 'Disconnect', danger: true }))) void run(socialService.disconnect, 'MSG91 disconnected'); }}>
                        Disconnect
                    </Button>
                )}
            </div>
        </form>
    );
};

/** What one message costs, so a new invite can show its cost before it goes. */
const PricesForm: React.FC<{ prices: Prices; onSaved: (c: Msg91Connection) => void }> = ({ prices, onSaved }) => {
    const [p, setP] = useState({ whatsapp: prices.whatsapp ? String(prices.whatsapp) : '', email: prices.email ? String(prices.email) : '' });
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        try { onSaved(await socialService.setPrices({ whatsapp: Number(p.whatsapp) || 0, email: Number(p.email) || 0 })); toast.success('Prices saved'); } catch (e) { toast.error(message(e)); } finally { setBusy(false); }
    };
    return (
        <form className="neu-card p-4 lg:p-5 space-y-4 text-[var(--neu-text)]" onSubmit={e => { e.preventDefault(); void save(); }}>
            <SectionTitle>Message prices</SectionTitle>
            <p className="text-[13px] text-[var(--neu-text-dim)]">What MSG91 charges you for one message, from your MSG91 plan. A new invite then shows what it will cost. Empty: no estimate.</p>
            <div className="grid sm:grid-cols-2 gap-3">
                <Field label="One WhatsApp message (₹)" htmlFor="pr-wa"><Input id="pr-wa" type="number" min="0" step="0.01" inputMode="decimal" value={p.whatsapp} onChange={e => setP(x => ({ ...x, whatsapp: e.target.value }))} placeholder="0.88" /></Field>
                <Field label="One email (₹)" htmlFor="pr-em"><Input id="pr-em" type="number" min="0" step="0.01" inputMode="decimal" value={p.email} onChange={e => setP(x => ({ ...x, email: e.target.value }))} placeholder="0.02" /></Field>
            </div>
            <Button type="submit" variant="primary" disabled={busy} icon={busy ? <Loader2 size={16} className="animate-spin" /> : undefined}>Save prices</Button>
        </form>
    );
};

const SettingsTab: React.FC<{ conn: Msg91Connection | null; isAdmin: boolean; onChange: (c: Msg91Connection) => void }> = ({ conn, isAdmin, onChange }) => {
    if (!isAdmin) return <EmptyState icon={<Settings size={24} />} title="Only an admin can change this" message="Ask an admin to connect MSG91 or set the email sender." />;
    const connected = conn?.connected ? conn : null;
    return (
        <div className="space-y-4">
            <p className="px-3 text-[13px] text-[var(--neu-text-dim)]">Keys are stored encrypted and never shown again. Each workspace connects its own accounts.</p>
            <div className="grid lg:grid-cols-2 gap-4 lg:items-start">
                <div className="space-y-4">
                    <SectionTitle className="px-3"><Send size={14} className="inline -mt-0.5 mr-1.5" aria-hidden />Sending invites</SectionTitle>
                    <AccountForm conn={conn} onChange={onChange} />
                    {connected && <EmailSenderForm current={connected.email} onSaved={onChange} />}
                </div>
                <div className="space-y-4">
                    {connected && <WebhookCard url={connected.webhookUrl} />}
                    {connected && <PricesForm prices={connected.prices ?? { whatsapp: 0, email: 0 }} onSaved={onChange} />}
                </div>
            </div>
        </div>
    );
};

/* ------------------------------- New invite: four steps ------------------------------- */

const STEPS = ['Message', 'People', 'Details', 'Review'] as const;
const PEOPLE_PAGE = 200;

/** Who would get it: the chosen people, the opted out, the ones without an address. */
function audienceHint(channel: Channel, a: Audience | null, reachable: number, failed: boolean): string {
    if (failed) return 'Couldn’t count the people. Check your connection and try again.';
    const { audience, anAddress } = WORDS[channel];
    if (!a) return `Choose all contacts, a tag of people who agreed to ${audience}, or people picked in Contacts.`;
    const noAddress = a.total - a.reachable - a.optedOut;
    const why = [
        a.reachable - reachable ? `${fmt(a.reachable - reachable)} left out` : '',
        a.optedOut ? `${fmt(a.optedOut)} opted out` : '',
        noAddress ? `${fmt(noAddress)} without ${anAddress}` : '',
    ].filter(Boolean).join(', ');
    return `${fmt(reachable)} of ${fmt(a.total)} will get it${why ? ` (${why})` : ''}. Only message people who agreed to hear from you.`;
}

/** "About ₹1,760 (2,000 × ₹0.88)", or '' when no price is set. */
function costLine(count: number, price: number): string {
    if (!price || !count) return '';
    const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    return `About ${rupees(count * price)} (${fmt(count)} × ${rupees(price)})`;
}

/** Step 1: the channel and an approved template, as cards. */
const TemplateChooser: React.FC<{ templates: SocialTemplate[]; value: string; onPick: (id: string) => void; onTemplates: () => void }> = ({ templates, value, onPick, onTemplates }) => {
    const [query, setQuery] = useState('');
    const q = query.trim().toLowerCase();
    const shown = templates.filter(t => !q || `${templateTitle(t.name)} ${t.body}`.toLowerCase().includes(q));
    if (!templates.length) {
        return <EmptyState icon={<FileText size={24} />} title="No approved template yet" message="Invites go out from approved templates only." action={<Button variant="primary" className="mt-4" onClick={onTemplates}>Open templates</Button>} />;
    }
    return (
        <div className="space-y-2">
            {templates.length > 5 && <Input type="text" aria-label="Search templates" placeholder="Search templates" value={query} onChange={e => setQuery(e.target.value)} />}
            <ul className="grid gap-2" aria-label="Approved templates">
                {shown.map(t => (
                    <li key={t.id}>
                        <button type="button" onClick={() => onPick(t.id)} aria-pressed={t.id === value}
                            className={`w-full text-left rounded-xl p-3 border transition-colors active-scale ${t.id === value ? 'border-gold-500 neu-inset' : 'border-[var(--neu-line)] hover:border-gold-500/60'}`}>
                            <span className="flex items-center gap-2">
                                <span className="flex-1 min-w-0 font-serif text-[15px] truncate text-gray-900 dark:text-white">{templateTitle(t.name)}</span>
                                {t.id === value && <Check size={16} className="text-gold-600 dark:text-gold-400" aria-hidden />}
                            </span>
                            {t.channel === 'email' && <span className="block text-[13px] truncate">{filledBody(t.headerText, SAMPLE, t.samples)}</span>}
                            <span className="mt-0.5 text-[12px] text-[var(--neu-text-dim)] line-clamp-2 break-words">{filledBody(t.body, SAMPLE, t.samples).replaceAll(/\s+/g, ' ')}</span>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
};

const StepBar: React.FC<{ step: number; reachable: number; onStep: (i: number) => void }> = ({ step, reachable, onStep }) => (
    <ol className="flex gap-1.5" aria-label="Steps">
        {STEPS.map((label, i) => (
            <li key={label} className="flex-1 min-w-0">
                <button type="button" disabled={i > reachable} onClick={() => onStep(i)} aria-current={i === step ? 'step' : undefined}
                    className="w-full text-left disabled:opacity-40 disabled:cursor-not-allowed">
                    <span className={`block h-1 rounded-full ${i <= step ? 'bg-gold-500' : 'bg-black/10 dark:bg-white/10'}`} />
                    <span className={`block mt-1.5 text-[12px] font-semibold truncate ${i === step ? 'text-gold-700 dark:text-gold-300' : 'text-[var(--neu-text-dim)]'}`}>{i + 1} {label}</span>
                </button>
            </li>
        ))}
    </ol>
);

const defaultName = (t: SocialTemplate | undefined) => (t ? `${templateTitle(t.name)}, ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : '');

interface StepCheck { template?: SocialTemplate; reachable: number; audienceFailed: boolean; values: FieldValues; mediaUrl: string; name: string; later: boolean; sendAt: string }

/** Why step `i` can't be left yet, or ''. */
function stepProblemOf(i: number, d: StepCheck): string {
    if (i === 0) return d.template ? '' : 'Choose a template.';
    if (i === 1) {
        if (d.reachable) return '';
        return d.audienceFailed ? 'Couldn’t count the people. Check your connection and try again.' : 'Choose who to send it to: nobody chosen can be reached.';
    }
    if (i === 2) return (d.template && inviteProblem(d.template, d.values, d.mediaUrl)) || '';
    if (!d.name.trim()) return 'Give the invite a name.';
    if (d.later && !d.sendAt) return 'Choose when to send it.';
    return d.later && new Date(d.sendAt).getTime() < Date.now() - 60_000 ? 'That time has passed: choose a later one.' : '';
}

const StepMessage: React.FC<{
    channel: Channel; ready: Record<Channel, boolean>; templates: SocialTemplate[] | null; templateId: string;
    onChannel: (c: Channel) => void; onPick: (id: string) => void; onTemplates: () => void;
}> = ({ channel, ready, templates, templateId, onChannel, onPick, onTemplates }) => (
    <>
        <Field label="Send by">
            <div className="flex gap-2 mt-1">
                {CHANNELS.map(c => (
                    <Pill key={c} active={channel === c} onClick={() => { if (ready[c]) onChannel(c); else toast(`${CHANNEL_NAME[c]} isn’t set up yet: see Setup and keys.`); }}>
                        <ChannelIcon channel={c} size={14} /> <span className="ml-1">{CHANNEL_NAME[c]}</span>{!ready[c] && <span className="ml-1 opacity-60">· set up first</span>}
                    </Pill>
                ))}
            </div>
        </Field>
        <Field label="Template">{templates ? <TemplateChooser templates={templates} value={templateId} onPick={onPick} onTemplates={onTemplates} /> : spinner}</Field>
    </>
);

/** Everyone the choice reaches, each ticked; untick someone to leave them out. */
const PeoplePicker: React.FC<{ people: AudiencePerson[]; excluded: Set<string>; onExcluded: (s: Set<string>) => void }> = ({ people, excluded, onExcluded }) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [limit, setLimit] = useState(PEOPLE_PAGE);
    const q = query.trim().toLowerCase();
    const shown = people.filter(p => !q || `${p.name} ${p.address}`.toLowerCase().includes(q));
    const ticked = people.filter(p => !excluded.has(p.contactId)).length;
    const setAll = (on: boolean) => {
        const next = new Set(excluded);
        for (const p of shown) if (on) next.delete(p.contactId); else next.add(p.contactId);
        onExcluded(next);
    };
    const toggle = (id: string) => {
        const next = new Set(excluded);
        if (next.has(id)) next.delete(id); else next.add(id);
        onExcluded(next);
    };
    return (
        <div className="space-y-2">
            <Button type="button" onClick={() => setOpen(o => !o)} icon={<Users size={16} />} aria-expanded={open}>
                {open ? 'Hide the list' : `Choose who gets it (${fmt(ticked)} of ${fmt(people.length)})`}
            </Button>
            {open && (
                <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <Input type="text" aria-label="Search people" placeholder="Search a name, number or address" value={query} onChange={e => { setQuery(e.target.value); setLimit(PEOPLE_PAGE); }} className="flex-1 min-w-[12rem]" />
                        <Button type="button" onClick={() => setAll(true)}>Tick all{q ? ' shown' : ''}</Button>
                        <Button type="button" onClick={() => setAll(false)}>Untick all{q ? ' shown' : ''}</Button>
                    </div>
                    <ul className="neu-inset rounded-xl px-2 py-1 max-h-96 overflow-y-auto">
                        {shown.slice(0, limit).map(p => (
                            <li key={p.contactId}>
                                <label className="flex items-center gap-3 px-1 py-2 cursor-pointer">
                                    <input type="checkbox" checked={!excluded.has(p.contactId)} onChange={() => toggle(p.contactId)} className="w-4 h-4 accent-[var(--color-gold-500,#c9a227)]" />
                                    <span className="flex-1 min-w-0">
                                        <span className="block text-[14px] truncate text-gray-900 dark:text-white">{p.name || p.address}</span>
                                        <span className="block text-[12px] text-[var(--neu-text-dim)] truncate">{p.address.includes('@') ? p.address : `+${p.address}`}</span>
                                    </span>
                                </label>
                            </li>
                        ))}
                        {!shown.length && <li className="px-1 py-4 text-center text-[13px] text-[var(--neu-text-dim)]">Nobody matches.</li>}
                    </ul>
                    {shown.length > limit && <Button type="button" block onClick={() => setLimit(n => n + PEOPLE_PAGE)}>Show more ({fmt(shown.length - limit)})</Button>}
                </div>
            )}
        </div>
    );
};

const StepPeople: React.FC<{
    channel: Channel; tags: ContactTag[]; tagIds: string[]; contactIds: string[]; audience: Audience | null; reachable: number; failed: boolean;
    excluded: Set<string>; onToggle: (id: string) => void; onDropPicked: () => void; onExcluded: (s: Set<string>) => void;
}> = ({ channel, tags, tagIds, contactIds, audience, reachable, failed, excluded, onToggle, onDropPicked, onExcluded }) => (
    <>
        <Field label="Send to" hint={audienceHint(channel, audience, reachable, failed)}>
            <div className="flex flex-wrap gap-2 mt-1">
                {contactIds.length > 0 && <Pill active onClick={onDropPicked}>{fmt(contactIds.length)} picked in Contacts <X size={12} className="inline ml-1" aria-label="Remove" /></Pill>}
                <Pill active={tagIds.includes(ALL_CONTACTS)} onClick={() => onToggle(ALL_CONTACTS)}>All contacts</Pill>
                {tags.map(t => <Pill key={t.id} active={tagIds.includes(t.id)} onClick={() => onToggle(t.id)}>{t.name}</Pill>)}
            </div>
        </Field>
        {!!audience?.people?.length && <PeoplePicker people={audience.people} excluded={excluded} onExcluded={onExcluded} />}
    </>
);

const StepDetails: React.FC<{
    channel: Channel; template: SocialTemplate; values: FieldValues; onValues: (v: FieldValues) => void; media: string[]; onMedia: (u: string[]) => void;
    onUploading: (b: boolean) => void; testTo: string; onTestTo: (v: string) => void; testing: boolean; testDisabled: boolean; onTest: () => void;
}> = ({ channel, template, values, onValues, media, onMedia, onUploading, testTo, onTestTo, testing, testDisabled, onTest }) => {
    const words = WORDS[channel];
    const thing = template.header === 'image' ? 'picture' : template.header;
    return (
        <>
            <SlotInputs template={template} values={values} onChange={onValues} />
            {MEDIA_HEADERS.has(template.header) && (
                <Field label={`The ${thing} on top (${MEDIA_RULES[template.header]?.words})`}>
                    <MediaPicker kind={template.header} urls={media} onChange={onMedia} onUploadingChange={onUploading} />
                </Field>
            )}
            <Field label={`Try it on one ${words.address} first (optional)`} htmlFor="inv-test">
                <div className="flex gap-2">
                    <Input id="inv-test" type={words.addressInput} inputMode={words.addressInput} placeholder={`Your ${words.address}`} value={testTo} onChange={e => onTestTo(e.target.value)} />
                    <Button type="button" disabled={testDisabled || !testTo.trim()} onClick={onTest} icon={testing ? <Loader2 size={16} className="animate-spin" /> : undefined}>Test</Button>
                </div>
            </Field>
        </>
    );
};

/** "2025-06-01T18:30" for a datetime-local input, in this device's time. */
const localInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const StepReview: React.FC<{
    channel: Channel; template?: SocialTemplate; reachable: number; whoLine: string; sender: string; price: number;
    name: string; onName: (v: string) => void; later: boolean; onLater: () => void; sendAt: string; onSendAt: (v: string) => void;
}> = ({ channel, template, reachable, whoLine, sender, price, name, onName, later, onLater, sendAt, onSendAt }) => {
    const cost = costLine(reachable, price);
    return (
        <>
            <Field label="Name (only your team sees this)" htmlFor="inv-name"><Input type="text" id="inv-name" maxLength={120} value={name} onChange={e => onName(e.target.value)} /></Field>
            <dl className="neu-inset rounded-xl p-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
                <dt className="text-[var(--neu-text-dim)]">By</dt><dd className="min-w-0 truncate">{CHANNEL_NAME[channel]}</dd>
                <dt className="text-[var(--neu-text-dim)]">Template</dt><dd className="min-w-0 truncate">{template ? templateTitle(template.name) : ''}</dd>
                <dt className="text-[var(--neu-text-dim)]">To</dt><dd className="min-w-0">{fmt(reachable)} people · {whoLine}</dd>
                {sender && channel === 'email' && <><dt className="text-[var(--neu-text-dim)]">From</dt><dd className="min-w-0 truncate">{sender}</dd></>}
                {cost && <><dt className="text-[var(--neu-text-dim)]">Cost</dt><dd className="min-w-0">{cost}</dd></>}
            </dl>
            <ToggleRow title="Send later" description={later ? 'At the time below' : 'Off: it goes as soon as you send'} checked={later} onChange={onLater} />
            {later && (
                <Field label="Send at" htmlFor="inv-when" hint={`Your time (${TIME_ZONE}). It goes out within 10 minutes after this time.`}>
                    <Input id="inv-when" type="datetime-local" min={localInput(Date.now())} value={sendAt} onChange={e => onSendAt(e.target.value)} />
                </Field>
            )}
            <p className="text-[12px] text-[var(--neu-text-dim)]">{WORDS[channel].billing}{cost ? '' : ' Set message prices under Setup and keys to see the cost here.'}</p>
        </>
    );
};

const StepButtons: React.FC<{ step: number; disabled: boolean; sending: boolean; sendLabel: string; onBack: () => void }> = ({ step, disabled, sending, sendLabel, onBack }) => {
    const last = step === STEPS.length - 1;
    const sendIcon = sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />;
    return (
        <div className="flex gap-2 pt-1">
            {step > 0 && <Button type="button" onClick={onBack} icon={<ChevronLeft size={16} />}>Back</Button>}
            <Button type="submit" variant="primary" className="flex-1" disabled={disabled} icon={last ? sendIcon : <ChevronRight size={16} />}>
                {last ? sendLabel : `Next: ${STEPS[step + 1]}`}
            </Button>
        </div>
    );
};

/** What a new invite remembers on this device until it's sent, so closing it loses nothing. */
interface SavedDraft {
    channel: Channel; templateId: string; tagIds: string[]; contactIds: string[]; excludeIds: string[];
    values: FieldValues; media: string[]; name: string; later: boolean; sendAt: string;
}
const draftKey = () => `social-invite-draft:${currentWorkspace()?.id ?? 'default'}`;
function readDraft(): SavedDraft | null {
    try { return JSON.parse(localStorage.getItem(draftKey()) ?? 'null') as SavedDraft | null; } catch { return null; }
}
function writeDraft(d: SavedDraft | null) {
    try { if (d) localStorage.setItem(draftKey(), JSON.stringify(d)); else localStorage.removeItem(draftKey()); } catch { /* private mode: no draft */ }
}

/** Where the form starts: an edit or "use again" preset, else the saved draft, else empty. */
function startOf(preset: Preset, firstReady: Channel, ready: Record<Channel, boolean>): SavedDraft & { restored: boolean } {
    const saved = Object.keys(preset).length ? null : readDraft();
    const from = saved ?? {
        channel: preset.channel ?? firstReady, templateId: preset.templateId ?? '', tagIds: preset.tagIds ?? [], contactIds: preset.contactIds ?? [],
        excludeIds: preset.excludeIds ?? [], values: preset.values ?? {}, media: preset.imageUrl ? [preset.imageUrl] : [], name: preset.name ?? '',
        later: !!preset.sendAt, sendAt: preset.sendAt ? localInput(preset.sendAt) : '',
    };
    return { ...from, channel: ready[from.channel] ? from.channel : firstReady, restored: !!saved };
}

const Compose: React.FC<{
    preset: Preset; ready: Record<Channel, boolean>; sender: string; prices: Prices; onBack: () => void; onTemplates: () => void;
    onSent: (i: Invite) => void; onDirty: (dirty: boolean) => void;
}> = ({ preset, ready, sender, prices, onBack, onTemplates, onSent, onDirty }) => {
    const isDesktop = useIsDesktop();
    const firstReady = CHANNELS.find(c => ready[c]) ?? 'whatsapp';
    const [start] = useState(() => startOf(preset, firstReady, ready));
    const [channel, setChannel] = useState<Channel>(start.channel);
    const [step, setStep] = useState(0);
    const [templates, setTemplates] = useState<SocialTemplate[] | null>(null);
    const [tags, setTags] = useState<ContactTag[]>([]);
    const [templateId, setTemplateId] = useState(start.templateId);
    const [tagIds, setTagIds] = useState<string[]>(start.tagIds);
    const [contactIds, setContactIds] = useState<string[]>(start.contactIds);
    const [excluded, setExcluded] = useState<Set<string>>(() => new Set(start.excludeIds));
    const [values, setValues] = useState<FieldValues>(start.values);
    const [media, setMedia] = useState<string[]>(start.media);
    const [name, setName] = useState(start.name);
    const [later, setLater] = useState(start.later);
    const [sendAt, setSendAt] = useState(start.sendAt);
    const [restored, setRestored] = useState(start.restored);
    const [testTo, setTestTo] = useState('');
    const [audience, setAudience] = useState<Audience | null>(null);
    const [audienceFailed, setAudienceFailed] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [busy, setBusy] = useState<'' | 'test' | 'send'>('');
    const [problem, setProblem] = useState('');

    useEffect(() => { contactService.getTags().then(setTags).catch(() => setTags([])); }, []);
    useEffect(() => {
        setTemplates(null);
        socialService.templates(channel).then(t => setTemplates(t.filter(x => x.status === 'approved'))).catch(e => { toast.error(message(e)); setTemplates([]); });
    }, [channel]);
    useEffect(() => {
        setAudience(null); setAudienceFailed(false);
        if (!tagIds.length && !contactIds.length) return;
        let stale = false;
        // Without the left-out ones: the list shows everyone, ticked or not.
        socialService.audience(channel, { tagIds, contactIds }, true)
            .then(a => { if (!stale) setAudience(a); })
            .catch(() => { if (!stale) setAudienceFailed(true); });
        return () => { stale = true; };
    }, [channel, tagIds, contactIds]);

    // An edit asks before its changes are dropped; a new invite keeps them as a draft instead.
    const snapshot: SavedDraft = { channel, templateId, tagIds, contactIds, excludeIds: [...excluded], values, media, name, later, sendAt };
    const snapshotJson = JSON.stringify(snapshot);
    const [initialJson] = useState(snapshotJson);
    useEffect(() => {
        const changed = snapshotJson !== initialJson;
        onDirty(changed);
        if (changed && !preset.replaces) writeDraft(JSON.parse(snapshotJson) as SavedDraft);
    }, [snapshotJson, initialJson, onDirty, preset.replaces]);

    const template = templates?.find(t => t.id === templateId);
    const included = (audience?.people ?? []).filter(p => !excluded.has(p.contactId));
    const reachable = included.length;
    const pick = (id: string) => {
        const t = templates?.find(x => x.id === id);
        setTemplateId(id); setProblem('');
        // A template from MSG91's panel: its first numbered field starts as the person's name.
        const first = t ? sendSlots(t).find(s => /^\d+$/.test(s.key))?.key : undefined;
        if (id !== start.templateId) { setValues(first ? { [first]: NAME_TOKEN } : {}); setMedia([]); }
    };
    const switchChannel = (c: Channel) => { setChannel(c); setTemplateId(''); setValues({}); setMedia([]); setProblem(''); };
    const mediaUrl = media[0] ?? '';
    const startOver = () => {
        writeDraft(null);
        setChannel(firstReady); setTemplateId(''); setTagIds([]); setContactIds([]); setExcluded(new Set()); setValues({}); setMedia([]);
        setName(''); setLater(false); setSendAt(''); setStep(0); setProblem(''); setRestored(false);
    };

    const check: StepCheck = { template, reachable, audienceFailed, values, mediaUrl, name, later, sendAt };
    const stepProblem = (i: number) => stepProblemOf(i, check);
    const furthest = [0, 1, 2].find(i => stepProblem(i)) ?? 3;
    const next = () => {
        const p = stepProblem(step);
        setProblem(p);
        if (p) return;
        if (step === 2 && !name.trim()) setName(defaultName(template));
        setStep(s => s + 1);
    };

    const test = async () => {
        const p = stepProblem(2);
        if (p) { setProblem(p); return; }
        setBusy('test');
        try { await socialService.test(channel, templateId, values, mediaUrl, testTo); toast.success(`Test sent. Check ${channel === 'email' ? 'that inbox' : 'WhatsApp on that number'}.`); } catch (e) { setProblem(message(e)); }
        setBusy('');
    };
    const send = async () => {
        const p = [0, 1, 2, 3].map(stepProblem).find(Boolean);
        if (p) { setProblem(p); return; }
        const when = later ? ` at ${new Date(sendAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ' now';
        const cost = costLine(reachable, prices[channel]);
        // These are real messages your MSG91 account is charged for.
        if (!(await askConfirm(`${later ? 'Schedule' : 'Send'} ${fmt(reachable)} ${WORDS[channel].word}${when}?${cost ? ` ${cost}.` : ''}`))) return;
        setBusy('send');
        try {
            const made = await socialService.send(channel, {
                name: name.trim(), templateId, tagIds, contactIds, excludeIds: [...excluded], values, imageUrl: mediaUrl,
                sendAt: later ? new Date(sendAt).getTime() : 0, replaces: preset.replaces,
            });
            if (!preset.replaces) writeDraft(null);
            onDirty(false);
            toast.success(later ? 'Invite scheduled' : 'Sending');
            onSent(made);
        } catch (e) { setProblem(message(e)); setBusy(''); }
    };

    // "All contacts" and tags exclude each other: all already includes every tag.
    const toggleTag = (id: string) => {
        setTagIds(ids => {
            if (ids.includes(id)) return ids.filter(x => x !== id);
            return id === ALL_CONTACTS ? [id] : [...ids.filter(x => x !== ALL_CONTACTS), id];
        });
        setProblem('');
    };
    const tagNames = tagIds.includes(ALL_CONTACTS) ? 'All contacts' : tags.filter(t => tagIds.includes(t.id)).map(t => t.name).join(', ');
    const leftOut = (audience?.people ?? []).length - reachable;
    const whoLine = [tagNames, contactIds.length ? `${fmt(contactIds.length)} picked in Contacts` : '', leftOut ? `${fmt(leftOut)} left out` : ''].filter(Boolean).join(' · ');
    const back = () => { setStep(s => s - 1); setProblem(''); };
    const steps: React.ReactNode[] = [
        <StepMessage key="m" channel={channel} ready={ready} templates={templates} templateId={templateId} onChannel={switchChannel} onPick={pick} onTemplates={onTemplates} />,
        <StepPeople key="p" channel={channel} tags={tags} tagIds={tagIds} contactIds={contactIds} audience={audience} reachable={reachable} failed={audienceFailed}
            excluded={excluded} onToggle={toggleTag} onDropPicked={() => setContactIds([])} onExcluded={setExcluded} />,
        template && <StepDetails key="d" channel={channel} template={template} values={values} onValues={v => { setValues(v); setProblem(''); }} media={media} onMedia={setMedia}
            onUploading={setUploading} testTo={testTo} onTestTo={setTestTo} testing={busy === 'test'} testDisabled={!!busy || uploading} onTest={() => { void test(); }} />,
        <StepReview key="r" channel={channel} template={template} reachable={reachable} whoLine={whoLine} sender={sender} price={prices[channel]}
            name={name} onName={setName} later={later} onLater={() => setLater(l => !l)} sendAt={sendAt} onSendAt={setSendAt} />,
    ];

    const title = preset.replaces ? 'Change the invite' : `New ${CHANNEL_NAME[channel]} invite`;
    const last = step === STEPS.length - 1;
    const sendLabel = busy === 'send' ? 'Sending…' : `${later ? 'Schedule for' : 'Send to'} ${fmt(reachable)}`;
    // The preview greets the first person it will really go to.
    const previewName = firstName(included[0]?.name || SAMPLE.name);
    return (
        <PageRoot width="wide">
            <PageHeader title={title} subtitle={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`} onBack={step ? back : onBack}
                actions={step ? <GhostIconButton label="Close" onClick={onBack} icon={<X size={16} />} /> : undefined} />
            <PageBody>
                {restored && (
                    <Card className="!py-2.5 mb-4 flex flex-wrap items-center gap-2 text-[13px] text-[var(--neu-text-dim)]">
                        <span className="flex-1 min-w-0">Your unsent invite is back where you left it.</span>
                        <Button onClick={startOver} icon={<RotateCcw size={14} />}>Start over</Button>
                    </Card>
                )}
                <div className="grid lg:grid-cols-2 gap-4 lg:items-start">
                    <form className="neu-card p-4 lg:p-5 space-y-4 text-[var(--neu-text)]" onSubmit={e => { e.preventDefault(); if (last) void send(); else next(); }}>
                        <StepBar step={step} reachable={furthest} onStep={i => { setStep(i); setProblem(''); }} />
                        {steps[step]}
                        <Problem>{problem}</Problem>
                        <StepButtons step={step} disabled={uploading || (last && !!busy)} sending={busy === 'send'} onBack={back} sendLabel={sendLabel} />
                    </form>
                    {(isDesktop || step >= 2) && template && (
                        <section className="lg:sticky lg:top-4">
                            <SectionTitle className="px-3">Preview, as {firstName(previewName)} sees it</SectionTitle>
                            <TemplatePreview t={template} mediaUrl={mediaUrl} values={{ ...values, name: previewName }} sender={sender} />
                        </section>
                    )}
                </div>
            </PageBody>
        </PageRoot>
    );
};

/* ------------------------------- One invite ------------------------------- */

type RecipientFilter = 'all' | RecipientStatus | 'yes' | 'no';

const filtersFor = (channel: Channel): { key: RecipientFilter; label: string }[] => [
    { key: 'all', label: 'All' }, { key: 'delivered', label: 'Delivered' }, { key: 'read', label: readLabel(channel) },
    { key: 'yes', label: 'Coming' }, { key: 'no', label: 'Not coming' }, { key: 'failed', label: 'Failed' }, { key: 'submitted', label: 'Sending' },
];

/** The figures for a list of people, as the server counts an invite's. */
function countsOf(people: Recipient[]): Counts {
    const c: Counts = { queued: 0, submitted: 0, sent: 0, delivered: 0, read: 0, failed: 0, total: people.length, yes: 0, no: 0 };
    for (const r of people) {
        c[r.status]++;
        if (r.rsvp === 'yes') c.yes++;
        if (r.rsvp === 'no') c.no++;
    }
    return c;
}

const statusLabel = (channel: Channel, s: RecipientStatus) => (s === 'read' ? readLabel(channel) : STATUS_LABEL[s]);
const addressText = (channel: Channel, r: Recipient) => (channel === 'email' ? r.phone : `+${r.phone}`);
const matchesFilter = (r: Recipient, f: RecipientFilter) => f === 'all' || (f === 'yes' || f === 'no' ? r.rsvp === f : r.status === f);

function inviteSubtitle(i: Invite): string {
    const sent = i.status === 'scheduled' ? `goes out ${when(i.sendAt)}` : when(i.sendAt);
    return `${CHANNEL_NAME[i.channel]} · ${templateTitle(i.templateName)} · ${sent} · ${i.createdByName}`;
}

/** Everyone on the invite as a spreadsheet: name, address, status, reason, RSVP, time. */
async function exportPeople(invite: Invite, people: Recipient[]) {
    const rows = people.map(r => [r.name, addressText(invite.channel, r), statusLabel(invite.channel, r.status), r.reason, r.rsvp, new Date(r.at).toISOString()]);
    const csv = toCsv([['Name', invite.channel === 'email' ? 'Email' : 'WhatsApp', 'Status', 'Reason', 'RSVP', 'Updated'], ...rows]);
    await saveBlob(new Blob([csv], { type: 'text/csv' }), `${invite.name.replaceAll(/[^\w -]+/g, '').trim() || 'invite'}.csv`);
}

const InviteActions: React.FC<{ invite: Invite; failed: number; canSend: boolean; onUseAgain: (p: Preset) => void; onRetried: (i: Invite) => void; onCancelled: () => void }> = ({ invite, failed, canSend, onUseAgain, onRetried, onCancelled }) => {
    const [busy, setBusy] = useState('');
    const act = async (key: string, question: string, work: () => Promise<void>) => {
        if (!(await askConfirm(question))) return;
        setBusy(key);
        try { await work(); } catch (e) { toast.error(message(e)); } finally { setBusy(''); }
    };
    if (!canSend) return null;
    const preset: Preset = {
        channel: invite.channel, templateId: invite.templateId, tagIds: invite.tagIds, contactIds: invite.contactIds, excludeIds: invite.excludeIds,
        values: invite.values, imageUrl: invite.imageUrl,
    };
    return (
        <div className="flex flex-wrap gap-2">
            {invite.status === 'scheduled' && (
                <Button variant="primary" onClick={() => onUseAgain({ ...preset, name: invite.name, sendAt: invite.sendAt, replaces: invite.id })} icon={<PenLine size={16} />}>Change</Button>
            )}
            <Button onClick={() => onUseAgain(preset)} icon={<Repeat size={16} />}>Use again</Button>
            {invite.status === 'sent' && failed > 0 && (
                <Button disabled={!!busy} icon={busy === 'retry' ? <Loader2 size={16} className="animate-spin" /> : <RotateCcw size={16} />}
                    onClick={() => { void act('retry', `Send it again to the ${fmt(failed)} it failed for? Each message is charged again.`, async () => { const made = await socialService.retryFailed(invite.id); toast.success('Sending again to those who failed'); onRetried(made); }); }}>
                    Resend to {fmt(failed)} failed
                </Button>
            )}
            {invite.status === 'scheduled' && (
                <Button variant="danger" disabled={!!busy} icon={busy === 'cancel' ? <Loader2 size={16} className="animate-spin" /> : <X size={16} />}
                    onClick={() => { void act('cancel', 'Cancel this invite? Nobody will get it.', async () => { await socialService.cancel(invite.id); toast.success('Invite cancelled'); onCancelled(); }); }}>
                    Cancel invite
                </Button>
            )}
        </div>
    );
};

const InviteDetail: React.FC<{ id: string; canSend: boolean; onBack: () => void; onUseAgain: (p: Preset) => void; onOpen: (id: string) => void }> = ({ id, canSend, onBack, onUseAgain, onOpen }) => {
    const [data, setData] = useState<{ invite: Invite; recipients: Recipient[]; family?: Recipient[] } | null>(null);
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [filter, setFilter] = useState<RecipientFilter>('all');
    const [query, setQuery] = useState('');
    const [guestList, setGuestList] = useState(true);
    const [limit, setLimit] = useState(100);

    const load = useCallback(async () => {
        setBusy(true); setFailed(false);
        try { setData(await socialService.invite(id)); } catch { setFailed(true); } finally { setBusy(false); }
    }, [id]);
    useEffect(() => { setData(null); void load(); }, [load]);
    // Reports keep arriving for a while after sending: look again every 15 seconds while any are due and
    // this tab is in view; after 2 days the missing ones aren't coming (MSG91 had no delivery address then).
    const waiting = !!data && Date.now() - data.invite.sendAt < 2 * 86_400_000
        && (data.invite.status === 'sending' || data.invite.counts.submitted + data.invite.counts.queued > 0);
    useEffect(() => {
        if (!waiting) return;
        const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15_000);
        return () => clearInterval(timer);
    }, [waiting, load]);

    const invite = data?.invite;
    const folded = guestList && !!data?.family;
    const c = folded && data?.family ? countsOf(data.family) : invite?.counts;
    const q = query.trim().toLowerCase();
    // A first invite that was sent again: by default one guest list, each person once at their best result.
    const list = (folded ? data?.family : data?.recipients) ?? [];
    const people = list.filter(r => !q || `${r.name} ${r.phone}`.toLowerCase().includes(q));
    const shown = people.filter(r => matchesFilter(r, filter));
    const channel = invite?.channel ?? 'whatsapp';
    const readNote = channel === 'email' ? 'Opened is counted only when the reader’s email app loads pictures.' : 'Read is counted only for people who keep read receipts on.';
    return (
        <PageRoot width="wide">
            <PageHeader title={invite?.name ?? 'Invite'} onBack={onBack} subtitle={invite ? inviteSubtitle(invite) : undefined}
                actions={<>
                    {data && <GhostIconButton label="Download the list (CSV)" onClick={() => { void exportPeople(data.invite, list); }} icon={<Download size={16} className="text-brand-900 dark:text-gold-400" />} />}
                    <GhostIconButton label="Refresh" disabled={busy} onClick={() => { void load(); }} icon={busy ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} className="text-brand-900 dark:text-gold-400" />} />
                </>} />
            <PageBody>
                {!data && !failed && spinner}
                {failed && !data && <EmptyState title="The invite didn’t load" message="Check your connection and try again." action={<Button onClick={() => { void load(); }}>Try again</Button>} />}
                {invite && c && (
                    <>
                        <StatStrip label="How it did" cols="grid-cols-2 md:grid-cols-3 lg:grid-cols-6" stats={[
                            { label: 'People', value: fmt(c.total), sub: c.queued ? `${fmt(c.queued)} waiting` : undefined, Icon: Send },
                            { label: 'Delivered', value: fmt(reached(c, 'delivered')), sub: pct(reached(c, 'delivered'), c.total), Icon: CheckCheck },
                            { label: readLabel(channel), value: fmt(c.read), sub: pct(c.read, c.total), Icon: MailOpen },
                            { label: 'Coming', value: fmt(c.yes), sub: c.no ? `${fmt(c.no)} can’t` : undefined, Icon: CalendarCheck },
                            { label: 'Failed', value: fmt(c.failed), sub: pct(c.failed, c.total), Icon: AlertCircle, alert: c.failed > 0 },
                            { label: 'No report yet', value: fmt(c.submitted + c.sent), sub: 'Awaiting MSG91', Icon: Loader2 },
                        ]} footer={readNote} />
                        <InviteActions invite={invite} failed={data.family ? countsOf(data.family).failed : invite.counts.failed} canSend={canSend}
                            onUseAgain={onUseAgain} onRetried={made => onOpen(made.id)} onCancelled={onBack} />
                        {data.family && (
                            <Segmented label="Which list" value={guestList ? 'guests' : 'this'} onChange={v => { setGuestList(v === 'guests'); setLimit(100); }} options={[
                                { key: 'guests', label: `Guest list (${fmt(data.family.length)})`, Icon: Users }, { key: 'this', label: 'This send only', Icon: Send },
                            ]} />
                        )}
                        {folded && <p className="px-3 text-[12px] text-[var(--neu-text-dim)]">It was sent again, so everyone shows once here with their best result and their answer, across every send. Download it as your guest list.</p>}
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="relative flex-1 min-w-[12rem]">
                                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--neu-text-dim)] pointer-events-none" aria-hidden />
                                <Input type="text" aria-label="Search people" placeholder="Search a name, number or address" value={query} onChange={e => setQuery(e.target.value)} className="!pl-10" />
                            </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {filtersFor(channel).map(f => <Pill key={f.key} active={filter === f.key} onClick={() => { setFilter(f.key); setLimit(100); }}>{f.label} {people.filter(r => matchesFilter(r, f.key)).length}</Pill>)}
                        </div>
                        <ul className="neu-card px-2 py-1">
                            {shown.slice(0, limit).map(r => (
                                <li key={r.id} className="task-row flex items-center gap-3 px-2 py-2.5">
                                    <span className="flex-1 min-w-0">
                                        <span className="block text-[14px] truncate text-gray-900 dark:text-white">{r.name || addressText(channel, r)}</span>
                                        <span className="block text-[12px] text-[var(--neu-text-dim)] truncate">{r.status === 'failed' && r.reason ? r.reason : addressText(channel, r)}</span>
                                    </span>
                                    {r.rsvp && <Badge className={r.rsvp === 'yes' ? TONE.approved : ''}>{r.rsvp === 'yes' ? 'Coming' : 'Not coming'}</Badge>}
                                    <Badge className={TONE[r.status] ?? ''}>{statusLabel(channel, r.status)}</Badge>
                                </li>
                            ))}
                            {!shown.length && <li className="px-2 py-6 text-center text-[13px] text-[var(--neu-text-dim)]">Nobody here.</li>}
                        </ul>
                        {shown.length > limit && <Button block onClick={() => setLimit(n => n + 100)}>Show more ({fmt(shown.length - limit)})</Button>}
                    </>
                )}
            </PageBody>
        </PageRoot>
    );
};

/* ------------------------------- The Invites space ------------------------------- */

/** The template builder, switchable between WhatsApp and email (each with its own draft); or a copy of one. */
const TemplateBuilder: React.FC<{ initial: Channel; from?: SocialTemplate; ready: Record<Channel, boolean>; sender: string; onDone: () => void }> = ({ initial, from, ready, sender, onDone }) => {
    const [channel, setChannel] = useState(initial);
    return <TemplateForm key={channel} channel={channel} from={from?.channel === channel ? from : undefined} sender={sender} onDone={onDone} onChannel={setChannel} channels={CHANNELS.filter(c => ready[c])} />;
};

/** The line under each page's title. */
function subtitleOf(page: Page, conn: Msg91Connection | null): string {
    if (page === 'settings') return 'MSG91';
    if (page !== 'home') return '';
    return conn && !conn.connected ? 'Not connected to MSG91 yet' : 'WhatsApp and email invites, replies and how they did';
}

/** Templates, WhatsApp and email apart. */
const TemplatesPage: React.FC<{
    channel: Channel; onChannel: (c: Channel) => void; ready: Record<Channel, boolean>; sender: string; canSend: boolean;
    onNew: () => void; onUse: (t: SocialTemplate) => void; onOpen: (t: SocialTemplate) => void; onCopy: (t: SocialTemplate) => void;
}> = ({ channel, onChannel, ready, sender, canSend, onNew, onUse, onOpen, onCopy }) => (
    <div className="space-y-3">
        <Segmented label="Channel" value={channel} onChange={onChannel} options={[
            { key: 'whatsapp', label: 'WhatsApp', Icon: WhatsAppLogo }, { key: 'email', label: 'Email', Icon: Mail },
        ]} />
        <p className="px-3 text-[12px] text-[var(--neu-text-dim)]">
            {channel === 'whatsapp'
                ? 'Meta must approve each WhatsApp template before it can be sent, usually within a day. Approved ones can’t be changed: make a copy instead.'
                : 'MSG91 checks each email template once. Every email gets your address and an unsubscribe link at the bottom.'}
        </p>
        <TemplatesPanel key={channel} filter={channel} ready={ready} sender={sender} canSend={canSend} onNew={onNew} onUse={onUse} onOpen={onOpen} onCopy={onCopy} />
    </div>
);

const TITLES: Record<Page, string> = {
    home: 'Invites', replies: 'Replies', templates: 'Templates', people: 'Who got the invites', audience: 'Audience', settings: 'Setup and keys',
};

export const SocialSpace: React.FC<{ onBack?: () => void; onContacts: (contactId?: string) => void }> = ({ onBack, onContacts }) => {
    const { can, isAdmin } = useAppChrome();
    const canSend = can('social', 'edit');
    const [page, setPage] = useState<Page>(savedPage);
    const go = useCallback((p: Page) => {
        setPage(p);
        try { sessionStorage.setItem(PAGE_KEY, p); } catch { /* private mode: the page just isn't remembered */ }
    }, []);
    const [templateChannel, setTemplateChannel] = useState<Channel>('whatsapp');
    const [unread, setUnread] = useState(0);
    // People picked in Contacts arrive here as a new invite to them.
    const [overlay, setOverlay] = useState<Overlay | null>(() => {
        const ids = handoff.inviteContactIds;
        handoff.inviteContactIds = undefined;
        return ids?.length ? { kind: 'compose', preset: { contactIds: ids } } : null;
    });
    const [conn, setConn] = useState<Msg91Connection | null>(null);
    const [invites, setInvites] = useState<Invite[] | null>(null);
    const [approved, setApproved] = useState<Record<Channel, number>>({ whatsapp: 0, email: 0 });
    const [failed, setFailed] = useState(false);
    // An invite being changed asks before its edits are dropped (new ones are kept as a draft).
    const dirty = useRef(false);
    const onDirty = useCallback((d: boolean) => { dirty.current = d; }, []);
    const close = async () => {
        if (overlay?.kind === 'compose' && overlay.preset.replaces && dirty.current && !(await askConfirm('Discard your changes to this invite?', { confirm: 'Discard', danger: true }))) return;
        dirty.current = false;
        setOverlay(null);
    };
    useBackClose(overlay !== null, close);
    // Back from a page returns to the home page, as its back arrow does.
    useBackClose(page !== 'home', () => go('home'));

    const ready = useMemo(() => ({ whatsapp: !!conn && !setupNeeded('whatsapp', conn), email: !!conn && !setupNeeded('email', conn) }), [conn]);
    const loadInvites = useCallback(async () => {
        const [wa, em] = await Promise.all([socialService.invites('whatsapp'), socialService.invites('email')]);
        setInvites([...wa, ...em].sort((a, b) => b.createdAt - a.createdAt));
    }, []);
    const load = useCallback(async () => {
        setFailed(false);
        try {
            const [c] = await Promise.all([socialService.connection(), loadInvites()]);
            // Count approved templates before showing anything: set separately, the home page flashed "Getting ready" with 0 approved.
            if (c.connected) {
                const [tw, te] = await Promise.all((['whatsapp', 'email'] as const).map(ch => socialService.templates(ch).catch(() => [])));
                setApproved({ whatsapp: tw.filter(t => t.status === 'approved').length, email: te.filter(t => t.status === 'approved').length });
                if (c.number) socialService.replies().then(r => setUnread(r.threads.filter(t => t.unread).length)).catch(() => undefined);
            }
            setConn(c);
        } catch { setFailed(true); }
    }, [loadInvites]);
    useEffect(() => { void load(); }, [load]);
    // Back from an invite or a new one: only the invites can have changed.
    const hadOverlay = useRef(false);
    useEffect(() => {
        if (overlay) { hadOverlay.current = true; return; }
        if (hadOverlay.current) loadInvites().catch(() => { /* the list stays as it was */ });
    }, [overlay, loadInvites]);

    const sender = senderName(conn);
    // `prices` may be missing from a server older than this app, for the minute a deploy takes.
    const prices = (conn?.connected && conn.prices) || { whatsapp: 0, email: 0 };
    const compose = (preset: Preset = {}) => setOverlay({ kind: 'compose', preset });
    const openInvite = (id: string) => setOverlay({ kind: 'invite', id });
    const copyTemplate = (t: SocialTemplate) => setOverlay({ kind: 'newTemplate', channel: t.channel, from: t });

    if (overlay?.kind === 'compose') {
        if (!conn) return <PageRoot><PageBody>{spinner}</PageBody></PageRoot>;
        return <Compose key={JSON.stringify(overlay.preset)} preset={overlay.preset} ready={ready} sender={sender} prices={prices} onBack={close}
            onTemplates={() => { go('templates'); setOverlay(null); }} onSent={inv => openInvite(inv.id)} onDirty={onDirty} />;
    }
    if (overlay?.kind === 'thread') return <ThreadPage key={overlay.phone} phone={overlay.phone} canSend={canSend} onBack={close} onContact={onContacts} />;
    if (overlay?.kind === 'invite') return <InviteDetail key={overlay.id} id={overlay.id} canSend={canSend} onBack={close} onUseAgain={compose} onOpen={openInvite} />;
    if (overlay?.kind === 'newTemplate') return <TemplateBuilder initial={overlay.channel} from={overlay.from} ready={ready} sender={sender} onDone={() => { go('templates'); close(); }} />;
    if (overlay?.kind === 'template') {
        return <TemplatePage t={overlay.t} sender={sender} canSend={canSend} onBack={close} onUse={() => compose({ channel: overlay.t.channel, templateId: overlay.t.id })} onCopy={() => copyTemplate(overlay.t)} />;
    }

    const subtitle = subtitleOf(page, conn);

    let body: React.ReactNode = spinner;
    if (failed) body = <EmptyState icon={<Megaphone size={24} />} title="Invites didn’t load" message="Check your connection and try again." action={<Button onClick={() => { void load(); }}>Try again</Button>} />;
    else if (invites && conn) {
        switch (page) {
            case 'home': body = <Hub conn={conn} invites={invites} approved={approved} isAdmin={isAdmin} unread={unread} canSend={canSend && (ready.whatsapp || ready.email)} go={go} openInvite={openInvite} compose={() => compose()} />; break;
            case 'replies': body = <RepliesTab waReady={ready.whatsapp} onOpen={phone => setOverlay({ kind: 'thread', phone })} onUnread={setUnread} />; break;
            case 'people': body = <PeopleTab canSend={canSend} isAdmin={isAdmin} onInvite={ids => compose({ contactIds: ids })} />; break;
            case 'templates':
                body = <TemplatesPage channel={templateChannel} onChannel={setTemplateChannel} ready={ready} sender={sender} canSend={canSend}
                    onNew={() => setOverlay({ kind: 'newTemplate', channel: templateChannel })} onUse={t => compose({ channel: t.channel, templateId: t.id })}
                    onOpen={t => setOverlay({ kind: 'template', t })} onCopy={copyTemplate} />;
                break;
            case 'audience': body = <AudienceTab canSend={canSend} isAdmin={isAdmin} ready={ready} compose={compose} onContacts={() => onContacts()} />; break;
            case 'settings': body = <SettingsTab conn={conn} isAdmin={isAdmin} onChange={setConn} />; break;
        }
    }

    const canCompose = canSend && page === 'home' && (ready.whatsapp || ready.email);
    return (
        <PageRoot width="wide">
            <PageHeader title={TITLES[page]} subtitle={subtitle || undefined} onBack={page === 'home' ? onBack : () => go('home')}
                actions={<>
                    {page === 'home' && isAdmin && conn && <GhostIconButton label="Setup and keys" onClick={() => go('settings')} icon={<Settings size={16} className="text-brand-900 dark:text-gold-400" />} />}
                    {canCompose && <PrimaryIconButton label="New invite" onClick={() => compose()} icon={<Plus size={16} />} />}
                </>} />
            <PageBody>{body}</PageBody>
        </PageRoot>
    );
};
