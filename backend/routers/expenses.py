"""Expenses router: create, read, update, delete expenses."""

import json
from datetime import date, datetime, timedelta
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

import models
import schemas
from database import get_db
from dependencies import get_current_user
from utils.currency import fetch_historical_exchange_rate, get_exchange_rate_for_expense
from utils.dates import normalize_date
from utils.display import get_public_user_display_name
from utils.expense_history import (
    CREATED,
    DELETED,
    RESTORED,
    UPDATED,
    diff_states,
    expense_state,
    read_history,
    record_event,
)
from utils.splits import calculate_itemized_splits, calculate_itemized_splits_with_expense_guests
from utils.validation import (
    get_group_or_404,
    validate_expense_participants,
    validate_item_split_details,
    verify_group_membership,
)

router = APIRouter(tags=["expenses"])


# Bounds for the acceptable expense-date window. These exist so that a stray
# (or malicious) far-future date can't blow up the Summary endpoint's weekly
# bucket series — each year of span contributes ~52 buckets, so e.g. a
# date of 2200-01-01 would produce ~9100 weekly buckets per request.
_MAX_EXPENSE_PAST = timedelta(days=365 * 100)
_MAX_EXPENSE_FUTURE = timedelta(days=365)


def _get_expense_even_if_deleted(db: Session, expense_id: int) -> models.Expense:
    expense = db.query(models.Expense).execution_options(include_deleted=True).filter(
        models.Expense.id == expense_id
    ).first()
    if not expense:
        raise HTTPException(status_code=404, detail="Expense not found")
    return expense


def _can_view_expense(
    db: Session,
    expense: models.Expense,
    user_id: int,
    splits: Optional[list[models.ExpenseSplit]] = None,
) -> bool:
    """Whether they paid it, are split on it, or are in its group."""
    if (
        expense.payer_id == user_id
        and not expense.payer_is_guest
        and not expense.payer_is_expense_guest
    ):
        return True
    if splits is None:
        splits = db.query(models.ExpenseSplit).filter(
            models.ExpenseSplit.expense_id == expense.id
        ).all()
    if any(s.user_id == user_id and not s.is_guest for s in splits):
        return True
    return bool(expense.group_id) and db.query(models.GroupMember).filter(
        models.GroupMember.group_id == expense.group_id,
        models.GroupMember.user_id == user_id
    ).first() is not None


def _verify_can_change_expense(
    db: Session, expense: models.Expense, user_id: int, action: str
) -> None:
    """Any member of its group may; outside a group, only whoever created it."""
    if expense.group_id:
        verify_group_membership(db, expense.group_id, user_id)
    elif expense.created_by_id != user_id:
        raise HTTPException(status_code=403, detail=f"Only the expense creator can {action} this expense")


def validate_income_kind(kind: str, amount: int, split_type: str) -> None:
    """
    The two constraints the UI also enforces for "Money received".

    Income stores positive amounts and flips sign at aggregation, so a
    non-positive amount has no meaning. ITEMIZED is not offered for income in
    v1 (tax/tip allocation in reverse would be a worse version of EXACT), so
    the backend holds the same line as the hidden pill.
    """
    if kind != models.KIND_INCOME:
        return
    if amount <= 0:
        raise HTTPException(
            status_code=400,
            detail="Money received must have a positive amount",
        )
    if split_type == "ITEMIZED":
        raise HTTPException(
            status_code=400,
            detail="Money received does not support itemized splits",
        )


def validate_positive_amount(kind: str, amount: int) -> None:
    """
    Every entry moves some money. A zero amount is what a blank amount field
    used to submit, silently saving a $0.00 expense; a negative one would
    reverse the money's direction, which is what income is for. Income keeps
    its own, more specific message in ``validate_income_kind``.
    """
    if kind != models.KIND_INCOME and amount <= 0:
        raise HTTPException(
            status_code=400,
            detail="Amount must be greater than zero",
        )


def validate_date_range(raw_date: str) -> None:
    """
    Enforce ``today - 100 years <= parsed_date <= today + 1 year``.

    Call this on every create/update path after ``normalize_date``. Raises
    HTTP 400 if the date is out of range. Silently no-ops when the raw
    string is empty or cannot be parsed as ISO — the rest of the stack
    already tolerates those cases (e.g. the summary primitive skips
    unparseable dates).
    """
    if not raw_date:
        return
    try:
        parsed = date.fromisoformat(normalize_date(raw_date))
    except (ValueError, TypeError):
        return

    today = date.today()
    if parsed < today - _MAX_EXPENSE_PAST:
        raise HTTPException(
            status_code=400,
            detail="Expense date is too far in the past (max 100 years).",
        )
    if parsed > today + _MAX_EXPENSE_FUTURE:
        raise HTTPException(
            status_code=400,
            detail="Expense date is too far in the future (max 1 year).",
        )


def serialize_item_split_details(item, temp_id_to_expense_guest) -> Optional[str]:
    """Serialize an item's split_details to JSON for storage, remapping
    ``expense_guest_{temp_id}`` keys onto the real guest ids.

    At create time the client only knows its temp ids, so non-equal details
    for an ad-hoc expense guest arrive keyed ``expense_guest_{temp}`` —
    which is also how validation and allocation read them, via
    ``get_assignment_key``'s temp-id precedence. Stored rows, however, are
    read back with real ``expense_guest_id``s, so persisting the temp keys
    would orphan the details on the next edit. Keys that already carry a
    real id (the edit flow) pass through untouched.
    """
    if not getattr(item, 'split_details', None):
        return None
    details = {}
    for key, value in item.split_details.items():
        if key.startswith("expense_guest_"):
            suffix = key[len("expense_guest_"):]
            expense_guest = temp_id_to_expense_guest.get(suffix)
            if expense_guest is not None:
                key = f"expense_guest_{expense_guest.id}"
        details[key] = value.model_dump() if hasattr(value, 'model_dump') else value
    return json.dumps(details)


