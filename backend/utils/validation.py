"""Validation utilities for group membership, access control, and expense participants."""

from fastapi import HTTPException
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

import models
import schemas
from utils.splits import get_assignment_key


def get_user_by_email(db: Session, email: str):
    """
    Get a user by their email address, ignoring case.

    New accounts are stored in lower case, but older ones kept whatever was
    typed, and two of them may differ only by case. An exact match wins, so
    each of those people still reaches their own account.
    """
    return db.query(models.User).filter(
        func.lower(models.User.email) == func.lower(email)
    ).order_by(
        (models.User.email == email).desc(), models.User.id
    ).first()


def normalize_email(email: str) -> str:
    """The form an email address is stored in, so one address is one account."""
    return email.strip().lower()


def get_group_or_404(db: Session, group_id: int):
    """Get a group by ID or raise 404 if not found."""
    group = db.query(models.Group).filter(models.Group.id == group_id).first()
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")
    return group


def verify_group_membership(db: Session, group_id: int, user_id: int):
    """Verify that a user is a member of a group, raise 403 if not."""
    member = db.query(models.GroupMember).filter(
        models.GroupMember.group_id == group_id,
        models.GroupMember.user_id == user_id
    ).first()
    if not member:
        raise HTTPException(status_code=403, detail="You are not a member of this group")
    return member


def verify_group_ownership(db: Session, group_id: int, user_id: int):
    """Verify that a user owns a group, raise 403 if not."""
    group = get_group_or_404(db, group_id)
    if group.created_by_id != user_id:
        raise HTTPException(status_code=403, detail="Only the group owner can perform this action")
    return group


def is_friend(db: Session, user_id1: int, user_id2: int) -> bool:
    """Check if two users are friends."""
    friendship = db.query(models.Friendship).filter(
        or_(
            and_(models.Friendship.user_id1 == user_id1, models.Friendship.user_id2 == user_id2),
            and_(models.Friendship.user_id1 == user_id2, models.Friendship.user_id2 == user_id1)
        )
    ).first()
    return friendship is not None


def is_group_member(db: Session, group_id: int, user_id: int) -> bool:
    """Check if a user is a member of a group."""
    member = db.query(models.GroupMember).filter(
        models.GroupMember.group_id == group_id,
        models.GroupMember.user_id == user_id
    ).first()
    return member is not None


def validate_expense_participants(
    db: Session,
    payer_id: int,
    payer_is_guest: bool,
    splits: list[schemas.ExpenseSplitBase],
    items: list[schemas.ExpenseItemCreate] | None = None,
    skip_expense_guest_validation: bool = False,
    group_id: int | None = None,
    current_user_id: int | None = None,
    expense_id: int | None = None
) -> None:
    """Validate that all participants (payer, split participants, item assignees) exist and are authorized.

    Args:
        skip_expense_guest_validation: If True, skip validation for expense guests (they're created during expense creation)
        group_id: If provided, validates that all participants belong to this group.
        current_user_id: If provided (and group_id is None), validates that all participants are friends of this user.
        expense_id: The expense being edited. An expense_guest_id assignment must then name one of its
            saved ad-hoc guests (400 otherwise), and is not checked as a user. On a non-group
            expense, the people already on it (its payer and split users) also pass the friend
            check: they got there without one, e.g. by claiming from a tab, and an edit must not
            be refused for keeping them. Adding somebody new still takes a friendship.
    """
    already_on: set = set()
    if expense_id is not None and not group_id and current_user_id:
        saved = db.query(models.Expense).filter(models.Expense.id == expense_id).first()
        if saved and not saved.payer_is_guest:
            already_on.add(saved.payer_id)
        already_on.update(
            uid for (uid,) in db.query(models.ExpenseSplit.user_id).filter(
                models.ExpenseSplit.expense_id == expense_id,
                models.ExpenseSplit.is_guest == False,
            )
        )

    def allowed(user_id: int) -> bool:
        return user_id == current_user_id or user_id in already_on or is_friend(
            db, current_user_id, user_id
        )

    # Validate payer
    if payer_is_guest:
        payer = db.query(models.GuestMember).filter(models.GuestMember.id == payer_id).first()
        if not payer:
            raise HTTPException(status_code=400, detail=f"Guest payer with ID {payer_id} not found")
        if group_id and payer.group_id != group_id:
            raise HTTPException(status_code=400, detail=f"Guest payer with ID {payer_id} does not belong to group {group_id}")
    else:
        payer = db.query(models.User).filter(models.User.id == payer_id).first()
        if not payer:
            raise HTTPException(status_code=400, detail=f"User payer with ID {payer_id} not found")

        # Validation for group expense
        if group_id:
            if not is_group_member(db, group_id, payer_id):
                raise HTTPException(status_code=400, detail=f"Payer with ID {payer_id} is not a member of the group")

        # Validation for non-group expense (Friendship check)
        elif current_user_id:
            if not allowed(payer_id):
                raise HTTPException(status_code=400, detail=f"Payer with ID {payer_id} is not a friend")

    # Validate split participants
    for split in splits:
        if split.is_guest:
            guest = db.query(models.GuestMember).filter(models.GuestMember.id == split.user_id).first()
            if not guest:
                raise HTTPException(status_code=400, detail=f"Guest with ID {split.user_id} not found in splits")

            # Guest validation
            if group_id and guest.group_id != group_id:
                 raise HTTPException(status_code=400, detail=f"Guest with ID {split.user_id} does not belong to group {group_id}")
            elif not group_id and current_user_id:
                 # Ensure current user has access to this guest (must be in the same group)
                 if not is_group_member(db, guest.group_id, current_user_id):
                     raise HTTPException(status_code=400, detail=f"You do not have access to guest with ID {split.user_id}")
        else:
            user = db.query(models.User).filter(models.User.id == split.user_id).first()
            if not user:
                raise HTTPException(status_code=400, detail=f"User with ID {split.user_id} not found in splits")

            # User validation
            if group_id:
                if not is_group_member(db, group_id, split.user_id):
                    raise HTTPException(status_code=400, detail=f"User with ID {split.user_id} is not a member of the group")
            elif current_user_id:
                if not allowed(split.user_id):
                    raise HTTPException(status_code=400, detail=f"User with ID {split.user_id} is not a friend")

    # Validate item assignments if provided
    if items:
        for item in items:
            if item.assignments:
                for assignment in item.assignments:
                    # A saved ad-hoc guest from the edit flow. Older clients echo the
                    # guest's id into user_id too; checking that as a user would
                    # refuse the save whenever it collides with a non-friend's id.
                    # Safe only because the save ignores user_id on these.
                    # Checked before the temp_guest_id skip: the save trusts this
                    # id whatever else the assignment carries.
                    if expense_id is not None and assignment.expense_guest_id is not None:
                        expense_guest = db.query(models.ExpenseGuest).filter(
                            models.ExpenseGuest.id == assignment.expense_guest_id,
                            models.ExpenseGuest.expense_id == expense_id
                        ).first()
                        if not expense_guest:
                            raise HTTPException(status_code=400, detail=f"Expense guest with ID {assignment.expense_guest_id} not found on this expense")
                        continue

                    # Skip expense guest assignments (they use temp_guest_id)
                    if skip_expense_guest_validation and assignment.temp_guest_id:
                        continue

                    # Skip if no user_id (expense guest assignment)
                    if assignment.user_id is None:
                        continue

                    if assignment.is_guest:
                        guest = db.query(models.GuestMember).filter(models.GuestMember.id == assignment.user_id).first()
                        if not guest:
                            raise HTTPException(status_code=400, detail=f"Guest with ID {assignment.user_id} not found in item assignments")

                        # Guest validation
                        if group_id and guest.group_id != group_id:
                             raise HTTPException(status_code=400, detail=f"Guest with ID {assignment.user_id} does not belong to group {group_id}")
                        elif not group_id and current_user_id:
                             if not is_group_member(db, guest.group_id, current_user_id):
                                 raise HTTPException(status_code=400, detail=f"You do not have access to guest with ID {assignment.user_id}")

                    else:
                        user = db.query(models.User).filter(models.User.id == assignment.user_id).first()
                        if not user:
                            raise HTTPException(status_code=400, detail=f"User with ID {assignment.user_id} not found in item assignments")

                        # User validation
                        if group_id:
                            if not is_group_member(db, group_id, assignment.user_id):
                                raise HTTPException(status_code=400, detail=f"User with ID {assignment.user_id} is not a member of the group")
                        elif current_user_id:
                            if not allowed(assignment.user_id):
                                raise HTTPException(status_code=400, detail=f"User with ID {assignment.user_id} is not a friend")


