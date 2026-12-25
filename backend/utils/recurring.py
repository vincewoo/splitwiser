"""
Recurring expenses: when one is due, and adding it.

There is no scheduler. The Fly machine is suspended whenever nobody is using
the app, and a timer does not run on a suspended machine. Instead the first
request after a schedule falls due adds what is owed before it is answered
(``post_due_expenses``, a dependency of the whole app). Nobody can tell the
difference: a balance only matters when somebody looks at it, and looking is a
request. Each expense carries the date it was due, not the date it was added,
so a quiet month catches up exactly.
"""

import logging
import threading
import time
from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

import models
import schemas
from database import get_db
from utils.currency import get_exchange_rate_for_expense
from utils.validation import is_group_member, validate_expense_participants

logger = logging.getLogger(__name__)

# How far apart posts are: (unit, count).
FREQUENCIES = {
    "weekly": ("days", 7),
    "biweekly": ("days", 14),
    "monthly": ("months", 1),
    "quarterly": ("months", 3),
    "yearly": ("months", 12),
}

# ---------------------------------------------------------------------- dates


def _utcnow() -> datetime:
    """The clock, on its own so tests can move it."""
    return datetime.now(timezone.utc)


def known_timezone(name: str) -> str:
    """The name if it is a real IANA zone, else UTC."""
    try:
        ZoneInfo(name)
        return name
    except (KeyError, ValueError, OSError):
        return "UTC"


def local_today(tz_name: str) -> date:
    return _utcnow().astimezone(ZoneInfo(known_timezone(tz_name))).date()


def _add_months(start: date, months: int) -> date:
    """``start`` moved by whole months, held to the last day of a short one."""
    index = start.year * 12 + start.month - 1 + months
    year, month = index // 12, index % 12 + 1
    return date(year, month, min(start.day, monthrange(year, month)[1]))


def next_occurrence(start: date, frequency: str, after: date) -> date:
    """
    The first date in the pattern later than ``after``.

    Always counted from ``start``, never from the previous date: stepping from
    one post to the next would turn the 31st into the 28th for good after one
    February. Ported to frontend/src/utils/recurring.ts.
    """
    if start > after:
        return start
    unit, count = FREQUENCIES[frequency]
    if unit == "days":
        steps = (after - start).days // count + 1
        return start + timedelta(days=steps * count)
    months = (after.year - start.year) * 12 + after.month - start.month
    steps = months // count
    while _add_months(start, steps * count) <= after:
        steps += 1
    return _add_months(start, steps * count)


# --------------------------------------------------------------------- shares