@router.post("/expenses", response_model=schemas.Expense)
def create_expense(
    expense: schemas.ExpenseCreate,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db)
):
    # Validate: expense guests only allowed for non-group expenses
    if expense.group_id is not None and expense.expense_guests:
        raise HTTPException(
            status_code=400,
            detail="Expense guests can only be added to expenses outside of a group"
        )

    # Only a member may write into a group's ledger. The participant checks
    # below confirm the payer and splits belong to the group, but say nothing
    # about who is asking — and a settlement between two members is a valid
    # expense that anyone with a group id could otherwise post.
    if expense.group_id is not None:
        verify_group_membership(db, expense.group_id, current_user.id)

    # Clamp the date to a reasonable window before any downstream work —
    # an unbounded date blows up the Summary endpoint's bucket series.
    validate_date_range(expense.date)

    validate_positive_amount(expense.kind, expense.amount)
    validate_income_kind(expense.kind, expense.amount, expense.split_type)

    # Fetch and cache the historical exchange rate for this expense
    exchange_rate = get_exchange_rate_for_expense(expense.date, expense.currency)

    # Create the expense first to get an ID
    db_expense = models.Expense(
        description=expense.description,
        amount=expense.amount,
        currency=expense.currency,
        date=normalize_date(expense.date),
        payer_id=expense.payer_id,  # Will be updated if payer is expense guest
        payer_is_guest=expense.payer_is_guest,
        payer_is_expense_guest=expense.payer_is_expense_guest,
        group_id=expense.group_id,
        created_by_id=current_user.id,
        exchange_rate=str(exchange_rate),
        split_type=expense.split_type or "EQUAL",
        icon=expense.icon,
        receipt_image_path=expense.receipt_image_path,
        notes=expense.notes,
        # The schema validator has already normalized kind against the
        # is_settlement compat alias, so the two agree by construction.
        is_settlement=expense.is_settlement,
        kind=expense.kind
    )
    db.add(db_expense)
    db.flush()  # Get expense ID without committing

    # Create expense guests and build temp_id mapping
    temp_id_to_expense_guest = {}
    expense_guest_amounts = {}  # Will be populated by itemized calculation

    if expense.expense_guests:
        for guest_data in expense.expense_guests:
            expense_guest = models.ExpenseGuest(
                expense_id=db_expense.id,
                name=guest_data.name,
                amount_owed=0,  # Will be calculated later
                created_by_id=current_user.id,
            )
            db.add(expense_guest)
            db.flush()  # Get expense_guest.id
            temp_id_to_expense_guest[guest_data.temp_id] = expense_guest

    # Resolve payer if it's an expense guest
    if expense.payer_is_expense_guest and expense.payer_temp_guest_id:
        payer_expense_guest = temp_id_to_expense_guest.get(expense.payer_temp_guest_id)
        if not payer_expense_guest:
            raise HTTPException(status_code=400, detail="Invalid payer temp_guest_id")
        db_expense.payer_id = payer_expense_guest.id

    # Handle ITEMIZED split type with expense guests
    if expense.split_type == "ITEMIZED":
        if not expense.items:
            raise HTTPException(status_code=400, detail="Items required for ITEMIZED split type")

        # Check if any items have expense guest assignments
        has_expense_guests = any(
            a.temp_guest_id for item in expense.items for a in item.assignments
        )

        if has_expense_guests or expense.expense_guests:
            # Use the new function that handles expense guests
            calculated_splits, expense_guest_amounts = calculate_itemized_splits_with_expense_guests(expense.items)
        else:
            # Use the original function
            calculated_splits = calculate_itemized_splits(expense.items)

        # Save provided participants before merging
        provided_participants = {
            f"{'guest' if s.is_guest else 'user'}_{s.user_id}": s
            for s in (expense.splits or [])
        }

        calculated_keys = {
            f"{'guest' if s.is_guest else 'user'}_{s.user_id}"
            for s in calculated_splits
        }

        # Merge: calculated splits + provided participants without items (with 0 amount)
        for key, split in provided_participants.items():
            if key not in calculated_keys:
                calculated_splits.append(schemas.ExpenseSplitBase(
                    user_id=split.user_id,
                    is_guest=split.is_guest,
                    amount_owed=0
                ))

        expense.splits = calculated_splits

        # Recalculate total from items
        expense.amount = sum(item.price for item in expense.items)
        db_expense.amount = expense.amount

    # Validate total amount vs splits (excluding expense guest amounts)
    total_split = sum(split.amount_owed for split in expense.splits)
    total_expense_guest = sum(expense_guest_amounts.values())
    total_all_participants = total_split + total_expense_guest

    if expense.split_type == "ITEMIZED":
        if total_all_participants > expense.amount:
            raise HTTPException(
                status_code=400,
                detail=f"Split amounts exceed total expense amount. Total: {expense.amount}, Sum: {total_all_participants}"
            )
    else:
        if abs(total_split - expense.amount) > 1:  # Allow 1 cent diff
            raise HTTPException(
                status_code=400,
                detail=f"Split amounts do not sum to total expense amount. Total: {expense.amount}, Sum: {total_split}"
            )

    # Validate all participants exist and are authorized (skip expense guest validation since they're newly created)
    validate_expense_participants(
        db=db,
        payer_id=expense.payer_id if not expense.payer_is_expense_guest else current_user.id,
        payer_is_guest=expense.payer_is_guest if not expense.payer_is_expense_guest else False,
        splits=expense.splits,
        items=expense.items if expense.split_type == "ITEMIZED" else None,
        skip_expense_guest_validation=True,
        group_id=expense.group_id,
        current_user_id=current_user.id
    )

    # Validate item split details if itemized expense
    if expense.split_type == "ITEMIZED" and expense.items:
        validate_item_split_details(expense.items)

    # Create splits for registered users and group guests
    for split in expense.splits:
        db_split = models.ExpenseSplit(
            expense_id=db_expense.id,
            user_id=split.user_id,
            is_guest=split.is_guest,
            amount_owed=split.amount_owed,
            percentage=split.percentage,
            shares=split.shares
        )
        db.add(db_split)

    # Update expense guest amounts
    for temp_id, amount in expense_guest_amounts.items():
        expense_guest = temp_id_to_expense_guest.get(temp_id)
        if expense_guest:
            expense_guest.amount_owed = amount

    # Store items if ITEMIZED
    if expense.split_type == "ITEMIZED" and expense.items:
        for item in expense.items:
            split_details_json = serialize_item_split_details(item, temp_id_to_expense_guest)

            db_item = models.ExpenseItem(
                expense_id=db_expense.id,
                description=item.description,
                price=item.price,
                is_tax_tip=item.is_tax_tip,
                split_type=getattr(item, 'split_type', 'EQUAL'),
                split_details=split_details_json
            )
            db.add(db_item)
            db.flush()

            # Store assignments
            for assignment in item.assignments:
                if assignment.temp_guest_id:
                    # Expense guest assignment
                    expense_guest = temp_id_to_expense_guest.get(assignment.temp_guest_id)
                    if expense_guest:
                        db_assignment = models.ExpenseItemAssignment(
                            expense_item_id=db_item.id,
                            user_id=None,
                            is_guest=False,
                            expense_guest_id=expense_guest.id
                        )
                        db.add(db_assignment)
                else:
                    # Regular user or group guest assignment
                    db_assignment = models.ExpenseItemAssignment(
                        expense_item_id=db_item.id,
                        user_id=assignment.user_id,
                        is_guest=assignment.is_guest,
                        expense_guest_id=None
                    )
                    db.add(db_assignment)

    record_event(db, db_expense, current_user.id, CREATED)
    db.commit()
    db.refresh(db_expense)
    return db_expense


