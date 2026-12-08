"""Household hub: fetch only the station products dashboards are showing.

One hub runs per Home Assistant server. A product becomes active when a card
first asks for its manifest and is dropped, with its cached images, once no
card has asked for it for IDLE_AFTER. Concurrent requests share one fetch, due
products are polled together in one FTP session, and at most
MAX_ACTIVE_PRODUCTS are active at once.

Polling backs off while there is nothing new to fetch: after a failed session
(including BOM refusing the login), and while a product has no current frame.
A session failure also holds back every other connection to BOM, including
the availability check, until its backoff has passed.

This module has no Home Assistant imports. The integration passes in an
executor runner for the blocking FTP work.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from .ftp_session import ConnectionDeferred, async_run_ftp
from .station import (
    PRODUCT_ERRORS,
    SESSION_ERRORS,
    FetchRequest,
    StationCache,
    StationProduct,
    fetch_publishing,
    fetch_updates,
    frame_time,
    has_current_frame,
    next_poll_interval,
    retry_interval,
)

MAX_ACTIVE_PRODUCTS = 8
# Cards ask for their manifest every minute, so a product nobody has asked
# for in this long is no longer on screen.
IDLE_AFTER = timedelta(minutes=10)
# When the hub is full, a product unused for this long may make way for a new one.
EVICT_AFTER = timedelta(minutes=3)
FIRST_FETCH_WAIT_SECONDS = 20
# Products due within this window of each other share one FTP session.
GROUP_WINDOW = timedelta(seconds=20)
MAX_FTP_SESSIONS = 2
CATALOGUE_TTL = timedelta(minutes=10)
CATALOGUE_RETRY = timedelta(minutes=2)

RunBlocking = Callable[..., Awaitable[Any]]


class UnknownProduct(Exception):
    """The product is not a standard station product in the catalogue."""


class HubBusy(Exception):
    """Too many products are in use to start another one."""


def _error_summary(err: Exception) -> str:
    return f"{type(err).__name__}: {err}"[:256]


def _iso(value: datetime | None) -> str | None:
    return value.isoformat().replace("+00:00", "Z") if value else None


@dataclass(eq=False)
class _Active:
    product: StationProduct
    cache: StationCache
    last_used: datetime
    next_poll: datetime
    # Grows while polls fail or find no current frame; cleared by fresh imagery.
    backoff: timedelta | None = None
    failing: bool = False
    # Whether the last attempt to fetch this product's overlays failed.
    static_failing: bool = False
    refresh: asyncio.Task | None = None
    attempted: asyncio.Event = field(default_factory=asyncio.Event)


class StationHub:
    """Fetch, cache and serve station products for every card in a household."""

    def __init__(
        self,
        products: dict[str, StationProduct],
        run_blocking: RunBlocking,
        *,
        fetch: Callable[..., dict] = fetch_updates,
        check_publishing: Callable[..., dict[str, str]] = fetch_publishing,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        surveyed: str | None = None,
        max_active: int = MAX_ACTIVE_PRODUCTS,
        idle_after: timedelta = IDLE_AFTER,
        first_fetch_wait: float = FIRST_FETCH_WAIT_SECONDS,
        logger: logging.Logger | None = None,
    ) -> None:
        self._products = products
        self._run_blocking = run_blocking
        self._fetch = fetch
        self._check_publishing = check_publishing
        self._now = now
        self._surveyed = surveyed
        self._max_active = max_active
        self._idle_after = idle_after
        self._first_fetch_wait = first_fetch_wait
        self._logger = logger or logging.getLogger(__name__)
        self._active: dict[str, _Active] = {}
        self._sessions = asyncio.Semaphore(MAX_FTP_SESSIONS)
        self._wake = asyncio.Event()
        self._scheduler: asyncio.Task | None = None
        self._tasks: set[asyncio.Task] = set()
        self._publishing: dict[str, str] = {}
        self._publishing_checked: datetime | None = None
        self._publishing_error: str | None = None
        self._catalogue_task: asyncio.Task | None = None
        # After a failed FTP session no new session starts before this time.
        self._connect_after: datetime | None = None
        self._connect_backoff: timedelta | None = None
        self._connect_failure: str | None = None
        self._failure_generation = 0
        self._create_task: Callable[[Coroutine], asyncio.Task] = asyncio.create_task
        self._stopped = False

    @property
    def active_products(self) -> list[str]:
        return sorted(self._active)

    def has_product(self, product_id: str) -> bool:
        return product_id in self._products

    # Lifecycle -------------------------------------------------------------

    def start(self, create_task: Callable[[Coroutine], asyncio.Task] = asyncio.create_task) -> None:
        """Start polling. Every task the hub starts is created with `create_task`."""
        self._create_task = create_task
        self._scheduler = create_task(self._schedule())

    async def stop(self) -> None:
        """Cancel polling and drop every cached image."""
        self._stopped = True
        tasks = [task for task in (self._scheduler, self._catalogue_task, *self._tasks) if task]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # A refresh cancelled before it started never reports its attempt;
        # answer any card still waiting for a first fetch now.
        for state in self._active.values():
            state.attempted.set()
        self._scheduler = None
        self._active.clear()
        self._tasks.clear()
        self._catalogue_task = None
        self._publishing.clear()
        self._publishing_checked = None
        self._publishing_error = None
        self._connect_failure = None
        self._connect_after = None
        self._connect_backoff = None

    # Card-facing API -------------------------------------------------------

    async def manifest(self, product_id: str) -> dict:
        """Describe a product, starting to fetch it if no card has asked before."""
        state = self._activate(product_id)
        if not state.attempted.is_set():
            self._ensure_refresh([state])
            try:
                await asyncio.wait_for(asyncio.shield(state.attempted.wait()), self._first_fetch_wait)
            except TimeoutError:
                pass
        return state.cache.manifest(self._now())

    def frame(self, product_id: str, identifier: str) -> bytes | None:
        state = self._touch(product_id)
        return state.cache.frames.get(identifier) if state else None

    def layer(self, product_id: str, name: str) -> bytes | None:
        state = self._touch(product_id)
        return state.cache.layers.get(name) if state else None

    async def catalogue(self) -> dict:
        """Which catalogue products BOM is publishing now (cached briefly)."""
        if self._stopped:
            raise HubBusy("hub stopped")
        now = self._now()
        checked = self._publishing_checked
        fresh_for = CATALOGUE_RETRY if self._publishing_error else CATALOGUE_TTL
        if checked is None or now - checked >= fresh_for:
            if self._catalogue_task is None and not self._may_connect():
                # Availability is unknown until BOM accepts connections again.
                self._publishing_error = self._connect_error()
            else:
                if self._catalogue_task is None:
                    self._catalogue_task = self._spawn(self._refresh_publishing())
                task = self._catalogue_task
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    # The hub stopped while this request waited on its check.
                    if self._stopped and task.cancelled():
                        raise HubBusy("hub stopped") from None
                    raise
        publishing = {
            product_id: frame_time(identifier)
            for product_id, identifier in sorted(self._publishing.items())
            if product_id in self._products
        }
        return {
            "schema": 1,
            "surveyed": self._surveyed,
            "checked": _iso(self._publishing_checked),
            "error": self._publishing_error,
            "publishing": publishing,
            "active": self.active_products,
        }

    def diagnostics(self) -> dict:
        """Summarise what is being fetched and any reason it is not updating."""
        now = self._now()

        def seconds_until(moment: datetime | None) -> int | None:
            return None if moment is None else max(0, round((moment - now).total_seconds()))

        products = {}
        for product_id, state in sorted(self._active.items()):
            cache = state.cache
            products[product_id] = {
                "name": state.product.name,
                "radius_km": state.product.radius_km,
                "status": cache.status(now),
                "frames": len(cache.frames),
                "oldest_frame": frame_time(min(cache.frames)) if cache.frames else None,
                "newest_frame": frame_time(max(cache.frames)) if cache.frames else None,
                "overlays": sorted(cache.layers),
                "checked": _iso(cache.checked_at),
                "last_error": cache.last_error,
                "fetching": state.refresh is not None,
                "next_poll_in_seconds": seconds_until(state.next_poll),
                "backoff_seconds": round(state.backoff.total_seconds()) if state.backoff else None,
                "overlays_failing": state.static_failing,
                "last_requested_seconds_ago": max(0, round((now - state.last_used).total_seconds())),
            }
        return {
            "catalogue_products": len(self._products),
            "catalogue_surveyed": self._surveyed,
            "max_active_products": self._max_active,
            "stopped": self._stopped,
            "products": products,
            "connection": {
                "waiting_seconds": seconds_until(self._connect_after),
                "backoff_seconds": round(self._connect_backoff.total_seconds()) if self._connect_backoff else None,
                "last_failure": self._connect_failure,
            },
            "availability": {
                "checked": _iso(self._publishing_checked),
                "error": self._publishing_error,
                "publishing": len(self._publishing),
            },
        }

    # Internals -------------------------------------------------------------

    def _spawn(self, coro: Coroutine) -> asyncio.Task:
        task = self._create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    def _touch(self, product_id: str) -> _Active | None:
        state = self._active.get(product_id)
        if state:
            state.last_used = self._now()
        return state

    def _activate(self, product_id: str) -> _Active:
        product = self._products.get(product_id)
        if product is None:
            raise UnknownProduct(product_id)
        if self._stopped:
            raise HubBusy("hub stopped")
        now = self._now()
        state = self._active.get(product_id)
        if state is None:
            if len(self._active) >= self._max_active:
                # A product whose fetch is still running keeps its place, as it
                # does in tick(): evicting it would let a second session for
                # the same product start alongside the first.
                unused = [
                    s for s in self._active.values()
                    if s.refresh is None and now - s.last_used >= EVICT_AFTER
                ]
                if not unused:
                    raise HubBusy(f"{len(self._active)} station products are already in use")
                self._deactivate(min(unused, key=lambda s: s.last_used).product.product_id)
            state = _Active(product, StationCache(product), now, now)
            self._active[product_id] = state
            self._wake.set()
        state.last_used = now
        return state

    def _deactivate(self, product_id: str) -> None:
        state = self._active.pop(product_id, None)
        if state:
            self._logger.debug("Stopped fetching %s: no card has shown it recently", product_id)

    def _may_connect(self) -> bool:
        # The executor also checks this immutable deadline just before connecting.
        deadline = self._connect_after
        return deadline is None or self._now() >= deadline

    def _connect_error(self) -> str:
        return self._connect_failure or "waiting to reconnect to BOM"

    def _session_failed(self, err: Exception, now: datetime) -> None:
        self._connect_backoff = retry_interval(self._connect_backoff)
        self._connect_after = now + self._connect_backoff
        self._failure_generation += 1
        self._connect_failure = _error_summary(err)

    def _session_succeeded(self, generation: int) -> None:
        if generation != self._failure_generation:
            return
        self._connect_after = None
        self._connect_backoff = None
        self._connect_failure = None

    def _ensure_refresh(self, states: list[_Active]) -> Awaitable | None:
        """Start one shared FTP session for states without a refresh in flight.

        While a failed session's backoff holds, nothing connects: products are
        rescheduled for when it ends, and a product nobody has fetched yet
        reports why instead of waiting.
        """
        pending = [state for state in states if state.refresh is None]
        if pending and not self._may_connect():
            assert self._connect_after is not None
            for state in pending:
                state.next_poll = max(state.next_poll, self._connect_after)
                if state.cache.checked_at is None:
                    state.cache.record_failure(self._connect_error())
                state.attempted.set()
            pending = []
        if pending:
            task = self._spawn(self._refresh(pending))
            for state in pending:
                state.refresh = task
        running = {state.refresh for state in states if state.refresh}
        # Callers may ignore this; returning exceptions means a cancelled
        # refresh is never logged as an unretrieved error.
        return asyncio.gather(*running, return_exceptions=True) if running else None

    def _record(self, state: _Active, result: Any, done: datetime) -> None:
        product_id = state.product.product_id
        if isinstance(result, Exception):
            state.backoff = retry_interval(state.backoff)
            state.cache.record_failure(_error_summary(result))
            state.next_poll = done + state.backoff
            if not state.failing:
                self._logger.warning("BOM FTP update for %s failed: %s", product_id, result)
            state.failing = True
            return
        if state.failing:
            self._logger.info("BOM FTP update for %s recovered", product_id)
        state.failing = False
        state.cache.apply(result, done)
        if result.static_error:
            # Overlays are retried for as long as a card shows the product;
            # report the problem once, not on every retry.
            log = self._logger.debug if state.static_failing else self._logger.warning
            log("BOM static layers for %s were not usable: %s", product_id, result.static_error)
            state.static_failing = True
        elif result.layers is not None:
            if state.static_failing:
                self._logger.info("BOM static layers for %s recovered", product_id)
            state.static_failing = False
        if result.rejected:
            # Usually a frame BOM was still uploading; the next poll fetches it again.
            self._logger.debug("BOM FTP update for %s skipped frames: %s", product_id, result.problems())
        newest = state.cache.newest()
        if has_current_frame(newest, done):
            state.backoff = None
            state.next_poll = done + next_poll_interval(newest, done)
        else:
            # Listing worked but BOM has no current frame: an outage, not a
            # late frame. Poll less often until fresh imagery returns.
            state.backoff = retry_interval(state.backoff)
            state.next_poll = done + state.backoff

    async def _refresh(self, states: list[_Active]) -> None:
        try:
            started = self._now()
            requests = [
                FetchRequest(state.product, frozenset(state.cache.frames), state.cache.static_due(started))
                for state in states
            ]
            async with self._sessions:
                try:
                    if not self._may_connect():
                        raise ConnectionDeferred
                    generation = self._failure_generation
                    results = await async_run_ftp(
                        self._run_blocking, self._fetch, requests, may_connect=self._may_connect,
                    )
                except ConnectionDeferred:
                    for state in states:
                        state.cache.record_failure(self._connect_error())
                        state.next_poll = max(state.next_poll, self._connect_after or self._now())
                    return
                except Exception as err:  # noqa: BLE001 - every session failure is recorded and retried
                    # Includes a refused login (530), which ftplib raises as error_perm.
                    if not isinstance(err, SESSION_ERRORS + PRODUCT_ERRORS):
                        self._logger.exception("Unexpected error updating BOM station products")
                    self._session_failed(err, self._now())
                    results = {state.product.product_id: err for state in states}
                else:
                    # A session that failed part-way returns what it had
                    # fetched, with the failure for the remaining products.
                    failure = next(
                        (result for result in results.values() if isinstance(result, SESSION_ERRORS)), None)
                    if failure is None:
                        self._session_succeeded(generation)
                    else:
                        self._session_failed(failure, self._now())
            done = self._now()
            for state in states:
                self._record(state, results.get(state.product.product_id) or ValueError("no result returned"), done)
        finally:
            for state in states:
                state.refresh = None
                state.attempted.set()
            self._wake.set()

    async def _refresh_publishing(self) -> None:
        try:
            async with self._sessions:
                if not self._may_connect():
                    raise ConnectionDeferred
                generation = self._failure_generation
                self._publishing = await async_run_ftp(
                    self._run_blocking, self._check_publishing, self._now(), may_connect=self._may_connect,
                )
            self._publishing_error = None
            self._session_succeeded(generation)
        except ConnectionDeferred:
            self._publishing_error = self._connect_error()
        except Exception as err:  # noqa: BLE001 - reported to the editor and retried
            if isinstance(err, SESSION_ERRORS + PRODUCT_ERRORS):
                self._logger.warning("BOM FTP availability check failed: %s", err)
            else:
                self._logger.exception("Unexpected error checking BOM station availability")
            self._publishing_error = _error_summary(err)
            self._session_failed(err, self._now())
        finally:
            self._publishing_checked = self._now()
            self._catalogue_task = None

    def tick(self) -> Awaitable | None:
        """Drop idle products and start refreshes that are due."""
        now = self._now()
        for product_id, state in list(self._active.items()):
            if state.refresh is None and now - state.last_used >= self._idle_after:
                self._deactivate(product_id)
        due = [
            state for state in self._active.values()
            if state.refresh is None and state.next_poll - now <= GROUP_WINDOW
        ]
        if not due or not self._may_connect():
            return None
        return self._ensure_refresh(due)

    def _next_wakeup(self) -> float | None:
        now = self._now()
        deadlines = []
        # A due product waits for a failed session's backoff instead of waking every second.
        for state in self._active.values():
            if state.refresh is None:
                poll = state.next_poll
                if self._connect_after is not None:
                    poll = max(poll, self._connect_after)
                deadlines.append(min(poll, state.last_used + self._idle_after))
        if not deadlines:
            return None
        return max(1.0, (min(deadlines) - now).total_seconds())

    async def _schedule(self) -> None:
        while True:
            self._wake.clear()
            self.tick()
            delay = self._next_wakeup()
            try:
                await asyncio.wait_for(self._wake.wait(), delay)
            except TimeoutError:
                pass
