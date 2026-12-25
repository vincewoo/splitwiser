import React, { useId, useState } from 'react';
import { Button, Field, Money, Notice, Sheet } from '../ui';
import { CONTROL_CLASS } from '../ui/controlClass';
import { recurringApi } from '../../services/api';
import { amountToCents, sanitizeAmountInput } from '../../utils/amountInput';
import { getErrorMessage } from '../../utils/errors';
import { formatDateForInput } from '../../utils/formatters';
import { FREQUENCY_OPTIONS } from '../../utils/recurring';
import type { Frequency, RecurringExpense, RecurringExpenseChanges } from '../../types/recurring';

export interface RecurringSheetProps {
    expense: RecurringExpense;
    currentUserId?: number;
    onClose: () => void;
    /** Something was saved; the caller refreshes. */
    onChanged: () => void;
}

/**
 * Changing, pausing or stopping one repeating expense.
 *
 * Everything here is about the ones still to come: expenses already added are
 * ordinary expenses and are edited like any other. Who is on it can't change
 * here, since that would mean the whole split form again; stopping it and
 * adding a new one does the same job.
 *
 * Mount this only while it is open: the fields are seeded at mount.
 */
const RecurringSheet: React.FC<RecurringSheetProps> = ({
    expense,
    currentUserId,
    onClose,
    onChanged,
}) => {
    const frequencyId = useId();
    const [description, setDescription] = useState(expense.description);
    const [amount, setAmount] = useState((expense.amount / 100).toFixed(2));
    const [frequency, setFrequency] = useState<Frequency>(expense.frequency);
    const [nextDate, setNextDate] = useState(expense.next_date);
    const [confirmingStop, setConfirmingStop] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const cents = amountToCents(amount);
    const exact = expense.split_type === 'EXACT';

    const personName = (id: number, isGuest: boolean, name: string) =>
        !isGuest && id === currentUserId ? 'You' : name;

    const run = async (action: () => Promise<unknown>) => {
        setBusy(true);
        setError(null);
        try {
            await action();
            onChanged();
            onClose();
        } catch (err) {
            setError(getErrorMessage(err) ?? 'Something went wrong. Please try again.');
            setBusy(false);
        }
    };

    const save = (event: React.FormEvent) => {
        event.preventDefault();
        if (cents === null || !description.trim() || busy) return;
        const changes: RecurringExpenseChanges = {
            description: description.trim(),
            amount: cents,
            frequency,
            // A paused one gets its date when it resumes.
            ...(expense.active && nextDate ? { next_date: nextDate } : {}),
        };
        void run(() => recurringApi.update(expense.id, changes));
    };

    return (
        <Sheet
            open
            onClose={onClose}
            label="Repeating expense"
            title="Repeating expense"
            className="lg:max-w-[420px] lg:rounded-b-sw-sheet lg:mb-6"
        >
            <form onSubmit={save} className="flex flex-col gap-3.5">
                {expense.needs_attention && (
                    <Notice tone="error">
                        Paused because somebody on it can’t be charged any more. Stop it, then
                        add it again with the right people.
                    </Notice>
                )}

                <Field
                    label="Description"
                    value={description}
                    maxLength={200}
                    required
                    onChange={(event) => setDescription(event.target.value)}
                />
                <Field
                    label={`Amount (${expense.currency})`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={amount}
                    disabled={exact}
                    onChange={(event) => setAmount(sanitizeAmountInput(event.target.value))}
                    hint={
                        exact
                            ? 'Split by exact amounts. To change it, stop this one and add it again.'
                            : undefined
                    }
                />
                <div className="flex flex-col gap-1.5">
                    <label htmlFor={frequencyId} className="text-[12.5px] text-sw-muted">
                        Repeats
                    </label>
                    <select
                        id={frequencyId}
                        value={frequency}
                        onChange={(event) => setFrequency(event.target.value as Frequency)}
                        className={CONTROL_CLASS}
                    >
                        {FREQUENCY_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                                {option.label}
                            </option>
                        ))}
                    </select>
                </div>
                {expense.active && (
                    <Field
                        label="Next one"
                        type="date"
                        value={nextDate}
                        min={formatDateForInput()}
                        required
                        onChange={(event) => setNextDate(event.target.value)}
                    />
                )}

                <div className="text-[12.5px] text-sw-muted flex flex-col gap-1">
                    <div>
                        {expense.kind === 'income' ? 'Received by ' : 'Paid by '}
                        {!expense.payer_is_guest && expense.payer_id === currentUserId
                            ? 'you'
                            : expense.payer_name}
                    </div>
                    {expense.splits.map((split) => (
                        <div
                            key={`${split.is_guest ? 'guest' : 'user'}_${split.user_id}`}
                            className="flex justify-between gap-3"
                        >
                            <span className="truncate">
                                {personName(split.user_id, split.is_guest, split.user_name)}
                            </span>
                            <Money
                                amount={split.amount_owed}
                                currency={expense.currency}
                                tone="muted"
                            />
                        </div>
                    ))}
                </div>

                <p className="text-[11.5px] text-sw-dim">
                    Changes apply from the next one. Expenses already added stay as they are.
                </p>

                {error && <Notice tone="error">{error}</Notice>}

                {confirmingStop ? (
                    <div className="flex flex-col gap-2">
                        <p className="text-[12.5px] text-sw-muted">
                            No more will be added. The ones already added stay.
                        </p>
                        <div className="flex gap-2">
                            <Button
                                variant="secondary"
                                disabled={busy}
                                onClick={() => run(() => recurringApi.stop(expense.id))}
                                className="flex-1 min-h-[46px] text-sw-neg border-sw-neg"
                            >
                                Stop repeating
                            </Button>
                            <Button
                                variant="ghost"
                                disabled={busy}
                                onClick={() => setConfirmingStop(false)}
                                className="flex-1 min-h-[46px]"
                            >
                                Keep it
                            </Button>
                        </div>
                    </div>
                ) : (
                    <>
                        <Button
                            type="submit"
                            variant="primary"
                            block
                            disabled={busy || cents === null || !description.trim()}
                            className="min-h-[46px]"
                        >
                            Save changes
                        </Button>
                        <div className="flex gap-2">
                            <Button
                                variant="secondary"
                                disabled={busy}
                                onClick={() =>
                                    run(() =>
                                        expense.active
                                            ? recurringApi.pause(expense.id)
                                            : recurringApi.resume(expense.id)
                                    )
                                }
                                className="flex-1 min-h-[46px]"
                            >
                                {expense.active ? 'Pause' : 'Resume'}
                            </Button>
                            <Button
                                variant="secondary"
                                disabled={busy}
                                onClick={() => setConfirmingStop(true)}
                                className="flex-1 min-h-[46px]"
                            >
                                Stop…
                            </Button>
                        </div>
                    </>
                )}
            </form>
        </Sheet>
    );
};

export default RecurringSheet;