@router.get("/expenses", response_model=list[schemas.Expense])
def read_expenses(
    current_user: Annotated[models.User, Depends(get_current_user)], 
    db: Session = Depends(get_db)
):
    # Return expenses where user is involved (payer or splitter). A guest's id
    # shares its number space with user ids, so an id only names this user
    # when the row says it is not a guest's.
    subquery = select(models.ExpenseSplit.expense_id).where(
        models.ExpenseSplit.user_id == current_user.id,
        models.ExpenseSplit.is_guest == False,
    )

    expenses = db.query(models.Expense).filter(
        (
            (models.Expense.payer_id == current_user.id)
            & (models.Expense.payer_is_guest == False)
            & (models.Expense.payer_is_expense_guest == False)
        ) |
        (models.Expense.id.in_(subquery))
    ).all()

    return expenses


@router.get("/expenses/deleted", response_model=list[schemas.DeletedExpense])
def read_deleted_expenses(
    current_user: Annotated[models.User, Depends(get_current_user)],
    group_id: Optional[int] = None,
    db: Session = Depends(get_db)
):
    """
    Deleted expenses, most recently deleted first.

    With ``group_id``, that group's, for its members. Without, the ones in no
    group that the caller was on or added. Everyone on such an expense sees
    that it went and who deleted it, though only its creator can restore it.
    """
    query = db.query(models.Expense).execution_options(include_deleted=True).filter(
        models.Expense.deleted_at.is_not(None)
    )
    if group_id is not None:
        get_group_or_404(db, group_id)
        verify_group_membership(db, group_id, current_user.id)
        query = query.filter(models.Expense.group_id == group_id)
    else:
        my_splits = select(models.ExpenseSplit.expense_id).where(
            models.ExpenseSplit.user_id == current_user.id,
            models.ExpenseSplit.is_guest == False,
        )
        query = query.filter(
            models.Expense.group_id == None,
            (models.Expense.created_by_id == current_user.id)
            | (
                (models.Expense.payer_id == current_user.id)
                & (models.Expense.payer_is_guest == False)
                & (models.Expense.payer_is_expense_guest == False)
            )
            | models.Expense.id.in_(my_splits),
        )
    expenses = query.order_by(models.Expense.deleted_at.desc(), models.Expense.id.desc()).all()

    deleter_ids = {e.deleted_by_id for e in expenses if e.deleted_by_id is not None}
    deleters = {
        u.id: u for u in db.query(models.User).filter(models.User.id.in_(deleter_ids))
    } if deleter_ids else {}

    return [
        schemas.DeletedExpense(
            **schemas.Expense.model_validate(expense).model_dump(),
            deleted_at=expense.deleted_at,
            deleted_by_id=expense.deleted_by_id,
            deleted_by_name=get_public_user_display_name(deleters.get(expense.deleted_by_id)),
            can_restore=group_id is not None or expense.created_by_id == current_user.id,
        )
        for expense in expenses
    ]


@router.get("/expenses/{expense_id}/history", response_model=list[schemas.ExpenseEventOut])
def get_expense_history(
    expense_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db)
):
    """Who added, changed, deleted and restored an expense, newest first.

    Answers for a deleted expense too, since that is when it matters most.
    """
    expense = _get_expense_even_if_deleted(db, expense_id)
    if expense.created_by_id != current_user.id and not _can_view_expense(db, expense, current_user.id):
        raise HTTPException(status_code=403, detail="You don't have access to this expense")
    return read_history(db, expense)


@router.post("/expenses/{expense_id}/restore", response_model=schemas.Expense)
def restore_expense(
    expense_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db)
):
    """Bring a deleted expense back as it was. Whoever may delete it may restore it."""
    expense = _get_expense_even_if_deleted(db, expense_id)
    _verify_can_change_expense(db, expense, current_user.id, "restore")
    if expense.deleted_at is None:
        raise HTTPException(status_code=409, detail="This expense isn't deleted")

    # Removing a guest from a group deletes what they paid for. Bringing one of
    # those back needs its payer back in the group, or the balances would owe
    # money to somebody the group no longer lists.
    if expense.group_id:
        guest_ids = {
            uid for (uid,) in db.query(models.ExpenseSplit.user_id).filter(
                models.ExpenseSplit.expense_id == expense.id,
                models.ExpenseSplit.is_guest == True,
            )
        }
        if expense.payer_is_guest:
            guest_ids.add(expense.payer_id)
        if guest_ids:
            db.query(models.GuestMember).filter(
                models.GuestMember.id.in_(guest_ids),
                models.GuestMember.group_id == models.DELETED_GROUP_ID,
            ).update({"group_id": expense.group_id}, synchronize_session=False)

    expense.deleted_at = None
    expense.deleted_by_id = None
    record_event(db, expense, current_user.id, RESTORED)
    db.commit()
    db.refresh(expense)
    return expense


