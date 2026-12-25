import React from 'react';
import { Link } from 'react-router-dom';
import { ClockCounterClockwise } from '@phosphor-icons/react';

/** The way to a list's deleted expenses, at the foot of the list itself. */
const DeletedExpensesLink: React.FC<{ to: string }> = ({ to }) => (
    <Link
        to={to}
        className="mt-3 mx-auto w-fit flex items-center gap-1.5 px-3 min-h-[44px] rounded-sw-row text-[12.5px] text-sw-muted hover:text-sw-text focus-visible:outline-2 focus-visible:outline-sw-accent focus-visible:outline-offset-2"
    >
        <ClockCounterClockwise size={15} aria-hidden="true" />
        Deleted expenses
    </Link>
);

export default DeletedExpensesLink;
