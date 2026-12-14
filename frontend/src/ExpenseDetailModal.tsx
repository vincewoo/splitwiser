import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    CaretRight,
    Check,
    Info,
    Plus,
    Receipt,
    Warning,
} from '@phosphor-icons/react';
import ParticipantSelector from './ParticipantSelector';
import ExpenseSplitTypeSelector from './components/expense/ExpenseSplitTypeSelector';
import ExpenseItemList from './components/expense/ExpenseItemList';
import SplitDetailsInput from './components/expense/SplitDetailsInput';
import IconSelector from './components/expense/IconSelector';
import AddItemModal from './components/AddItemModal';
import AlertDialog from './components/AlertDialog';
import ReceiptViewer from './components/ReceiptViewer';
import { useItemizedExpense } from './hooks/useItemizedExpense';
import { useSplitDetails } from './hooks/useSplitDetails';
import type {
    ExpenseWithSplits,
    GroupMember,
    GuestMember,
    Participant,
    SplitType,
    ExpensePayload,
    ExpenseGuestCreate
} from './types/expense';
import {
    getParticipantName as getParticipantNameUtil
} from './utils/participantHelpers';
import {
    calculateItemizedTotal,
    calculatePersonItemBreakdown
} from './utils/expenseCalculations';
import type { SplitResult } from './utils/expenseCalculations';
import { getUnassignedItemsWarning, unassignedItemsNote } from './utils/unassignedItems';
import { getExactTotalAdjustment } from './utils/exactTotalAdjustment';
import {
    extractParticipantKeysFromExpense,
    extractSplitDetailsFromExpense,
    extractItemizedDataFromExpense,
    assembleItemizedPayload,
    assembleSplitsPayload,
    amountToCents,
    centsToDisplayAmount,
    totalAmountError,
    assignmentIsParticipant,
} from './utils/expenseTransformations';
import type { Friend } from './types/friend';
import { expenseKind, isIncome } from './utils/expenseKind';
import type { ExpenseKind } from './utils/expenseKind';
import { formatMoney, formatDate, formatItemPercent, splitMethodLabel } from './utils/formatters';
import { CURRENCIES } from './utils/currencyHelpers';
import { expensesApi } from './services/api';
import { offlineExpensesApi } from './services/offlineApi';
import { useSync } from './contexts/SyncContext';
import { Button, Card, Money, Notice, TagPill } from './components/ui';
import { CONTROL_CLASS, CONTROL_CLASS_UNSIZED } from './components/ui/controlClass';
import { useModalDialog } from './hooks/useModalDialog';

/** The label above each field in the edit form. */
const LABEL_CLASS = 'block text-[12.5px] text-sw-muted mb-1.5';

/** The section heading in view mode ("Items", "Receipt", "Split breakdown"). */
const SECTION_CLASS =
    'text-[11px] uppercase tracking-[0.09em] text-sw-dim mb-3';

/** The small right-aligned money inputs for tax and tip. */
const MONEY_INPUT_CLASS =
    'w-28 sm:w-24 px-2.5 py-2 text-sm text-right sw-num rounded-sw-row bg-sw-sunk text-sw-text border border-sw-line placeholder:text-sw-dim min-h-[44px] focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2';

/** A togglable person in the participants row. */
const participantPillClass = (selected: boolean) =>
    `px-4 py-2 rounded-full text-sm min-h-[44px] cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2 ${
        selected
            ? 'bg-sw-accent-ghost text-sw-accent shadow-[0_0_0_1px_var(--sw-accent)]'
            : 'bg-sw-sunk text-sw-muted shadow-[0_0_0_1px_var(--sw-line)] hover:text-sw-text'
    }`;

interface ExpenseDetailModalProps {
    isOpen: boolean;
    onClose: () => void;
    expenseId: number | null;
    onExpenseUpdated: () => void;
    onExpenseDeleted: () => void;
    groupMembers: GroupMember[];
    groupGuests: GuestMember[];
    /** Who a non-group expense can be split with, besides those already on it. */
    friends?: Friend[];
    currentUserId: number;
    shareLinkId?: string;
    readOnly?: boolean;
    groupDefaultCurrency?: string;
    /**
     * What the dialog opens on: the details (default), the edit form, or the
     * delete confirmation. A caller whose button says "Edit" or "Delete"
     * passes the matching mode, so one press does what it says. Opened
     * straight into a mode, Cancel closes the dialog rather than dropping to
     * a details view the caller never asked for.
     */
    initialMode?: ExpenseDetailMode;
}

export type ExpenseDetailMode = 'view' | 'edit' | 'delete';