@router.get("/expenses/{expense_id}", response_model=schemas.ExpenseWithSplits)
def get_expense(
    expense_id: int, 
    current_user: Annotated[models.User, Depends(get_current_user)], 
    db: Session = Depends(get_db)
):
    expense = db.query(models.Expense).filter(models.Expense.id == expense_id).first()
    if not expense:
        raise HTTPException(status_code=404, detail="Expense not found")

    splits = db.query(models.ExpenseSplit).filter(models.ExpenseSplit.expense_id == expense_id).all()
    if not _can_view_expense(db, expense, current_user.id, splits):
        raise HTTPException(status_code=403, detail="You don't have access to this expense")

    # Build splits with user names
    splits_with_names = []
    for split in splits:
        if split.is_guest:
            guest = db.query(models.GuestMember).filter(models.GuestMember.id == split.user_id).first()
            user_name = guest.name if guest else "Unknown Guest"
        else:
            user = db.query(models.User).filter(models.User.id == split.user_id).first()
            user_name = (user.full_name or user.email) if user else "Unknown User"

        splits_with_names.append(schemas.ExpenseSplitDetail(
            id=split.id,
            expense_id=split.expense_id,
            user_id=split.user_id,
            is_guest=split.is_guest,
            amount_owed=split.amount_owed,
            percentage=split.percentage,
            shares=split.shares,
            user_name=user_name
        ))

    # Use the stored split_type from the expense
    split_type = expense.split_type or "EQUAL"

    # Load items for ITEMIZED expenses
    items_data = []
    if split_type == "ITEMIZED":
        expense_items = db.query(models.ExpenseItem).filter(
            models.ExpenseItem.expense_id == expense_id
        ).all()

        if expense_items:
            item_ids = [item.id for item in expense_items]

            # Batch fetch all assignments
            all_assignments = db.query(models.ExpenseItemAssignment).filter(
                models.ExpenseItemAssignment.expense_item_id.in_(item_ids)
            ).all()

            # Collect IDs for batch fetching
            user_ids = set()
            guest_ids = set()
            expense_guest_ids = set()
            assignments_by_item = {}

            for a in all_assignments:
                if a.expense_item_id not in assignments_by_item:
                    assignments_by_item[a.expense_item_id] = []
                assignments_by_item[a.expense_item_id].append(a)

                if a.expense_guest_id:
                    expense_guest_ids.add(a.expense_guest_id)
                elif a.is_guest:
                    guest_ids.add(a.user_id)
                elif a.user_id:
                    user_ids.add(a.user_id)

            # Batch fetch related records
            users = {}
            if user_ids:
                user_records = db.query(models.User).filter(models.User.id.in_(user_ids)).all()
                users = {u.id: u for u in user_records}

            guests = {}
            if guest_ids:
                guest_records = db.query(models.GuestMember).filter(models.GuestMember.id.in_(guest_ids)).all()
                guests = {g.id: g for g in guest_records}

                # Fetch users claimed by guests (to avoid N+1 in get_guest_display_name)
                claimed_user_ids = {g.claimed_by_id for g in guest_records if g.claimed_by_id}
                missing_claimed_ids = claimed_user_ids - set(users.keys())
                if missing_claimed_ids:
                    claimed_users = db.query(models.User).filter(models.User.id.in_(missing_claimed_ids)).all()
                    for u in claimed_users:
                        users[u.id] = u

            expense_guests = {}
            if expense_guest_ids:
                eg_records = db.query(models.ExpenseGuest).filter(
                    models.ExpenseGuest.id.in_(expense_guest_ids),
                    models.ExpenseGuest.expense_id == expense_id
                ).all()
                expense_guests = {eg.id: eg for eg in eg_records}

            for item in expense_items:
                assignments = assignments_by_item.get(item.id, [])
                assignment_details = []

                for a in assignments:
                    if a.expense_guest_id:
                        # Expense guest assignment
                        expense_guest = expense_guests.get(a.expense_guest_id)
                        name = expense_guest.name if expense_guest else "Unknown Guest"
                        assignment_details.append(schemas.ExpenseItemAssignmentDetail(
                            user_id=None,
                            is_guest=False,
                            expense_guest_id=a.expense_guest_id,
                            user_name=name
                        ))
                    elif a.is_guest:
                        guest = guests.get(a.user_id)
                        # Manual implementation of get_guest_display_name logic using pre-fetched data
                        if guest:
                            if guest.claimed_by_id and guest.claimed_by_id in users:
                                claimed_user = users[guest.claimed_by_id]
                                name = (claimed_user.full_name or claimed_user.email)
                            else:
                                name = guest.name
                        else:
                            name = "Unknown Guest"

                        assignment_details.append(schemas.ExpenseItemAssignmentDetail(
                            user_id=a.user_id,
                            is_guest=a.is_guest,
                            expense_guest_id=None,
                            user_name=name
                        ))
                    else:
                        user = users.get(a.user_id)
                        name = (user.full_name or user.email) if user else "Unknown"
                        assignment_details.append(schemas.ExpenseItemAssignmentDetail(
                            user_id=a.user_id,
                            is_guest=a.is_guest,
                            expense_guest_id=None,
                            user_name=name
                        ))

                # Deserialize split_details from JSON if present
                split_details = None
                if item.split_details:
                    try:
                        split_details = json.loads(item.split_details)
                    except json.JSONDecodeError:
                        split_details = None

                items_data.append(schemas.ExpenseItemDetail(
                    id=item.id,
                    expense_id=item.expense_id,
                    description=item.description,
                    price=item.price,
                    is_tax_tip=item.is_tax_tip,
                    assignments=assignment_details,
                    split_type=item.split_type or 'EQUAL',
                    split_details=split_details
                ))

    # Calculate display exchange rate relative to group's default currency
    display_exchange_rate = expense.exchange_rate
    exchange_rate_target_currency = "USD"  # Default to USD

    if expense.group_id and expense.exchange_rate:
        group = db.query(models.Group).filter(models.Group.id == expense.group_id).first()
        if group and group.default_currency != "USD":
            # Calculate exchange rate from expense.currency to group.default_currency
            # expense.exchange_rate is expense.currency to USD
            # We need expense.currency to group.default_currency
            try:
                expense_to_usd = float(expense.exchange_rate)

                # Fetch historical USD to group.default_currency rate
                usd_to_group_currency = fetch_historical_exchange_rate(
                    expense.date.split('T')[0],  # Use date portion only
                    "USD",
                    group.default_currency
                )

                if usd_to_group_currency is not None:
                    # Calculate: expense.currency to group.default_currency
                    display_rate = expense_to_usd * usd_to_group_currency
                    display_exchange_rate = f"{display_rate:.6f}".rstrip('0').rstrip('.')
                    exchange_rate_target_currency = group.default_currency
            except (ValueError, TypeError):
                # If calculation fails, keep the original USD rate
                pass

    # Load expense guests for non-group expenses
    expense_guests_data = []
    if expense.group_id is None:
        expense_guests = db.query(models.ExpenseGuest).filter(
            models.ExpenseGuest.expense_id == expense_id
        ).all()
        expense_guests_data = [
            schemas.ExpenseGuestResponse(
                id=eg.id,
                expense_id=eg.expense_id,
                name=eg.name,
                amount_owed=eg.amount_owed,
                paid=eg.paid,
                paid_at=eg.paid_at
            )
            for eg in expense_guests
        ]

    # A closed tab resolves into exactly one expense. Surfacing the tab here is
    # what lets the detail view offer a way back to the item-by-item board;
    # without it a tab's expense is a dead end, since closed tabs are not
    # listed anywhere.
    #
    # Only for the tab's owner. GET /tabs/{id} is owner-only and answers a
    # stranger with 404 precisely so it never confirms a tab exists, so
    # handing anyone else the id would both leak that and offer a link that
    # dead-ends. Everyone else sees the expense on its own terms.
    #
    # Newest first: deleting an expense detaches the tabs that pointed at it
    # (see delete_expense), but a database written before that fix can still
    # hold an older tab claiming this id, and the tab that closed most
    # recently is the one that actually created this expense. The boot-time
    # migration clears the rest.
    tab = (
        db.query(models.Tab)
        .filter(
            models.Tab.expense_id == expense_id,
            models.Tab.created_by_id == current_user.id,
        )
        .order_by(models.Tab.id.desc())
        .first()
    )

    return schemas.ExpenseWithSplits(
        id=expense.id,
        description=expense.description,
        amount=expense.amount,
        currency=expense.currency,
        date=expense.date,
        payer_id=expense.payer_id,
        payer_is_guest=expense.payer_is_guest,
        payer_is_expense_guest=expense.payer_is_expense_guest,
        group_id=expense.group_id,
        created_by_id=expense.created_by_id,
        splits=splits_with_names,
        split_type=split_type,
        items=items_data,
        expense_guests=expense_guests_data,
        exchange_rate=display_exchange_rate,
        exchange_rate_target_currency=exchange_rate_target_currency,
        icon=expense.icon,
        receipt_image_path=expense.receipt_image_path,
        notes=expense.notes,
        is_settlement=expense.is_settlement,
        kind=expense.kind,
        tab_id=tab.id if tab else None
    )


