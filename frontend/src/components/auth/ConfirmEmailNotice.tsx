import { useState } from 'react';
import { EnvelopeSimple } from '@phosphor-icons/react';
import AuthCard from '../../layouts/AuthCard';
import { api } from '../../services/api';
import { getErrorMessage } from '../../utils/errors';
import { startSession } from '../../utils/startSession';
import { Button, Notice } from '../ui';

interface Props {
    email: string;
    password: string;
    /** Where to go once they are in. */
    returnTo: string;
    /** Back to the form, for an address typed wrong. */
    onBack: () => void;
}

/**
 * What stands between signing up and having an account: the link we emailed.
 *
 * It signs in with the password they just typed instead of waiting for the
 * link to do it, because the link often opens somewhere else: another device,
 * or the phone's browser rather than the installed app.
 */
export const ConfirmEmailNotice = ({ email, password, returnTo, onBack }: Props) => {
    const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
    const [busy, setBusy] = useState<'signIn' | 'resend' | null>(null);

    const signIn = async () => {
        setBusy('signIn');
        setMessage(null);
        try {
            const result = await api.signup.signIn(email, password);
            if (result.pending) {
                setMessage({
                    tone: 'error',
                    text: "That address isn't confirmed yet. Open the link in the email first.",
                });
            } else {
                startSession(result.tokens, returnTo);
            }
        } catch (err) {
            setMessage({ tone: 'error', text: getErrorMessage(err) || 'Could not sign in. Please try again.' });
        } finally {
            setBusy(null);
        }
    };

    const resend = async () => {
        setBusy('resend');
        setMessage(null);
        try {
            await api.signup.resend(email, password);
            setMessage({ tone: 'success', text: 'We sent another link.' });
        } catch (err) {
            setMessage({ tone: 'error', text: getErrorMessage(err) || 'Could not send another link.' });
        } finally {
            setBusy(null);
        }
    };

    return (
        <AuthCard
            title="Check your email"
            centered
            mark={{
                tone: 'accent',
                icon: <EnvelopeSimple size={24} weight="fill" aria-hidden="true" />,
            }}
            subtitle={
                <>
                    We sent a link to <strong className="text-sw-text break-words">{email}</strong>.
                    Open it to finish signing up. It works for 24 hours, and may be in your spam folder.
                </>
            }
        >
            {message && (
                <Notice tone={message.tone} className="mt-6">
                    {message.text}
                </Notice>
            )}
            <div className="mt-6 flex flex-col gap-2.5">
                <Button
                    variant="primary"
                    block
                    disabled={busy !== null}
                    onClick={signIn}
                    className="py-2.5 min-h-[42px]"
                >
                    {busy === 'signIn' ? 'Signing in…' : "I've confirmed my email"}
                </Button>
                <Button block disabled={busy !== null} onClick={resend} className="py-2.5 min-h-[42px]">
                    {busy === 'resend' ? 'Sending…' : 'Send another link'}
                </Button>
                <Button variant="ghost" block onClick={onBack} className="py-2.5 min-h-[42px]">
                    Use a different email
                </Button>
            </div>
        </AuthCard>
    );
};
