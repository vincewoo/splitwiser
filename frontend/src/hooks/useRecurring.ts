import { useEffect, useState } from 'react';
import { recurringApi } from '../services/api';
import { useAppData } from '../contexts/AppDataContext';
import type { RecurringExpense } from '../types/recurring';

export interface UseRecurringResult {
    recurring: RecurringExpense[];
    loaded: boolean;
    /** The fetch failed, e.g. offline. */
    failed: boolean;
}

/** Repeating expenses you can manage, soonest first; one group's when given its id. */
export function useRecurring(groupId?: number): UseRecurringResult {
    const { refreshGeneration } = useAppData();
    const [recurring, setRecurring] = useState<RecurringExpense[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        recurringApi
            .getAll(groupId)
            .then((data: RecurringExpense[]) => {
                if (cancelled) return;
                setRecurring(data);
                setFailed(false);
            })
            .catch(() => {
                // The page says so; the links elsewhere just stay away.
                if (!cancelled) setFailed(true);
            })
            .finally(() => !cancelled && setLoaded(true));
        return () => {
            cancelled = true;
        };
    }, [refreshGeneration, groupId]);

    return { recurring, loaded, failed };
}
