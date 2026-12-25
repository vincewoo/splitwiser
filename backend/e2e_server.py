"""
Run the real API for the Playwright end-to-end suite (frontend/e2e).

This is the app from ``main.py``, unchanged in every route, with the same kind of
adjustments the pytest suite makes:

* a throwaway SQLite file, deleted on start, so every run begins empty;
* rate limits off, since the suite signs up a fresh user per test from one IP
  and the auth limiter allows five requests a minute;
* outbound calls stubbed: Frankfurter is made unreachable, so exchange rates
  take the static fallback every developer already gets offline, and receipt
  scanning returns a fixed bill instead of calling an LLM;
* sign-up and password reset links kept in memory instead of emailed, and handed
  to the test that asked for one by ``GET /e2e/signup-link`` and
  ``GET /e2e/reset-link``. Every other email stays off.

Never run this against a real database: it deletes the file it is given.

    python e2e_server.py --port 8765 --db /tmp/splitwiser-e2e.sqlite3
"""

import argparse
import os
import sys
import tempfile


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--db",
        default=os.path.join(tempfile.gettempdir(), "splitwiser-e2e.sqlite3"),
    )
    args = parser.parse_args()

    # Both must be set before anything imports database.py or auth.py.
    for path in (args.db, args.db + "-journal", args.db + "-wal"):
        if os.path.exists(path):
            os.remove(path)
    os.environ["DATABASE_PATH"] = args.db
    os.environ.setdefault("DATA_DIR", os.path.join(os.path.dirname(args.db), "splitwiser-e2e-data"))
    os.environ.setdefault("SECRET_KEY", "e2e-secret-key-not-for-production")
    os.environ["SPLITWISER_ENV"] = "test"
    # Email stays off: utils/email.py is a no-op without these.
    os.environ.pop("BREVO_API_KEY", None)
    os.environ.pop("FROM_EMAIL", None)

    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

    import requests
    import uvicorn
    from sqlalchemy import create_engine
    from sqlalchemy.pool import NullPool

    import database

    # No connection pool. The default one holds 15 connections, and sync
    # endpoints share a 40-thread pool: when a burst of page loads from several
    # browser workers has every thread waiting for a connection, the requests
    # holding the connections cannot get a thread to finish on, and the server
    # stalls for the 30s pool timeout. A connection per session on a local
    # SQLite file costs next to nothing. Swapped before main imports `engine`.
    database.engine.dispose()
    database.engine = create_engine(
        database.SQLALCHEMY_DATABASE_URL,
        connect_args={"check_same_thread": False},
        poolclass=NullPool,
    )
    database.SessionLocal.configure(bind=database.engine)

    import routers.auth
    import routers.ocr
    import routers.password_recovery
    import utils.currency
    from main import app
    from routers.tabs import public_tab_rate_limiter, tab_join_rate_limiter
    from utils.rate_limiter import (
        auth_rate_limiter,
        email_verification_rate_limiter,
        ocr_rate_limiter,
        password_reset_rate_limiter,
        profile_update_rate_limiter,
        summary_rate_limiter,
    )

    async def no_limit():
        return True

    for limiter in (
        auth_rate_limiter,
        ocr_rate_limiter,
        password_reset_rate_limiter,
        email_verification_rate_limiter,
        profile_update_rate_limiter,
        summary_rate_limiter,
        public_tab_rate_limiter,
        tab_join_rate_limiter,
    ):
        app.dependency_overrides[limiter] = no_limit

    def offline(*_args, **_kwargs):
        raise requests.ConnectionError("Frankfurter is stubbed out in e2e runs")

    utils.currency.requests.get = offline

    def fixed_receipt(_pages):
        # The bill e2e/fixtures/receipt.png "contains". Kept in step with
        # SCANNED_RECEIPT in frontend/e2e/support/data.ts.
        return {
            "merchant": "E2E Diner",
            "items": [
                {"description": "Burger", "price_cents": 1500, "quantity": 1},
                {"description": "Fries", "price_cents": 500, "quantity": 1},
                {"description": "Salad", "price_cents": 1200, "quantity": 1},
            ],
            "tax_cents": 320,
            "tip_cents": None,
            "total_cents": 3520,
        }

    routers.ocr.parse_receipt = fixed_receipt

    reset_tokens: dict[str, str] = {}

    async def keep_reset_token(user_email: str, user_name: str, reset_token: str):
        reset_tokens[user_email] = reset_token
        return True

    async def skip_notice(**_kwargs):
        return True

    routers.password_recovery.is_email_configured = lambda: True
    routers.password_recovery.send_password_reset_email = keep_reset_token
    routers.password_recovery.send_password_changed_notification = skip_notice

    @app.get("/e2e/reset-link")
    def reset_link(email: str):
        return {"path": f"/reset-password/{reset_tokens[email]}"}

    signup_tokens: dict[str, str] = {}

    async def keep_signup_token(to_email: str, token: str):
        signup_tokens[to_email] = token
        return True

    routers.auth.is_email_configured = lambda: True
    routers.auth.send_signup_confirmation_email = keep_signup_token

    @app.get("/e2e/signup-link")
    def signup_link(email: str):
        return {"path": f"/confirm-signup/{signup_tokens[email.lower()]}"}

    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
