"""Run the durable local Playground queue independently of browser requests."""

import asyncio
import logging
from functools import lru_cache

from . import store


def workspace():
    return workspace_at(store.ROOT / "playground")


@lru_cache(maxsize=8)
def workspace_at(path):
    from .playground import Playground

    return Playground(path)


async def consume(stop):
    queue = None
    while not stop.is_set():
        try:
            if queue is None:
                queue = await asyncio.to_thread(workspace)
            worked = await asyncio.to_thread(queue.work_once)
            delay = 0.2 if worked else 0.8
        except Exception:
            logging.getLogger(__name__).exception("Playground queue unavailable")
            delay = 5
        try:
            await asyncio.wait_for(stop.wait(), timeout=delay)
        except TimeoutError:
            continue
