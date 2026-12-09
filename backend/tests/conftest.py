"""Pytest configuration and fixtures."""

from __future__ import annotations

from collections.abc import AsyncGenerator

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app


@pytest.fixture
async def client() -> AsyncGenerator[AsyncClient, None]:
    """Return an httpx AsyncClient bound to the FastAPI app for testing."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


class _EmptyRedis:
    """A Redis of its own for each test, empty at the start.

    The list endpoints cache per combination of filters (cached_endpoint).
    Against the CI's shared Redis a test would get the list another test's
    data produced under the same filters. Implements what app.services.cache
    uses: get, set, scan_iter, delete.
    """

    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        self.store[key] = value

    async def scan_iter(self, match: str = "*", count: int = 500):
        prefix = match.rstrip("*")
        for k in list(self.store):
            if k.startswith(prefix):
                yield k

    async def delete(self, key: str) -> int:
        return 1 if self.store.pop(key, None) is not None else 0


@pytest.fixture(autouse=True)
def _isolated_cache():
    from app.services import cache

    cache.set_client_for_testing(_EmptyRedis())  # type: ignore[arg-type]
    yield
    cache.set_client_for_testing(None)
