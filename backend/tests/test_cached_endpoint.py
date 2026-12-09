"""cached_endpoint: one computation per combination of filters, and a cap on
how many run at once (app/services/cache.py)."""

from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException

from app.services.cache import cached_endpoint


async def test_same_filters_are_computed_once() -> None:
    calls: list[dict[str, object]] = []

    @cached_endpoint("test:list:", 60)
    async def endpoint(topic: str | None = None, page: int = 1, session: object = None) -> dict:
        calls.append({"topic": topic, "page": page})
        return {"topic": topic, "page": page}

    assert await endpoint(topic="habitatge", page=1, session=object()) == {
        "topic": "habitatge",
        "page": 1,
    }
    # Another session, same filters: served from the cache.
    assert await endpoint(topic="habitatge", page=1, session=object()) == {
        "topic": "habitatge",
        "page": 1,
    }
    assert len(calls) == 1
    # Any filter that differs is a different answer.
    await endpoint(topic="habitatge", page=2, session=object())
    await endpoint(topic="sanitat", page=1, session=object())
    assert len(calls) == 3


async def test_waiting_too_long_for_a_turn_is_a_503() -> None:
    release = asyncio.Event()

    @cached_endpoint("test:slow:", 60, max_concurrent=1, wait_seconds=0.05)
    async def endpoint(topic: str | None = None) -> dict:
        await release.wait()
        return {"topic": topic}

    first = asyncio.create_task(endpoint(topic="a"))
    await asyncio.sleep(0)  # let the first take the only slot
    with pytest.raises(HTTPException) as exc:
        await endpoint(topic="b")
    assert exc.value.status_code == 503
    assert exc.value.headers == {"Retry-After": "30"}
    release.set()
    assert await first == {"topic": "a"}
    # The slot is free again.
    assert await endpoint(topic="b") == {"topic": "b"}
