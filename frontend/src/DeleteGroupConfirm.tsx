import React, { useState } from 'react';
import { api } from './services/api';
import { Button, Notice } from './components/ui';
import { useModalDialog } from './hooks/useModalDialog';

interface Group {
    id: number;
    name: string;
    created_by_id: number;
}

interface DeleteGroupConfirmProps {
    isOpen: boolean;
    onClose: () => void;
    group: Group;
    /** Somebody still owes somebody in this group. */
    unsettled: boolean;
    hasGuests: boolean;
    onDeleted: () => void;
}

const DeleteGroupConfirm: React.FC<DeleteGroupConfirmProps> = ({ isOpen, onClose, group, unsettled, hasGuests, onDeleted }) => {
    const [isDeleting, setIsDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const dialogRef = useModalDialog<HTMLDivElement>(() => {
        if (!isDeleting) onClose();
    });

    if (!isOpen) return null;

    const handleDelete = async () => {
        setIsDeleting(true);
        setError(null);

        try {
            const response = await api.groups.delete(group.id);

            if (response.ok) {
                onDeleted();
            } else {
                const err = await response.json();
                setError(err.detail || 'Failed to delete group');
            }
        } catch {
            setError('Failed to delete group');
        } finally {
            setIsDeleting(false);
        }
    };

    return (
        <div
            className="fixed inset-0 bg-black/55 overflow-y-auto h-full w-full flex items-center justify-center z-50 p-4 font-sans"
            onClick={(e) => {
                if (e.target === e.currentTarget && !isDeleting) onClose();
            }}
        >
            <div
                ref={dialogRef}
                role="alertdialog"
                aria-modal="true"
                aria-label="Delete group"
                className="bg-sw-surface text-sw-text p-5 rounded-sw-card-lg shadow-[0_0_0_1px_var(--sw-line)] w-full max-w-sm"
            >
                <h2 className="sw-heading text-[17px] mb-4">Delete group</h2>

                <p className="text-sm text-sw-text mb-3">
                    Are you sure you want to delete <strong className="font-medium">{group.name}</strong>?
                    It will be gone for everyone in it, and this cannot be undone.
                </p>

                {unsettled && (
                    <Notice tone="error" className="mb-3">
                        This group isn&apos;t settled up yet. Once it&apos;s deleted, what people
                        owe will no longer be listed under Settle up.
                    </Notice>
                )}

                {/*
                  * Without a group, /balances reads each expense between its
                  * payer and each person on it, and skips guests. Paying a
                  * simplified plan clears the group but not every pair, so
                  * even a settled group can leave amounts behind. Settle up is
                  * built from the groups alone, so it lists none of them.
                  */}
                <p className="text-[12.5px] text-sw-dim mb-4">
                    Its expenses and payments are kept, but they will count directly between
                    the people on them. The amounts people see can change, even if the group
                    is settled up.
                    {hasGuests && ' Anything guests owe or are owed will stop counting.'}
                </p>

                {error && (
                    <Notice tone="error" className="mb-4">
                        {error}
                    </Notice>
                )}

                <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={onClose} disabled={isDeleting}>
                        Cancel
                    </Button>
                    <Button
                        variant="secondary"
                        onClick={handleDelete}
                        disabled={isDeleting}
                        className="text-sw-neg! border-sw-neg"
                    >
                        {isDeleting ? 'Deleting…' : 'Delete group'}
                    </Button>
                </div>
            </div>
        </div>
    );
};

export default DeleteGroupConfirm;
