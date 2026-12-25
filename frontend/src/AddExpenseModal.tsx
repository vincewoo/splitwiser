import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from './AuthContext';
import { Scan, X } from '@phosphor-icons/react';
import ReceiptScanner from './ReceiptScanner';
import AmountField from './components/expense/AmountField';
import ParticipantSelector from './ParticipantSelector';
import ExpenseSplitTypeSelector from './components/expense/ExpenseSplitTypeSelector';
import ExpenseItemList from './components/expense/ExpenseItemList';
import SplitDetailsInput from './components/expense/SplitDetailsInput';
import IconSelector from './components/expense/IconSelector';
import AddItemModal from './components/AddItemModal';
import AlertDialog from './components/AlertDialog';
import { Button, Notice, SegmentedControl } from './components/ui';
import { useItemizedExpense } from './hooks/useItemizedExpense';
import { useSplitDetails } from './hooks/useSplitDetails';
import { useCurrencyPreferences } from './hooks/useCurrencyPreferences';
import type {
    Friend,
    Group,
    Participant,
    SplitType,
    ExpenseGuestCreate,
    ExpensePayload
} from './types/expense';
import {
    getParticipantName as getParticipantNameUtil
} from './utils/participantHelpers';
import {
    calculateItemizedTotal
} from './utils/expenseCalculations';
import type { SplitResult } from './utils/expenseCalculations';
import { getExactTotalAdjustment } from './utils/exactTotalAdjustment';
import {
    assembleItemizedPayload,
    assembleSplitsPayload,
    amountToCents,
    centsToDisplayAmount,
    totalAmountError,
} from './utils/expenseTransformations';
import { reconcileReceipt, reconciliationWarning } from './utils/receiptReconciliation';
import type { EntryKind } from './utils/expenseKind';
import { formatDateForInput } from './utils/formatters';
import { formatCurrencyDisplay } from './utils/currencyHelpers';
import { offlineExpensesApi, offlineGroupsApi } from './services/offlineApi';
import { recurringApi } from './services/api';
import { FREQUENCY_OPTIONS, repeatPreview } from './utils/recurring';
import { getErrorMessage } from './utils/errors';
import type { Frequency } from './types/recurring';
import { useSync } from './contexts/SyncContext';
import { useModalDialog } from './hooks/useModalDialog';

interface AddExpenseModalProps {
    isOpen: boolean;
    onClose: () => void;
    onExpenseAdded: () => void;
    friends: Friend[];
    groups?: Group[];
    preselectedGroupId?: number | null;
    preselectedFriendId?: number | null;
    /**
     * Open straight into the receipt scanner instead of the manual form. Used
     * by the FAB sheet's "Split a bill at the table", where scanning is the
     * whole point of the entry.
     */
    openScanner?: boolean;
    /**
     * Which side of the Expense | Money received toggle the modal opens on.
     * The FAB sheet's "Money received" row lands here pre-toggled; the toggle
     * inside the modal still lets people switch either way.
     */
    initialKind?: EntryKind;
}

