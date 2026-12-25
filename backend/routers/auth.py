"""Authentication router: sign-up, login, refresh token, logout."""

import asyncio
from datetime import datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

import auth
import models
import schemas
from database import get_db
from dependencies import get_current_user
from utils.email import is_email_configured, send_signup_confirmation_email
from utils.guest_claim import claim_guest_for_new_user
from utils.rate_limiter import auth_rate_limiter
from utils.validation import get_user_by_email, normalize_email

router = APIRouter(tags=["auth"])


# How often one address can be sent a sign-up link, whoever is asking.
MAX_SIGNUP_EMAILS_PER_HOUR = 5


def _start_session(db: Session, user: models.User) -> dict:
    """Issue the tokens that sign a user in. The caller commits."""
    access_token = auth.create_access_token(
        data={"sub": user.email},
        expires_delta=timedelta(minutes=auth.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    refresh_token = auth.create_refresh_token()
    db.add(models.RefreshToken(
        user_id=user.id,
        token_hash=auth.hash_token(refresh_token),
        expires_at=auth.get_refresh_token_expiry()
    ))
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer"
    }


def _open_account(
    db: Session,
    email: str,
    hashed_password: str,
    full_name: str | None,
    claim_guest_id: int | None,
    share_link_id: str | None,
    email_verified: bool,
) -> dict:
    """Create the user, claim their guest seat if they had one, and sign them in."""
    try:
        user = models.User(
            email=email,
            hashed_password=hashed_password,
            full_name=full_name,
            email_verified=email_verified,
        )
        db.add(user)
        db.flush()  # Gets the user ID without committing transaction

        claimed_group_id = None
        if claim_guest_id and share_link_id:
            claimed_group_id = claim_guest_for_new_user(db, user, claim_guest_id, share_link_id)

        session = _start_session(db, user)
        # The address has an account now, so no other sign-up for it can finish.
        db.query(models.PendingRegistration).filter(
            models.PendingRegistration.email == email
        ).delete()

        # Single commit at the end - atomic transaction
        db.commit()
    except Exception as e:
        db.rollback()
        print(f"Registration failed, rolling back: {e}")
        raise HTTPException(status_code=500, detail="Registration failed. Please try again.") from e

    if claimed_group_id:
        session["claimed_group_id"] = claimed_group_id
    return session


def _send_signup_link(db: Session, pending: models.PendingRegistration) -> dict:
    """Save a sign-up that waits for its address to be confirmed, and email the link."""
    now = datetime.utcnow()
    db.query(models.PendingRegistration).filter(
        models.PendingRegistration.expires_at < now
    ).delete()

    recent = db.query(models.PendingRegistration).filter(
        models.PendingRegistration.email == pending.email,
        models.PendingRegistration.created_at > now - timedelta(hours=1)
    ).count()
    if recent >= MAX_SIGNUP_EMAILS_PER_HOUR:
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="We've already sent several links to this address. Check your inbox, or try again in an hour."
        )

    token = auth.create_email_verification_token()
    pending.token_hash = auth.hash_token(token)
    pending.expires_at = auth.get_email_verification_token_expiry()
    db.add(pending)
    db.commit()

    # This runs in a worker thread, so the event loop is not held up meanwhile.
    if not asyncio.run(send_signup_confirmation_email(pending.email, token)):
        db.delete(pending)
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="We couldn't send the confirmation email. Please try again in a few minutes."
        )

    return {"verification_required": True, "email": pending.email}


def _find_pending_registration(db: Session, email: str, password: str) -> models.PendingRegistration | None:
    """The unconfirmed sign-up these credentials belong to, if there is one."""
    # Anyone can sign up as this address, so there may be several, each with
    # its own password. Only the latest few are tried: hashing is slow.
    candidates = db.query(models.PendingRegistration).filter(
        models.PendingRegistration.email == normalize_email(email),
        models.PendingRegistration.expires_at > datetime.utcnow()
    ).order_by(models.PendingRegistration.id.desc()).limit(MAX_SIGNUP_EMAILS_PER_HOUR)
    for pending in candidates:
        if auth.verify_password(password, pending.hashed_password):
            return pending
    return None


