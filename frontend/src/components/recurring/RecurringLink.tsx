import React from 'react';
import { Link } from 'react-router-dom';
import { CaretRight } from '@phosphor-icons/react';
import { useRecurring } from '../../hooks/useRecurring';

/**
 * The way back to what repeats, shown only once something does. Setting one up
 * happens on the expense form, so an empty link would lead nowhere useful.
 */
const RecurringLink: React.FC<{ groupId?: number; className?: string }> = ({
    groupId,
    className = '',
}) => {
    const { recurring } = useRecurring(groupId);
    if (recurring.length === 0) return null;
    return (
        <Link
            to="/recurring"
            className={`flex items-center gap-2 text-[12.5px] text-sw-muted hover:text-sw-text ${className}`.trim()}
        >
            Repeating expenses
            <span className="text-sw-dim">{recurring.length}</span>
            <CaretRight size={14} className="text-sw-dim" />
        </Link>
    );
};

export default RecurringLink;
