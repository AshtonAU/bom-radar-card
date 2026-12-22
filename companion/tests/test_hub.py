"""Unit tests for the household hub. Run with:

    python3 -m unittest discover -s companion/tests
"""

from __future__ import annotations

import asyncio
import ftplib
import gc
import unittest
import weakref
from unittest.mock import patch
from datetime import UTC, datetime, timedelta

from loader import hub as hub_module  # noqa: E402
from loader import station  # noqa: E402

CATALOGUE = station.load_catalogue()
START = datetime(2026, 11, 21, 5, 36, tzinfo=UTC)
LAYERS = {layer: b"layer" for layer in station.STATIC_LAYERS}
COORDINATES = {"title": "x", "projection": "Gnomonic", "center": {"latitude": 0, "longitude": 0}, "corners": []}


class FakeBom:
    """Stand-in for the blocking FTP functions, driven from the event loop."""

    def __init__(self) -> None:
        self.sessions: list[list[str]] = []
        self.checks = 0
        self.fail: Exception | None = None
        self.product_errors: dict[str, Exception] = {}
        self.gate: asyncio.Event | None = None
        self.newest = "202611210534"
        self.publishing = {"IDR043": "202611210534"}

    def fetch(self, requests: list, connect) -> dict:
        self.sessions.append([request.product.product_id for request in requests])
        if self.fail:
            raise self.fail
        results = {}
        for request in requests:
            product_id = request.product.product_id
            if product_id in self.product_errors:
                results[product_id] = self.product_errors[product_id]
                continue
            # newest = None models a successful listing with no frames.
            available = [self.newest] if self.newest else []
            frames = {self.newest: b"frame"} if self.newest and self.newest not in request.known_frames else {}
            results[product_id] = station.FetchResult(
                available=available, frames=frames,
                layers=dict(LAYERS) if request.include_static else None,
                coordinates=COORDINATES if request.include_static else None,
            )
        return results

    def check(self, now: datetime, connect) -> dict:
        self.checks += 1
        if self.fail:
            raise self.fail
        return dict(self.publishing)

    async def run(self, func, *args):
        if self.gate is not None:
            await self.gate.wait()
        return func(*args)


class HubTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.now = START
        self.bom = FakeBom()

    def make_hub(self, **kwargs) -> hub_module.StationHub:
        return hub_module.StationHub(
            CATALOGUE, self.bom.run, fetch=self.bom.fetch, check_publishing=self.bom.check,
            now=lambda: self.now, surveyed="2026-11-21T07:15:52Z", **kwargs,
        )

    async def asyncTearDown(self) -> None:
        await asyncio.sleep(0)

    async def test_concurrent_requests_for_one_product_share_one_fetch(self) -> None:
        hub = self.make_hub()
        self.bom.gate = asyncio.Event()
        first = asyncio.create_task(hub.manifest("IDR043"))
        second = asyncio.create_task(hub.manifest("IDR043"))
        await asyncio.sleep(0)
        self.bom.gate.set()
        manifests = await asyncio.gather(first, second)
        self.assertEqual(self.bom.sessions, [["IDR043"]])
        for manifest in manifests:
            self.assertEqual(manifest["status"], "ok")
            self.assertEqual(manifest["product"], "IDR043")
            self.assertEqual([frame["id"] for frame in manifest["frames"]], ["202611210534"])
        self.assertEqual(hub.frame("IDR043", "202611210534"), b"frame")
        self.assertEqual(hub.layer("IDR043", "range"), b"layer")
        self.assertIsNone(hub.frame("IDR713", "202611210534"), "products nobody asked for are not fetched")
        await hub.stop()

    async def test_each_card_gets_its_own_product_and_due_products_share_a_session(self) -> None:
        hub = self.make_hub()
        newcastle = await hub.manifest("IDR043")
        sydney = await hub.manifest("IDR713")
        self.assertEqual((newcastle["product"], newcastle["radius_km"]), ("IDR043", 128))
        self.assertEqual((sydney["product"], sydney["name"], sydney["radius_km"]), ("IDR713", "Sydney (Terrey Hills)", 128))
        self.assertEqual(self.bom.sessions, [["IDR043"], ["IDR713"]])
        self.assertEqual(hub.active_products, ["IDR043", "IDR713"])

        self.assertIsNone(hub.tick(), "nothing is due straight after a fetch")
        self.now += timedelta(minutes=7)
        await hub.tick()
        self.assertEqual(sorted(self.bom.sessions[-1]), ["IDR043", "IDR713"], "one FTP session for both")
        await hub.stop()

    async def test_unknown_products_are_refused(self) -> None:
        hub = self.make_hub()
        for product_id in ("IDR04I", "IDR151", "../IDR043", "IDR999"):
            with self.assertRaises(hub_module.UnknownProduct):
                await hub.manifest(product_id)
        self.assertEqual(self.bom.sessions, [])
        await hub.stop()

    async def test_idle_products_stop_polling_and_release_images(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        self.now += timedelta(minutes=9)
        hub.frame("IDR043", "202611210534")  # a card loading frames counts as use
        self.now += timedelta(minutes=9)
        await (hub.tick() or asyncio.sleep(0))
        self.assertEqual(hub.active_products, ["IDR043"])
        self.now += timedelta(minutes=10, seconds=1)
        hub.tick()
        self.assertEqual(hub.active_products, [])
        self.assertIsNone(hub.frame("IDR043", "202611210534"))
        await hub.stop()

    async def test_active_products_are_bounded(self) -> None:
        hub = self.make_hub(max_active=2)
        await hub.manifest("IDR043")
        await hub.manifest("IDR713")
        with self.assertRaises(hub_module.HubBusy):
            await hub.manifest("IDR023")
        self.now += timedelta(minutes=3)
        await hub.manifest("IDR713")
        manifest = await hub.manifest("IDR023")
        self.assertEqual(manifest["status"], "ok")
        self.assertEqual(hub.active_products, ["IDR023", "IDR713"], "the least recently used product made way")
        await hub.stop()

    async def test_failures_back_off_keep_the_cache_and_recover(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        self.bom.fail = EOFError("connection closed")
        self.now += timedelta(minutes=7)
        await hub.tick()
        await hub.manifest("IDR043")  # keep the product active through the retries
        # Even grouped polls wait until the full retry deadline.
        self.now += timedelta(minutes=1) - timedelta(seconds=1)
        self.assertIsNone(hub.tick(), "first retry after one minute")
        self.now += timedelta(seconds=1)
        await hub.tick()
        self.now += timedelta(minutes=2) - timedelta(seconds=1)
        self.assertIsNone(hub.tick(), "second retry after two minutes")
        self.now += timedelta(seconds=1)
        await hub.tick()
        self.assertEqual(len(self.bom.sessions), 4)
        self.now += timedelta(minutes=5)  # newest frame (05:34) is now over 15 minutes old
        manifest = await hub.manifest("IDR043")
        self.assertEqual(manifest["status"], "stale")
        self.assertEqual(manifest["error"], "EOFError: connection closed")
        self.assertEqual([frame["id"] for frame in manifest["frames"]], ["202611210534"], "last frames are kept")

        self.bom.fail = None
        self.bom.newest = "202611210549"
        self.now += timedelta(minutes=4)
        await hub.tick()
        manifest = await hub.manifest("IDR043")
        self.assertEqual(manifest["status"], "ok")
        self.assertIsNone(manifest["error"])
        await hub.stop()

    async def test_a_product_error_does_not_affect_other_products(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        await hub.manifest("IDR713")
        self.bom.product_errors["IDR713"] = ValueError("unexpected image size 256x256")
        self.now += timedelta(minutes=7)
        await hub.tick()
        self.assertEqual((await hub.manifest("IDR043"))["error"], None)
        self.assertEqual((await hub.manifest("IDR713"))["error"], "ValueError: unexpected image size 256x256")
        await hub.stop()

    async def test_a_product_bom_is_not_publishing_reports_unavailable(self) -> None:
        hub = self.make_hub()
        self.bom.newest = None

        def empty(requests: list, connect) -> dict:
            self.bom.sessions.append([request.product.product_id for request in requests])
            return {request.product.product_id: station.FetchResult(available=[]) for request in requests}

        hub._fetch = empty
        manifest = await hub.manifest("IDR083")
        self.assertEqual((manifest["status"], manifest["frames"]), ("unavailable", []))
        await hub.stop()

    async def test_a_slow_first_fetch_reports_loading_then_completes(self) -> None:
        hub = self.make_hub(first_fetch_wait=0.01)
        self.bom.gate = asyncio.Event()
        manifest = await hub.manifest("IDR043")
        self.assertEqual(manifest["status"], "loading")
        self.bom.gate.set()
        for _ in range(5):
            await asyncio.sleep(0)
        self.assertEqual((await hub.manifest("IDR043"))["status"], "ok")
        self.assertEqual(len(self.bom.sessions), 1, "the second request reused the first fetch")
        await hub.stop()

    async def test_catalogue_is_shared_cached_and_retried_after_errors(self) -> None:
        hub = self.make_hub()
        self.bom.gate = asyncio.Event()
        pending = [asyncio.create_task(hub.catalogue()) for _ in range(3)]
        await asyncio.sleep(0)
        self.bom.gate.set()
        results = await asyncio.gather(*pending)
        self.assertEqual(self.bom.checks, 1)
        self.assertEqual(results[0]["publishing"], {"IDR043": "2026-11-21T05:34:00Z"})
        self.assertEqual(results[0]["surveyed"], "2026-11-21T07:15:52Z")
        self.now += timedelta(minutes=9)
        await hub.catalogue()
        self.assertEqual(self.bom.checks, 1, "cached for ten minutes")
        self.now += timedelta(minutes=1)
        self.bom.fail = ftplib.error_temp("421 too many users")
        failed = await hub.catalogue()
        self.assertEqual(self.bom.checks, 2)
        self.assertIn("421", failed["error"])
        self.now += timedelta(minutes=2)
        self.bom.fail = None
        self.assertIsNone((await hub.catalogue())["error"])
        self.assertEqual(self.bom.checks, 3, "errors are retried after two minutes")
        await hub.stop()

    async def test_stop_cancels_polling_and_clears_every_product(self) -> None:
        hub = self.make_hub()
        hub.start()
        await hub.manifest("IDR043")
        await hub.stop()
        self.assertEqual(hub.active_products, [])
        self.assertIsNone(hub.frame("IDR043", "202611210534"))
        with self.assertRaises(hub_module.HubBusy):
            await hub.manifest("IDR043")

    async def test_stopping_releases_a_card_waiting_for_its_first_fetch(self) -> None:
        # Unloading the integration cancels a first fetch, even one that has
        # not started yet; the card's request is answered straight away.
        for started in (False, True):
            hub = self.make_hub(first_fetch_wait=5)
            self.bom.gate = asyncio.Event()
            waiting = asyncio.create_task(hub.manifest("IDR043"))
            await asyncio.sleep(0)
            if started:
                await asyncio.sleep(0)
            await hub.stop()
            with self.subTest(started=started), self.assertNoLogs("asyncio", level="ERROR"):
                manifest = await asyncio.wait_for(waiting, 0.5)
                self.assertEqual(manifest["frames"], [])
                gc.collect()
                await asyncio.sleep(0)

    async def test_scheduler_polls_due_products_without_card_requests(self) -> None:
        hub = self.make_hub()
        hub.start()
        await hub.manifest("IDR043")
        self.now += timedelta(minutes=7)
        hub._wake.set()
        for _ in range(10):
            await asyncio.sleep(0)
        self.assertEqual(self.bom.sessions, [["IDR043"], ["IDR043"]])
        await hub.stop()

    async def test_a_refused_login_backs_off_the_batch_and_every_other_connection(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        self.now += timedelta(minutes=7)
        self.bom.fail = ftplib.error_perm("530 Login incorrect.")
        await hub.tick()  # the failure is recorded, not raised out of the refresh task
        self.assertEqual(len(self.bom.sessions), 2)
        self.assertIsNone(hub.tick(), "a second tick at the same instant does not reconnect")
        self.assertEqual(hub._next_wakeup(), 60, "the scheduler sleeps through the backoff")
        refused = "error_perm: 530 Login incorrect."
        self.assertEqual((await hub.manifest("IDR043"))["error"], refused)

        # Nothing else connects during the backoff: not a newly shown product,
        # and not the availability check.
        other = await hub.manifest("IDR713")
        self.assertEqual((other["status"], other["error"]), ("unavailable", refused))
        catalogue = await hub.catalogue()
        self.assertEqual((self.bom.checks, catalogue["error"]), (0, refused))
        self.assertEqual(len(self.bom.sessions), 2)

        # Retries share one session and back off further while BOM refuses.
        self.now += timedelta(minutes=1)
        await hub.tick()
        self.assertEqual(sorted(self.bom.sessions[-1]), ["IDR043", "IDR713"])
        self.now += timedelta(minutes=2) - timedelta(seconds=1)
        self.assertIsNone(hub.tick(), "the second backoff is two minutes")
        self.now += timedelta(seconds=1)
        self.bom.fail = None
        self.bom.newest = (self.now - timedelta(minutes=1)).strftime("%Y%m%d%H%M")
        await hub.tick()
        self.assertEqual(len(self.bom.sessions), 4)
        for product_id in ("IDR043", "IDR713"):
            manifest = await hub.manifest(product_id)
            self.assertEqual((manifest["status"], manifest["error"]), ("ok", None), product_id)
        self.assertIsNone((await hub.catalogue())["error"])
        self.assertEqual(self.bom.checks, 1)
        await hub.stop()

    async def test_older_success_cannot_clear_a_newer_connection_failure(self) -> None:
        # Either kind of session may finish after the other kind fails.
        for slow_catalogue in (False, True):
            with self.subTest(slow_catalogue=slow_catalogue):
                hub = self.make_hub()
                started = asyncio.Event()
                release = asyncio.Event()

                calls = 0

                async def run(func, *args):
                    nonlocal calls
                    calls += 1
                    if calls == 1:
                        started.set()
                        await release.wait()
                        return func(*args)
                    raise EOFError("newer failure")

                hub._run_blocking = run
                earlier = asyncio.create_task(hub.catalogue() if slow_catalogue else hub.manifest("IDR043"))
                await asyncio.wait_for(started.wait(), 1)
                if slow_catalogue:
                    await hub.manifest("IDR043")
                else:
                    await hub.catalogue()
                release.set()
                await earlier
                self.assertEqual(hub.diagnostics()["connection"], {
                    "waiting_seconds": 60, "backoff_seconds": 60, "last_failure": "EOFError: newer failure",
                })
                await hub.stop()

    async def test_evicted_cache_is_collectible_during_backoff(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        cache = weakref.ref(hub._active["IDR043"].cache)

        def fail(*args):
            raise EOFError("x" * 400)

        hub._fetch = fail
        self.now += timedelta(minutes=7)
        await hub.tick()
        self.now += hub_module.IDLE_AFTER
        hub.tick()
        gc.collect()
        self.assertIsNone(cache())
        self.assertLessEqual(len(hub.diagnostics()["connection"]["last_failure"]), 256)
        await hub.stop()
        self.assertEqual(hub.diagnostics()["connection"], {
            "waiting_seconds": None, "backoff_seconds": None, "last_failure": None,
        })
        self.assertEqual(hub.diagnostics()["availability"], {"checked": None, "error": None, "publishing": 0})

    async def test_a_session_queued_behind_a_refused_login_does_not_connect(self) -> None:
        hub = self.make_hub()
        self.bom.gate = asyncio.Event()
        requests = [asyncio.create_task(hub.manifest(product_id)) for product_id in ("IDR043", "IDR713", "IDR023")]
        for _ in range(3):
            await asyncio.sleep(0)
        self.bom.fail = ftplib.error_perm("530 Too many users")
        self.bom.gate.set()
        manifests = await asyncio.gather(*requests)
        self.assertEqual(len(self.bom.sessions), hub_module.MAX_FTP_SESSIONS, "the queued session never connected")
        self.assertEqual({manifest["error"] for manifest in manifests}, {"error_perm: 530 Too many users"})
        await hub.stop()

    async def test_executor_queue_rechecks_backoff_before_opening_ftp(self) -> None:
        for queued_product in (True, False):
            with self.subTest(queued_product=queued_product):
                hub = self.make_hub()
                queued = asyncio.Event()
                release = asyncio.Event()

                async def run(func, *args):
                    if not queued.is_set():
                        queued.set()
                        await release.wait()
                        return await asyncio.to_thread(func, *args)
                    raise EOFError("newer failure")

                def fetch(argument, connect):
                    with connect("test", timeout=1):
                        return {}

                hub._run_blocking = run
                hub._fetch = hub._check_publishing = fetch
                with patch.object(ftplib.FTP, "connect") as open_connection:
                    task = asyncio.create_task(hub.manifest("IDR043") if queued_product else hub.catalogue())
                    await asyncio.wait_for(queued.wait(), 1)
                    await (hub.catalogue() if queued_product else hub.manifest("IDR043"))
                    release.set()
                    deferred = await task
                    open_connection.assert_not_called()
                self.assertEqual(deferred["error"], "EOFError: newer failure")
                self.assertEqual(hub.diagnostics()["connection"]["waiting_seconds"], 60)
                await hub.stop()

    async def test_an_availability_check_queued_behind_a_refused_login_does_not_connect(self) -> None:
        hub = self.make_hub()
        self.bom.gate = asyncio.Event()
        products = [asyncio.create_task(hub.manifest(product_id)) for product_id in ("IDR043", "IDR713")]
        for _ in range(3):
            await asyncio.sleep(0)
        catalogue = asyncio.create_task(hub.catalogue())
        await asyncio.sleep(0)
        self.bom.fail = ftplib.error_perm("530 Too many users")
        self.bom.gate.set()
        await asyncio.gather(*products)
        result = await catalogue
        self.assertEqual(self.bom.checks, 0, "the queued check never connected")
        self.assertEqual(result["error"], "error_perm: 530 Too many users")
        await hub.stop()

    async def test_outage_polling_backs_off_and_resets_when_fresh_imagery_returns(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        state = hub._active["IDR043"]

        async def next_intervals(count: int) -> list[float]:
            minutes = []
            for _ in range(count):
                self.now = state.next_poll
                sessions = len(self.bom.sessions)
                await hub.manifest("IDR043")  # cards keep asking each minute; that never connects
                await hub.tick()
                self.assertEqual(len(self.bom.sessions), sessions + 1)
                minutes.append((state.next_poll - self.now).total_seconds() / 60)
            return minutes

        # Listings succeed but the newest frame (05:34) never advances.
        self.assertEqual(await next_intervals(6), [1, 2, 4, 8, 10, 10])
        self.assertEqual((await hub.manifest("IDR043"))["status"], "stale")
        # A successful listing with no frames at all is an outage too. The
        # last frames stay cached and are reported as stale.
        self.bom.newest = None
        self.assertEqual(await next_intervals(2), [10, 10])
        manifest = await hub.manifest("IDR043")
        self.assertEqual((manifest["status"], [frame["id"] for frame in manifest["frames"]]),
                         ("stale", ["202611210534"]))
        self.assertIsNone(hub.tick(), "nothing is due between outage polls")

        # Fresh imagery resets polling to BOM's five-minute cadence.
        self.now = state.next_poll
        self.bom.newest = (self.now - timedelta(minutes=1)).strftime("%Y%m%d%H%M")
        await hub.manifest("IDR043")
        await hub.tick()
        self.assertIsNone(state.backoff)
        self.assertLessEqual(state.next_poll - self.now, station.MAX_POLL)
        self.assertGreater(state.next_poll - self.now, timedelta(minutes=4))
        self.assertEqual((await hub.manifest("IDR043"))["status"], "ok")
        # A later outage starts again from one minute.
        self.now = state.next_poll + timedelta(minutes=2)
        await hub.manifest("IDR043")
        await hub.tick()
        self.assertEqual(state.backoff, timedelta(minutes=1))
        await hub.stop()

    async def test_overlays_that_keep_failing_are_reported_once_until_they_recover(self) -> None:
        results = []

        def fetch(requests: list, connect) -> dict:
            self.bom.sessions.append([request.product.product_id for request in requests])
            include_static = requests[0].include_static
            good = include_static and not results
            results.append(include_static)
            return {"IDR043": station.FetchResult(
                available=[self.bom.newest], frames={self.bom.newest: b"frame"},
                layers=dict(LAYERS) if good else None,
                coordinates=COORDINATES if good else None,
                static_error="ValueError: IDR043.range.png is 100x100" if include_static and not good else None,
            )}

        hub = hub_module.StationHub(CATALOGUE, self.bom.run, fetch=fetch, now=lambda: self.now)
        state = hub._activate("IDR043")
        # Start with overlays that fail on every attempt.
        results.append(True)

        async def poll() -> None:
            self.now = max(state.next_poll, state.cache.static_retry_at or self.now)
            state.last_used = self.now  # a card is still showing the product
            self.bom.newest = (self.now - timedelta(minutes=1)).strftime("%Y%m%d%H%M")
            await hub.tick()

        with self.assertLogs(hub_module.__name__, "DEBUG") as logs:
            for _ in range(4):
                await poll()
        warnings = [record for record in logs.records if record.levelname == "WARNING"]
        self.assertEqual(len(warnings), 1, [record.getMessage() for record in warnings])
        self.assertIn("static layers for IDR043 were not usable", warnings[0].getMessage())
        self.assertTrue(state.static_failing)

        # Good overlays are reported once as a recovery.
        results.clear()
        with self.assertLogs(hub_module.__name__, "INFO") as logs:
            await poll()
        self.assertEqual([record.getMessage() for record in logs.records],
                         ["BOM static layers for IDR043 recovered"])
        self.assertFalse(state.static_failing)
        self.assertEqual(hub.layer("IDR043", "range"), b"layer")
        await hub.stop()

    async def test_a_full_hub_never_evicts_a_product_whose_fetch_is_running(self) -> None:
        hub = self.make_hub(max_active=1)
        self.bom.gate = asyncio.Event()
        first = asyncio.create_task(hub.manifest("IDR043"))
        await asyncio.sleep(0)
        self.assertIsNotNone(hub._active["IDR043"].refresh)
        # Long enough unused to make way, but its fetch has not finished.
        self.now += hub_module.EVICT_AFTER
        with self.assertRaises(hub_module.HubBusy):
            await hub.manifest("IDR713")
        self.assertEqual(hub.active_products, ["IDR043"])
        self.bom.gate.set()
        await first
        self.bom.gate = None
        # Once the fetch is done the unused product makes way as before.
        self.now += hub_module.EVICT_AFTER
        await hub.manifest("IDR713")
        self.assertEqual(hub.active_products, ["IDR713"])
        self.assertEqual(self.bom.sessions, [["IDR043"], ["IDR713"]])
        await hub.stop()

    async def test_a_session_that_fails_part_way_keeps_fetched_products_and_backs_off(self) -> None:
        hub = self.make_hub()
        await hub.manifest("IDR043")
        await hub.manifest("IDR713")
        timeout = TimeoutError("timed out")

        def fetch(requests: list, connect) -> dict:
            self.bom.sessions.append([request.product.product_id for request in requests])
            return {
                "IDR043": station.FetchResult(available=["202611210534", "202611210540"],
                                              frames={"202611210540": b"new frame"}),
                "IDR713": timeout,
            }

        hub._fetch = fetch
        self.now += timedelta(minutes=7)
        await hub.tick()
        self.assertEqual(hub.frame("IDR043", "202611210540"), b"new frame", "the fetched frame is kept")
        self.assertEqual((await hub.manifest("IDR713"))["error"], "TimeoutError: timed out")
        # The failure still holds back every other connection to BOM.
        self.assertFalse(hub._may_connect())
        self.assertEqual((await hub.catalogue())["error"], "TimeoutError: timed out")
        self.assertEqual(self.bom.checks, 0)
        await hub.stop()

    async def test_a_stopping_hub_refuses_requests_and_starts_no_availability_check(self) -> None:
        hub = self.make_hub()
        hub.start()
        self.bom.gate = asyncio.Event()
        waiting = asyncio.create_task(hub.catalogue())
        await asyncio.sleep(0)
        await hub.stop()
        # A request that was waiting on the cancelled check is refused cleanly.
        with self.assertRaises(hub_module.HubBusy):
            await waiting
        with self.assertRaises(hub_module.HubBusy):
            await hub.catalogue()
        with self.assertRaises(hub_module.HubBusy):
            await hub.manifest("IDR043")
        self.bom.gate.set()
        await asyncio.sleep(0)
        self.assertEqual((self.bom.checks, self.bom.sessions), (0, []))
        self.assertEqual(hub._tasks, set())

    async def test_diagnostics_describe_products_backoff_and_availability(self) -> None:
        hub = self.make_hub()
        self.assertEqual(hub.diagnostics()["products"], {})
        await hub.manifest("IDR043")
        await hub.catalogue()
        report = hub.diagnostics()
        self.assertEqual(report["catalogue_products"], len(CATALOGUE))
        product = report["products"]["IDR043"]
        self.assertEqual((product["status"], product["frames"], product["newest_frame"], product["last_error"]),
                         ("ok", 1, "2026-11-21T05:34:00Z", None))
        self.assertEqual(product["overlays"], sorted(station.STATIC_LAYERS))
        self.assertFalse(product["fetching"])
        self.assertEqual(report["connection"], {"waiting_seconds": None, "backoff_seconds": None, "last_failure": None})
        self.assertEqual(report["availability"]["publishing"], 1)

        # A refused login shows up as the reason nothing is updating.
        self.bom.fail = ftplib.error_perm("530 Too many users")
        self.now += timedelta(minutes=7)
        await hub.tick()
        report = hub.diagnostics()
        self.assertEqual(report["connection"]["last_failure"], "error_perm: 530 Too many users")
        self.assertEqual(report["connection"]["backoff_seconds"], 60)
        self.assertEqual(report["products"]["IDR043"]["last_error"], "error_perm: 530 Too many users")
        self.assertEqual(report["products"]["IDR043"]["frames"], 1, "the cached frame is kept")
        import json
        json.dumps(report)  # Home Assistant serialises diagnostics as JSON
        await hub.stop()
        self.assertTrue(hub.diagnostics()["stopped"])

    async def test_every_task_is_created_by_the_factory_given_to_start(self) -> None:
        created = []

        def create_task(coro) -> asyncio.Task:
            task = asyncio.create_task(coro)
            created.append(task)
            return task

        hub = self.make_hub()
        hub.start(create_task)
        await hub.manifest("IDR043")
        await hub.catalogue()
        # The scheduler, the product fetch and the availability check.
        self.assertEqual(len(created), 3)
        await hub.stop()
        self.assertTrue(all(task.done() for task in created))


if __name__ == "__main__":
    unittest.main()
