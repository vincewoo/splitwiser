import React, { useEffect, useState } from 'react';
import { expensesApi } from '../../services/api';
import { describeChange, eventTitle, formatEventTime } from '../../utils/expenseHistory';
import type { ExpenseEvent } from '../../types/history';

export interface ExpenseHistoryProps {
    expenseId: number;
    currentUserId?: number;
    /** Changes when the expense may have, so the history is fetched again. */
    refreshKey?: number;
}

/**
 * Who added, changed, deleted and restored an expense, newest first.
 *
 * Fetched on its own rather than with the expense: it is only read when an
 * expense is open, and never offered on a public share link.
 */
const ExpenseHistory: React.FC<ExpenseHistoryProps> = ({ expenseId, currentUserId, refreshKey }) => {
    // Kept with the id it answers for, so the last expense's history never
    // shows under the next one while that loads.
    const [loaded, setLoaded] = useState<{ id: number; events: ExpenseEvent[] | null } | null>(null);

    useEffect(() => {
        let cancelled = false;
        expensesApi
            .getHistory(expenseId)
            .then((events: ExpenseEvent[]) => {
                if (!cancelled) setLoaded({ id: expenseId, events });
            })
            .catch(() => {
                if (!cancelled) setLoaded({ id: expenseId, events: null });
            });
        return () => {
            cancelled = true;
        };
    }, [expenseId, refreshKey]);

    if (loaded?.id !== expenseId) {
        return <p className="text-[12.5px] text-sw-dim">Loading…</p>;
    }
    if (loaded.events === null) {
        return (
            <p className="text-[12.5px] text-sw-dim">
                Couldn’t load the history. Check your connection and try again.
            </p>
        );
    }

    return (
        <ol className="flex flex-col gap-3">
            {loaded.events.map((event, index) => (
                // Entries are only ever added at the top, never reordered.
                <li key={loaded.events!.length - index} className="text-[12.5px]">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-sw-text">{eventTitle(event, currentUserId)}</span>
                        {event.created_at && (
                            <time dateTime={event.created_at} className="text-[11.5px] text-sw-dim">
                                {formatEventTime(event.created_at)}
                            </time>
                        )}
                    </div>
                    {event.changes.length > 0 && (
                        <ul className="mt-1 pl-2 border-l-2 border-sw-line text-sw-muted space-y-0.5 break-words">
                            {event.changes.map((change, i) => (
                                <li key={i}>{describeChange(change, currentUserId)}</li>
                            ))}
                        </ul>
                    )}
                </li>
            ))}
        </ol>
    );
};

export default ExpenseHistory;