const AddExpenseModal: React.FC<AddExpenseModalProps> = ({
    isOpen,
    onClose,
    onExpenseAdded,
    friends,
    groups = [],
    preselectedGroupId = null,
    preselectedFriendId = null,
    openScanner = false,
    initialKind = 'expense'
}) => {
    const { user } = useAuth();
    const { isOnline: _isOnline } = useSync();
    const { sortedCurrencies, recordCurrencyUsage } = useCurrencyPreferences();
    const [description, setDescription] = useState('');
    const [amount, setAmount] = useState('');
    const [currency, setCurrency] = useState('USD');
    const [selectedFriendIds, setSelectedFriendIds] = useState<number[]>([]);
    const [selectedGuestIds, setSelectedGuestIds] = useState<number[]>([]);
    const [currentUserSelected, setCurrentUserSelected] = useState<boolean>(true);
    const [selectedGroupId, setSelectedGroupId] = useState<number | null>(preselectedGroupId);
    const [splitType, setSplitType] = useState<SplitType>('EQUAL');
    const [showScanner, setShowScanner] = useState(false);
    const [scannedItems, setScannedItems] = useState<{ description: string, price: number }[]>([]);
    // The printed total from a scan, reconciled live against the items below.
    const [scannedReceiptTotal, setScannedReceiptTotal] = useState<number | null>(null);
    const [ocrWarningDismissed, setOcrWarningDismissed] = useState(false);
    const [expenseDate, setExpenseDate] = useState<string>(formatDateForInput());
    const [showParticipantSelector, setShowParticipantSelector] = useState(false);
    const [receiptImagePath, setReceiptImagePath] = useState<string | null>(null);
    const [payerId, setPayerId] = useState<number>(user?.id || 0);
    const [payerIsGuest, setPayerIsGuest] = useState<boolean>(false);
    const [selectedIcon, setSelectedIcon] = useState<string | null>(null);
    const [notes, setNotes] = useState('');
    const [isSettlement, setIsSettlement] = useState(false);
    const [repeat, setRepeat] = useState<Frequency | ''>('');
    const [entryKind, setEntryKind] = useState<EntryKind>(initialKind);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [alertDialog, setAlertDialog] = useState<{
        isOpen: boolean;
        title: string;
        message: string;
        type: 'alert' | 'confirm' | 'success' | 'error';
        onConfirm?: () => void;
        destructive?: boolean;
        confirmText?: string;
        cancelText?: string;
    }>({
        isOpen: false,
        title: '',
        message: '',
        type: 'alert'
    });

    // Expense guests state (for non-group expenses only)
    const [expenseGuests, setExpenseGuests] = useState<ExpenseGuestCreate[]>([]);
    const [newGuestName, setNewGuestName] = useState('');
    const [payerIsExpenseGuest, setPayerIsExpenseGuest] = useState(false);
    const [payerTempGuestId, setPayerTempGuestId] = useState<string | null>(null);

    // Generate unique temp ID for expense guests
    const generateTempId = () => {
        return `guest_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    };

    // Add expense guest
    const addExpenseGuest = () => {
        if (!newGuestName.trim()) return;
        const tempId = generateTempId();
        setExpenseGuests([...expenseGuests, { temp_id: tempId, name: newGuestName.trim() }]);
        setNewGuestName('');
    };

    // Remove expense guest
    const removeExpenseGuest = (tempId: string) => {
        setExpenseGuests(expenseGuests.filter(g => g.temp_id !== tempId));
        // Also remove from item assignments if itemized
        if (splitType === 'ITEMIZED') {
            itemizedExpense.setItemizedItems(prev =>
                prev.map(item => ({
                    ...item,
                    assignments: item.assignments.filter(a => a.temp_guest_id !== tempId)
                }))
            );
        }
        // Reset payer if they were this guest
        if (payerIsExpenseGuest && payerTempGuestId === tempId) {
            setPayerId(user?.id || 0);
            setPayerIsGuest(false);
            setPayerIsExpenseGuest(false);
            setPayerTempGuestId(null);
        }
        // Remove split details for this guest
        removeSplitDetail(`expense_guest_${tempId}`);
    };

    // Use custom hooks
    const itemizedExpense = useItemizedExpense();

    // Recomputed on every render, so the warning follows the items as they
    // are fixed rather than freezing whatever the scan first came back with.
    // Tax and tip are free text, so a half-typed "." counts as nothing yet.
    const typedCents = (amount: string) => {
        const cents = amountToCents(amount);
        return Number.isFinite(cents) ? cents : 0;
    };
    const receiptReconciliation = scannedReceiptTotal === null
        ? null
        : reconcileReceipt(
            itemizedExpense.itemizedItems.filter(item => !item.is_tax_tip),
            typedCents(itemizedExpense.taxAmount),
            typedCents(itemizedExpense.tipAmount),
            scannedReceiptTotal
        );
    const ocrValidationWarning = receiptReconciliation && !ocrWarningDismissed
        ? reconciliationWarning(receiptReconciliation, cents => `${currency} ${centsToDisplayAmount(cents)}`)
        : null;
    const { splitDetails, handleSplitDetailChange, removeSplitDetail, setSplitDetails } = useSplitDetails();

    /*
     * `groups` comes from the list endpoint, which carries the group but not
     * who is in it — so the roster has to be fetched for whichever group the
     * expense is being filed against. Without this the modal offers nobody but
     * "You", whether the group was preselected or picked from the dropdown.
     */
    // Records the outcome for exactly one group id. A different id being
    // selected therefore means the fetch for the current pick hasn't settled,
    // which is what "loading" is derived from — a separate flag is set inside
    // the effect, one frame after the pick, and that frame renders the empty
    // state, i.e. the exact message this whole fetch exists to avoid.
    const [groupDetail, setGroupDetail] = useState<{ id: number; group: Group | null } | null>(null);
    /** Bumped by the retry button; re-runs the fetch for an unchanged group. */
    const [detailAttempt, setDetailAttempt] = useState(0);

    useEffect(() => {
        if (!isOpen || selectedGroupId === null) {
            setGroupDetail(null);
            return;
        }
        const groupId = selectedGroupId;
        let cancelled = false;
        offlineGroupsApi
            .getById(groupId)
            .then((detail: Group) => {
                // getById resolves from the IndexedDB cache when the network
                // fails, and that cached row may be a list-shaped stub with no
                // roster on it. Treating that as success is what puts "No other
                // members in this group" on screen, so a group without a
                // members array counts as not loaded.
                const loaded = Array.isArray(detail?.members) ? detail : null;
                if (!cancelled) setGroupDetail({ id: groupId, group: loaded });
            })
            .catch(err => {
                console.error('Failed to load group members:', err);
                if (!cancelled) setGroupDetail({ id: groupId, group: null });
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen, selectedGroupId, detailAttempt]);

    const detailSettled = selectedGroupId !== null && groupDetail?.id === selectedGroupId;
    const rosterLoading = selectedGroupId !== null && !detailSettled;
    const rosterFailed = detailSettled && groupDetail!.group === null;

    const listedGroup = groups.find(g => g.id === selectedGroupId) ?? null;
    const selectedGroup =
        detailSettled && groupDetail!.group ? groupDetail!.group : listedGroup;
    const groupGuests = selectedGroup?.guests || [];

    // Once the user picks a currency by hand it is theirs; nothing below may
    // overwrite it. Without this the effect can't safely watch the group list.
    const currencyTouched = useRef(false);

    // Watches the currency itself, not the group object: `groups` is fetched
    // asynchronously by AppDataContext and can arrive after the modal has
    // opened on a preselected group, and the object identity also flips when
    // the roster lands — which would otherwise undo a deliberate choice.
    useEffect(() => {
        if (currencyTouched.current) return;
        if (listedGroup?.default_currency) {
            setCurrency(listedGroup.default_currency);
        }
    }, [selectedGroupId, listedGroup?.default_currency]);

    const handleCurrencyChange = (next: string) => {
        currencyTouched.current = true;
        setCurrency(next);
    };

    const resetForm = () => {
        setDescription('');
        setAmount('');
        setSelectedFriendIds(preselectedFriendId ? [preselectedFriendId] : []);
        setSelectedGuestIds([]);
        setCurrentUserSelected(true);
        setSelectedGroupId(preselectedGroupId);

        // Reset currency to preselected group's default or USD
        const defaultGroup = groups.find(g => g.id === preselectedGroupId);
        setCurrency(defaultGroup?.default_currency || 'USD');

        setPayerId(user?.id || 0);
        setPayerIsGuest(false);
        setPayerIsExpenseGuest(false);
        setPayerTempGuestId(null);
        setExpenseDate(formatDateForInput());
        setSplitType('EQUAL');
        setScannedItems([]);
        setScannedReceiptTotal(null);
        setOcrWarningDismissed(false);
        setSelectedIcon(null);
        setReceiptImagePath(null);
        setNotes('');
        setIsSettlement(false);
        setRepeat('');
        setEntryKind(initialKind);
        setExpenseGuests([]);
        setNewGuestName('');
        itemizedExpense.setItemizedItems([]);
        itemizedExpense.setTaxAmount('');
        itemizedExpense.setTipAmount('');
        setSplitDetails({});
    };

    // Reset form when modal opens
    useEffect(() => {
        if (isOpen) {
            resetForm();
            // Honor the caller's entry point: "Split a bill at the table" lands
            // on the scanner, everything else on the manual form.
            setShowScanner(openScanner);
        }
    }, [isOpen, openScanner, initialKind, preselectedGroupId, preselectedFriendId, user?.id]);

    const isIncome = entryKind === 'income';

    // A repeat adds the same split to the same people every time. A receipt's
    // lines and a one-off guest belong to one bill, so those can't.
    const cannotRepeat =
        splitType === 'ITEMIZED' || receiptImagePath
            ? "A bill with items or a receipt can't repeat."
            : expenseGuests.length > 0
              ? "An expense with added guests can't repeat. Put them in a group first."
              : null;
    const frequency = isSettlement || cannotRepeat ? '' : repeat;
    /** One title for the heading and the dialog's aria-label alike. */
    const title = isIncome ? 'Money received' : 'New expense';

    const handleKindChange = (next: EntryKind) => {
        setEntryKind(next);
        if (next === 'income') {
            // Money received has no receipt to itemize, and the settlement
            // checkbox is hidden — clear it so a stale tick can't send the
            // contradictory kind=income + is_settlement=true the server 400s.
            if (splitType === 'ITEMIZED') setSplitType('EQUAL');
            setIsSettlement(false);
            // A receipt scanned in expense mode describes a bill this entry no
            // longer is — drop the receipt path, the scanned-items preview and
            // the itemized lines so none of it rides into the income payload.
            setReceiptImagePath(null);
            setScannedItems([]);
            setScannedReceiptTotal(null);
            setOcrWarningDismissed(false);
            itemizedExpense.setItemizedItems([]);
            itemizedExpense.setTaxAmount('');
            itemizedExpense.setTipAmount('');
        }
    };

    const handleScannedItems = (items: { description: string, price: number }[], receiptPath?: string, taxCents?: number | null, tipCents?: number | null, totalCents?: number | null) => {
        setScannedItems(items);
        if (receiptPath) setReceiptImagePath(receiptPath);
        setScannedReceiptTotal(totalCents != null && totalCents > 0 ? totalCents : null);
        setOcrWarningDismissed(false);
        setShowScanner(false);

        const newItems = items.map(item => ({
            description: item.description,
            price: item.price,
            is_tax_tip: false,
            assignments: []
        }));

        itemizedExpense.setItemizedItems(newItems);
        itemizedExpense.setTaxAmount(taxCents != null && taxCents > 0 ? (taxCents / 100).toFixed(2) : '');
        itemizedExpense.setTipAmount(tipCents != null && tipCents > 0 ? (tipCents / 100).toFixed(2) : '');

        setSplitType('ITEMIZED');

        if (totalCents != null && totalCents > 0) {
            setAmount((totalCents / 100).toFixed(2));
        } else {
            const itemTotal = newItems.reduce((acc, item) => acc + item.price, 0);
            setAmount(((itemTotal + (taxCents ?? 0) + (tipCents ?? 0)) / 100).toFixed(2));
        }
        // Only a placeholder: a name typed before scanning is the user's, and
        // the scan has nothing better to offer.
        setDescription(prev => (prev.trim() ? prev : "Receipt Scan"));
    };

    const handleBackdropClick = (e: React.MouseEvent) => {
        if (e.target === e.currentTarget) {
            onClose();
        }
    };

    const dialogRef = useModalDialog<HTMLDivElement>(onClose);

    if (!isOpen) return null;

    const getAllParticipants = (): Participant[] => {
        const participants: Participant[] = [];

        // Only include current user if selected
        if (currentUserSelected) {
            participants.push({ id: user!.id, name: 'You', isGuest: false });
        }

        selectedFriendIds.forEach(fid => {
            const friend = friends.find(f => f.id === fid);
            if (friend) {
                participants.push({ id: friend.id, name: friend.full_name, isGuest: false });
            } else if (selectedGroup) {
                // Group members may not be in the friends list
                const member = selectedGroup.members?.find(m => m.user_id === fid);
                if (member) {
                    participants.push({ id: member.user_id, name: member.full_name, isGuest: false });
                }
            }
        });

        selectedGuestIds.forEach(gid => {
            const guest = groupGuests.find(g => g.id === gid);
            if (guest) {
                participants.push({ id: guest.id, name: guest.name, isGuest: true });
            }
        });

        // Include expense guests (for non-group expenses)
        if (!selectedGroupId) {
            expenseGuests.forEach(eg => {
                participants.push({
                    id: 0, // Temporary ID, will use tempId for identification
                    name: eg.name,
                    isGuest: false,
                    isExpenseGuest: true,
                    tempId: eg.temp_id
                });
            });
        }

        return participants;
    };

    const getParticipantName = (p: Participant): string => {
        return getParticipantNameUtil(p, user?.id);
    };

    /**
     * Save an expense that repeats. Online only: the server decides when each
     * one is added, so there is nothing useful to queue.
     */
    const submitRepeating = async (
        every: Frequency,
        totalAmountCents: number,
        splits: SplitResult[],
    ) => {
        setIsSubmitting(true);
        try {
            if (!navigator.onLine) {
                throw new Error("You're offline. A repeating expense needs a connection to set up.");
            }
            await recurringApi.create({
                description,
                amount: totalAmountCents,
                currency,
                date: expenseDate,
                payer_id: payerId,
                payer_is_guest: payerIsGuest,
                group_id: selectedGroupId,
                split_type: splitType,
                splits,
                icon: selectedIcon,
                notes,
                kind: entryKind,
                frequency: every,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            });
            recordCurrencyUsage(currency);
            onExpenseAdded();
            onClose();
            resetForm();
        } catch (error) {
            setAlertDialog({
                isOpen: true,
                title: 'Error',
                message: getErrorMessage(error) ?? 'Failed to add expense',
                type: 'error'
            });
        } finally {
            setIsSubmitting(false);
        }
    };

    /**
     * The save itself, past validation. The total is a parameter rather than
     * re-read from the amount field so the adjust-total confirm can save the
     * summed figure in the same tap that accepts it.
     */
    const submitExpense = async (totalAmountCents: number, splits: SplitResult[]) => {
        // The last stop before every save path (plain, itemized, and the
        // adopt-the-sum confirm), so none of them can store a $0.00 entry.
        const savedTotal = splitType === 'ITEMIZED'
            ? assembleItemizedPayload(
                itemizedExpense.itemizedItems,
                itemizedExpense.taxAmount,
                itemizedExpense.tipAmount,
            ).totalCents
            : totalAmountCents;
        const amountError = totalAmountError(splitType, savedTotal);
        if (amountError) {
            setAlertDialog({
                isOpen: true,
                title: 'No amount',
                message: amountError,
                type: 'error'
            });
            return;
        }

        // is_settlement mirrors kind for servers that predate the enum.
        const payloadKind = isIncome ? 'income' : isSettlement ? 'settlement' : 'expense';

        if (frequency) {
            await submitRepeating(frequency, totalAmountCents, splits);
            return;
        }

        const payload: ExpensePayload = {
            description,
            amount: totalAmountCents,
            currency,
            date: expenseDate,
            payer_id: payerIsExpenseGuest ? 0 : payerId,
            payer_is_guest: payerIsGuest,
            payer_is_expense_guest: payerIsExpenseGuest,
            payer_temp_guest_id: payerTempGuestId,
            group_id: selectedGroupId,
            split_type: splitType,
            splits,
            icon: selectedIcon,
            receipt_image_path: receiptImagePath,
            notes: notes,
            kind: payloadKind,
            is_settlement: payloadKind === 'settlement'
        };

        // Add expense guests for non-group expenses
        if (!selectedGroupId && expenseGuests.length > 0) {
            payload.expense_guests = expenseGuests;
        }

        if (splitType === 'ITEMIZED') {
            const { items: allItems, totalCents: itemsTotal } = assembleItemizedPayload(
                itemizedExpense.itemizedItems,
                itemizedExpense.taxAmount,
                itemizedExpense.tipAmount,
            );

            const itemizedPayload: ExpensePayload = {
                description,
                amount: itemsTotal,
                currency,
                date: expenseDate,
                payer_id: payerIsExpenseGuest ? 0 : payerId,
                payer_is_guest: payerIsGuest,
                payer_is_expense_guest: payerIsExpenseGuest,
                payer_temp_guest_id: payerTempGuestId,
                group_id: selectedGroupId,
                split_type: 'ITEMIZED',
                items: allItems,
                splits,
                icon: selectedIcon,
                receipt_image_path: receiptImagePath,
                notes: notes,
                kind: payloadKind,
                is_settlement: payloadKind === 'settlement'
            };

            // Add expense guests for non-group expenses
            if (!selectedGroupId && expenseGuests.length > 0) {
                itemizedPayload.expense_guests = expenseGuests;
            }

            setIsSubmitting(true);
            try {
                const result = await offlineExpensesApi.create(itemizedPayload);

                if (result.success) {
                    recordCurrencyUsage(currency);
                    if (result.offline) {
                        console.log('Expense created offline and queued for sync');
                    }
                    onExpenseAdded();
                    onClose();
                    resetForm();
                } else {
                    setAlertDialog({
                        isOpen: true,
                        title: 'Error',
                        message: result.error || 'Failed to add expense',
                        type: 'error'
                    });
                }
            } finally {
                setIsSubmitting(false);
            }
            return;
        }

        setIsSubmitting(true);
        try {
            const result = await offlineExpensesApi.create(payload);

            if (result.success) {
                // Record currency usage for sorting
                recordCurrencyUsage(currency);

                // Show feedback if created offline
                if (result.offline) {
                    console.log('Expense created offline and queued for sync');
                }

                onExpenseAdded();
                onClose();
                // Reset state
                resetForm();
            } else {
                setAlertDialog({
                    isOpen: true,
                    title: 'Error',
                    message: result.error || 'Failed to add expense',
                    type: 'error'
                });
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        // Saving before the roster lands would post a group expense split
        // entirely to the submitter, because nobody else is selectable yet.
        if (rosterLoading || rosterFailed) {
            setAlertDialog({
                isOpen: true,
                title: rosterFailed ? "Couldn't load members" : 'Still loading members',
                message: rosterFailed
                    ? "This group's members haven't loaded, so the expense would be split to you alone. Try loading them again first."
                    : "Give the group's members a moment to load so you can choose who to split with.",
                type: 'error'
            });
            return;
        }

        const totalAmountCents = amountToCents(amount);
        const participants = getAllParticipants();

        // Calculate splits (assembleSplitsPayload filters out expense guests internally)
        const splitResult = assembleSplitsPayload(splitType, participants, splitDetails, totalAmountCents);
        if (splitResult.error) {
            // An EXACT mismatch is recoverable: the typed amounts are usually
            // the figures the user trusts, so offer to adopt their sum as the
            // total instead of dead-ending on the error.
            const adjustment = getExactTotalAdjustment(splitType, splitResult, totalAmountCents, currency);
            if (adjustment) {
                setAlertDialog({
                    isOpen: true,
                    title: adjustment.title,
                    message: adjustment.message,
                    type: 'confirm',
                    destructive: false,
                    confirmText: adjustment.confirmText,
                    cancelText: adjustment.cancelText,
                    onConfirm: () => {
                        // The field shows the adopted total too, so a failed
                        // save leaves the form stating the figure being saved.
                        setAmount(centsToDisplayAmount(adjustment.newTotalCents));
                        void submitExpense(adjustment.newTotalCents, splitResult.splits);
                    },
                });
                return;
            }
            setAlertDialog({
                isOpen: true,
                title: 'Invalid Split',
                message: splitResult.error,
                type: 'error'
            });
            return;
        }

        await submitExpense(totalAmountCents, splitResult.splits);
    };

    /**
     * Moving the expense to another group drops everyone already chosen: a
     * member of the old group is not a member of the new one, and leaving them
     * selected would build splits the server rejects.
     */
    const handleGroupChange = (groupId: number | null) => {
        if (groupId === selectedGroupId) return;
        setSelectedGroupId(groupId);
        setSelectedFriendIds([]);
        setSelectedGuestIds([]);
        setCurrentUserSelected(true);
        setSplitDetails({});
        setPayerId(user?.id || 0);
        setPayerIsGuest(false);
        setPayerIsExpenseGuest(false);
        setPayerTempGuestId(null);
        // Scanned lines survive the move; who was on them does not.
        // split_details is keyed by `user_{id}`/`guest_{id}` and user ids are
        // global, so a weight entered for someone in the old group would
        // silently reapply if they were assigned again here.
        itemizedExpense.setItemizedItems(prev =>
            prev.map(item => ({
                ...item,
                assignments: [],
                split_type: 'EQUAL' as const,
                split_details: undefined,
            }))
        );
    };

    const toggleFriend = (id: number) => {
        if (selectedFriendIds.includes(id)) {
            setSelectedFriendIds(selectedFriendIds.filter(fid => fid !== id));
            removeSplitDetail(`user_${id}`);
        } else {
            setSelectedFriendIds([...selectedFriendIds, id]);
        }
    };

    const toggleGuest = (id: number) => {
        if (selectedGuestIds.includes(id)) {
            setSelectedGuestIds(selectedGuestIds.filter(gid => gid !== id));
            removeSplitDetail(`guest_${id}`);
        } else {
            setSelectedGuestIds([...selectedGuestIds, id]);
        }
    };

    const getAvailableParticipants = (): Participant[] => {
        const participants: Participant[] = [];
        participants.push({ id: user!.id, name: 'You', isGuest: false });

        // If a group is selected, only show group members and guests
        if (selectedGroup) {
            // Add group members (excluding current user)
            selectedGroup.members?.forEach(m => {
                if (m.user_id !== user!.id) {
                    participants.push({ id: m.user_id, name: m.full_name, isGuest: false });
                }
            });
            // Add group guests
            groupGuests.forEach(g => {
                participants.push({ id: g.id, name: g.name, isGuest: true });
            });
        } else {
            // If no group selected, show all friends
            friends.forEach(f => {
                participants.push({ id: f.id, name: f.full_name, isGuest: false });
            });
            // Also include expense guests (for non-group expenses)
            expenseGuests.forEach(eg => {
                participants.push({
                    id: 0,
                    name: eg.name,
                    isGuest: false,
                    isExpenseGuest: true,
                    tempId: eg.temp_id
                });
            });
        }

        return participants;
    };

    const handleMainParticipantSelectorConfirm = (selectedParticipants: Participant[]) => {
        setSelectedFriendIds([]);
        setSelectedGuestIds([]);
        setCurrentUserSelected(false);

        selectedParticipants.forEach(p => {
            if (p.isGuest) {
                setSelectedGuestIds(prev => [...prev, p.id]);
            } else if (p.id === user?.id) {
                setCurrentUserSelected(true);
            } else {
                setSelectedFriendIds(prev => [...prev, p.id]);
            }
        });
        setShowParticipantSelector(false);
    };

    const handleParticipantSelectorConfirm = (itemIdx: number, selectedParticipants: Participant[]) => {
        itemizedExpense.updateItemAssignments(itemIdx, selectedParticipants.map(p => {
            if (p.isExpenseGuest && p.tempId) {
                // Expense guest - use temp_guest_id
                return {
                    user_id: undefined,
                    is_guest: false,
                    temp_guest_id: p.tempId
                };
            }
            return {
                user_id: p.id,
                is_guest: p.isGuest
            };
        }));
        itemizedExpense.setEditingItemIndex(null);
    };

    const getSelectedParticipantsDisplay = (): string => {
        const expenseGuestCount = selectedGroupId ? 0 : expenseGuests.length;
        const total = selectedFriendIds.length + selectedGuestIds.length + expenseGuestCount;
        const totalWithCurrentUser = total + (currentUserSelected ? 1 : 0);

        if (totalWithCurrentUser === 0) return 'Select people';

        // If only current user selected
        if (totalWithCurrentUser === 1 && currentUserSelected) return 'You';

        // If current user not selected
        if (!currentUserSelected) {
            if (total === 1) {
                const friend = friends.find(f => selectedFriendIds.includes(f.id));
                if (friend) return friend.full_name;
                const guest = groupGuests.find(g => selectedGuestIds.includes(g.id));
                if (guest) return guest.name;
                if (expenseGuests.length === 1) return expenseGuests[0].name;
            }
            return `${total} people selected`;
        }

        // If current user is selected plus others
        if (total === 1) {
            const friend = friends.find(f => selectedFriendIds.includes(f.id));
            if (friend) return `You and ${friend.full_name}`;
            const guest = groupGuests.find(g => selectedGuestIds.includes(g.id));
            if (guest) return `You and ${guest.name}`;
            if (expenseGuests.length === 1) return `You and ${expenseGuests[0].name}`;
        }
        return `You and ${total} other${total === 1 ? '' : 's'}`;
    };

    const getPotentialPayers = (): Participant[] => {
        // If a group is selected, any member/guest of the group can be the payer
        if (selectedGroup) {
            const participants = getAvailableParticipants();
            // Sort: "You" first, then alphabetically
            return participants.sort((a, b) => {
                if (a.id === user!.id && !a.isGuest) return -1;
                if (b.id === user!.id && !b.isGuest) return 1;
                return a.name.localeCompare(b.name);
            });
        }

        // For non-group expenses, include current user, friends, and expense guests
        const payers: Participant[] = [];
        payers.push({ id: user!.id, name: 'You', isGuest: false });

        const friendPayers: Participant[] = [];
        selectedFriendIds.forEach(fid => {
            const friend = friends.find(f => f.id === fid);
            if (friend) {
                friendPayers.push({ id: friend.id, name: friend.full_name, isGuest: false });
            }
        });

        // Sort friends alphabetically
        friendPayers.sort((a, b) => a.name.localeCompare(b.name));

        // Add expense guests as potential payers
        const expenseGuestPayers: Participant[] = expenseGuests.map(eg => ({
            id: 0,
            name: eg.name,
            isGuest: false,
            isExpenseGuest: true,
            tempId: eg.temp_id
        }));
        expenseGuestPayers.sort((a, b) => a.name.localeCompare(b.name));

        return [...payers, ...friendPayers, ...expenseGuestPayers];
    };

    return (
        <div
            className="fixed inset-0 bg-black/55 z-40 flex items-end md:items-center justify-center font-sans"
            onClick={handleBackdropClick}
        >
            {showScanner && (
                <ReceiptScanner
                    onItemsDetected={handleScannedItems}
                    onClose={() => setShowScanner(false)}
                />
            )}
            {showParticipantSelector && (
                <ParticipantSelector
                    isOpen={true}
                    onClose={() => setShowParticipantSelector(false)}
                    participants={getAvailableParticipants()}
                    selectedParticipants={getAllParticipants()}
                    onConfirm={handleMainParticipantSelectorConfirm}
                    itemDescription="Select people for this expense"
                />
            )}
            {itemizedExpense.editingItemIndex !== null && (
                <ParticipantSelector
                    isOpen={true}
                    onClose={() => itemizedExpense.setEditingItemIndex(null)}
                    participants={getAllParticipants()}
                    selectedParticipants={getAllParticipants().filter(p => {
                        const item = itemizedExpense.itemizedItems[itemizedExpense.editingItemIndex!];
                        if (!item) return false;
                        // Check for expense guest by tempId
                        if (p.isExpenseGuest && p.tempId) {
                            return item.assignments.some(a => a.temp_guest_id === p.tempId);
                        }
                        // Check for regular user or group guest
                        return item.assignments.some(a => a.user_id === p.id && a.is_guest === p.isGuest);
                    })}
                    onConfirm={(selected) => handleParticipantSelectorConfirm(itemizedExpense.editingItemIndex!, selected)}
                    itemDescription={itemizedExpense.itemizedItems[itemizedExpense.editingItemIndex]?.description || ''}
                />
            )}
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                className="bg-sw-surface text-sw-text w-full md:w-[448px] max-h-[92vh] rounded-t-sw-sheet md:rounded-sw-card-lg shadow-[0_-12px_40px_rgba(0,0,0,.45)] md:shadow-[0_0_0_1px_var(--sw-line)] overflow-hidden flex flex-col"
            >
                <div className="sticky top-0 bg-sw-surface z-10 px-4 sm:px-5 py-3.5 border-b border-sw-line flex items-center gap-3">
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className="text-sw-muted hover:text-sw-text flex-none"
                    >
                        <X size={22} />
                    </button>
                    <h2 className="text-base font-medium text-sw-text">
                        {title}
                    </h2>
                    {!isIncome && (
                        <button
                            type="button"
                            onClick={() => setShowScanner(true)}
                            aria-label="Scan a receipt"
                            className="ml-auto text-sm text-sw-accent border border-sw-accent px-3 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--sw-accent)_12%,transparent)] min-h-9 flex items-center gap-2"
                        >
                            <Scan size={18} />
                            Scan
                        </button>
                    )}
                </div>

                {/*
                  * Which way the money moved. The one-line caption is what
                  * tells the two apart at a glance — static rather than a
                  * tooltip, since there is nothing to hover on a phone.
                  */}
                <div className="px-4 sm:px-5 pt-3 bg-sw-surface flex-none">
                    <SegmentedControl
                        label="Entry type"
                        options={[
                            { value: 'expense', label: 'Expense' },
                            { value: 'income', label: 'Money received' },
                        ]}
                        value={entryKind}
                        onChange={handleKindChange}
                        fill
                    />
                    <p className="text-[12.5px] text-sw-dim mt-1.5">
                        {isIncome
                            ? 'One person is holding money the others have a share of — a refund, returned deposit, winnings.'
                            : 'One person paid for something; the others owe them their share.'}
                    </p>
                </div>

                {/*
                  * The amount hero, pinned above the scrolling form so the
                  * figure stays visible while the rest of the form moves.
                  * Itemized totals are derived from the items, so there is
                  * nothing to type.
                  */}
                {splitType !== 'ITEMIZED' && (
                    <div className="pt-4 pb-1 bg-sw-surface flex-none">
                        <AmountField
                            value={amount}
                            onChange={setAmount}
                            currency={currency}
                        />
                    </div>
                )}
                <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
                    <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
                        {scannedItems.length > 0 && (
                            <div className="mb-4 bg-sw-sunk p-3 rounded text-sm">
                                <p className="font-semibold mb-1 text-sw-text">Scanned Items:</p>
                                <ul className="list-disc pl-4 text-sw-muted">
                                    {scannedItems.map((item, idx) => (
                                        <li key={idx}>{item.description}: ${(item.price / 100).toFixed(2)}</li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {groups.length > 0 && (
                            <div className="mb-4">
                                <label htmlFor="group-select" className="block text-sw-muted text-sm font-bold mb-2">Group (optional):</label>
                                <select
                                    id="group-select"
                                    value={selectedGroupId || ''}
                                    onChange={(e) => handleGroupChange(e.target.value ? parseInt(e.target.value) : null)}
                                    className="w-full px-2.5 py-2 rounded-lg border border-sw-line bg-sw-sunk text-sw-text focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                >
                                    <option value="">No group</option>
                                    {groups.map(g => (
                                        <option key={g.id} value={g.id}>{g.name}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="mb-4">
                            <label htmlFor="description-input" className="block text-sw-muted text-sm font-bold mb-2">Description:</label>
                            <div className="flex items-center gap-2">
                                <IconSelector
                                    selectedIcon={selectedIcon}
                                    onIconSelect={setSelectedIcon}
                                />
                                <input
                                    id="description-input"
                                    type="text"
                                    placeholder="Enter a description"
                                    className="flex-1 border-b border-sw-line py-2 focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2 bg-sw-surface text-sw-text placeholder:text-sw-dim"
                                    value={description}
                                    onChange={e => setDescription(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        {/*
                          * Non-itemized amounts are typed in the hero above
                          * this form, so only the currency lives here.
                          * Itemized totals are derived and shown read-only.
                          */}
                        <div className="mb-4 flex items-center gap-2">
                            <label className="text-sm text-sw-muted" htmlFor="currency-select">
                                Currency
                            </label>
                            <select
                                id="currency-select"
                                aria-label="Currency"
                                value={currency}
                                onChange={(e) => handleCurrencyChange(e.target.value)}
                                className="px-2.5 py-2 rounded-lg border border-sw-line bg-sw-sunk text-sw-text focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                            >
                                {sortedCurrencies.map(c => (
                                    <option key={c.code} value={c.code}>
                                        {formatCurrencyDisplay(c.code)}
                                    </option>
                                ))}
                            </select>

                            {splitType === 'ITEMIZED' && (
                                <span className="ml-auto text-sm text-sw-muted">
                                    Total{' '}
                                    <span className="sw-num text-sw-text">
                                        {calculateItemizedTotal(itemizedExpense.itemizedItems, itemizedExpense.taxAmount, itemizedExpense.tipAmount)}
                                    </span>
                                </span>
                            )}
                        </div>

                        <div className="mb-4">
                            <label htmlFor="date-input" className="block text-sw-muted text-sm font-bold mb-2">Date:</label>
                            <input
                                id="date-input"
                                type="date"
                                className="w-full border-b border-sw-line py-2 focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2 bg-sw-surface text-sw-text"
                                value={expenseDate}
                                onChange={(e) => setExpenseDate(e.target.value)}
                                required
                            />
                        </div>

                        {/* A settlement is one payment, so it has nothing to repeat. */}
                        {!isSettlement && (
                            <div className="mb-4">
                                <label htmlFor="repeat-select" className="block text-sw-muted text-sm font-bold mb-2">Repeats:</label>
                                <select
                                    id="repeat-select"
                                    value={frequency}
                                    onChange={(e) => setRepeat(e.target.value as Frequency | '')}
                                    disabled={cannotRepeat !== null}
                                    aria-describedby="repeat-note"
                                    className="w-full px-2.5 py-2 rounded-lg border border-sw-line bg-sw-sunk text-sw-text focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2 disabled:opacity-45"
                                >
                                    <option value="">Doesn't repeat</option>
                                    {FREQUENCY_OPTIONS.map(option => (
                                        <option key={option.value} value={option.value}>{option.label}</option>
                                    ))}
                                </select>
                                <p id="repeat-note" className="text-[12.5px] text-sw-dim mt-1.5 empty:hidden">
                                    {cannotRepeat ??
                                        (frequency && expenseDate
                                            ? repeatPreview(expenseDate, frequency, formatDateForInput())
                                            : '')}
                                </p>
                            </div>
                        )}

                        <div className="mb-4">
                            <label htmlFor="notes-input" className="block text-sw-muted text-sm font-bold mb-2">Notes:</label>
                            <textarea
                                id="notes-input"
                                className="w-full border rounded-lg p-2 text-sm focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2 bg-sw-sunk border-sw-line text-sw-text placeholder:text-sw-dim"
                                placeholder="Add notes (optional)"
                                rows={2}
                                value={notes}
                                onChange={(e) => setNotes(e.target.value)}
                            />
                        </div>

                        {/* A settlement is a payment; money received is not one. */}
                        {!isIncome && (
                            <div className="mb-4">
                                <label className="flex items-center gap-2 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={isSettlement}
                                        onChange={(e) => setIsSettlement(e.target.checked)}
                                        className="w-4 h-4 rounded accent-[var(--sw-accent)] bg-sw-sunk border-sw-line"
                                    />
                                    <span className="text-sm text-sw-muted">This is a settlement (payment)</span>
                                </label>
                            </div>
                        )}

                        <div className="mb-4">
                            <label className="block text-sw-muted text-sm font-bold mb-2">Participants:</label>
                            {rosterLoading ? (
                                <div className="text-sm text-sw-dim italic py-2">
                                    Loading members…
                                </div>
                            ) : rosterFailed ? (
                                <div className="text-sm text-sw-dim py-2 flex flex-wrap items-center gap-2">
                                    <span className="italic">Couldn't load this group's members.</span>
                                    <button
                                        type="button"
                                        onClick={() => setDetailAttempt(n => n + 1)}
                                        className="underline text-sw-accent min-h-[44px]"
                                    >
                                        Try again
                                    </button>
                                </div>
                            ) : getAvailableParticipants().length === 1 ? (
                                <div className="text-sm text-sw-dim italic py-2">
                                    {selectedGroup ? 'No other members in this group' : 'Add friends or select a group with members to split expenses'}
                                </div>
                            ) : getAvailableParticipants().length > 6 ? (
                                <button
                                    type="button"
                                    onClick={() => setShowParticipantSelector(true)}
                                    className="w-full px-4 py-3 rounded-lg border border-sw-line bg-sw-sunk text-sw-muted hover:bg-sw-raise text-left flex items-center justify-between min-h-[44px]"
                                >
                                    <span className="text-sm">{getSelectedParticipantsDisplay()}</span>
                                    <svg className="w-5 h-5 text-sw-dim" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" stroke="currentColor">
                                        <path d="M9 5l7 7-7 7"></path>
                                    </svg>
                                </button>
                            ) : (
                                <div className="flex flex-wrap gap-2">
                                    {getAvailableParticipants()
                                        .filter(p => !p.isExpenseGuest) // Expense guests shown separately
                                        .sort((a, b) => {
                                            // "You" always first
                                            if (a.name === 'You') return -1;
                                            if (b.name === 'You') return 1;
                                            return a.name.localeCompare(b.name);
                                        })
                                        .map(participant => {
                                            const key = participant.isGuest ? `guest-${participant.id}` : `friend-${participant.id}`;
                                            const isCurrentUser = participant.id === user?.id && !participant.isGuest;
                                            const isSelected = isCurrentUser
                                                ? currentUserSelected
                                                : participant.isGuest
                                                    ? selectedGuestIds.includes(participant.id)
                                                    : selectedFriendIds.includes(participant.id);
                                            const toggleFn = isCurrentUser
                                                ? () => setCurrentUserSelected(!currentUserSelected)
                                                : participant.isGuest
                                                    ? () => toggleGuest(participant.id)
                                                    : () => toggleFriend(participant.id);

                                            return (
                                                <button
                                                    key={key}
                                                    type="button"
                                                    onClick={toggleFn}
                                                    aria-pressed={isSelected}
                                                    className={`px-4 py-2 rounded-full text-sm border min-h-[44px] transition-all duration-200 ${isSelected
                                                        // Selection is an accent state, not a
                                                        // money one — guests differ by fill
                                                        // weight, staying in the accent family.
                                                        ? participant.isGuest
                                                            ? 'bg-sw-accent-soft border-sw-accent text-sw-accent'
                                                            : 'bg-sw-accent-ghost border-sw-accent text-sw-accent'
                                                        : 'bg-sw-sunk border-sw-line text-sw-muted'
                                                        }`}
                                                >
                                                    {participant.name}
                                                </button>
                                            );
                                        })}
                                </div>
                            )}
                        </div>

                        {/* Expense Guests Section - Only for non-group expenses */}
                        {!selectedGroupId && (
                            <div className="mb-4">
                                <label className="block text-sw-muted text-sm font-bold mb-2">
                                    Add Guests
                                    <span className="font-normal text-sw-dim ml-1">(people not on Splitwiser)</span>
                                </label>

                                {/* Guest input */}
                                <div className="flex gap-2 mb-2">
                                    <input
                                        type="text"
                                        placeholder="Guest name"
                                        value={newGuestName}
                                        onChange={(e) => setNewGuestName(e.target.value)}
                                        onKeyPress={(e) => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                addExpenseGuest();
                                            }
                                        }}
                                        className="flex-1 border-b border-sw-line py-2 focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2 bg-sw-surface text-sw-text placeholder:text-sw-dim"
                                    />
                                    <Button
                                        variant="secondary"
                                        onClick={addExpenseGuest}
                                        disabled={!newGuestName.trim()}
                                        className="min-h-[44px]"
                                    >
                                        Add
                                    </Button>
                                </div>

                                {/* List of added expense guests */}
                                {expenseGuests.length > 0 && (
                                    <div className="flex flex-wrap gap-2">
                                        {expenseGuests.map(guest => (
                                            <div
                                                key={guest.temp_id}
                                                className="flex items-center gap-1 px-3 py-2 rounded-full text-sm bg-sw-accent-ghost text-sw-accent shadow-[0_0_0_1px_var(--sw-accent)]"
                                            >
                                                <span>{guest.name}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => removeExpenseGuest(guest.temp_id)}
                                                    className="ml-1 opacity-70 hover:opacity-100 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                                    aria-label={`Remove ${guest.name}`}
                                                >
                                                    <X size={14} />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {getPotentialPayers().length > 1 && (
                            <div className="mb-4">
                                <label htmlFor="payer-select" className="block text-sw-muted text-sm font-bold mb-2">
                                    {isIncome ? 'Received by:' : 'Paid by:'}
                                </label>
                                <select
                                    id="payer-select"
                                    value={
                                        payerIsExpenseGuest && payerTempGuestId
                                            ? `expense_guest_${payerTempGuestId}`
                                            : payerIsGuest
                                                ? `guest_${payerId}`
                                                : `user_${payerId}`
                                    }
                                    onChange={(e) => {
                                        const value = e.target.value;
                                        if (value.startsWith('expense_guest_')) {
                                            const tempId = value.replace('expense_guest_', '');
                                            setPayerIsExpenseGuest(true);
                                            setPayerTempGuestId(tempId);
                                            setPayerIsGuest(false);
                                            setPayerId(0);
                                        } else {
                                            const [type, id] = value.split('_');
                                            setPayerId(parseInt(id));
                                            setPayerIsGuest(type === 'guest');
                                            setPayerIsExpenseGuest(false);
                                            setPayerTempGuestId(null);
                                        }
                                    }}
                                    className="w-full px-2.5 py-2 rounded-lg border border-sw-line bg-sw-sunk text-sw-text focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                >
                                    {getPotentialPayers().map(p => {
                                        const key = p.isExpenseGuest && p.tempId
                                            ? `expense_guest_${p.tempId}`
                                            : p.isGuest
                                                ? `guest_${p.id}`
                                                : `user_${p.id}`;
                                        return (
                                            <option key={key} value={key}>
                                                {p.name}
                                            </option>
                                        );
                                    })}
                                </select>
                            </div>
                        )}

                        <div className="mb-4">
                            <label className="block text-sw-muted text-sm font-bold mb-2">Split by:</label>
                            <ExpenseSplitTypeSelector
                                value={splitType}
                                onChange={setSplitType}
                                allowItemized={!isIncome}
                            />

                            {splitType === 'ITEMIZED' && (
                                <div className="bg-sw-sunk p-3 rounded">
                                    <div className="flex justify-between items-center mb-3">
                                        <p className="font-semibold text-sm text-sw-text">Assign Items</p>
                                        <div className="flex gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setShowScanner(true)}
                                                className="text-sm text-sw-accent hover:text-sw-text px-3 py-2 min-h-[44px]"
                                            >
                                                + Scan
                                            </button>
                                            <button
                                                type="button"
                                                onClick={itemizedExpense.openAddItemModal}
                                                className="text-sm text-sw-accent hover:text-sw-text px-3 py-2 min-h-[44px]"
                                            >
                                                + Add
                                            </button>
                                        </div>
                                    </div>

                                    {/* OCR Validation Warning */}
                                    {ocrValidationWarning && (
                                        <Notice tone="error" className="mb-3">
                                            <span className="flex items-start gap-2">
                                                <span className="flex-1">
                                                    <span className="font-medium block">
                                                        {receiptReconciliation?.status === 'under'
                                                            ? 'Some items may be missing'
                                                            : 'Items come to more than the receipt'}
                                                    </span>
                                                    <span className="block mt-1">{ocrValidationWarning}</span>
                                                    <span className="block mt-1">
                                                        {receiptReconciliation?.status === 'under'
                                                            ? 'Please review and add any missing items manually using the "Add item" button.'
                                                            : 'Please check the prices for a misread or duplicated line.'}
                                                    </span>
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setOcrWarningDismissed(true)}
                                                    aria-label="Dismiss warning"
                                                    className="flex-none opacity-70 hover:opacity-100 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                                >
                                                    <X size={14} />
                                                </button>
                                            </span>
                                        </Notice>
                                    )}

                                    <ExpenseItemList
                                        items={itemizedExpense.itemizedItems}
                                        participants={getAllParticipants()}
                                        onToggleAssignment={itemizedExpense.toggleItemAssignment}
                                        onRemoveItem={itemizedExpense.removeItem}
                                        onOpenSelector={itemizedExpense.setEditingItemIndex}
                                        onChangeSplitType={itemizedExpense.changeSplitType}
                                        onUpdateSplitDetail={itemizedExpense.updateSplitDetail}
                                        getParticipantName={getParticipantName}
                                        currentUserId={user?.id}
                                    />

                                    <div className="mt-3 pt-3 border-t border-sw-line space-y-3">
                                        {/* Tax Input */}
                                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                            <span className="text-sm text-sw-dim">Tax (split proportionally)</span>
                                            <div className="flex items-center">
                                                <span className="text-sm mr-2 text-sw-muted">{currency}</span>
                                                <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    placeholder="0.00"
                                                    step="0.01"
                                                    className="w-28 sm:w-24 border border-sw-line rounded p-2 text-sm text-right min-h-[44px] bg-sw-surface text-sw-text"
                                                    aria-label="Tax"
                                                    value={itemizedExpense.taxAmount}
                                                    onChange={(e) => itemizedExpense.setTaxAmount(e.target.value)}
                                                />
                                            </div>
                                        </div>

                                        {/* Tip Input with percentage buttons */}
                                        <div className="flex flex-col gap-2">
                                            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                                <span className="text-sm text-sw-dim">Tip (split proportionally)</span>
                                                <div className="flex items-center">
                                                    <span className="text-sm mr-2 text-sw-muted">{currency}</span>
                                                    <input
                                                        type="text"
                                                        inputMode="decimal"
                                                        placeholder="0.00"
                                                        step="0.01"
                                                        className="w-28 sm:w-24 border border-sw-line rounded p-2 text-sm text-right min-h-[44px] bg-sw-surface text-sw-text"
                                                        aria-label="Tip"
                                                        value={itemizedExpense.tipAmount}
                                                        onChange={(e) => itemizedExpense.setTipAmount(e.target.value)}
                                                    />
                                                </div>
                                            </div>
                                            <div className="flex gap-2 justify-end">
                                                {[15, 18, 20].map(percent => (
                                                    <button
                                                        key={percent}
                                                        type="button"
                                                        onClick={() => itemizedExpense.setTipFromPercentage(percent)}
                                                        className="px-3 py-1 text-xs text-sw-accent border border-sw-accent rounded-md hover:bg-[color-mix(in_srgb,var(--sw-accent)_12%,transparent)] transition-colors"
                                                    >
                                                        {percent}%
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="mt-3 flex justify-between items-baseline pt-3 border-t border-sw-line">
                                        <span className="text-[12.5px] text-sw-muted">Total</span>
                                        <span className="sw-display text-base">
                                            {currency} {calculateItemizedTotal(itemizedExpense.itemizedItems, itemizedExpense.taxAmount, itemizedExpense.tipAmount)}
                                        </span>
                                    </div>
                                </div>
                            )}

                            {splitType !== 'EQUAL' && splitType !== 'ITEMIZED' && (
                                <SplitDetailsInput
                                    splitType={splitType}
                                    participants={getAllParticipants()}
                                    splitDetails={splitDetails}
                                    onChange={handleSplitDetailChange}
                                    currency={currency}
                                    getParticipantName={getParticipantName}
                                />
                            )}
                        </div>
                    </div>

                    <div className="sticky bottom-0 bg-sw-surface border-t border-sw-line p-4 sm:p-5 flex justify-end gap-2">
                        <Button variant="ghost" onClick={onClose} disabled={isSubmitting} className="min-h-[44px]">
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            variant="primary"
                            disabled={isSubmitting || rosterLoading || rosterFailed}
                            className="min-h-[44px]"
                            icon={
                                isSubmitting ? (
                                    <span className="animate-spin rounded-full h-3.5 w-3.5 border-2 border-sw-line border-t-sw-accent" />
                                ) : undefined
                            }
                        >
                            {isSubmitting ? 'Saving…' : 'Save'}
                        </Button>
                    </div>
                </form>

                {/* Add Item Modal */}
                <AddItemModal
                    isOpen={itemizedExpense.showAddItemModal}
                    onClose={itemizedExpense.closeAddItemModal}
                    onAdd={itemizedExpense.addManualItem}
                />

                {/* Alert Dialog */}
                <AlertDialog
                    isOpen={alertDialog.isOpen}
                    onClose={() => setAlertDialog({ ...alertDialog, isOpen: false })}
                    onConfirm={alertDialog.onConfirm}
                    title={alertDialog.title}
                    message={alertDialog.message}
                    type={alertDialog.type}
                    destructive={alertDialog.destructive}
                    confirmText={alertDialog.confirmText}
                    cancelText={alertDialog.cancelText}
                />
            </div>
        </div>
    );
};

export default AddExpenseModal;
