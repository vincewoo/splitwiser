"""Balances router: balance calculations and debt simplification."""

from typing import Annotated, Optional

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

import models
import schemas
from database import get_db
from dependencies import get_current_user
from utils.balances import (
    calculate_net_balances,
    is_dust,
    ledger_sign,
    plan_group_settlement,
)
from utils.currency import get_current_exchange_rates
from utils.display import get_participant_display_name
from utils.group_balances import build_group_balances
from utils.validation import get_group_or_404, verify_group_membership

router = APIRouter(tags=["balances"])


@router.get("/groups/{group_id}/balances", response_model=list[schemas.GroupBalance])
def get_group_balances(
    group_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db),
    convert_to: Optional[str] = None  # Optional: convert all balances to this currency using historical rates
):
    get_group_or_404(db, group_id)
    verify_group_membership(db, group_id, current_user.id)

    return build_group_balances(db, group_id, convert_to, lambda u: u.full_name or u.email)


@router.get("/balances", response_model=dict[str, list[schemas.Balance]])
def get_balances(
    current_user: Annotated[models.User, Depends(get_current_user)], 
    db: Session = Depends(get_db),
    convert_to: Optional[str] = None  # Optional: convert all group balances from their default currencies to this currency
):
    """
    Get user's balances across all groups and 1-to-1 IOUs.
    
    By default, group balances are consolidated to each group's default currency.
    If convert_to is provided, all group balances are converted to that currency.
    
    Uses the same calculate_net_balances logic as the Group page for consistency.
    """
    # Get all groups the user is a member of
    user_memberships = db.query(models.GroupMember).filter(
        models.GroupMember.user_id == current_user.id
    ).all()
    
    user_group_ids = {m.group_id for m in user_memberships}
    
    # Batch fetch groups
    groups_map = {}
    if user_group_ids:
        groups = db.query(models.Group).filter(models.Group.id.in_(user_group_ids)).all()
        groups_map = {g.id: g for g in groups}
    
    result = {"balances": []}
    
    # Get exchange rates for conversion (if convert_to is specified)
    exchange_rates = get_current_exchange_rates() if convert_to else None
    
    def convert_amount(amount: float, from_currency: str, to_currency: str) -> float:
        """Convert amount from from_currency to to_currency using current rates."""
        if from_currency == to_currency:
            return amount
        from_rate = exchange_rates.get(from_currency, 1.0)
        to_rate = exchange_rates.get(to_currency, 1.0)
        amount_in_usd = amount / from_rate
        return amount_in_usd * to_rate
    
    # For each group, calculate user's net balance using the same logic as Group page
    for group_id in user_group_ids:
        group = groups_map.get(group_id)
        if not group:
            continue
            
        group_default_currency = group.default_currency or "USD"
        
        # Use calculate_net_balances - same function as Group page
        # This handles managed members, historical exchange rates, etc.
        net_balances = calculate_net_balances(db, group_id, target_currency=group_default_currency)
        
        # Find current user's balance in this group
        user_key = (current_user.id, False)  # (user_id, is_guest=False)
        user_balance = net_balances.get(user_key, 0)
        
        # Determine display currency
        display_currency = convert_to if convert_to else group_default_currency

        # Convert BEFORE the dust check: a balance worth whole cents in the
        # group's currency can still land under half a cent in the display
        # currency (e.g. a 1-yen balance viewed in USD), and would render as
        # -$0.00. The decision has to be made on the amount the client will
        # actually show.
        if convert_to and convert_to != group_default_currency:
            user_balance = convert_amount(user_balance, group_default_currency, convert_to)

        # Amounts are in cents: skip anything that rounds to zero cents, such as
        # sub-cent conversion dust left behind by settling a multi-currency
        # group, which would otherwise display as -$0.00.
        if not is_dust(user_balance):
            result["balances"].append(schemas.Balance(
                user_id=0,
                full_name=group.name,
                amount=user_balance,
                currency=display_currency,
                is_guest=True,
                group_name=group.name,
                group_id=group_id
            ))
    
    # Handle 1-to-1 IOUs (non-group expenses) - these are still calculated separately
    # For now, keep the existing logic for individual user balances
    paid_expenses = db.query(models.Expense).filter(
        models.Expense.payer_id == current_user.id,
        models.Expense.payer_is_guest == False,
        models.Expense.group_id == None  # Only non-group expenses
    ).all()

    my_splits = db.query(models.ExpenseSplit).filter(
        models.ExpenseSplit.user_id == current_user.id,
        models.ExpenseSplit.is_guest == False
    ).all()

    user_balances = {}  # (user_id, currency) -> amount

    # Batch fetch splits for paid expenses
    paid_expense_ids = [e.id for e in paid_expenses]
    splits_for_paid_expenses = []
    if paid_expense_ids:
        splits_for_paid_expenses = db.query(models.ExpenseSplit).filter(
            models.ExpenseSplit.expense_id.in_(paid_expense_ids)
        ).all()

    splits_by_expense = {}
    for split in splits_for_paid_expenses:
        if split.expense_id not in splits_by_expense:
            splits_by_expense[split.expense_id] = []
        splits_by_expense[split.expense_id].append(split)

    # Batch fetch expenses for my_splits (only non-group)
    my_split_expense_ids = [s.expense_id for s in my_splits]
    expenses_for_my_splits = {}
    if my_split_expense_ids:
        expenses_list = db.query(models.Expense).filter(
            models.Expense.id.in_(my_split_expense_ids),
            models.Expense.group_id == None  # Only non-group
        ).all()
        expenses_for_my_splits = {e.id: e for e in expenses_list}

    # Analyze expenses I paid (1-to-1 only). For income ("money received")
    # the direction flips: the receiver owes the split participants.
    for expense in paid_expenses:
        splits = splits_by_expense.get(expense.id, [])
        sign = ledger_sign(expense)
        for split in splits:
            if split.user_id == current_user.id and not split.is_guest:
                continue
            if not split.is_guest:  # Only handle user splits, not guests
                key = (split.user_id, expense.currency)
                user_balances[key] = user_balances.get(key, 0) + sign * split.amount_owed

    # Analyze expenses I owe (1-to-1 only)
    for split in my_splits:
        expense = expenses_for_my_splits.get(split.expense_id)
        if not expense:
            continue
        if expense.payer_id == current_user.id and not expense.payer_is_guest:
            continue
        if not expense.payer_is_guest:  # Only handle user payers
            sign = ledger_sign(expense)
            key = (expense.payer_id, expense.currency)
            user_balances[key] = user_balances.get(key, 0) - sign * split.amount_owed

    # Batch fetch users for display names
    user_ids = {uid for uid, _ in user_balances.keys()}
    users_map = {}
    if user_ids:
        users = db.query(models.User).filter(models.User.id.in_(user_ids)).all()
        users_map = {u.id: u for u in users}

    # Add individual user balances
    for (uid, currency), amount in user_balances.items():
        if amount != 0:
            user = users_map.get(uid)
            full_name = user.full_name if user else f"User {uid}"
            result["balances"].append(schemas.Balance(
                user_id=uid, 
                full_name=full_name, 
                amount=amount, 
                currency=currency,
                is_guest=False
            ))

    return result


