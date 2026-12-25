"""Recurring expenses router: set up, change, pause and stop repeating expenses."""

from datetime import date, timedelta
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

import models
import schemas
from database import get_db
from dependencies import get_current_user
from routers.expenses import validate_date_range
from utils.currency import VALID_CURRENCIES
from utils.dates import normalize_date
from utils.recurring import (
    can_manage_recurring,
    check_participants,
    delete_schedules,
    known_timezone,
    local_today,
    next_occurrence,
    post_schedule,
    resplit,
    splits_of,
)
from utils.validation import verify_group_membership

router = APIRouter(prefix="/recurring", tags=["recurring"])


def _parse_date(raw: str) -> date:
    try:
        return date.fromisoformat(normalize_date(raw))
    except ValueError as err:
        raise HTTPException(status_code=400, detail="Enter a valid date") from err


def _get_or_404(db: Session, schedule_id: int, user_id: int) -> models.RecurringExpense:
    """The schedule, or the same 404 whether it is missing or not theirs to see."""
    schedule = db.query(models.RecurringExpense).filter(
        models.RecurringExpense.id == schedule_id
    ).first()
    if schedule is None or not can_manage_recurring(db, schedule, user_id):
        raise HTTPException(status_code=404, detail="Repeating expense not found")
    return schedule


def _present(
    db: Session, schedules: list[models.RecurringExpense]
) -> list[schemas.RecurringExpenseOut]:
    """Schedules with names on them, in a fixed number of queries."""
    splits: dict[int, list[models.RecurringExpenseSplit]] = {s.id: [] for s in schedules}
    for split in db.query(models.RecurringExpenseSplit).filter(
        models.RecurringExpenseSplit.recurring_expense_id.in_(splits)
    ).order_by(models.RecurringExpenseSplit.id):
        splits[split.recurring_expense_id].append(split)

    people = {(s.payer_id, s.payer_is_guest) for s in schedules}
    people |= {(split.user_id, split.is_guest) for rows in splits.values() for split in rows}
    users = {
        u.id: u.full_name or u.email
        for u in db.query(models.User).filter(
            models.User.id.in_([pid for pid, is_guest in people if not is_guest])
        )
    }
    guests = {
        g.id: g.name
        for g in db.query(models.GuestMember).filter(
            models.GuestMember.id.in_([pid for pid, is_guest in people if is_guest])
        )
    }
    groups = {
        g.id: g.name
        for g in db.query(models.Group).filter(
            models.Group.id.in_([s.group_id for s in schedules if s.group_id is not None])
        )
    }

    def name(person_id: int, is_guest: bool) -> str:
        return (guests if is_guest else users).get(person_id, "Someone who was removed")

    return [
        schemas.RecurringExpenseOut(
            id=s.id,
            created_by_id=s.created_by_id,
            group_id=s.group_id,
            group_name=groups.get(s.group_id),
            description=s.description,
            amount=s.amount,
            currency=s.currency,
            payer_id=s.payer_id,
            payer_is_guest=s.payer_is_guest,
            payer_name=name(s.payer_id, s.payer_is_guest),
            split_type=s.split_type,
            splits=[
                schemas.RecurringExpenseSplitOut(
                    user_id=split.user_id,
                    is_guest=split.is_guest,
                    amount_owed=split.amount_owed,
                    user_name=name(split.user_id, split.is_guest),
                )
                for split in splits[s.id]
            ],
            icon=s.icon,
            notes=s.notes,
            kind=s.kind,
            frequency=s.frequency,
            next_date=s.next_date,
            last_date=s.last_date,
            active=s.active,
            needs_attention=s.needs_attention,
        )
        for s in schedules
    ]


