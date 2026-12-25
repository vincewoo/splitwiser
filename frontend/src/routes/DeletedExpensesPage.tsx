import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Trash } from '@phosphor-icons/react';
import PageHeader from './PageHeader';
import ExpenseHistory from '../components/expense/ExpenseHistory';
import { Button, IconTile, Money, Notice } from '../components/ui';
import { useAuth } from '../AuthContext';
import { useAppData } from '../contexts/AppDataContext';
import { usePageTitle } from '../hooks/usePageTitle';
import { expensesApi } from '../services/api';
import { actorName, formatEventTime } from '../utils/expenseHistory';
import { fallbackIcon } from '../utils/expenseKind';
import { getErrorMessage } from '../utils/errors';
import type { DeletedExpense } from '../types/history';

/**
 * What has been deleted from a group, or from the expenses in no group: who
 * deleted it, when, and a way to bring it back.
 *
 * Reached from the foot of the list it was deleted from. Everybody who could
 * see an expense can see that it went, since their balance moved with it.
 */
const DeletedExpensesPage: React.FC = () => {
    usePageTitle('Deleted expenses');
    const params = useParams<{ groupId: string }>();
    // Undefined on /groups/groupless/deleted, which is its own route.
    const groupId = params.groupId ? parseInt(params.groupId, 10) : undefined;
    const { user } = useAuth();
    const { groups, refreshAll, refreshGeneration } = useAppData();

    const [expenses, setExpenses] = useState<DeletedExpense[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [historyFor, setHistoryFor] = useState<number | null>(null);
    const [restoringId, setRestoringId] = useState<number | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

    useEffect(() => {
        let cancelled = false;
        expensesApi
            .getDeleted(groupId)
            .then((data: DeletedExpense[]) => {
                if (cancelled) return;
                setExpenses(data);
                setFailed(false);
            })
            .catch(() => {
                if (!cancelled) setFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [groupId, refreshGeneration]);

    const restore = async (expense: DeletedExpense) => {
        setRestoringId(expense.id);
        setNotice(null);
        try {
            await expensesApi.restore(expense.id);
            setExpenses((current) => current?.filter((e) => e.id !== expense.id) ?? null);
            setNotice({ tone: 'success', text: `“${expense.description}” is back, and counts towards balances again.` });
            refreshAll();
        } catch (error) {
            setNotice({
                tone: 'error',
                text: getErrorMessage(error) ?? `Couldn’t restore “${expense.description}”.`,
            });
        } finally {
            setRestoringId(null);
        }
    };

    const groupName = groups.find((group) => group.id === groupId)?.name;

    return (
        <>
            <PageHeader
                title={
                    <span className="flex items-center gap-2.5">
                        <Link
                            to={groupId === undefined ? '/groups/groupless' : `/groups/${groupId}`}
                            aria-label={groupId === undefined ? 'Back to group-less expenses' : 'Back to the group'}
                            className="text-sw-muted flex-none"
                        >
                            <ArrowLeft size={21} />
                        </Link>
                        Deleted expenses
                    </span>
                }
                caption={groupId === undefined ? 'Not in any group' : groupName}
                mobileInset
            />

            <div className="flex-1 overflow-auto px-4 lg:px-[22px] pb-4">
                <div className="max-w-3xl">
                    {notice && (
                        <Notice tone={notice.tone} className="mt-4">
                            {notice.text}
                        </Notice>
                    )}

                    {expenses === null ? (
                        <p className="text-sm text-sw-dim py-8 text-center">
                            {failed
                                ? 'Couldn’t load deleted expenses. Check your connection and try again.'
                                : 'Loading…'}
                        </p>
                    ) : expenses.length === 0 ? (
                        <div className="flex flex-col items-center justify-center text-center py-16 gap-3">
                            <div className="w-16 h-16 rounded-full bg-sw-surface flex items-center justify-center text-sw-dim">
                                <Trash size={30} />
                            </div>
                            <p className="text-sm text-sw-muted">No deleted expenses</p>
                            <p className="text-[12.5px] text-sw-dim">
                                Anything deleted from here can be restored from this page.
                            </p>
                        </div>
                    ) : (
                        <ul className="flex flex-col">
                            {expenses.map((expense) => {
                                const showingHistory = historyFor === expense.id;
                                return (
                                    <li key={expense.id} className="py-3 border-b border-sw-line">
                                        <div className="flex items-center gap-3">
                                            <IconTile tone="surface" size={38}>
                                                {expense.icon || fallbackIcon(expense)}
                                            </IconTile>
                                            <div className="flex-1 min-w-0">
                                                <div className="text-sm font-medium truncate">
                                                    {expense.description}
                                                </div>
                                                <div className="text-xs text-sw-dim">
                                                    Deleted by{' '}
                                                    {actorName(
                                                        expense.deleted_by_id,
                                                        expense.deleted_by_name,
                                                        user?.id
                                                    ).replace(/^You$/, 'you')}{' '}
                                                    · {formatEventTime(expense.deleted_at)}
                                                </div>
                                            </div>
                                            <Money
                                                amount={expense.amount}
                                                currency={expense.currency}
                                                className="text-sm flex-none"
                                            />
                                        </div>
                                        <div className="flex items-center gap-2 mt-2 pl-[50px]">
                                            {expense.can_restore ? (
                                                <Button
                                                    onClick={() => restore(expense)}
                                                    disabled={restoringId !== null}
                                                    className="min-h-[38px]"
                                                >
                                                    {restoringId === expense.id ? 'Restoring…' : 'Restore'}
                                                    <span className="sr-only"> {expense.description}</span>
                                                </Button>
                                            ) : (
                                                <span className="text-[11.5px] text-sw-dim">
                                                    Only whoever added it can restore it
                                                </span>
                                            )}
                                            <Button
                                                variant="ghost"
                                                onClick={() => setHistoryFor(showingHistory ? null : expense.id)}
                                                aria-expanded={showingHistory}
                                                className="min-h-[38px]"
                                            >
                                                {showingHistory ? 'Hide history' : 'History'}
                                                <span className="sr-only"> of {expense.description}</span>
                                            </Button>
                                        </div>
                                        {showingHistory && (
                                            <div className="mt-2 pl-[50px]">
                                                <ExpenseHistory
                                                    expenseId={expense.id}
                                                    currentUserId={user?.id}
                                                />
                                            </div>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            </div>
        </>
    );
};

export default DeletedExpensesPage;
