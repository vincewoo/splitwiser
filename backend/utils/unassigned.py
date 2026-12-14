"""
Which itemized expenses were saved with a line nobody had.

Such a line is not split at all: its cost stays with whoever paid. That is
allowed on purpose, but it is usually a slip, so every list of expenses the
app shows flags it (`has_unknown_assignments`) and the client marks the row.
This is the one definition of "a line nobody had": a non-tax/tip item with
no assignment. Tax and tip carry no assignments of their own; they follow
the items in proportion.
"""
from collections.abc import Iterable

from sqlalchemy import exists
from sqlalchemy.orm import Session

import models


def has_unassigned_line(items: Iterable[tuple[bool, int]]) -> bool:
    """For items already in memory, as (is_tax_tip, assignment count) pairs."""
    return any(not is_tax_tip and count == 0 for is_tax_tip, count in items)


def expense_ids_with_unassigned_items(db: Session, expenses: Iterable[models.Expense]) -> set[int]:
    """The ids, among these expenses, of the itemized ones with a line nobody had. One query."""
    itemized_ids = [e.id for e in expenses if e.split_type == "ITEMIZED"]
    if not itemized_ids:
        return set()
    unassigned = ~exists().where(
        models.ExpenseItemAssignment.expense_item_id == models.ExpenseItem.id
    )
    rows = (
        db.query(models.ExpenseItem.expense_id)
        .filter(
            models.ExpenseItem.expense_id.in_(itemized_ids),
            models.ExpenseItem.is_tax_tip == False,
            unassigned,
        )
        .distinct()
        .all()
    )
    return {expense_id for (expense_id,) in rows}
