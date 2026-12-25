"""OAuth router: Google Sign-In authentication."""

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

import auth
import models
import schemas
from database import get_db
from oauth.google import GoogleOAuthError, verify_google_token
from utils.guest_claim import claim_guest_for_new_user
from utils.rate_limiter import auth_rate_limiter
from utils.validation import get_user_by_email, normalize_email

router = APIRouter(prefix="/auth/google", tags=["oauth"])


@router.post("/authenticate", response_model=schemas.GoogleAuthResponse, dependencies=[Depends(auth_rate_limiter)])
def google_authenticate(
    request: schemas.GoogleAuthRequest,
    db: Session = Depends(get_db)
):
    """
    Authenticate with Google OAuth.

    Flow:
    1. Verify Google ID token
    2. Check if user exists by google_id
    3. If not, check if user exists by email (for account linking)
    4. Create new user or return existing user's tokens
    5. Handle guest claiming if provided
    """
    try:
        google_info = verify_google_token(request.id_token)
    except GoogleOAuthError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid Google token: {e!s}"
        ) from e

    google_id = google_info['google_id']
    google_email = google_info['email']
    google_name = google_info['name']
    google_picture = google_info['picture']

    # Require verified email from Google
    if not google_info.get('email_verified'):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Google account email must be verified"
        )

    is_new_user = False
    account_linked = False
    claimed_group_id = None

    # Step 1: Check if user exists by Google ID
    user = db.query(models.User).filter(models.User.google_id == google_id).first()

    if not user:
        # Step 2: Check if user exists by email (potential account linking)
        user = get_user_by_email(db, google_email)

        if user:
            # Google has just proved who owns this address. If nobody had
            # before, whoever set the password may be somebody else.
            if not user.email_verified:
                _revoke_unproven_access(db, user)

            # Link Google account to existing user
            user.google_id = google_id
            user.google_picture = google_picture
            user.auth_provider = "both" if user.hashed_password else "google"
            user.email_verified = True  # Google email is verified
            account_linked = True
        else:
            # Step 3: Create new user
            user = models.User(
                email=normalize_email(google_email),
                full_name=google_name or google_email.split('@')[0],
                google_id=google_id,
                google_picture=google_picture,
                auth_provider="google",
                email_verified=True,  # Google email is pre-verified
                hashed_password=None  # No password for OAuth-only users
            )
            db.add(user)
            db.flush()  # Get user ID
            is_new_user = True

            # Handle guest claiming for new users
            if request.claim_guest_id and request.share_link_id:
                claimed_group_id = claim_guest_for_new_user(
                    db, user, request.claim_guest_id, request.share_link_id
                )

    # Update last login
    user.last_login_at = datetime.utcnow()

    # Create tokens (same as regular login)
    access_token = auth.create_access_token(data={"sub": user.email})
    refresh_token = auth.create_refresh_token()

    # Store refresh token
    db_refresh_token = models.RefreshToken(
        user_id=user.id,
        token_hash=auth.hash_token(refresh_token),
        expires_at=auth.get_refresh_token_expiry()
    )
    db.add(db_refresh_token)
    db.commit()

    return schemas.GoogleAuthResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        token_type="bearer",
        is_new_user=is_new_user,
        claimed_group_id=claimed_group_id,
        account_linked=account_linked
    )


def _revoke_unproven_access(db: Session, user: models.User) -> None:
    """
    Shut out whoever created an account without proving they own its email.

    Accounts opened before sign-up confirmed the address, or on a server that
    cannot send email, may be in somebody else's name, waiting for them to
    sign in with Google. Every way
    back in that was set up before that moment has to go: the password, the
    sessions, and any reset or change-of-email link still in flight. An owner
    who did set the password themselves can choose a new one with "Forgot
    password".
    """
    user.hashed_password = None
    db.query(models.RefreshToken).filter(
        models.RefreshToken.user_id == user.id,
        models.RefreshToken.revoked == False
    ).update({"revoked": True})
    for token_model in (models.PasswordResetToken, models.EmailVerificationToken):
        db.query(token_model).filter(
            token_model.user_id == user.id,
            token_model.used == False
        ).update({"used": True})
