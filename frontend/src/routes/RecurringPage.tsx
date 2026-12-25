import React, { useState } from 'react';
import PageHeader from './PageHeader';
import { Card, Money } from '../components/ui';
import RecurringSheet from '../components/recurring/RecurringSheet';
import { useAuth } from '../AuthContext';
import { useAppData } from '../contexts/AppDataContext';
import { usePageTitle } from '../hooks/usePageTitle';
import { useRecurring } from '../hooks/useRecurring';
import { formatDate } from '../utils/formatters';
import { frequencyLabel } from '../utils/recurring';
import type { RecurringExpense } from '../types/recurring';

/**
 * Every expense that adds itself: rent, utilities, subscriptions. Covers your
 * groups and your own outside them. New ones are set up from the expense form,
 * by choosing how often it repeats.
 */
const RecurringPage: React.FC = () => {
    usePageTitle('Repeating expenses');
    const { user } = useAuth();
    const { refreshAll } = useAppData();
    const { recurring, loaded, failed } = useRecurring();
    const [open, setOpen] = useState<RecurringExpense | null>(null);

    const section = (title: string, rows: RecurringExpense[]) =>
        rows.length > 0 && (
            <section className="max-w-3xl pt-3 pb-1">
                <h2 className="text-[11px] uppercase tracking-[0.09em] text-sw-dim mb-2">
                    {title}
                </h2>
                <div className="flex flex-col gap-2 mb-4">
                    {rows.map((row) => (
                        <button
                            key={row.id}
                            type="button"
                            onClick={() => setOpen(row)}
                            className="text-left rounded-sw-card focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                        >
                            <Card
                                radius="lg"
                                className="flex items-center gap-3 p-3.5 hover:bg-sw-raise"
                            >
                                <span className="w-9 h-9 rounded-[10px] bg-sw-raise flex items-center justify-center text-lg flex-none">
                                    {row.icon || '🔁'}
                                </span>
                                <span className="flex-1 min-w-0">
                                    <span className="block text-sm font-medium truncate">
                                        {row.description}
                                    </span>
                                    <span className="block text-[11.5px] text-sw-dim truncate">
                                        {frequencyLabel(row.frequency)}
                                        {row.group_name && ` · ${row.group_name}`}
                                    </span>
                                    <span
                                        className={`block text-[11.5px] truncate ${
                                            row.needs_attention ? 'text-sw-neg' : 'text-sw-dim'
                                        }`}
                                    >
                                        {row.needs_attention
                                            ? 'Paused: somebody on it can’t be charged'
                                            : row.active
                                              ? `Next on ${formatDate(row.next_date)}`
                                              : 'Paused'}
                                    </span>
                                </span>
                                <Money
                                    amount={row.amount}
                                    currency={row.currency}
                                    className="text-sm flex-none"
                                />
                            </Card>
                        </button>
                    ))}
                </div>
            </section>
        );

    return (
        <>
            <PageHeader
                title="Repeating expenses"
                caption="Added for you on their dates"
                mobileInset
            />

            <div className="flex-1 overflow-auto px-4 lg:px-[22px] pb-4">
                {!loaded ? (
                    <p className="text-sm text-sw-dim py-8 text-center">Loading…</p>
                ) : recurring.length > 0 ? (
                    <>
                        {section('Active', recurring.filter((row) => row.active))}
                        {section('Paused', recurring.filter((row) => !row.active))}
                    </>
                ) : failed ? (
                    <p className="text-sm text-sw-dim py-8 text-center">
                        Couldn’t load your repeating expenses. Check your connection and try again.
                    </p>
                ) : (
                    <p className="text-sm text-sw-dim py-8 text-center">
                        Nothing repeats yet. When you add an expense, choose how often it repeats.
                    </p>
                )}
            </div>

            {open && (
                <RecurringSheet
                    expense={open}
                    currentUserId={user?.id}
                    onClose={() => setOpen(null)}
                    onChanged={refreshAll}
                />
            )}
        </>
    );
};

export default RecurringPage;
