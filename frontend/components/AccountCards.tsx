import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowLeftRight, AtSign, Building2, Copy, FileDown, KeyRound, ShieldCheck, Trash2 } from './icons';
import { askConfirm } from './askConfirm';
import { saveBlob } from '../services/saveFile';
import { Button, Card, Field, Input, SectionTitle } from './ui';
import { authClient, currentWorkspace, setWorkspace } from '../services/workspace';
import { startEmailChange } from '../services/emailChange';

// Profile cards for a platform sign-in: which workspace this is (and a way to
// switch), and the account's email, password and two-step sign-in. The
// original sign-in has none of these.

/** Opens the workspace chooser: the sign-in screen lists this account's workspaces. */
function switchWorkspace() {
    setWorkspace(null);
    location.replace('/');
}

export const WorkspaceCard: React.FC = () => {
    const workspace = currentWorkspace();
    if (!workspace) return null;
    return (
        <Card className="animate-fade-in-up">
            <SectionTitle>Workspace</SectionTitle>
            <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl neu-inset flex items-center justify-center text-gold-600 dark:text-gold-300 shrink-0"><Building2 size={18} /></span>
                <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">{workspace.name}</p>
                    <p className="text-[11px] text-gray-600 dark:text-gray-400 capitalize">{workspace.role}</p>
                </div>
                <Button onClick={switchWorkspace} icon={<ArrowLeftRight size={14} />}>Switch</Button>
            </div>
        </Card>
    );
};

export const PasswordCard: React.FC = () => {
    const [open, setOpen] = useState(false);
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!currentWorkspace()) return null;

    const save = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setError('');
        if (next.length < 10) { setError('Choose a new password of at least 10 characters.'); return; }
        setBusy(true);
        const { error: changeError } = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true });
        setBusy(false);
        if (changeError) {
            // Accounts made with Google have no password to change.
            setError(changeError.status === 400 && /credential/i.test(changeError.message ?? '')
                ? 'This account signs in with Google. To add a password, use "Forgot password?" on the sign-in page.'
                : (changeError.message || 'That did not work. Check your current password.'));
            return;
        }
        toast.success('Password changed. Your other devices were signed out.');
        setOpen(false);
        setCurrent('');
        setNext('');
    };

    return (
        <Card className="animate-fade-in-up">
            <SectionTitle actions={!open && <Button onClick={() => setOpen(true)} icon={<KeyRound size={14} />}>Change</Button>}>Password</SectionTitle>
            {!open ? (
                <p className="text-xs text-gray-600 dark:text-gray-400">The same password works on the website and in the app.</p>
            ) : (
                <form onSubmit={save} className="space-y-3">
                    {error && <p role="alert" className="neu-inset rounded-xl text-[11px] text-red-600 dark:text-red-400 px-3 py-2">{error}</p>}
                    <Field label="Current password" htmlFor="pw-current">
                        <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} />
                    </Field>
                    <Field label="New password" htmlFor="pw-new" hint="At least 10 characters. Other devices are signed out.">
                        <Input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} />
                    </Field>
                    <div className="flex gap-2">
                        <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</Button>
                        <Button type="button" onClick={() => { setOpen(false); setError(''); }}>Cancel</Button>
                    </div>
                </form>
            )}
        </Card>
    );
};

type TwoFactorAction = 'enable' | 'codes' | 'disable';

/** What each action asks the password for. */
const TWO_FACTOR_ASK: Record<TwoFactorAction, { hint: string; button: string }> = {
    enable: { hint: 'First, confirm it’s you.', button: 'Continue' },
    codes: { hint: 'Your old backup codes stop working.', button: 'Make new codes' },
    disable: { hint: 'Your password alone will then sign you in.', button: 'Turn off' },
};

/** Something to keep, with a copy button. */
const CopyBox: React.FC<{ text: string }> = ({ text }) => (
    <div className="space-y-2">
        <p className="neu-value font-mono text-[13px] whitespace-pre-wrap break-all select-all">{text}</p>
        <Button type="button" icon={<Copy size={14} />} onClick={async () => {
            try { await navigator.clipboard.writeText(text); toast.success('Copied'); } catch { toast.error('Could not copy. Select it and copy it by hand.'); }
        }}>Copy</Button>
    </div>
);