def resplit(amount: int, splits: list[models.RecurringExpenseSplit], split_type: str) -> list[int]:
    """
    Each person's share of a new amount, keeping how it was divided.

    The odd cents go to the first people listed. Exact shares are figures
    somebody typed, so there is no rule to carry over to another total.
    """
    if split_type == "EXACT":
        raise HTTPException(
            status_code=400,
            detail="This one is split by exact amounts, so its total can't change on its own. "
                   "Stop it and add it again with the new amounts.",
        )
    if split_type == "PERCENT":
        weights = [int(s.percentage or 0) * 100 for s in splits]
    elif split_type == "SHARES":
        weights = [int((s.shares or 0) * 100) for s in splits]
    else:
        weights = [1] * len(splits)

    total = sum(weights)
    if total <= 0:
        raise HTTPException(status_code=400, detail="Nobody has a share of this expense")
    shares = [amount * weight // total for weight in weights]
    leftover = amount - sum(shares)
    for index, weight in enumerate(weights):
        if leftover == 0:
            break
        if weight:
            shares[index] += 1
            leftover -= 1
    return shares


# --------------------------------------------------------------------- access


def can_manage_recurring(db: Session, schedule: models.RecurringExpense, user_id: int) -> bool:
    """Same rule as editing an expense: anyone in the group, else its creator."""
    if schedule.group_id is not None:
        return is_group_member(db, schedule.group_id, user_id)
    return schedule.created_by_id == user_id


def splits_of(db: Session, schedule_id: int) -> list[models.RecurringExpenseSplit]:
    return db.query(models.RecurringExpenseSplit).filter(
        models.RecurringExpenseSplit.recurring_expense_id == schedule_id
    ).order_by(models.RecurringExpenseSplit.id).all()


def check_participants(db: Session, schedule: models.RecurringExpense) -> None:
    """Raise the 400 that adding this expense by hand would raise today."""
    validate_expense_participants(
        db=db,
        payer_id=schedule.payer_id,
        payer_is_guest=schedule.payer_is_guest,
        splits=[
            schemas.ExpenseSplitBase(
                user_id=s.user_id, is_guest=s.is_guest, amount_owed=s.amount_owed
            )
            for s in splits_of(db, schedule.id)
        ],
        group_id=schedule.group_id,
        current_user_id=schedule.created_by_id,
    )


# -------------------------------------------------------------------- posting


def post_schedule(db: Session, schedule: models.RecurringExpense, backfill: bool = True) -> None:
    """
    Add every expense this schedule owes up to today, and commit.

    ``backfill=False`` adds one and moves on to the next date that has not gone
    by, for a schedule being created with a first date in the past: nobody
    entering last spring's rent asked for every month since.
    """
    today = local_today(schedule.timezone)

    while schedule.active and date.fromisoformat(schedule.next_date) <= today:
        try:
            check_participants(db, schedule)
        except HTTPException:
            # Somebody left the group, or a friendship ended. Charging them
            # anyway or re-dividing their share are both wrong guesses.
            schedule.active = False
            schedule.needs_attention = True
            db.commit()
            return

        due = schedule.next_date
        due_date = date.fromisoformat(due)
        after = due_date if backfill else max(due_date, today - timedelta(days=1))
        following = next_occurrence(
            date.fromisoformat(schedule.start_date), schedule.frequency, after
        )
        # Before the write below, which locks the database: this one can take
        # seconds on a slow network.
        exchange_rate = get_exchange_rate_for_expense(due, schedule.currency)

        # Moving the date on is the claim to this post. A second request that
        # read the same date matches no row here, so nothing is added twice.
        claimed = db.query(models.RecurringExpense).filter(
            models.RecurringExpense.id == schedule.id,
            models.RecurringExpense.next_date == due,
            models.RecurringExpense.active == True,
        ).update(
            {"next_date": following.isoformat(), "last_date": due},
            synchronize_session=False,
        )
        if not claimed:
            db.rollback()
            return

        expense = models.Expense(
            description=schedule.description,
            amount=schedule.amount,
            currency=schedule.currency,
            date=due,
            payer_id=schedule.payer_id,
            payer_is_guest=schedule.payer_is_guest,
            group_id=schedule.group_id,
            created_by_id=schedule.created_by_id,
            exchange_rate=str(exchange_rate),
            split_type=schedule.split_type,
            icon=schedule.icon,
            notes=schedule.notes,
            kind=schedule.kind,
            recurring_expense_id=schedule.id,
        )
        db.add(expense)
        db.flush()
        for split in splits_of(db, schedule.id):
            db.add(models.ExpenseSplit(
                expense_id=expense.id,
                user_id=split.user_id,
                is_guest=split.is_guest,
                amount_owed=split.amount_owed,
                percentage=split.percentage,
                shares=split.shares,
            ))
        db.commit()
        db.refresh(schedule)


def post_all_due(db: Session) -> None:
    """Bring every schedule up to date. One that fails does not hold up the rest."""
    # The latest date it is anywhere on Earth; post_schedule applies each
    # schedule's own.
    latest_today = (_utcnow() + timedelta(hours=14)).date().isoformat()
    due_ids = [
        schedule_id for (schedule_id,) in db.query(models.RecurringExpense.id).filter(
            models.RecurringExpense.active == True,
            models.RecurringExpense.next_date <= latest_today,
        ).all()
    ]
    for schedule_id in due_ids:
        try:
            schedule = db.get(models.RecurringExpense, schedule_id)
            if schedule is not None:
                post_schedule(db, schedule)
        except Exception:
            db.rollback()
            logger.exception("Could not post recurring expense %s", schedule_id)


# How often a busy server looks for due schedules, in seconds. Wall-clock time,
# since a monotonic clock may stand still while the machine is suspended.
_CHECK_EVERY = 60
_check_lock = threading.Lock()
_last_check: Optional[float] = None


def _checked_recently() -> bool:
    return _last_check is not None and 0 <= time.time() - _last_check < _CHECK_EVERY


def post_due_expenses(db: Session = Depends(get_db)) -> None:
    """
    App-wide dependency: add whatever has fallen due, then let the request run.

    The app opens with several requests at once. They wait for each other here
    so that none of them answers with balances from before the post.
    """
    global _last_check
    if _checked_recently():
        return
    with _check_lock:
        if _checked_recently():
            return
        try:
            post_all_due(db)
        except Exception:
            # Never the reason somebody's unrelated request fails.
            db.rollback()
            logger.exception("Could not check for due recurring expenses")
        _last_check = time.time()


# ------------------------------------------------- when people and groups go


def move_guest_schedules(db: Session, guest_id: int, user_id: int) -> None:
    """A guest became an account: what repeats follows them. Does not commit."""
    db.query(models.RecurringExpense).filter(
        models.RecurringExpense.payer_id == guest_id,
        models.RecurringExpense.payer_is_guest == True,
    ).update({"payer_id": user_id, "payer_is_guest": False})

    for split in db.query(models.RecurringExpenseSplit).filter(
        models.RecurringExpenseSplit.user_id == guest_id,
        models.RecurringExpenseSplit.is_guest == True,
    ).all():
        own = db.query(models.RecurringExpenseSplit).filter(
            models.RecurringExpenseSplit.recurring_expense_id == split.recurring_expense_id,
            models.RecurringExpenseSplit.user_id == user_id,
            models.RecurringExpenseSplit.is_guest == False,
        ).first()
        if own is None:
            split.user_id = user_id
            split.is_guest = False
            continue
        # Already on it as themselves: one person, one line.
        own.amount_owed += split.amount_owed
        if own.percentage is not None or split.percentage is not None:
            own.percentage = (own.percentage or 0) + (split.percentage or 0)
        if own.shares is not None or split.shares is not None:
            own.shares = (own.shares or 0) + (split.shares or 0)
        db.delete(split)


def detach_removed_guest(db: Session, guest_id: int) -> None:
    """
    A guest was deleted: pause what they were on. Does not commit.

    Their id is replaced with 0, which SQLite never assigns, because the freed
    id goes to the next guest added, who would inherit the bill.
    """
    affected = {
        schedule_id for (schedule_id,) in db.query(
            models.RecurringExpenseSplit.recurring_expense_id
        ).filter(
            models.RecurringExpenseSplit.user_id == guest_id,
            models.RecurringExpenseSplit.is_guest == True,
        )
    }
    paid_by_guest = db.query(models.RecurringExpense).filter(
        models.RecurringExpense.payer_id == guest_id,
        models.RecurringExpense.payer_is_guest == True,
    )
    affected.update(schedule.id for schedule in paid_by_guest)

    paid_by_guest.update({"payer_id": 0}, synchronize_session=False)
    db.query(models.RecurringExpenseSplit).filter(
        models.RecurringExpenseSplit.user_id == guest_id,
        models.RecurringExpenseSplit.is_guest == True,
    ).update({"user_id": 0}, synchronize_session=False)
    db.query(models.RecurringExpense).filter(
        models.RecurringExpense.id.in_(affected)
    ).update({"active": False, "needs_attention": True}, synchronize_session=False)


def delete_schedules(db: Session, schedule_ids: list[int]) -> None:
    """Delete schedules, keeping the expenses they added. Does not commit."""
    db.query(models.Expense).filter(
        models.Expense.recurring_expense_id.in_(schedule_ids)
    ).update({"recurring_expense_id": None}, synchronize_session=False)
    db.query(models.RecurringExpenseSplit).filter(
        models.RecurringExpenseSplit.recurring_expense_id.in_(schedule_ids)
    ).delete(synchronize_session=False)
    db.query(models.RecurringExpense).filter(
        models.RecurringExpense.id.in_(schedule_ids)
    ).delete(synchronize_session=False)


def delete_group_schedules(db: Session, group_id: int) -> None:
    delete_schedules(db, [
        schedule_id for (schedule_id,) in db.query(models.RecurringExpense.id).filter(
            models.RecurringExpense.group_id == group_id
        )
    ])
