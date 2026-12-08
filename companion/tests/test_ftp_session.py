"""Exercise executor cancellation with live local sockets and no BOM access."""

import asyncio
import ftplib
import socket
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from loader import hub, station
from bom_radar_station_testpkg import diagnostics, ftp_session


class SessionTests(unittest.IsolatedAsyncioTestCase):
    async def test_stop_interrupts_an_active_transfer_and_prevents_the_next_command(self) -> None:
        loop = asyncio.get_running_loop()
        receiving = asyncio.Event()
        finished = asyncio.Event()
        errors = []
        control, server_control = socket.socketpair()
        data, server_data = socket.socketpair()
        for sock in (control, server_control, data, server_data):
            self.addCleanup(sock.close)
        data.settimeout(2)

        def open_control(ftp, host, timeout):
            ftp.sock = control

        def fetch(requests, connect):
            try:
                with connect("test", timeout=2) as ftp:
                    with ftp.transfercmd("RETR frame.png") as transfer:
                        loop.call_soon_threadsafe(receiving.set)
                        transfer.recv(1)
                    ftp.cwd("/next-product")
            except OSError as err:
                errors.append(err)
                raise
            finally:
                loop.call_soon_threadsafe(finished.set)

        station_hub = hub.StationHub(station.load_catalogue(), asyncio.to_thread, fetch=fetch)
        with patch.object(ftplib.FTP, "connect", open_control), patch.object(ftplib.FTP, "transfercmd", return_value=data):
            card = asyncio.create_task(station_hub.manifest("IDR043"))
            await asyncio.wait_for(receiving.wait(), 1)
            await station_hub.stop()
            self.assertTrue(finished.is_set(), "the old worker has exited before reload")
            await card
        self.assertIsInstance(errors[0], ConnectionAbortedError)
        self.assertEqual(server_control.recv(100), b"", "no further commands reached the control socket")

    async def test_whole_session_deadline_interrupts_a_blocked_control_reply(self) -> None:
        loop = asyncio.get_running_loop()
        finished = asyncio.Event()
        control, server = socket.socketpair()
        self.addCleanup(control.close)
        self.addCleanup(server.close)
        control.settimeout(2)

        def await_greeting(ftp, host, timeout):
            ftp.sock = control
            ftp.file = control.makefile("r")
            ftp.getresp()

        def fetch(argument, connect):
            try:
                with connect("test", timeout=2):
                    self.fail("the greeting never arrived")
            finally:
                loop.call_soon_threadsafe(finished.set)

        with patch.object(ftplib.FTP, "connect", await_greeting), patch.object(ftp_session, "SESSION_TIMEOUT_SECONDS", 0.1):
            with self.assertRaisesRegex(TimeoutError, "session exceeded"):
                await ftp_session.async_run_ftp(asyncio.to_thread, fetch, None)
            await asyncio.wait_for(finished.wait(), 1)
        self.assertEqual(server.recv(100), b"")

    async def test_diagnostics_for_entry_without_runtime(self) -> None:
        entry = SimpleNamespace()
        self.assertEqual(await diagnostics.async_get_config_entry_diagnostics(None, entry), {"status": "not_loaded"})
