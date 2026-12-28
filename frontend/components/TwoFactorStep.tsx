import React, { useState } from 'react';
import { Button, Field, Input } from './ui';
import { fieldValue } from '../formFields';
import type { authClient } from '../services/workspace';

// The second step of signing in, for an account with two-step sign-in on: a
// code from the authenticator app, or one of the backup codes. Shared by the
// app, the invitation page, the website and the control centre.

/** Whether a password sign-in worked but still needs a code (nobody is signed in until then). */
export const needsCode = (data: unknown): boolean => !!(data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect;

/** The server forgets the password step after ten minutes or five wrong codes. */
const START_AGAIN = new Set(['INVALID_TWO_FACTOR_COOKIE', 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE']);

export const TwoFactorStep: React.FC<{
    client: typeof authClient;
    onDone: () => void | Promise<void>;
    onBack: () => void;
}> = ({ client, onDone, onBack }) => {
    // Backup codes have letters, so they need another keyboard than the app's six digits.
    const [backup, setBackup] = useState(false);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const submit = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        const typed = fieldValue(e.currentTarget, 'two-factor-code', code).replace(/\s/g, '');
        setBusy(true);
        setError('');
        try {
            const { error: failed } = backup
                ? await client.twoFactor.verifyBackupCode({ code: typed })
                : await client.twoFactor.verifyTotp({ code: typed });
            if (!failed) { await onDone(); return; }
            setError(START_AGAIN.has(failed.code ?? '')
                ? 'That took too long, or too many tries. Go back and sign in again.'
                : failed.message || 'That did not work. Please try again.');
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const link = 'text-[13px] text-gray-600 dark:text-gray-400 underline underline-offset-2';
    return (
        <form onSubmit={submit} className="space-y-5">
            <h2 className="text-center text-lg font-serif text-gray-800 dark:text-gray-200">Enter your code</h2>
            {error && <p role="alert" className="neu-inset rounded-xl px-3 py-2.5 text-xs text-center text-red-600 dark:text-red-400">{error}</p>}
            <Field label={backup ? 'Backup code' : 'Authenticator code'} htmlFor="two-factor-code"
                hint={backup ? 'One of the codes you saved when you turned on two-step sign-in. Each works once.' : 'The 6-digit code from your authenticator app.'}>
                <Input key={String(backup)} id="two-factor-code" required autoFocus autoComplete="one-time-code" inputMode={backup ? 'text' : 'numeric'}
                    autoCapitalize="none" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} />
            </Field>
            <Button type="submit" variant="primary" block disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</Button>
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-2">
                <button type="button" className={link} onClick={onBack}>Back</button>
                <button type="button" className={link} onClick={() => { setBackup(v => !v); setCode(''); setError(''); }}>
                    {backup ? 'Use my authenticator app' : 'Lost your phone? Use a backup code'}
                </button>
            </div>
        </form>
    );
};