/** Two-step sign-in: after the password, a code from an authenticator app. */
export const TwoFactorCard: React.FC = () => {
    const { data } = authClient.useSession();
    const [action, setAction] = useState<TwoFactorAction | null>(null);
    const [password, setPassword] = useState('');
    const [setup, setSetup] = useState<{ uri: string; codes: string[] } | null>(null);
    const [code, setCode] = useState('');
    const [codes, setCodes] = useState<string[] | null>(null);
    const [googleOnly, setGoogleOnly] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!currentWorkspace() || !data) return null;
    const on = !!data.user.twoFactorEnabled;

    const close = () => { setAction(null); setPassword(''); setSetup(null); setCode(''); setError(''); };

    const start = async () => {
        setBusy(true);
        // Google asks for its own second step; a code here only follows a password.
        const { data: accounts } = await authClient.listAccounts();
        setBusy(false);
        if (accounts && !accounts.some(a => a.providerId === 'credential')) setGoogleOnly(true);
        else setAction('enable');
    };

    const withPassword = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        let failed: { message?: string } | null;
        if (action === 'enable') {
            const res = await authClient.twoFactor.enable({ password });
            failed = res.error;
            if (res.data && 'totpURI' in res.data) setSetup({ uri: res.data.totpURI, codes: res.data.backupCodes });
        } else if (action === 'codes') {
            const res = await authClient.twoFactor.generateBackupCodes({ password });
            failed = res.error;
            if (res.data) setCodes(res.data.backupCodes);
        } else {
            failed = (await authClient.twoFactor.disable({ password })).error;
            if (!failed) { setCodes(null); toast.success('Two-step sign-in is off'); }
        }
        setBusy(false);
        if (failed) { setError(failed.message || 'That did not work. Check your password.'); return; }
        setAction(null);
        setPassword('');
    };

    const confirm = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        const { error: failed } = await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, '') });
        setBusy(false);
        if (failed) { setError(failed.message || 'That code did not work. Try the newest one.'); return; }
        setCodes(setup!.codes);
        close();
        toast.success('Two-step sign-in is on');
    };

    const errorNote = error && <p role="alert" className="neu-inset rounded-xl text-[11px] text-red-600 dark:text-red-400 px-3 py-2">{error}</p>;
    let body: React.ReactNode;
    if (codes) {
        body = (
            <div className="space-y-3">
                <p className="text-xs text-gray-600 dark:text-gray-400">
                    Save these backup codes somewhere other than your phone. If you lose it, each one signs you in once. They are not shown again.
                </p>
                <CopyBox text={codes.join('\n')} />
                <Button variant="primary" onClick={() => setCodes(null)}>I’ve saved them</Button>
            </div>
        );
    } else if (setup) {
        body = (
            <form onSubmit={confirm} className="space-y-4">
                {errorNote}
                <div className="space-y-2 text-xs text-gray-600 dark:text-gray-400">
                    <p>1. Add this account to an authenticator app, such as Google Authenticator.</p>
                    <p className="hidden pointer-coarse:block"><a href={setup.uri} className="neu-button">Open my authenticator app</a></p>
                    <p className="pointer-coarse:hidden">Easiest on your phone: set this up from your Profile there, and one tap adds it.</p>
                    <p>Or choose “Enter a setup key” in it and paste this key:</p>
                    <CopyBox text={new URL(setup.uri).searchParams.get('secret') ?? ''} />
                </div>
                <Field label="2. Enter the 6-digit code it shows" htmlFor="tf-code">
                    <Input id="tf-code" required inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} />
                </Field>
                <div className="flex gap-2">
                    <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Checking…' : 'Turn on'}</Button>
                    <Button type="button" onClick={close}>Cancel</Button>
                </div>
            </form>
        );
    } else if (action) {
        body = (
            <form onSubmit={withPassword} className="space-y-3">
                {errorNote}
                <Field label="Your password" htmlFor="tf-password" hint={TWO_FACTOR_ASK[action].hint}>
                    <Input id="tf-password" type="password" required autoFocus autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
                </Field>
                <div className="flex gap-2">
                    <Button type="submit" variant={action === 'disable' ? 'danger' : 'primary'} disabled={busy}>{busy ? 'One moment…' : TWO_FACTOR_ASK[action].button}</Button>
                    <Button type="button" onClick={close}>Cancel</Button>
                </div>
            </form>
        );
    } else if (on) {
        body = (
            <div className="space-y-3">
                <p className="text-xs text-gray-600 dark:text-gray-400">On. After your password, we ask for a code from your authenticator app.</p>
                <div className="flex flex-wrap gap-2">
                    <Button onClick={() => setAction('codes')}>New backup codes</Button>
                    <Button onClick={() => setAction('disable')}>Turn off</Button>
                </div>
            </div>
        );
    } else if (googleOnly) {
        body = (
            <p className="text-xs text-gray-600 dark:text-gray-400">
                You sign in with Google, so its own 2-Step Verification protects this account. <a href="https://myaccount.google.com/security" target="_blank" rel="noreferrer" className="underline underline-offset-2">Turn it on in your Google account</a>.
            </p>
        );
    } else {
        body = <p className="text-xs text-gray-600 dark:text-gray-400">Also ask for a code from your phone, so a stolen password is not enough to get in.</p>;
    }

    return (
        <Card className="animate-fade-in-up">
            <SectionTitle actions={!on && !action && !setup && !googleOnly && <Button onClick={() => { void start(); }} disabled={busy} icon={<ShieldCheck size={14} />}>Set up</Button>}>Two-step sign-in</SectionTitle>
            {body}
        </Card>
    );
};