def _detail_field(detail: object, name: str, default: float) -> float:
    """Read one field from a split-detail entry, which may be a dict or a model."""
    if isinstance(detail, dict):
        value = detail.get(name)
    else:
        value = getattr(detail, name, None)
    return default if value is None else value


def validate_item_split_details(items: list[schemas.ExpenseItemCreate]) -> None:
    """Validate that item split details are valid for their split types."""
    for item_idx, item in enumerate(items):
        if not hasattr(item, 'split_type'):
            continue

        split_type = item.split_type
        split_details = getattr(item, 'split_details', {}) or {}

        # Skip validation for EQUAL splits
        if split_type == 'EQUAL' or len(item.assignments) <= 1:
            continue

        # Validate that split_details exist for non-EQUAL splits
        if split_type != 'EQUAL' and not split_details:
            raise HTTPException(
                status_code=400,
                detail=f"Item {item_idx + 1}: Split details required for {split_type} split"
            )

        # Validate EXACT splits
        if split_type == 'EXACT':
            total_amount = 0
            for assignment in item.assignments:
                key = get_assignment_key(assignment)
                amount = _detail_field(split_details.get(key), 'amount', 0)
                total_amount += amount

            # Allow small discrepancy for rounding
            if abs(total_amount - item.price) > len(item.assignments):
                raise HTTPException(
                    status_code=400,
                    detail=f"Item {item_idx + 1}: Exact amounts (${total_amount/100:.2f}) don't match item price (${item.price/100:.2f})"
                )

        # Validate PERCENT splits
        elif split_type == 'PERCENT':
            total_percentage = 0
            for assignment in item.assignments:
                key = get_assignment_key(assignment)
                percentage = _detail_field(split_details.get(key), 'percentage', 0)
                total_percentage += percentage

            # Allow small discrepancy for rounding
            if abs(total_percentage - 100) > 0.01:
                raise HTTPException(
                    status_code=400,
                    detail=f"Item {item_idx + 1}: Percentages must add up to 100% (currently {total_percentage}%)"
                )

        # Validate SHARES splits
        elif split_type == 'SHARES':
            total_shares = 0
            for assignment in item.assignments:
                key = get_assignment_key(assignment)
                shares = _detail_field(split_details.get(key), 'shares', 1)
                if shares < 1:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Item {item_idx + 1}: Shares must be at least 1"
                    )
                total_shares += shares

            if total_shares == 0:
                raise HTTPException(
                    status_code=400,
                    detail=f"Item {item_idx + 1}: Total shares must be greater than 0"
                )