@router.post("", response_model=schemas.RecurringExpenseOut)
def create_recurring_expense(
    payload: schemas.RecurringExpenseCreate,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    """
    Start repeating an expense. The first is added now if its date has come,
    otherwise on its date.
    """
    if payload.group_id is not None:
        verify_group_membership(db, payload.group_id, current_user.id)
    start = _parse_date(payload.date)
    validate_date_range(start.isoformat())
    # A one-off can carry a currency we have no rate for; one that posts
    # forever should not.
    if payload.currency not in VALID_CURRENCIES:
        raise HTTPException(status_code=400, detail="That currency isn't supported")
    if abs(sum(s.amount_owed for s in payload.splits) - payload.amount) > 1:
        raise HTTPException(status_code=400, detail="The shares don't add up to the total")

    schedule = models.RecurringExpense(
        created_by_id=current_user.id,
        start_date=start.isoformat(),
        next_date=start.isoformat(),
        timezone=known_timezone(payload.timezone),
        active=True,
        **payload.model_dump(exclude={"date", "splits", "timezone"}),
    )
    db.add(schedule)
    db.flush()
    for split in payload.splits:
        db.add(models.RecurringExpenseSplit(
            recurring_expense_id=schedule.id, **split.model_dump()
        ))
    db.flush()
    check_participants(db, schedule)

    # Commits the schedule together with its first expense, when there is one.
    post_schedule(db, schedule, backfill=False)
    db.commit()
    return _present(db, [schedule])[0]


@router.get("", response_model=list[schemas.RecurringExpenseOut])
def list_recurring_expenses(
    current_user: Annotated[models.User, Depends(get_current_user)],
    group_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    """Everything repeating in your groups, plus your own outside them, soonest first."""
    query = db.query(models.RecurringExpense)
    if group_id is not None:
        verify_group_membership(db, group_id, current_user.id)
        query = query.filter(models.RecurringExpense.group_id == group_id)
    else:
        my_groups = select(models.GroupMember.group_id).where(
            models.GroupMember.user_id == current_user.id
        )
        query = query.filter(or_(
            models.RecurringExpense.group_id.in_(my_groups),
            and_(
                models.RecurringExpense.group_id == None,
                models.RecurringExpense.created_by_id == current_user.id,
            ),
        ))
    return _present(db, query.order_by(
        models.RecurringExpense.active.desc(),
        models.RecurringExpense.next_date,
        models.RecurringExpense.id,
    ).all())


@router.patch("/{schedule_id}", response_model=schemas.RecurringExpenseOut)
def update_recurring_expense(
    schedule_id: int,
    payload: schemas.RecurringExpenseUpdate,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    """Change what is added from now on. Expenses already added are left alone."""
    schedule = _get_or_404(db, schedule_id, current_user.id)

    if payload.description is not None:
        schedule.description = payload.description
    if payload.amount is not None and payload.amount != schedule.amount:
        splits = splits_of(db, schedule.id)
        for split, share in zip(
            splits, resplit(payload.amount, splits, schedule.split_type), strict=True
        ):
            split.amount_owed = share
        schedule.amount = payload.amount

    new_date = _parse_date(payload.next_date).isoformat() if payload.next_date else None
    moved = new_date is not None and new_date != schedule.next_date
    if moved:
        if new_date < local_today(schedule.timezone).isoformat():
            raise HTTPException(status_code=400, detail="The next date can't be in the past")
        if schedule.last_date and new_date <= schedule.last_date:
            raise HTTPException(
                status_code=400,
                detail="This was already added for that date. Pick a later one.",
            )
        validate_date_range(new_date)
        schedule.next_date = new_date
    if moved or (payload.frequency and payload.frequency != schedule.frequency):
        # The pattern now counts from the next date, the one thing on screen
        # that says when this happens.
        schedule.start_date = schedule.next_date
    if payload.frequency:
        schedule.frequency = payload.frequency

    db.commit()
    post_schedule(db, schedule)
    return _present(db, [schedule])[0]


@router.post("/{schedule_id}/pause", response_model=schemas.RecurringExpenseOut)
def pause_recurring_expense(
    schedule_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    schedule = _get_or_404(db, schedule_id, current_user.id)
    schedule.active = False
    db.commit()
    return _present(db, [schedule])[0]


@router.post("/{schedule_id}/resume", response_model=schemas.RecurringExpenseOut)
def resume_recurring_expense(
    schedule_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    """Carry on from the next date in the pattern. What fell due while paused is skipped."""
    schedule = _get_or_404(db, schedule_id, current_user.id)
    if schedule.active:
        return _present(db, [schedule])[0]
    try:
        check_participants(db, schedule)
    except HTTPException as err:
        raise HTTPException(
            status_code=400,
            detail="Somebody on this expense can't be charged any more. "
                   "Stop it and add it again with the right people.",
        ) from err

    after = local_today(schedule.timezone) - timedelta(days=1)
    if schedule.last_date:
        after = max(after, date.fromisoformat(schedule.last_date))
    schedule.next_date = next_occurrence(
        date.fromisoformat(schedule.start_date), schedule.frequency, after
    ).isoformat()
    schedule.active = True
    schedule.needs_attention = False
    db.commit()
    post_schedule(db, schedule)
    return _present(db, [schedule])[0]


@router.delete("/{schedule_id}")
def delete_recurring_expense(
    schedule_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db),
):
    """Stop repeating. Expenses it already added stay."""
    schedule = _get_or_404(db, schedule_id, current_user.id)
    delete_schedules(db, [schedule.id])
    db.commit()
    return {"message": "Repeating expense stopped"}