def _guest_name_key(name: str) -> str:
    """How an update's guest names match the expense's saved guests."""
    return name.strip().casefold()


@router.put("/expenses/{expense_id}", response_model=schemas.Expense)
def update_expense(
    expense_id: int, 
    expense_update: schemas.ExpenseUpdate, 
    current_user: Annotated[models.User, Depends(get_current_user)], 
    db: Session = Depends(get_db)
):
    expense = db.query(models.Expense).filter(models.Expense.id == expense_id).first()
    if not expense:
        raise HTTPException(status_code=404, detail="Expense not found")

    _verify_can_change_expense(db, expense, current_user.id, "edit")

    # Taken before anything below writes, for the history entry at the end.
    state_before = expense_state(db, expense)

    # A guest named in the update that the expense doesn't have yet was added
    # while editing. Create it now, so the name-matching below maps its temp id
    # exactly as it maps a guest saved earlier.
    # Names match trimmed and case-insensitively, as the edit form checks them.
    if expense_update.expense_guests:
        if expense.group_id is not None:
            raise HTTPException(
                status_code=400,
                detail="Expense guests can only be added to expenses outside of a group"
            )
        # Only an itemized split charges a guest; any other would save one
        # owing nothing, with no way to take them off again.
        if expense_update.split_type != "ITEMIZED":
            raise HTTPException(
                status_code=400,
                detail="Guests can only be added to an itemized expense"
            )
        if any(not g.name.strip() for g in expense_update.expense_guests):
            raise HTTPException(status_code=400, detail="Please give each guest a name")
        known_names = {
            _guest_name_key(eg.name) for eg in db.query(models.ExpenseGuest).filter(
                models.ExpenseGuest.expense_id == expense_id
            ).all()
        }
        for guest_data in expense_update.expense_guests:
            if _guest_name_key(guest_data.name) not in known_names:
                db.add(models.ExpenseGuest(
                    expense_id=expense_id,
                    name=guest_data.name.strip(),
                    amount_owed=0,  # Set by the itemized calculation below
                    created_by_id=current_user.id,
                ))
                known_names.add(_guest_name_key(guest_data.name))
        db.flush()

    # Initialize expense guest amounts (will be populated by itemized calculation if needed)
    expense_guest_amounts = {}
    # Mapping from temp_id to existing ExpenseGuest DB records (for updates with expense guests)
    temp_id_to_expense_guest = {}

    # Handle ITEMIZED split type
    if expense_update.split_type == "ITEMIZED":
        if not expense_update.items:
            raise HTTPException(status_code=400, detail="Items required for ITEMIZED split type")

        # Save provided participants before calculating (to preserve participants without items)
        provided_participants = {
            f"{'guest' if s.is_guest else 'user'}_{s.user_id}": s
            for s in (expense_update.splits or [])
        }

        # Check if any items have expense guest assignments or if expense has existing expense guests
        has_expense_guests = any(
            (a.temp_guest_id or a.expense_guest_id) for item in expense_update.items for a in item.assignments
        )
        existing_expense_guests = db.query(models.ExpenseGuest).filter(
            models.ExpenseGuest.expense_id == expense_id
        ).all()

        if has_expense_guests or existing_expense_guests:
            # Build a mapping from temp_id to existing expense guest DB records
            # by matching names from the update payload to existing DB records
            temp_id_to_expense_guest = {}
            if expense_update.expense_guests:
                eg_by_name = {_guest_name_key(eg.name): eg for eg in existing_expense_guests}
                for guest_data in expense_update.expense_guests:
                    matched_eg = eg_by_name.get(_guest_name_key(guest_data.name))
                    if matched_eg:
                        temp_id_to_expense_guest[guest_data.temp_id] = matched_eg

            # Use the function that handles expense guests
            calculated_splits, expense_guest_amounts = calculate_itemized_splits_with_expense_guests(expense_update.items)
        else:
            # Use the original function
            calculated_splits = calculate_itemized_splits(expense_update.items)

        calculated_keys = {
            f"{'guest' if s.is_guest else 'user'}_{s.user_id}"
            for s in calculated_splits
        }

        # Merge: calculated splits + provided participants without items (with 0 amount)
        for key, split in provided_participants.items():
            if key not in calculated_keys:
                calculated_splits.append(schemas.ExpenseSplitBase(
                    user_id=split.user_id,
                    is_guest=split.is_guest,
                    amount_owed=0
                ))

        expense_update.splits = calculated_splits

        # Recalculate total from items
        expense_update.amount = sum(item.price for item in expense_update.items)

    # Validate total amount vs splits
    total_split = sum(split.amount_owed for split in expense_update.splits)
    total_expense_guest = sum(expense_guest_amounts.values())
    total_all_participants = total_split + total_expense_guest
    # For itemized expenses, allow splits to be less than total (unassigned items absorbed by payer)
    if expense_update.split_type == "ITEMIZED":
        if total_all_participants > expense_update.amount:
            raise HTTPException(
                status_code=400,
                detail=f"Split amounts exceed total expense amount. Total: {expense_update.amount}, Sum: {total_all_participants}"
            )
    else:
        if abs(total_split - expense_update.amount) > 1:
            raise HTTPException(
                status_code=400,
                detail=f"Split amounts do not sum to total expense amount. Total: {expense_update.amount}, Sum: {total_split}"
            )

    # Validate all participants exist and are authorized
    # Skip expense guest validation since they use temp_guest_id references
    validate_expense_participants(
        db=db,
        payer_id=expense_update.payer_id,
        payer_is_guest=expense_update.payer_is_guest,
        splits=expense_update.splits,
        items=expense_update.items if expense_update.split_type == "ITEMIZED" else None,
        skip_expense_guest_validation=bool(temp_id_to_expense_guest),
        group_id=expense.group_id,
        current_user_id=current_user.id,
        expense_id=expense_id
    )

    # Validate item split details if itemized expense
    if expense_update.split_type == "ITEMIZED" and expense_update.items:
        validate_item_split_details(expense_update.items)

    # Which kind this update means for the stored row: a payload that names
    # kind (or the legacy is_settlement flag) decides; one that names neither
    # preserves what is stored, so a stale client's edit cannot silently
    # downgrade an income row and reverse the money's direction.
    new_kind = expense_update.resolved_kind(expense.kind)
    validate_positive_amount(new_kind, expense_update.amount)
    validate_income_kind(new_kind, expense_update.amount, expense_update.split_type)

    # Update expense fields
    # Normalize the date first for accurate comparison, then clamp to the
    # acceptable range so callers can't stamp an out-of-bounds date via PUT.
    normalized_update_date = normalize_date(expense_update.date)
    validate_date_range(normalized_update_date)

    # Check if date or currency changed, if so update exchange rate
    if expense.date != normalized_update_date or expense.currency != expense_update.currency:
        new_rate = get_exchange_rate_for_expense(normalized_update_date, expense_update.currency)
        expense.exchange_rate = str(new_rate)

    expense.description = expense_update.description
    expense.amount = expense_update.amount
    expense.currency = expense_update.currency
    expense.date = normalized_update_date
    expense.payer_id = expense_update.payer_id
    expense.payer_is_guest = expense_update.payer_is_guest
    expense.split_type = expense_update.split_type or "EQUAL"
    expense.icon = expense_update.icon
    expense.notes = expense_update.notes
    # new_kind came from whichever field the client sent — or from the stored
    # row when it sent neither; write both columns so the compat alias can
    # never drift from the kind that drives the ledger maths.
    expense.is_settlement = new_kind == models.KIND_SETTLEMENT
    expense.kind = new_kind
    if expense_update.receipt_image_path is not None:
        expense.receipt_image_path = expense_update.receipt_image_path

    # Delete old items and assignments first
    old_items = db.query(models.ExpenseItem).filter(
        models.ExpenseItem.expense_id == expense_id
    ).all()
    for old_item in old_items:
        db.query(models.ExpenseItemAssignment).filter(
            models.ExpenseItemAssignment.expense_item_id == old_item.id
        ).delete()
    db.query(models.ExpenseItem).filter(
        models.ExpenseItem.expense_id == expense_id
    ).delete()

    # Delete old splits
    db.query(models.ExpenseSplit).filter(models.ExpenseSplit.expense_id == expense_id).delete()

    # Create new splits
    for split in expense_update.splits:
        db_split = models.ExpenseSplit(
            expense_id=expense_id,
            user_id=split.user_id,
            is_guest=split.is_guest,
            amount_owed=split.amount_owed,
            percentage=split.percentage,
            shares=split.shares
        )
        db.add(db_split)

    # Update expense guest amounts from itemized calculation. Zero every saved
    # guest first: one whose items were all taken away is absent from the
    # calculation, and would otherwise keep owing its old share. So would every
    # guest on a bill edited away from ITEMIZED, the only split that charges
    # them, whose splits already cover the whole amount.
    db.query(models.ExpenseGuest).filter(
        models.ExpenseGuest.expense_id == expense_id
    ).update({models.ExpenseGuest.amount_owed: 0}, synchronize_session="fetch")
    if expense_guest_amounts:
        for temp_id, amount in expense_guest_amounts.items():
            # First check the temp_id mapping
            if temp_id in temp_id_to_expense_guest:
                temp_id_to_expense_guest[temp_id].amount_owed = amount
            else:
                # Fall back to looking up by stringified DB ID
                try:
                    eg_id = int(temp_id)
                    eg = db.query(models.ExpenseGuest).filter(
                        models.ExpenseGuest.expense_id == expense_id,
                        models.ExpenseGuest.id == eg_id
                    ).first()
                    if eg:
                        eg.amount_owed = amount
                except (ValueError, TypeError):
                    pass

    # Create new items if ITEMIZED
    if expense_update.split_type == "ITEMIZED" and expense_update.items:
        for item in expense_update.items:
            split_details_json = serialize_item_split_details(item, temp_id_to_expense_guest)

            db_item = models.ExpenseItem(
                expense_id=expense_id,
                description=item.description,
                price=item.price,
                is_tax_tip=item.is_tax_tip,
                split_type=getattr(item, 'split_type', 'EQUAL'),
                split_details=split_details_json
            )
            db.add(db_item)
            db.flush()
            db.refresh(db_item)

            # Store assignments
            for assignment in item.assignments:
                # Check if this is an expense guest assignment (via expense_guest_id or temp_guest_id)
                if assignment.expense_guest_id:
                    # Direct expense guest ID from edit flow
                    db_assignment = models.ExpenseItemAssignment(
                        expense_item_id=db_item.id,
                        user_id=None,
                        is_guest=False,
                        expense_guest_id=assignment.expense_guest_id
                    )
                    db.add(db_assignment)
                elif hasattr(assignment, 'temp_guest_id') and assignment.temp_guest_id:
                    # Look up the actual expense guest
                    expense_guest = None
                    # First check the temp_id mapping (built from expense_guests in update payload)
                    if assignment.temp_guest_id in temp_id_to_expense_guest:
                        expense_guest = temp_id_to_expense_guest[assignment.temp_guest_id]
                    else:
                        # Try to parse as integer ID (for updates where temp_guest_id is stringified DB ID)
                        try:
                            eg_id = int(assignment.temp_guest_id)
                            expense_guest = db.query(models.ExpenseGuest).filter(
                                models.ExpenseGuest.expense_id == expense_id,
                                models.ExpenseGuest.id == eg_id
                            ).first()
                        except (ValueError, TypeError):
                            pass
                    if expense_guest:
                        db_assignment = models.ExpenseItemAssignment(
                            expense_item_id=db_item.id,
                            user_id=None,
                            is_guest=False,
                            expense_guest_id=expense_guest.id
                        )
                        db.add(db_assignment)
                else:
                    # Regular user or group guest. A saved expense guest always
                    # arrives with expense_guest_id (above), so user_id is never
                    # read as a guest's id: the two id spaces overlap, and
                    # guessing put real users on the bill as somebody's guest.
                    db_assignment = models.ExpenseItemAssignment(
                        expense_item_id=db_item.id,
                        user_id=assignment.user_id,
                        is_guest=assignment.is_guest,
                        expense_guest_id=None
                    )
                    db.add(db_assignment)

    db.flush()
    changes = diff_states(state_before, expense_state(db, expense))
    # Saving the form untouched is not worth an entry.
    if changes:
        record_event(db, expense, current_user.id, UPDATED, changes)
    db.commit()
    db.refresh(expense)
    return expense