@router.post(
    "/register",
    response_model=schemas.Token | schemas.RegistrationPending,
    dependencies=[Depends(auth_rate_limiter)]
)
def register_user(
    user: schemas.UserCreate,
    response: Response,
    db: Session = Depends(get_db)
):
    """
    Sign up with an email address and password.

    No account exists until the link sent to that address is confirmed (202),
    so nobody can hold an account under somebody else's address. A server with
    no email service cannot ask, and opens the account straight away (200).
    """
    if get_user_by_email(db, email=user.email):
        raise HTTPException(status_code=400, detail="Email already registered")

    email = normalize_email(user.email)
    hashed_password = auth.get_password_hash(user.password)

    if not is_email_configured():
        return _open_account(
            db, email, hashed_password, user.full_name,
            user.claim_guest_id, user.share_link_id, email_verified=False,
        )

    response.status_code = status.HTTP_202_ACCEPTED
    return _send_signup_link(db, models.PendingRegistration(
        email=email,
        hashed_password=hashed_password,
        full_name=user.full_name,
        claim_guest_id=user.claim_guest_id,
        share_link_id=user.share_link_id,
    ))


@router.post("/register/confirm", response_model=schemas.Token, dependencies=[Depends(auth_rate_limiter)])
def confirm_registration(request: schemas.VerifyEmailRequest, db: Session = Depends(get_db)):
    """Open the account a sign-up link was sent for, and sign its owner in."""
    pending = db.query(models.PendingRegistration).filter(
        models.PendingRegistration.token_hash == auth.hash_token(request.token),
        models.PendingRegistration.expires_at > datetime.utcnow()
    ).first()
    if not pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This link has expired or has already been used."
        )

    # Somebody may have signed in with Google, or changed their address to
    # this one, since the link was sent.
    if get_user_by_email(db, pending.email):
        raise HTTPException(status_code=400, detail="Email already registered")

    return _open_account(
        db, pending.email, pending.hashed_password, pending.full_name,
        pending.claim_guest_id, pending.share_link_id, email_verified=True,
    )


@router.post(
    "/register/resend",
    response_model=schemas.RegistrationPending,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(auth_rate_limiter)]
)
def resend_registration_link(request: schemas.ResendRegistrationRequest, db: Session = Depends(get_db)):
    """Send another link for an unconfirmed sign-up. Earlier links keep working."""
    pending = _find_pending_registration(db, request.email, request.password)
    if not pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This sign-up has expired or is already confirmed. Try signing in, or register again."
        )
    return _send_signup_link(db, models.PendingRegistration(
        email=pending.email,
        hashed_password=pending.hashed_password,
        full_name=pending.full_name,
        claim_guest_id=pending.claim_guest_id,
        share_link_id=pending.share_link_id,
    ))


@router.post("/token", dependencies=[Depends(auth_rate_limiter)])
def login_for_access_token(form_data: Annotated[OAuth2PasswordRequestForm, Depends()], db: Session = Depends(get_db)):
    user = get_user_by_email(db, form_data.username)
    # The right password for a sign-up nobody has confirmed yet. Only whoever
    # chose that password is told so; everyone else gets the usual refusal.
    if not user and _find_pending_registration(db, form_data.username, form_data.password):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Confirm your email address first. Check your inbox for the link."
        )
    # Check if user exists and has a password (OAuth-only users cannot use password login)
    if not user or not user.hashed_password or not auth.verify_password(form_data.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Update last login timestamp
    user.last_login_at = datetime.utcnow()

    session = _start_session(db, user)
    db.commit()
    return session


@router.post("/auth/refresh", dependencies=[Depends(auth_rate_limiter)])
def refresh_access_token(request: schemas.RefreshTokenRequest, db: Session = Depends(get_db)):
    """Exchange a valid refresh token for a new access token"""
    token_hash = auth.hash_token(request.refresh_token)
    
    # Find the refresh token in database
    db_token = db.query(models.RefreshToken).filter(
        models.RefreshToken.token_hash == token_hash,
        models.RefreshToken.revoked == False,
        models.RefreshToken.expires_at > datetime.utcnow()
    ).first()
    
    if not db_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token"
        )
    
    # Get user
    user = db.query(models.User).filter(models.User.id == db_token.user_id).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    
    # Create new access token
    access_token_expires = timedelta(minutes=auth.ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = auth.create_access_token(
        data={"sub": user.email}, expires_delta=access_token_expires
    )
    
    return {
        "access_token": access_token,
        "token_type": "bearer"
    }


@router.post("/auth/logout", dependencies=[Depends(auth_rate_limiter)])
def logout(request: schemas.RefreshTokenRequest, db: Session = Depends(get_db)):
    """Revoke a refresh token (logout)"""
    token_hash = auth.hash_token(request.refresh_token)
    
    # Find and revoke the token
    db_token = db.query(models.RefreshToken).filter(
        models.RefreshToken.token_hash == token_hash
    ).first()
    
    if db_token:
        db_token.revoked = True
        db.commit()
    
    return {"message": "Logged out successfully"}


@router.get("/users/me", response_model=schemas.User)
async def read_users_me(current_user: Annotated[models.User, Depends(get_current_user)]):
    return current_user