const ExpenseDetailModal: React.FC<ExpenseDetailModalProps> = ({
    isOpen,
    onClose,
    expenseId,
    onExpenseUpdated,
    onExpenseDeleted,
    groupMembers,
    groupGuests,
    friends = [],
    currentUserId,
    shareLinkId,
    readOnly = false,
    groupDefaultCurrency,
    initialMode = 'view',
}) => {
    const { isOnline: _isOnline } = useSync();
    const navigate = useNavigate();
    const [expense, setExpense] = useState<ExpenseWithSplits | null>(null);
    // Guests added while editing a non-group expense. Like the create form's,
    // they are named by a temp id until the save creates them.
    const [addedGuests, setAddedGuests] = useState<ExpenseGuestCreate[]>([]);
    const [newGuestName, setNewGuestName] = useState('');

    // The registered people this expense can be split between. A group
    // expense draws them from the group. A non-group expense has no group, so
    // it offers you, your friends, and everyone already on it — without the
    // last, a non-friend seated by a closed tab would drop off the bill.
    const people: Array<{ user_id: number; full_name: string }> =
        expense && expense.group_id === null
            ? [
                { user_id: currentUserId, full_name: 'You' },
                ...friends.map(f => ({ user_id: f.id, full_name: f.full_name })),
                ...expense.splits
                    .filter(s => !s.is_guest)
                    .map(s => ({ user_id: s.user_id, full_name: s.user_name })),
            ].filter((p, i, all) => all.findIndex(q => q.user_id === p.user_id) === i)
            : groupMembers;
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isEditing, setIsEditing] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    // Edit form state
    const [description, setDescription] = useState('');
    const [amount, setAmount] = useState('');
    const [currency, setCurrency] = useState('USD');
    const [notes, setNotes] = useState('');
    /**
     * Round-tripped on edit rather than rebuilt: the form has no
     * expense/income toggle, so whatever kind the row was, it stays.
     */
    const [kind, setKind] = useState<ExpenseKind>('expense');
    const [expenseDate, setExpenseDate] = useState('');
    const [payerId, setPayerId] = useState<number>(0);
    const [payerIsGuest, setPayerIsGuest] = useState(false);
    const [splitType, setSplitType] = useState<SplitType>('EQUAL');
    const [selectedParticipantKeys, setSelectedParticipantKeys] = useState<string[]>([]);
    const [showParticipantSelector, setShowParticipantSelector] = useState(false);
    const [selectedIcon, setSelectedIcon] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [showExchangeRateInfo, setShowExchangeRateInfo] = useState(false);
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

    // Quick settle state
    const [settlingGuestId, setSettlingGuestId] = useState<number | null>(null);

    // Use custom hooks
    const itemizedExpense = useItemizedExpense();
    const { splitDetails, setSplitDetails, handleSplitDetailChange, switchSplitType } = useSplitDetails();
    // Each split type keeps its own figures: $50 must not reappear as 50%.
    const changeSplitType = (next: SplitType) => {
        switchSplitType(splitType, next);
        setSplitType(next);
    };

    // Toggle expense guest paid status
    const toggleExpenseGuestPaid = async (guestId: number, paid: boolean) => {
        if (!expense || settlingGuestId !== null) return;

        setSettlingGuestId(guestId);
        try {
            const updatedGuest = await expensesApi.toggleExpenseGuestPaid(expense.id, guestId, paid);
            // Update the expense state with the new guest data
            setExpense(prev => {
                if (!prev || !prev.expense_guests) return prev;
                return {
                    ...prev,
                    expense_guests: prev.expense_guests.map(g =>
                        g.id === guestId ? { ...g, paid: updatedGuest.paid, paid_at: updatedGuest.paid_at } : g
                    )
                };
            });
        } catch (err) {
            console.error('Failed to update guest paid status:', err);
            setAlertDialog({
                isOpen: true,
                title: 'Error',
                message: 'Failed to update payment status',
                type: 'error'
            });
        } finally {
            setSettlingGuestId(null);
        }
    };

    useEffect(() => {
        if (isOpen && expenseId) {
            fetchExpense();
        }
    }, [isOpen, expenseId]);

    // Each opening starts on the mode asked for. Read-only viewers only ever
    // see the details, whatever the caller passed.
    const openedInto: ExpenseDetailMode = readOnly ? 'view' : initialMode;
    useEffect(() => {
        if (isOpen) {
            setIsEditing(openedInto === 'edit');
            setShowDeleteConfirm(openedInto === 'delete');
        }
    }, [isOpen, expenseId, openedInto]);

    useEffect(() => {
        if (expense) {
            populateFormFromExpense(expense);
        }
    }, [expense]);

    const fetchExpense = async () => {
        setIsLoading(true);
        setError(null);

        try {
            let data;
            if (shareLinkId) {
                data = await expensesApi.getPublicById(shareLinkId, expenseId!);
            } else {
                data = await expensesApi.getById(expenseId!);
            }
            setExpense(data);
        } catch {
            setError('Failed to load expense details');
        } finally {
            setIsLoading(false);
        }
    };

    const populateFormFromExpense = (exp: ExpenseWithSplits) => {
        setDescription(exp.description);
        setAmount(centsToDisplayAmount(exp.amount));
        setCurrency(exp.currency);
        setExpenseDate(exp.date.split('T')[0]);
        setPayerId(exp.payer_id);
        setPayerIsGuest(exp.payer_is_guest);
        setSplitType(exp.split_type as SplitType || 'EQUAL');
        setSelectedIcon(exp.icon || null);
        setNotes(exp.notes || '');
        setKind(expenseKind(exp));

        // Set selected participants from splits
        setSelectedParticipantKeys(extractParticipantKeysFromExpense(exp));
        setAddedGuests([]);
        setNewGuestName('');

        // Set split details for non-EQUAL types
        const details = extractSplitDetailsFromExpense(exp);
        if (Object.keys(details).length > 0) {
            setSplitDetails(details);
        } else {
            setSplitDetails({});
        }

        // Handle ITEMIZED expenses
        if (exp.split_type === 'ITEMIZED' && exp.items) {
            const itemizedData = extractItemizedDataFromExpense(exp.items);
            itemizedExpense.setItems(itemizedData.items);
            itemizedExpense.setTaxAmount(itemizedData.taxAmount);
            itemizedExpense.setTipAmount(itemizedData.tipAmount);
        } else {
            itemizedExpense.setItems([]);
            itemizedExpense.setTaxAmount('');
            itemizedExpense.setTipAmount('');
        }
    };

    // Formatters now imported from utils

    const getPayerName = () => {
        if (!expense) return '';
        if (expense.payer_is_guest) {
            const guest = groupGuests.find(g => g.id === expense.payer_id);
            return guest?.name || 'Unknown Guest';
        }
        if (expense.payer_id === currentUserId) return 'You';
        const member = people.find(m => m.user_id === expense.payer_id);
        return member?.full_name || 'Unknown';
    };

    const getAllParticipants = (): Participant[] => {
        const participants: Participant[] = [];

        selectedParticipantKeys.forEach(key => {
            const [type, idStr] = key.split('_');
            const id = parseInt(idStr);

            if (type === 'guest') {
                const guest = groupGuests.find(g => g.id === id);
                if (guest) {
                    participants.push({ id: guest.id, name: guest.name, isGuest: true });
                }
            } else if (type === 'newguest') {
                const added = addedGuests.find(g => g.temp_id === idStr);
                if (added) {
                    participants.push({ id: 0, name: added.name, isGuest: false, isExpenseGuest: true, tempId: added.temp_id });
                }
            } else if (type === 'expenseguest') {
                // For expense guests (non-group expenses)
                const expenseGuest = expense?.expense_guests?.find(eg => eg.id === id);
                if (expenseGuest) {
                    participants.push({ id: expenseGuest.id, name: expenseGuest.name, isGuest: false, isExpenseGuest: true });
                }
            } else {
                const member = people.find(m => m.user_id === id);
                if (member) {
                    participants.push({
                        id: member.user_id,
                        name: member.user_id === currentUserId ? 'You' : member.full_name,
                        isGuest: false
                    });
                }
            }
        });

        return participants;
    };

    const getPotentialPayers = (): Participant[] => {
        // If we have group members, return all available participants (sorted)
        if (groupMembers.length > 0 || groupGuests.length > 0) {
            return getAvailableParticipants();
        }

        // An ad-hoc guest can't be chosen here: the select encodes payers as
        // user/guest ids, and an expense guest's id would land on a real user.

        // Otherwise (friend expense), only return selected participants
        // (Though in this app version, maybe we only have group expenses or friend expenses behave effectively as groups of 2. 
        //  The logic in AddExpenseModal was stricter for friends, so let's stick to valid logic.)
        return getAllParticipants().filter(p => !p.isExpenseGuest).sort((a, b) => {
            if (a.name === 'You') return -1;
            if (b.name === 'You') return 1;
            return a.name.localeCompare(b.name);
        });
    };

    const getParticipantName = (p: Participant): string => {
        return getParticipantNameUtil(p, currentUserId);
    };

    /** The payer as the editor names them ("You", or a name); null if unknown. */
    const payerDisplayName = (): string | null => {
        if (!payerIsGuest && payerId === currentUserId) return 'You';
        const payer = getAllParticipants().find(
            p => !p.isExpenseGuest && !!p.isGuest === payerIsGuest && p.id === payerId,
        );
        return payer ? getParticipantName(payer) : null;
    };

    const trimmedGuestName = newGuestName.trim();
    const guestNameTaken = [
        ...(expense?.expense_guests ?? []).map(g => g.name),
        ...addedGuests.map(g => g.name),
    ].some(name => name.toLowerCase() === trimmedGuestName.toLowerCase());

    const addGuest = () => {
        if (!trimmedGuestName || guestNameTaken) return;
        const tempId = `new-${Date.now()}-${addedGuests.length}`;
        setAddedGuests([...addedGuests, { temp_id: tempId, name: trimmedGuestName }]);
        setSelectedParticipantKeys([...selectedParticipantKeys, `newguest_${tempId}`]);
        setNewGuestName('');
    };

    const toggleParticipant = (key: string) => {
        if (selectedParticipantKeys.includes(key)) {
            setSelectedParticipantKeys(selectedParticipantKeys.filter(k => k !== key));
        } else {
            setSelectedParticipantKeys([...selectedParticipantKeys, key]);
        }
    };

    const getAvailableParticipants = (): Participant[] => {
        const participants: Participant[] = [];

        people.forEach(m => {
            participants.push({
                id: m.user_id,
                name: m.user_id === currentUserId ? 'You' : m.full_name,
                isGuest: false
            });
        });

        groupGuests.forEach(g => {
            participants.push({
                id: g.id,
                name: g.name,
                isGuest: true
            });
        });

        // Include expense guests for non-group expenses
        if (expense?.expense_guests) {
            expense.expense_guests.forEach(eg => {
                participants.push({
                    id: eg.id,
                    name: eg.name,
                    isGuest: false,
                    isExpenseGuest: true
                });
            });
        }
        addedGuests.forEach(g => {
            participants.push({ id: 0, name: g.name, isGuest: false, isExpenseGuest: true, tempId: g.temp_id });
        });

        // Sort: "You" first, then alphabetically
        return participants.sort((a, b) => {
            if (a.name === 'You') return -1;
            if (b.name === 'You') return 1;
            return a.name.localeCompare(b.name);
        });
    };

    const handleMainParticipantSelectorConfirm = (selectedParticipants: Participant[]) => {
        const keys = selectedParticipants.map(p => {
            if (p.isExpenseGuest) {
                return p.tempId != null ? `newguest_${p.tempId}` : `expenseguest_${p.id}`;
            }
            return p.isGuest ? `guest_${p.id}` : `user_${p.id}`;
        });
        setSelectedParticipantKeys(keys);
        setShowParticipantSelector(false);
    };

    const handleParticipantSelectorConfirm = (itemIdx: number, selectedParticipants: Participant[]) => {
        itemizedExpense.updateItemAssignments(itemIdx, selectedParticipants.map(p => {
            if (p.isExpenseGuest) {
                return p.tempId != null
                    ? { is_guest: false, temp_guest_id: p.tempId }
                    : { is_guest: false, expense_guest_id: p.id };
            }
            return {
                user_id: p.id,
                is_guest: p.isGuest
            };
        }));
        itemizedExpense.setEditingItemIndex(null);
    };

    const getSelectedParticipantsDisplay = (): string => {
        const total = selectedParticipantKeys.length;
        if (total === 0) return 'Select people';
        const participants = getAllParticipants();
        if (total === 1) {
            const p = participants[0];
            return p?.name || 'Unknown';
        }
        return `${total} people selected`;
    };

    const handleSave = async () => {
        const totalAmountCents = amountToCents(amount);
        const allParticipants = getAllParticipants();

        // Calculate splits (assembleSplitsPayload filters out expense guests internally)
        const splitResult = assembleSplitsPayload(splitType, allParticipants, splitDetails, totalAmountCents);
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
                        void submitUpdate(adjustment.newTotalCents, splitResult.splits);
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

        await submitUpdate(totalAmountCents, splitResult.splits);
    };

    /**
     * The save itself, past validation. The total is a parameter rather than
     * re-read from the amount field so the adjust-total confirm can save the
     * summed figure in the same tap that accepts it.
     */
    const submitUpdate = async (
        totalAmountCents: number,
        splits: SplitResult[],
        opts: { acceptUnassigned?: boolean } = {},
    ) => {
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

        // A line nobody had is not split at all, so its cost stays with the
        // payer. Say so and let them choose, rather than saving it silently.
        if (!opts.acceptUnassigned) {
            const unassigned = getUnassignedItemsWarning(
                splitType,
                itemizedExpense.itemizedItems,
                currency,
                payerDisplayName(),
            );
            if (unassigned) {
                setAlertDialog({
                    isOpen: true,
                    title: unassigned.title,
                    message: unassigned.message,
                    type: 'confirm',
                    destructive: false,
                    confirmText: unassigned.confirmText,
                    cancelText: unassigned.cancelText,
                    onConfirm: () => {
                        void submitUpdate(totalAmountCents, splits, { acceptUnassigned: true });
                    },
                });
                return;
            }
        }

        const payload: ExpensePayload = {
            description,
            amount: totalAmountCents,
            currency,
            date: expenseDate,
            payer_id: payerId,
            payer_is_guest: payerIsGuest,
            splits,
            split_type: splitType,
            icon: selectedIcon,
            notes,
            kind,
            is_settlement: kind === 'settlement'
        };

        // Guests added while editing, as long as they were given an item: only
        // an itemized split charges a guest, so one without an item would be
        // saved owing nothing, for good.
        const usedAddedGuests = splitType !== 'ITEMIZED' ? [] : addedGuests.filter(g =>
            itemizedExpense.itemizedItems.some(item =>
                item.assignments.some(a => a.temp_guest_id === g.temp_id)
            )
        );

        if (splitType === 'ITEMIZED') {
            setIsSubmitting(true);
            try {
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
                    payer_id: payerId,
                    payer_is_guest: payerIsGuest,
                    split_type: 'ITEMIZED',
                    items: allItems,
                    splits,
                    icon: selectedIcon,
                    notes,
                    kind,
                    is_settlement: kind === 'settlement'
                };
                if (usedAddedGuests.length > 0) itemizedPayload.expense_guests = usedAddedGuests;

                const result = await offlineExpensesApi.update(expenseId!, itemizedPayload);

                if (result.success) {
                    if (result.offline) {
                        console.log('Expense updated offline and queued for sync');
                    }
                    setIsEditing(false);
                    onExpenseUpdated();
                    onClose();
                } else {
                    setAlertDialog({
                        isOpen: true,
                        title: 'Error',
                        message: result.error || 'Failed to update expense',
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
            const result = await offlineExpensesApi.update(expenseId!, payload);

            if (result.success) {
                if (result.offline) {
                    console.log('Expense updated offline and queued for sync');
                }
                setIsEditing(false);
                onExpenseUpdated();
                onClose();
            } else {
                setAlertDialog({
                    isOpen: true,
                    title: 'Error',
                    message: result.error || 'Failed to update expense',
                    type: 'error'
                });
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDelete = async () => {
        const result = await offlineExpensesApi.delete(expenseId!);

        if (result.success) {
            if (result.offline) {
                console.log('Expense deleted offline and queued for sync');
            }
            onExpenseDeleted();
            onClose();
        } else {
            setAlertDialog({
                isOpen: true,
                title: 'Error',
                message: 'Failed to delete expense',
                type: 'error'
            });
        }
    };

    const handleClose = () => {
        setIsEditing(false);
        setShowDeleteConfirm(false);
        setError(null);
        onClose();
    };

    const handleBackdropClick = (e: React.MouseEvent) => {
        if (e.target === e.currentTarget) {
            handleClose();
        }
    };

    const dialogRef = useModalDialog<HTMLDivElement>(handleClose);
    const exchangeRateRef = useModalDialog<HTMLDivElement>(() => setShowExchangeRateInfo(false));

    if (!isOpen) return null;

    // All group members can edit/delete expenses (not just the creator)
    const canEdit = !readOnly;

    /**
     * Money received flips the labels; the kind itself is not editable here.
     * This derived flag is the one source every income gate below reads — the
     * `kind` form state exists only to be round-tripped into the payload (and
     * toggled between expense and settlement by the checkbox).
     */
    const income = expense ? isIncome(expense) : false;

    // A saved itemized expense with lines nobody had: say so, since their cost
    // sits on the payer without anyone having agreed to it.
    const unassignedNote = expense && !isEditing
        ? unassignedItemsNote(expense.split_type, expense.items ?? [], expense.currency, payerDisplayName())
        : null;

    /** One title for the heading and the dialog's aria-label alike. */
    const title = isEditing
        ? income
            ? 'Edit money received'
            : 'Edit expense'
        : income
          ? 'Money received details'
          : 'Expense details';

    return (
        <div
            className="fixed inset-0 bg-black/55 z-40 flex items-end md:items-center justify-center font-sans"
            onClick={handleBackdropClick}
        >
            {showParticipantSelector && (
                <ParticipantSelector
                    isOpen={true}
                    onClose={() => setShowParticipantSelector(false)}
                    participants={getAvailableParticipants()}
                    selectedParticipants={getAllParticipants()}
                    onConfirm={handleMainParticipantSelectorConfirm}
                    itemDescription="Select participants for this expense"
                />
            )}
            {itemizedExpense.editingItemIndex !== null && (
                <ParticipantSelector
                    isOpen={true}
                    onClose={() => itemizedExpense.setEditingItemIndex(null)}
                    participants={getAllParticipants()}
                    selectedParticipants={getAllParticipants().filter(p => {
                        const item = itemizedExpense.itemizedItems[itemizedExpense.editingItemIndex!];
                        return item?.assignments.some(a => assignmentIsParticipant(a, p));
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
                className="bg-sw-surface text-sw-text w-full md:w-[448px] max-h-[90vh] rounded-t-sw-sheet md:rounded-sw-card-lg shadow-[0_0_0_1px_var(--sw-line)] overflow-y-auto flex flex-col"
            >
                {/* The last expense opened stays in state until the next one
                    loads; showing it, worse in an edit form, would put the
                    wrong figures under the right title. */}
                {isLoading || (expense && expense.id !== expenseId) ? (
                    <div className="text-center py-8 text-[12.5px] text-sw-dim">Loading…</div>
                ) : error ? (
                    <div className="text-center py-8 px-5">
                        <Notice tone="error" className="mb-4 text-left">{error}</Notice>
                        <Button variant="ghost" onClick={handleClose}>Close</Button>
                    </div>
                ) : expense ? (
                    <>
                        {/* Header */}
                        <div className="sticky top-0 bg-sw-surface z-10 p-4 sm:p-5 border-b border-sw-line flex justify-between items-center gap-2">
                            <h2 className="sw-heading text-[17px]">{title}</h2>
                            {canEdit && !isEditing && !showDeleteConfirm && (
                                <div className="flex gap-2">
                                    <Button
                                        variant="secondary"
                                        onClick={() => setIsEditing(true)}
                                        className="min-h-[38px]"
                                    >
                                        Edit
                                    </Button>
                                    <Button
                                        variant="secondary"
                                        onClick={() => setShowDeleteConfirm(true)}
                                        className="min-h-[38px] text-sw-neg border-sw-neg"
                                    >
                                        Delete
                                    </Button>
                                </div>
                            )}
                        </div>

                        {/* Delete Confirmation */}
                        {showDeleteConfirm && (
                            <div className="bg-sw-neg-soft rounded-sw-card p-4 m-4 sm:m-5">
                                <p className="text-[12.5px] text-sw-neg mb-3">
                                    Are you sure you want to delete this expense? This cannot be undone.
                                </p>
                                <div className="flex gap-2">
                                    <Button
                                        variant="secondary"
                                        onClick={handleDelete}
                                        className="min-h-[44px] text-sw-neg border-sw-neg"
                                    >
                                        Delete
                                    </Button>
                                    <Button
                                        variant="secondary"
                                        onClick={() => {
                                            if (openedInto === 'delete') handleClose();
                                            else setShowDeleteConfirm(false);
                                        }}
                                        className="min-h-[44px]"
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </div>
                        )}

                        {isEditing ? (
                            /* Edit Mode */
                            <div className="flex-1 flex flex-col">
                                <div className="flex-1 overflow-y-auto p-4 sm:p-5">
                                    <div className="mb-4">
                                        <label className={LABEL_CLASS} htmlFor="expense-description">Description</label>
                                        <div className="flex items-center gap-2">
                                            <IconSelector
                                                selectedIcon={selectedIcon}
                                                onIconSelect={setSelectedIcon}
                                            />
                                            <input
                                                id="expense-description"
                                                type="text"
                                                className={CONTROL_CLASS}
                                                value={description}
                                                onChange={e => setDescription(e.target.value)}
                                                required
                                            />
                                        </div>
                                    </div>

                                    <div className="mb-4">
                                        <label className={LABEL_CLASS} htmlFor="expense-amount">Amount</label>
                                        <div className="flex items-center gap-2">
                                            <select
                                                aria-label="Currency"
                                                value={currency}
                                                onChange={(e) => setCurrency(e.target.value)}
                                                className={`${CONTROL_CLASS_UNSIZED} w-auto max-w-[6.5rem] flex-none`}
                                            >
                                                {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code}</option>)}
                                            </select>
                                            <input
                                                id="expense-amount"
                                                type="text"
                                                inputMode="decimal"
                                                placeholder="0.00"
                                                className={`${CONTROL_CLASS} sw-num text-lg min-w-0`}
                                                value={splitType === 'ITEMIZED' ? calculateItemizedTotal(itemizedExpense.itemizedItems, itemizedExpense.taxAmount, itemizedExpense.tipAmount) : amount}
                                                onChange={e => setAmount(e.target.value)}
                                                disabled={splitType === 'ITEMIZED'}
                                                required={splitType !== 'ITEMIZED'}
                                            />
                                        </div>
                                        {splitType === 'ITEMIZED' && (
                                            <p className="text-[11.5px] text-sw-dim mt-1.5">
                                                Totalled from the items below
                                            </p>
                                        )}
                                    </div>

                                    <div className="mb-4">
                                        <label className={LABEL_CLASS} htmlFor="expense-date">Date</label>
                                        <input
                                            id="expense-date"
                                            type="date"
                                            className={CONTROL_CLASS}
                                            value={expenseDate}
                                            onChange={(e) => setExpenseDate(e.target.value)}
                                            required
                                        />
                                    </div>

                                    <div className="mb-4">
                                        <label className={LABEL_CLASS} htmlFor="expense-notes">Notes</label>
                                        <textarea
                                            id="expense-notes"
                                            className={`${CONTROL_CLASS} text-sm`}
                                            placeholder="Add notes (optional)"
                                            rows={2}
                                            value={notes}
                                            onChange={(e) => setNotes(e.target.value)}
                                        />
                                    </div>

                                    {/* Money received is not a payment; the checkbox would
                                        silently downgrade it, so it is not offered. */}
                                    {!income && (
                                        <div className="mb-4">
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={kind === 'settlement'}
                                                    onChange={(e) => setKind(e.target.checked ? 'settlement' : 'expense')}
                                                    className="w-4 h-4 rounded accent-[var(--sw-accent)] focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                                />
                                                <span className="text-sm text-sw-text">This is a settlement (payment)</span>
                                            </label>
                                        </div>
                                    )}

                                    <div className="mb-4">
                                        <span className={LABEL_CLASS}>Participants</span>
                                        {getAvailableParticipants().length > 6 ? (
                                            <button
                                                type="button"
                                                onClick={() => setShowParticipantSelector(true)}
                                                className="w-full px-3 py-2.5 rounded-sw-row bg-sw-sunk text-sw-text shadow-[0_0_0_1px_var(--sw-line)] hover:bg-sw-raise text-left flex items-center justify-between gap-2 min-h-[44px] cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                            >
                                                <span className="text-sm">{getSelectedParticipantsDisplay()}</span>
                                                <CaretRight size={16} className="text-sw-dim flex-none" />
                                            </button>
                                        ) : (
                                            <div className="flex flex-wrap gap-2">
                                                {/*
                                                 * Members, group guests and expense-only guests used to
                                                 * be teal, orange and purple. The redesign has one
                                                 * accent, so selection is the only thing the colour
                                                 * says here; who someone is is already in their name.
                                                 */}
                                                {people.map(member => {
                                                    const key = `user_${member.user_id}`;
                                                    return (
                                                        <button
                                                            key={key}
                                                            type="button"
                                                            onClick={() => toggleParticipant(key)}
                                                            aria-pressed={selectedParticipantKeys.includes(key)}
                                                            className={participantPillClass(selectedParticipantKeys.includes(key))}
                                                        >
                                                            {member.user_id === currentUserId ? 'You' : member.full_name}
                                                        </button>
                                                    );
                                                })}
                                                {groupGuests.map(guest => {
                                                    const key = `guest_${guest.id}`;
                                                    return (
                                                        <button
                                                            key={key}
                                                            type="button"
                                                            onClick={() => toggleParticipant(key)}
                                                            aria-pressed={selectedParticipantKeys.includes(key)}
                                                            className={participantPillClass(selectedParticipantKeys.includes(key))}
                                                        >
                                                            {guest.name}
                                                        </button>
                                                    );
                                                })}
                                                {expense?.expense_guests?.map(expenseGuest => {
                                                    const key = `expenseguest_${expenseGuest.id}`;
                                                    return (
                                                        <button
                                                            key={key}
                                                            type="button"
                                                            onClick={() => toggleParticipant(key)}
                                                            aria-pressed={selectedParticipantKeys.includes(key)}
                                                            className={participantPillClass(selectedParticipantKeys.includes(key))}
                                                        >
                                                            {expenseGuest.name}
                                                        </button>
                                                    );
                                                })}
                                                {addedGuests.map(guest => {
                                                    const key = `newguest_${guest.temp_id}`;
                                                    return (
                                                        <button
                                                            key={key}
                                                            type="button"
                                                            onClick={() => toggleParticipant(key)}
                                                            aria-pressed={selectedParticipantKeys.includes(key)}
                                                            className={participantPillClass(selectedParticipantKeys.includes(key))}
                                                        >
                                                            {guest.name}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        )}
                                        {expense?.group_id === null && splitType === 'ITEMIZED' && (
                                            <div className="flex gap-2 mt-2">
                                                <input
                                                    type="text"
                                                    aria-label="Guest name"
                                                    placeholder="Add a guest (not on Splitwiser)"
                                                    value={newGuestName}
                                                    onChange={(e) => setNewGuestName(e.target.value)}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter') {
                                                            e.preventDefault();
                                                            addGuest();
                                                        }
                                                    }}
                                                    className={`${CONTROL_CLASS} flex-1`}
                                                />
                                                <Button
                                                    variant="secondary"
                                                    onClick={addGuest}
                                                    disabled={!trimmedGuestName || guestNameTaken}
                                                    className="min-h-[44px]"
                                                >
                                                    Add guest
                                                </Button>
                                            </div>
                                        )}
                                        {expense?.group_id === null && splitType === 'ITEMIZED' && guestNameTaken && (
                                            <p className="text-[12.5px] text-sw-dim mt-1">
                                                {trimmedGuestName} is already on this expense.
                                            </p>
                                        )}
                                    </div>

                                    {getPotentialPayers().length > 1 && (
                                        <div className="mb-4">
                                            <label className={LABEL_CLASS} htmlFor="expense-payer">
                                                {income ? 'Received by' : 'Paid by'}
                                            </label>
                                            <select
                                                id="expense-payer"
                                                value={payerIsGuest ? `guest_${payerId}` : `user_${payerId}`}
                                                onChange={(e) => {
                                                    const [type, id] = e.target.value.split('_');
                                                    setPayerId(parseInt(id));
                                                    setPayerIsGuest(type === 'guest');
                                                }}
                                                className={CONTROL_CLASS}
                                            >
                                                {getPotentialPayers().map(p => (
                                                    <option key={p.isGuest ? `guest_${p.id}` : `user_${p.id}`} value={p.isGuest ? `guest_${p.id}` : `user_${p.id}`}>
                                                        {p.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    <div className="mb-4">
                                        <span className={LABEL_CLASS}>Split by</span>
                                        <ExpenseSplitTypeSelector
                                            value={splitType}
                                            onChange={changeSplitType}
                                            allowItemized={!income}
                                        />

                                        {splitType === 'ITEMIZED' && (
                                            <Card tone="sunk" className="p-3 mt-3">
                                                <div className="flex justify-between items-center gap-2 mb-3">
                                                    <p className="text-[11px] uppercase tracking-[0.09em] text-sw-dim">Assign items</p>
                                                    <Button
                                                        variant="ghost"
                                                        onClick={itemizedExpense.openAddItemModal}
                                                        icon={<Plus size={14} />}
                                                        className="min-h-[38px]"
                                                    >
                                                        Add item
                                                    </Button>
                                                </div>

                                                <ExpenseItemList
                                                    items={itemizedExpense.itemizedItems}
                                                    participants={getAllParticipants()}
                                                    onToggleAssignment={itemizedExpense.toggleItemAssignment}
                                                    onRemoveItem={itemizedExpense.removeItem}
                                                    onOpenSelector={itemizedExpense.setEditingItemIndex}
                                                    onChangeSplitType={itemizedExpense.changeSplitType}
                                                    onUpdateSplitDetail={itemizedExpense.updateSplitDetail}
                                                    getParticipantName={getParticipantName}
                                                    currentUserId={currentUserId}
                                                />

                                                <div className="mt-3 pt-3 border-t border-sw-line space-y-3">
                                                    {/* Tax Input */}
                                                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                                        <label className="text-sm text-sw-muted" htmlFor="expense-tax">Tax (split proportionally)</label>
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-sm text-sw-dim">{currency}</span>
                                                            <input
                                                                id="expense-tax"
                                                                type="text"
                                                                inputMode="decimal"
                                                                placeholder="0.00"
                                                                step="0.01"
                                                                className={MONEY_INPUT_CLASS}
                                                                value={itemizedExpense.taxAmount}
                                                                onChange={(e) => itemizedExpense.setTaxAmount(e.target.value)}
                                                            />
                                                        </div>
                                                    </div>

                                                    {/* Tip Input with percentage buttons */}
                                                    <div className="flex flex-col gap-2">
                                                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                                            <label className="text-sm text-sw-muted" htmlFor="expense-tip">Tip (split proportionally)</label>
                                                            <div className="flex items-center gap-2">
                                                                <span className="text-sm text-sw-dim">{currency}</span>
                                                                <input
                                                                    id="expense-tip"
                                                                    type="text"
                                                                    inputMode="decimal"
                                                                    placeholder="0.00"
                                                                    step="0.01"
                                                                    className={MONEY_INPUT_CLASS}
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
                                                                    className="px-3 py-1.5 text-xs rounded-full bg-sw-surface text-sw-muted shadow-[0_0_0_1px_var(--sw-line)] hover:text-sw-text cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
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
                                            </Card>
                                        )}

                                        {splitType !== 'EQUAL' && splitType !== 'ITEMIZED' && (
                                            <SplitDetailsInput
                                                splitType={splitType}
                                                participants={getAllParticipants()}
                                                splitDetails={splitDetails}
                                                onChange={handleSplitDetailChange}
                                                currency={currency}
                                                getParticipantName={getParticipantName}
                                                totalAmount={amount}
                                            />
                                        )}
                                    </div>
                                </div>

                                <div className="sticky bottom-0 bg-sw-surface border-t border-sw-line p-4 sm:p-5 flex justify-end gap-2">
                                    <Button
                                        variant="ghost"
                                        onClick={() => {
                                            if (openedInto === 'edit') {
                                                handleClose();
                                                return;
                                            }
                                            setIsEditing(false);
                                            if (expense) populateFormFromExpense(expense);
                                        }}
                                        className="min-h-[44px]"
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        variant="primary"
                                        onClick={handleSave}
                                        disabled={isSubmitting}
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
                            </div>
                        ) : (
                            /* View Mode */
                            <div className="flex-1 flex flex-col">
                                <div className="flex-1 overflow-y-auto p-4 sm:p-5">
                                    <div className="mb-6">
                                        <div className="flex items-center gap-3 mb-1.5">
                                            {expense.icon && (
                                                <span className="text-3xl">{expense.icon}</span>
                                            )}
                                            <h3 className="sw-heading text-[22px]">{expense.description}</h3>
                                        </div>
                                        <Money
                                            amount={expense.amount}
                                            currency={expense.currency}
                                            className="sw-display text-[32px] block"
                                        />
                                    </div>

                                    <div className="space-y-3 mb-6">
                                        <div className="flex justify-between gap-3 text-[12.5px]">
                                            <span className="text-sw-muted">Date</span>
                                            <span className="text-sw-text">{formatDate(expense.date)}</span>
                                        </div>
                                        <div className="flex justify-between gap-3 text-[12.5px]">
                                            <span className="text-sw-muted">
                                                {income ? 'Received by' : 'Paid by'}
                                            </span>
                                            <span className="text-sw-text">{getPayerName()}</span>
                                        </div>
                                        <div className="flex justify-between items-center gap-3 text-[12.5px]">
                                            <span className="text-sw-muted">{income ? 'Shared' : 'Split'}</span>
                                            <TagPill tone="neutral">{splitMethodLabel(expense.split_type)}</TagPill>
                                        </div>
                                        {groupDefaultCurrency && expense.currency !== groupDefaultCurrency && expense.exchange_rate && (
                                            <div className="flex justify-between gap-3 text-[12.5px]">
                                                <div className="flex items-center gap-1">
                                                    <span className="text-sw-muted">Exchange rate</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowExchangeRateInfo(true)}
                                                        aria-label="About this exchange rate"
                                                        className="text-sw-dim hover:text-sw-text cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                                    >
                                                        <Info size={15} />
                                                    </button>
                                                </div>
                                                <span className="sw-num text-sw-text">1 {expense.currency} = {expense.exchange_rate} {expense.exchange_rate_target_currency || 'USD'}</span>
                                            </div>
                                        )}
                                    </div>

                                    {expense.notes && (
                                        <Card tone="sunk" className="mb-6 p-3">
                                            <h4 className="text-[11px] uppercase tracking-[0.09em] text-sw-dim mb-1">Notes</h4>
                                            <p className="text-sm text-sw-text whitespace-pre-wrap">{expense.notes}</p>
                                        </Card>
                                    )}

                                    {/* Itemized breakdown for ITEMIZED expenses */}
                                    {expense.split_type === 'ITEMIZED' && expense.items && expense.items.length > 0 && (
                                        <div className="border-t border-sw-line pt-4 mb-4">
                                            <h4 className={SECTION_CLASS}>Items</h4>
                                            <div className="space-y-2">
                                                {expense.items.filter(i => !i.is_tax_tip).map(item => (
                                                    <div key={item.id} className="flex justify-between items-start gap-3 text-sm">
                                                        <div>
                                                            <span className="text-sw-text">{item.description}</span>
                                                            <div className={`text-[11.5px] flex items-center gap-1 ${item.assignments.length === 0 ? 'text-sw-neg' : 'text-sw-dim'}`}>
                                                                {item.assignments.length === 0 ? (
                                                                    <>
                                                                        <Warning size={12} weight="fill" />
                                                                        Unclaimed
                                                                    </>
                                                                ) : (
                                                                    item.assignments.map(a => a.user_name).join(', ')
                                                                )}
                                                            </div>
                                                        </div>
                                                        <Money
                                                            amount={item.price}
                                                            currency={expense.currency}
                                                            tone="muted"
                                                            className="flex-none"
                                                        />
                                                    </div>
                                                ))}
                                                {expense.items.filter(i => i.is_tax_tip).map(item => (
                                                    <div key={item.id} className="flex justify-between gap-3 text-sm text-sw-dim">
                                                        <span>{item.description}</span>
                                                        <Money
                                                            amount={item.price}
                                                            currency={expense.currency}
                                                            tone="dim"
                                                            className="flex-none"
                                                        />
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}


                                    {/*
                                      * Closing a tab copies its lines onto the
                                      * expense, so the Items list above is the
                                      * record, and the one an edit changes. The
                                      * tab stays as it was at the table, so it
                                      * is a link rather than a second breakdown
                                      * that would disagree after an edit.
                                      *
                                      * Sent only to the tab's owner; nobody
                                      * else can load the tab at all.
                                      */}
                                    {expense.tab_id && (
                                        <div className="border-t border-sw-line pt-4 mb-4">
                                            <h4 className={SECTION_CLASS}>
                                                From a tab
                                            </h4>
                                            <Button
                                                variant="secondary"
                                                onClick={() => {
                                                    handleClose();
                                                    navigate(`/tabs/${expense.tab_id}`);
                                                }}
                                                icon={<Receipt size={15} />}
                                            >
                                                Open the tab
                                            </Button>
                                        </div>
                                    )}

                                    {/* Receipt Image */}
                                    {expense.receipt_image_path && (
                                        <div className="border-t border-sw-line pt-4 mb-4">
                                            <h4 className={SECTION_CLASS}>Receipt</h4>
                                            <ReceiptViewer
                                                path={expense.receipt_image_path}
                                            />
                                        </div>
                                    )}

                                    {unassignedNote && (
                                        <Notice tone="error" className="mb-4">
                                            {unassignedNote}
                                        </Notice>
                                    )}

                                    <div className="border-t border-sw-line pt-4">
                                        <h4 className={SECTION_CLASS}>
                                            {income ? 'Shared among' : 'Split breakdown'}
                                        </h4>
                                        <div className="space-y-4">
                                            {[
                                                ...expense.splits.map(split => {
                                                    const isYou = split.user_id === currentUserId && !split.is_guest;
                                                    return {
                                                        key: `split_${split.id}`,
                                                        isYou,
                                                        displayName: isYou ? 'You' : split.user_name,
                                                        amountOwed: split.amount_owed,
                                                        person: { user_id: split.user_id, is_guest: split.is_guest },
                                                    };
                                                }),
                                                // An ad-hoc guest owes through their own row, not a
                                                // split, so they would otherwise appear only under
                                                // Quick settle. Only an itemized bill can charge them.
                                                ...(expense.split_type === 'ITEMIZED' ? expense.expense_guests ?? [] : []).map(guest => ({
                                                    key: `expense_guest_${guest.id}`,
                                                    isYou: false,
                                                    displayName: guest.name,
                                                    amountOwed: guest.amount_owed,
                                                    person: { user_id: guest.id, is_guest: false, expense_guest_id: guest.id },
                                                })),
                                            ].sort((a, b) => {
                                                if (a.isYou !== b.isYou) return a.isYou ? -1 : 1;
                                                return a.displayName.localeCompare(b.displayName);
                                            }).map(({ key, displayName, amountOwed, person }) => {
                                                // For itemized expenses, calculate the breakdown
                                                if (expense.split_type === 'ITEMIZED' && expense.items && expense.items.length > 0) {
                                                    const breakdown = calculatePersonItemBreakdown(person, expense.items);

                                                    return (
                                                        <Card key={key} tone="sunk" className="p-3">
                                                            <div className="flex justify-between items-center gap-3 mb-2">
                                                                <span className="text-sm font-medium">
                                                                    {displayName}
                                                                </span>
                                                                <Money
                                                                    amount={amountOwed}
                                                                    currency={expense.currency}
                                                                    className="font-medium"
                                                                />
                                                            </div>
                                                            {breakdown.items.length > 0 && (
                                                                <div className="text-[11.5px] text-sw-dim space-y-1 pl-2 border-l-2 border-sw-line mb-2">
                                                                    {breakdown.items.map((item, idx) => (
                                                                        <div key={idx} className="flex justify-between gap-2">
                                                                            <span>
                                                                                {item.description}
                                                                                {item.isShared && (
                                                                                    <span className="ml-1">
                                                                                        ({formatItemPercent(item.percent)}%, with {item.sharedWith} {item.sharedWith === 1 ? 'other' : 'others'})
                                                                                    </span>
                                                                                )}
                                                                            </span>
                                                                            <span className="sw-num flex-none">{formatMoney(item.shareAmount, expense.currency)}</span>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            )}
                                                            <div className="text-[11.5px] text-sw-dim space-y-1 pl-2 border-l-2 border-sw-line">
                                                                <div className="flex justify-between gap-2">
                                                                    <span>Items subtotal</span>
                                                                    <span className="sw-num flex-none">{formatMoney(breakdown.subtotal, expense.currency)}</span>
                                                                </div>
                                                                {breakdown.tax > 0 && (
                                                                    <div className="flex justify-between gap-2">
                                                                        <span>+ Tax ({breakdown.sharePercent.toFixed(1)}% share)</span>
                                                                        <span className="sw-num flex-none">{formatMoney(breakdown.tax, expense.currency)}</span>
                                                                    </div>
                                                                )}
                                                                {breakdown.tip > 0 && (
                                                                    <div className="flex justify-between gap-2">
                                                                        <span>+ Tip ({breakdown.sharePercent.toFixed(1)}% share)</span>
                                                                        <span className="sw-num flex-none">{formatMoney(breakdown.tip, expense.currency)}</span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </Card>
                                                    );
                                                }

                                                // For non-itemized expenses, show simple display
                                                return (
                                                    <div key={key} className="flex justify-between items-center gap-3 text-sm">
                                                        <span className="text-sw-muted">
                                                            {displayName}
                                                        </span>
                                                        <Money
                                                            amount={amountOwed}
                                                            currency={expense.currency}
                                                            className="font-medium"
                                                        />
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    {/* Quick Settle Section - Only for non-group expenses with
                                        expense guests. Hidden for income: nobody owes the
                                        receiver anything, so "paid" has no meaning here. */}
                                    {!income && expense.expense_guests && expense.expense_guests.length > 0 && (
                                        <div className="border-t border-sw-line pt-4 mt-4">
                                            <div className="flex justify-between items-center gap-2 mb-3">
                                                <h4 className="text-[11px] uppercase tracking-[0.09em] text-sw-dim">Quick settle</h4>
                                                <TagPill
                                                    tone={
                                                        expense.expense_guests.filter(g => g.paid).length === expense.expense_guests.length
                                                            ? 'positive'
                                                            : 'neutral'
                                                    }
                                                >
                                                    {expense.expense_guests.filter(g => g.paid).length}/{expense.expense_guests.length} paid
                                                </TagPill>
                                            </div>
                                            <div className="space-y-2">
                                                {expense.expense_guests.map(guest => (
                                                    <div
                                                        key={guest.id}
                                                        className={`flex items-center justify-between gap-3 p-3 rounded-sw-row transition-colors ${
                                                            guest.paid
                                                                ? 'bg-sw-pos-soft'
                                                                : 'bg-sw-sunk shadow-[0_0_0_1px_var(--sw-line)]'
                                                        }`}
                                                    >
                                                        <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
                                                            <input
                                                                type="checkbox"
                                                                checked={guest.paid}
                                                                disabled={settlingGuestId === guest.id || readOnly}
                                                                onChange={() => toggleExpenseGuestPaid(guest.id, !guest.paid)}
                                                                className="w-5 h-5 rounded accent-[var(--sw-pos)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
                                                            />
                                                            <span className={`text-sm font-medium truncate ${guest.paid ? 'text-sw-pos' : 'text-sw-text'}`}>
                                                                {guest.name}
                                                            </span>
                                                        </label>
                                                        <div className="flex items-center gap-2 flex-none">
                                                            <Money
                                                                amount={guest.amount_owed}
                                                                currency={expense.currency}
                                                                tone={guest.paid ? 'positive' : 'default'}
                                                                className="font-medium"
                                                            />
                                                            {guest.paid && (
                                                                <Check size={16} className="text-sw-pos" aria-hidden="true" />
                                                            )}
                                                            {settlingGuestId === guest.id && (
                                                                <span className="animate-spin rounded-full h-4 w-4 border-2 border-sw-line border-t-sw-accent" />
                                                            )}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="sticky bottom-0 bg-sw-surface border-t border-sw-line p-4 sm:p-5 flex justify-end">
                                    <Button variant="ghost" onClick={handleClose} className="min-h-[44px]">
                                        Close
                                    </Button>
                                </div>
                            </div>
                        )}
                    </>
                ) : null}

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

            {/*
             * Sibling of the panel rather than nested in the exchange-rate row
             * it explains. It is a fixed-position overlay covering the whole
             * viewport, so living inside a flex row several levels down was
             * only ever working by accident.
             */}
            {showExchangeRateInfo && (
                <div
                    className="fixed inset-0 bg-black/55 z-50 flex items-center justify-center p-4"
                    onClick={() => setShowExchangeRateInfo(false)}
                >
                    <div
                        ref={exchangeRateRef}
                        role="dialog"
                        aria-modal="true"
                        aria-label="Exchange rate"
                        className="bg-sw-surface text-sw-text rounded-sw-card-lg shadow-[0_0_0_1px_var(--sw-line)] max-w-sm w-full p-6"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="flex items-center gap-3 mb-4">
                            <div className="w-10 h-10 rounded-full bg-sw-accent-ghost text-sw-accent flex items-center justify-center flex-none">
                                <Info size={20} weight="fill" aria-hidden="true" />
                            </div>
                            <h3 className="sw-heading text-[17px]">Exchange rate</h3>
                        </div>
                        <p className="text-[12.5px] text-sw-muted leading-relaxed mb-6">
                            This exchange rate was captured at the time of the expense and is used to normalize amounts when calculating balances and simplifying debts between different currencies.
                        </p>
                        <Button
                            variant="primary"
                            block
                            onClick={() => setShowExchangeRateInfo(false)}
                            className="py-3"
                        >
                            Got it
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ExpenseDetailModal;