@router.delete("/expenses/{expense_id}")
def delete_expense(
    expense_id: int, 
    current_user: Annotated[models.User, Depends(get_current_user)], 
    db: Session = Depends(get_db)
):
    expense = db.query(models.Expense).filter(models.Expense.id == expense_id).first()
    if not expense:
        raise HTTPException(status_code=404, detail="Expense not found")

    _verify_can_change_expense(db, expense, current_user.id, "delete")

    # Hidden, not erased: its splits, items, guests, receipt and the link from
    # the tab it came from all stay, so that restoring brings it back whole.
    expense.deleted_at = datetime.utcnow()
    expense.deleted_by_id = current_user.id
    record_event(db, expense, current_user.id, DELETED)
    db.commit()

    return {"message": "Expense deleted successfully"}


@router.get("/groups/{group_id}/expenses", response_model=list[schemas.ExpenseWithSplits])
def get_group_expenses(
    group_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db)
):
    group = get_group_or_404(db, group_id)
    verify_group_membership(db, group_id, current_user.id)

    # 1. Fetch all expenses
    expenses = db.query(models.Expense).filter(
        models.Expense.group_id == group_id
    ).order_by(models.Expense.date.desc(), models.Expense.id.desc()).all()

    if not expenses:
        return []

    expense_ids = [e.id for e in expenses]

    # For ITEMIZED expenses, check which ones have items with no assignments (incomplete)
    itemized_expense_ids = [e.id for e in expenses if e.split_type == "ITEMIZED"]
    expenses_with_unassigned = set()

    if itemized_expense_ids:
        # Get all non-tax/tip items for itemized expenses
        items = db.query(models.ExpenseItem).filter(
            models.ExpenseItem.expense_id.in_(itemized_expense_ids),
            models.ExpenseItem.is_tax_tip == False
        ).all()

        if items:
            item_ids = [i.id for i in items]

            # Get all assignments for these items
            all_assignments = db.query(models.ExpenseItemAssignment).filter(
                models.ExpenseItemAssignment.expense_item_id.in_(item_ids)
            ).all()

            # Group assignments by item_id
            assignments_by_item = {}
            for assignment in all_assignments:
                if assignment.expense_item_id not in assignments_by_item:
                    assignments_by_item[assignment.expense_item_id] = []
                assignments_by_item[assignment.expense_item_id].append(assignment)

            # Check which items have no assignments
            for item in items:
                if item.id not in assignments_by_item or len(assignments_by_item[item.id]) == 0:
                    expenses_with_unassigned.add(item.expense_id)

    # 2. Fetch all splits for these expenses
    all_splits = db.query(models.ExpenseSplit).filter(
        models.ExpenseSplit.expense_id.in_(expense_ids)
    ).all()

    # Group splits by expense_id
    splits_by_expense = {}
    user_ids = set()
    guest_ids = set()

    for split in all_splits:
        if split.expense_id not in splits_by_expense:
            splits_by_expense[split.expense_id] = []
        splits_by_expense[split.expense_id].append(split)

        if split.is_guest:
            guest_ids.add(split.user_id)
        else:
            user_ids.add(split.user_id)

    # 3. Batch fetch users and guests
    users = {}
    if user_ids:
        user_records = db.query(models.User).filter(models.User.id.in_(user_ids)).all()
        users = {u.id: u for u in user_records}

    guests = {}
    if guest_ids:
        guest_records = db.query(models.GuestMember).filter(models.GuestMember.id.in_(guest_ids)).all()
        guests = {g.id: g for g in guest_records}

    # Optimization: Batch fetch users who claimed guests to avoid N+1 queries
    claimed_user_ids = {g.claimed_by_id for g in guests.values() if g.claimed_by_id}
    # Only fetch users we haven't already fetched
    missing_claimed_ids = claimed_user_ids - set(users.keys())

    if missing_claimed_ids:
        claimed_users = db.query(models.User).filter(models.User.id.in_(missing_claimed_ids)).all()
        for u in claimed_users:
            users[u.id] = u

    # 4. Assemble the result
    result = []
    for expense in expenses:
        expense_splits = splits_by_expense.get(expense.id, [])

        # Build splits with user names
        splits_with_names = []
        for split in expense_splits:
            if split.is_guest:
                guest = guests.get(split.user_id)
                if guest:
                    # Optimized: Use pre-fetched users dictionary instead of querying DB
                    if guest.claimed_by_id and guest.claimed_by_id in users:
                        claimed_user = users[guest.claimed_by_id]
                        user_name = (claimed_user.full_name or claimed_user.email)
                    else:
                        user_name = guest.name
                else:
                    user_name = "Unknown Guest"
            else:
                user = users.get(split.user_id)
                user_name = (user.full_name or user.email) if user else "Unknown User"

            splits_with_names.append(schemas.ExpenseSplitDetail(
                id=split.id,
                expense_id=split.expense_id,
                user_id=split.user_id,
                is_guest=split.is_guest,
                amount_owed=split.amount_owed,
                percentage=split.percentage,
                shares=split.shares,
                user_name=user_name
            ))

        # Calculate display exchange rate relative to group's default currency
        display_exchange_rate = expense.exchange_rate
        exchange_rate_target_currency = "USD"  # Default to USD

        if expense.exchange_rate and group.default_currency != "USD":
            try:
                expense_to_usd = float(expense.exchange_rate)
                # Fetch historical USD to group.default_currency rate
                usd_to_group_currency = fetch_historical_exchange_rate(
                    expense.date.split('T')[0],
                    "USD",
                    group.default_currency
                )
                if usd_to_group_currency is not None:
                    display_rate = expense_to_usd * usd_to_group_currency
                    display_exchange_rate = f"{display_rate:.6f}".rstrip('0').rstrip('.')
                    exchange_rate_target_currency = group.default_currency
            except (ValueError, TypeError):
                pass

        expense_dict = {
            "id": expense.id,
            "description": expense.description,
            "amount": expense.amount,
            "currency": expense.currency,
            "date": expense.date,
            "payer_id": expense.payer_id,
            "payer_is_guest": expense.payer_is_guest,
            "payer_is_expense_guest": getattr(expense, 'payer_is_expense_guest', False),
            "group_id": expense.group_id,
            "created_by_id": expense.created_by_id,
            "split_type": expense.split_type,
            "splits": splits_with_names,
            "items": [],
            "expense_guests": [],
            "exchange_rate": display_exchange_rate,
            "exchange_rate_target_currency": exchange_rate_target_currency,
            "icon": expense.icon,
            # Already on the row we loaded. Leaving it out made the schema
            # default fill in None, so a group's expenses came back looking as
            # though none of them had ever been photographed.
            "receipt_image_path": expense.receipt_image_path,
            "notes": expense.notes,
            "is_settlement": expense.is_settlement,
            "kind": expense.kind,
            "has_unknown_assignments": expense.id in expenses_with_unassigned
        }
        result.append(expense_dict)

    return result


