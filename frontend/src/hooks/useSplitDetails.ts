import { useCallback, useRef, useState } from 'react';

type SplitDetails = { [key: string]: string | number };

/*
 * The per-person figures behind an Exact, Percent or Shares split.
 *
 * The three types share one input per person but the numbers mean different
 * things: $50, 50% and 50 shares. So each type keeps its own figures.
 * `switchSplitType` sets the outgoing type's figures aside and brings back
 * whatever the incoming type had (blank the first time), so switching never
 * reads one type's numbers as another's, and switching back loses nothing.
 *
 * `setSplitDetails` replaces the figures wholesale (a reset, a new group, a
 * stored expense loaded into the editor), so it also forgets the set-aside
 * figures: they belonged to the form as it was.
 */
export const useSplitDetails = () => {
    const [splitDetails, setDetails] = useState<SplitDetails>({});
    const setAside = useRef<Record<string, SplitDetails>>({});

    const handleSplitDetailChange = useCallback((key: string, value: string) => {
        setDetails(prev => ({ ...prev, [key]: value }));
    }, []);

    const removeSplitDetail = useCallback((key: string) => {
        setDetails(prev => {
            const newDetails = { ...prev };
            delete newDetails[key];
            return newDetails;
        });
        setAside.current = Object.fromEntries(
            Object.entries(setAside.current).map(([type, details]) => {
                const rest = { ...details };
                delete rest[key];
                return [type, rest];
            }),
        );
    }, []);

    const setSplitDetails = useCallback((details: SplitDetails) => {
        setAside.current = {};
        setDetails(details);
    }, []);

    const switchSplitType = (from: string, to: string) => {
        if (from === to) return;
        setAside.current = { ...setAside.current, [from]: splitDetails };
        setDetails(setAside.current[to] ?? {});
    };

    return {
        splitDetails,
        setSplitDetails,
        handleSplitDetailChange,
        removeSplitDetail,
        switchSplitType,
    };
};
