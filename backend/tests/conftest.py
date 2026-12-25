
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from auth import create_access_token, get_password_hash
from database import Base, get_db
from main import app
from models import User
from routers.tabs import public_tab_rate_limiter, tab_join_rate_limiter

# Import rate limiters to override them
from utils.rate_limiter import (
    auth_rate_limiter,
    email_verification_rate_limiter,
    ocr_rate_limiter,
    password_reset_rate_limiter,
    profile_update_rate_limiter,
    summary_rate_limiter,
)
from utils.recurring import post_due_expenses

# Setup in-memory SQLite database for testing
SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture(autouse=True)
def restore_dependency_overrides():
    """Undo any FastAPI dependency override a test leaves behind.

    ``app`` is a module-level singleton shared by every test, so an override
    installed inside a test body (commonly ``get_current_user``) otherwise
    stays active for the rest of the session and silently authenticates later
    tests as the wrong user. Declared first so it tears down last, after the
    other autouse fixtures have removed their own overrides.
    """
    snapshot = dict(app.dependency_overrides)
    yield
    app.dependency_overrides.clear()
    app.dependency_overrides.update(snapshot)


@pytest.fixture
def app_overrides(restore_dependency_overrides):
    """Install FastAPI dependency overrides that are undone after the test.

    Use this instead of touching ``app.dependency_overrides`` directly, and
    never rebind the attribute — assigning a fresh dict drops the overrides
    the test fixtures rely on, including the test database session.
    """
    return app.dependency_overrides


@pytest.fixture(scope="function")
def db_session():
    """Create a fresh database session for each test."""
    Base.metadata.create_all(bind=engine)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)

@pytest.fixture(scope="function")
def client(db_session):
    """Create a FastAPI TestClient with overridden database dependency."""
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    # Clean up is handled by yield
    app.dependency_overrides.pop(get_db, None)

@pytest.fixture
def test_user(db_session):
    """Create a test user and return the user object."""
    user = User(
        email="test@example.com",
        hashed_password=get_password_hash("password123"),
        full_name="Test User",
        is_active=True
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user

@pytest.fixture
def auth_headers(test_user):
    """Return authorization headers for the test user."""
    access_token = create_access_token(data={"sub": test_user.email})
    return {"Authorization": f"Bearer {access_token}"}

@pytest.fixture(autouse=True)
def reset_summary_cache():
    """
    Clear the in-memory public-summary cache between tests so state doesn't
    bleed across tests (e.g. a cache hit from a prior test masking a fresh
    computation in the next one).
    """
    from utils import summary_cache
    summary_cache._clear_for_tests()
    yield
    summary_cache._clear_for_tests()


@pytest.fixture(autouse=True)
def disable_rate_limits():
    """Disable all rate limits during testing using dependency overrides."""
    async def mock_rate_limit():
        return True

    overrides = {
        auth_rate_limiter: mock_rate_limit,
        ocr_rate_limiter: mock_rate_limit,
        password_reset_rate_limiter: mock_rate_limit,
        email_verification_rate_limiter: mock_rate_limit,
        profile_update_rate_limiter: mock_rate_limit,
        summary_rate_limiter: mock_rate_limit,
        public_tab_rate_limiter: mock_rate_limit,
        tab_join_rate_limiter: mock_rate_limit,
    }

    # Apply overrides
    for limiter, mock in overrides.items():
        app.dependency_overrides[limiter] = mock

    yield

    # Remove overrides
    for limiter in overrides.keys():
        app.dependency_overrides.pop(limiter, None)

@pytest.fixture(autouse=True)
def no_recurring_check():
    """
    Leave out the app-wide check for due recurring expenses.

    It runs at most once a minute, so whichever test came first after that
    minute would make one more query than the rest, and the query-count tests
    would fail at random. tests/test_recurring.py puts it back.
    """
    app.dependency_overrides[post_due_expenses] = lambda: None
    yield
    app.dependency_overrides.pop(post_due_expenses, None)