/** The email you sign in with, and changing it (confirmed by email links; services/emailChange.ts). */
export const EmailCard: React.FC = () => {
    const { data } = authClient.useSession();
    const [open, setOpen] = useState(false);
    const [next, setNext] = useState('');
    const [password, setPassword] = useState('');
    const [needsPassword, setNeedsPassword] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [sent, setSent] = useState('');
    if (!currentWorkspace() || !data) return null;
    const email = data.user.email;

    const close = () => { setOpen(false); setError(''); setNext(''); setPassword(''); setNeedsPassword(false); };

    const save = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        const result = await startEmailChange(authClient, { email, verified: data.user.emailVerified }, next, password);
        setBusy(false);
        if (!result.ok) {
            // With two-step sign-in on, the password alone would sign this device out until a code is given.
            const twoStep = result.needsPassword && data.user.twoFactorEnabled;
            if (result.needsPassword && !twoStep) setNeedsPassword(true);
            setError(twoStep ? 'To confirm it’s you, sign out and sign in again, then change your email within 30 minutes.' : result.message);
            return;
        }
        setSent(result.message);
        close();
    };

    return (
        <Card className="animate-fade-in-up">
            <SectionTitle actions={!open && <Button onClick={() => { setOpen(true); setSent(''); }} icon={<AtSign size={14} />}>Change</Button>}>Email</SectionTitle>
            {!open ? (
                <div className="space-y-2">
                    <p className="text-sm text-gray-900 dark:text-gray-100 break-all">{email}</p>
                    <p className="text-xs text-gray-600 dark:text-gray-400">You sign in with this address, on the website and in the app.</p>
                    {sent && <output className="block neu-inset rounded-xl text-[11px] text-gray-700 dark:text-gray-300 px-3 py-2">{sent}</output>}
                </div>
            ) : (
                <form onSubmit={save} className="space-y-3">
                    {error && <p role="alert" className="neu-inset rounded-xl text-[11px] text-red-600 dark:text-red-400 px-3 py-2">{error}</p>}
                    <Field label="New email" htmlFor="em-new" hint="We send a link to confirm it. Your password stays the same.">
                        <Input id="em-new" type="email" autoComplete="off" value={next} onChange={e => setNext(e.target.value)} />
                    </Field>
                    {needsPassword && (
                        <Field label="Current password" htmlFor="em-password" hint="Asked when you signed in more than 30 minutes ago.">
                            <Input id="em-password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
                        </Field>
                    )}
                    <div className="flex gap-2">
                        <Button type="submit" variant="primary" disabled={busy || !next.trim()}>{busy ? 'Sending…' : 'Send confirmation'}</Button>
                        <Button type="button" onClick={close}>Cancel</Button>
                    </div>
                </form>
            )}
        </Card>
    );
};

/** "Your data": download what the platform keeps about you, or delete your account (DPDP Act). */
export const MyDataCard: React.FC = () => {
    const [deleting, setDeleting] = useState(false);
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!currentWorkspace()) return null;

    const download = async () => {
        try {
            const res = await fetch('/api/v2/me/export', { credentials: 'include' });
            if (!res.ok) throw new Error('Couldn’t prepare your data. Try again.');
            await saveBlob(await res.blob(), 'my-account-data.json');
        } catch (e) { toast.error((e as Error).message); }
    };

    const remove = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        setError('');
        if (!(await askConfirm('Delete your account for good? You’ll be signed out everywhere and lose access to every workspace. Records you made for a business stay with that business.', { confirm: 'Delete account', danger: true }))) return;
        setBusy(true);
        try {
            const res = await fetch('/api/v2/me/delete', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
            const body = await res.json().catch(() => ({})) as { error?: { message?: string } | string; message?: string };
            if (!res.ok) {
                const msg = typeof body.error === 'string' ? body.error : body.error?.message ?? body.message;
                setError(msg || 'That did not work. Try again.');
                return;
            }
            setWorkspace(null);
            location.href = '/';
        } finally { setBusy(false); }
    };

    return (
        <Card className="animate-fade-in-up">
            <SectionTitle>Your data</SectionTitle>
            <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">Download what we keep about your account, or delete it.</p>
            <div className="flex flex-wrap gap-2">
                <Button onClick={() => { void download(); }} icon={<FileDown size={14} />}>Download my data</Button>
                {!deleting && <Button variant="danger" onClick={() => setDeleting(true)} icon={<Trash2 size={14} />}>Delete my account</Button>}
            </div>
            {deleting && (
                <form onSubmit={remove} className="space-y-3 mt-4">
                    {error && <p role="alert" className="neu-inset rounded-xl text-[12px] text-red-600 dark:text-red-400 px-3 py-2">{error}</p>}
                    <Field label="Your password" htmlFor="del-pw" hint="Accounts made with Google: sign in again first, then delete within 10 minutes.">
                        <Input id="del-pw" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
                    </Field>
                    <div className="flex gap-2">
                        <Button type="submit" variant="danger" disabled={busy}>{busy ? 'Deleting…' : 'Delete my account'}</Button>
                        <Button type="button" onClick={() => { setDeleting(false); setError(''); }}>Cancel</Button>
                    </div>
                </form>
            )}
        </Card>
    );
};
