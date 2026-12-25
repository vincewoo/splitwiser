import React, { useEffect, useState } from 'react';
import { Copy, LinkBreak, LinkSimple, ShareNetwork } from '@phosphor-icons/react';
import { Button, Field, Notice, Sheet } from '../ui';
import { api } from '../../services/api';
import type { Group } from '../../types/group';

export interface GroupShareSheetProps {
    open: boolean;
    onClose: () => void;
    group: Group;
    /** Called after the link is turned on or off, so the caller can refetch. */
    onChanged: () => void;
}

type Feedback = { tone: 'success' | 'error'; message: string };

const OFFLINE = 'Could not reach the server. Try again.';

/**
 * A group's share link: turn it on, send it, turn it off.
 *
 * Opening the sheet changes nothing — the link exposes the group's expenses to
 * anyone holding it, so going public is its own press. Any member can do
 * either, matching the server. A link that has been turned off never comes
 * back: turning sharing on again mints a new one, which is also how a link that
 * reached the wrong person is replaced.
 */
const GroupShareSheet: React.FC<GroupShareSheetProps> = ({
    open,
    onClose,
    group,
    onChanged,
}) => {
    const [busy, setBusy] = useState(false);
    const [confirmingOff, setConfirmingOff] = useState(false);
    const [feedback, setFeedback] = useState<Feedback | null>(null);
    // What the server last answered, trusted only until the page's own refetch
    // hands down a newer group.
    const [answer, setAnswer] = useState<{ since: Group; now: Group } | null>(null);

    useEffect(() => {
        if (!open) return;
        setConfirmingOff(false);
        setFeedback(null);
    }, [open]);

    const { is_public, share_link_id } =
        answer && answer.since === group ? answer.now : group;
    const url =
        is_public && share_link_id
            ? `${window.location.origin}/share/${share_link_id}`
            : null;

    const change = async (
        action: () => Promise<Response>,
        success: string | null,
        failure: string
    ) => {
        setBusy(true);
        setFeedback(null);
        try {
            const response = await action();
            if (!response.ok) {
                setFeedback({ tone: 'error', message: failure });
                return;
            }
            setAnswer({ since: group, now: await response.json() });
            setConfirmingOff(false);
            if (success) setFeedback({ tone: 'success', message: success });
            onChanged();
        } catch {
            setFeedback({ tone: 'error', message: OFFLINE });
        } finally {
            setBusy(false);
        }
    };

    const turnOn = () =>
        change(
            () => api.groups.share(group.id),
            null,
            'Could not turn on the share link.'
        );

    const turnOff = () =>
        change(
            () => api.groups.unshare(group.id),
            'Share link turned off. It no longer opens this group.',
            'Could not turn off the share link.'
        );

    const copy = async () => {
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            setFeedback({ tone: 'success', message: 'Link copied.' });
        } catch {
            setFeedback({
                tone: 'error',
                message: 'Could not copy. Select the link above and copy it.',
            });
        }
    };

    const send = async () => {
        if (!url) return;
        try {
            await navigator.share({
                title: `Join "${group.name}" on Splitwiser`,
                text: `View expenses and balances for ${group.name}`,
                url,
            });
        } catch {
            // Dismissing the system share sheet rejects; not worth surfacing.
        }
    };

    return (
        <Sheet
            open={open}
            onClose={onClose}
            label="Share group"
            title="Share group"
            className="lg:max-w-[440px] lg:rounded-b-sw-sheet lg:mb-6"
        >
            <p className="text-[12.5px] text-sw-muted px-0.5">
                {url ? 'Anyone with this link can' : 'Anyone with the link will be able to'}{' '}
                see this group's expenses, balances and people without signing in.
                Anyone signed in can also use it to join.
            </p>

            {url && (
                <Field
                    label="Share link"
                    value={url}
                    readOnly
                    onFocus={(event) => event.target.select()}
                />
            )}

            {feedback && <Notice tone={feedback.tone}>{feedback.message}</Notice>}

            {!url && (
                <Button
                    variant="primary"
                    block
                    icon={<LinkSimple size={15} />}
                    onClick={turnOn}
                    disabled={busy}
                    className="min-h-[46px]"
                >
                    {busy ? 'Turning on…' : 'Turn on share link'}
                </Button>
            )}

            {url && !confirmingOff && (
                <>
                    <div className="flex gap-2">
                        <Button
                            variant="primary"
                            icon={<Copy size={15} />}
                            onClick={copy}
                            className="flex-1 min-h-[46px]"
                        >
                            Copy link
                        </Button>
                        {'share' in navigator && (
                            <Button
                                variant="secondary"
                                icon={<ShareNetwork size={15} />}
                                onClick={send}
                                className="flex-1 min-h-[46px]"
                            >
                                Send link
                            </Button>
                        )}
                    </div>
                    <Button
                        variant="ghost"
                        block
                        icon={<LinkBreak size={15} />}
                        onClick={() => {
                            setFeedback(null);
                            setConfirmingOff(true);
                        }}
                        className="min-h-[42px]"
                    >
                        Turn off share link
                    </Button>
                </>
            )}

            {url && confirmingOff && (
                <div className="flex flex-col gap-2 p-3 rounded-sw-card bg-sw-raise">
                    <p className="text-[12.5px] text-sw-muted">
                        This link will stop working for everyone who has it, for good.
                        People already in the group stay in it. If you share the group
                        again later, you'll get a new link.
                    </p>
                    <div className="flex gap-2">
                        <Button
                            variant="ghost"
                            onClick={() => setConfirmingOff(false)}
                            disabled={busy}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            icon={<LinkBreak size={15} />}
                            onClick={turnOff}
                            disabled={busy}
                        >
                            {busy ? 'Turning off…' : 'Turn it off'}
                        </Button>
                    </div>
                </div>
            )}
        </Sheet>
    );
};

export default GroupShareSheet;