@router.get("/exchange_rates")
def get_exchange_rates():
    """Get current exchange rates from API or fallback to static rates."""
    return get_current_exchange_rates()


@router.get("/simplify_debts/{group_id}")
def simplify_debts(
    group_id: int,
    current_user: Annotated[models.User, Depends(get_current_user)],
    db: Session = Depends(get_db)
):
    """Simplify debts in a group using a graph algorithm. Returns transactions in group's default currency."""
    # Get group to determine default currency
    group = get_group_or_404(db, group_id)
    verify_group_membership(db, group_id, current_user.id)

    target_currency = group.default_currency or "USD"

    # Net balances with management relationships aggregated, and the payments
    # that clear them. The plan is anchored so that recording one of these
    # payments does not rewrite the others — a group that has been told the
    # amounts should not watch them move as people pay.
    net_balances, transactions = plan_group_settlement(db, group_id, target_currency)

    # Who the ids in those transactions refer to.
    #
    # Without this the caller has bare ids and can only name the people it
    # already knows — i.e. friends — so a fellow group member you have not
    # befriended shows up as a number, and cannot be offered a Venmo hand-off.
    # This endpoint has already established that the caller is a member of the
    # group, which is exactly the audience allowed to see both.
    participants = []
    for (uid, is_guest) in net_balances:
        entry = {
            "user_id": uid,
            "is_guest": is_guest,
            "display_name": get_participant_display_name(uid, is_guest, db),
            "venmo_username": None,
        }
        if not is_guest:
            user = db.query(models.User).filter(models.User.id == uid).first()
            if user:
                entry["venmo_username"] = user.venmo_username
        participants.append(entry)

    return {"transactions": transactions, "participants": participants}