@router.patch("/expenses/{expense_id}/guests/{guest_id}/paid", response_model=schemas.ExpenseGuestResponse)
def toggle_expense_guest_paid(
    expense_id: int,
    guest_id: int,
    paid_update: schemas.ExpenseGuestPaidUpdate,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db)
):
    """Toggle the paid status of an expense guest."""
    # Get the expense
    expense = db.query(models.Expense).filter(models.Expense.id == expense_id).first()
    if not expense:
        raise HTTPException(status_code=404, detail="Expense not found")

    # Verify this is a non-group expense
    if expense.group_id is not None:
        raise HTTPException(status_code=400, detail="Expense guests are only for non-group expenses")

    # Verify user has access (must be the expense creator)
    if expense.created_by_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the expense creator can update guest paid status")

    # Get the expense guest
    expense_guest = db.query(models.ExpenseGuest).filter(
        models.ExpenseGuest.id == guest_id,
        models.ExpenseGuest.expense_id == expense_id
    ).first()
    if not expense_guest:
        raise HTTPException(status_code=404, detail="Expense guest not found")

    # Update paid status
    expense_guest.paid = paid_update.paid
    expense_guest.paid_at = datetime.utcnow() if paid_update.paid else None

    db.commit()
    db.refresh(expense_guest)

    return schemas.ExpenseGuestResponse(
        id=expense_guest.id,
        expense_id=expense_guest.expense_id,
        name=expense_guest.name,
        amount_owed=expense_guest.amount_owed,
        paid=expense_guest.paid,
        paid_at=expense_guest.paid_at
    )
