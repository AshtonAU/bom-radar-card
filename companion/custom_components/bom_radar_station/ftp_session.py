"""Bound an executor FTP session and interrupt its sockets on unload."""

from __future__ import annotations

import asyncio
import ftplib
import logging
import socket
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from errno import EBADF, ENOTCONN
from threading import Event
from typing import Any

# Bounds a whole batch, including the directory listings and all frame transfers.
SESSION_TIMEOUT_SECONDS = 120
# Allow interrupted reads to unwind without hanging unload on OS name resolution.
CANCEL_GRACE_SECONDS = 1


class ConnectionDeferred(Exception):
    """Another FTP session failed before this worker could connect."""


class _Session(ftplib.FTP):
    def __init__(self, may_connect: Callable[[], bool] | None) -> None:
        super().__init__()
        self._cancelled = Event()
        self._may_connect = may_connect
        self._data_socket: socket.socket | None = None

    def cancel(self) -> None:
        self._cancelled.set()
        # shutdown wakes blocked reads. Only the executor closes the sockets
        # and ftplib's buffered control stream.
        for sock in (self.sock, self._data_socket):
            if sock is not None:
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError as err:
                    if err.errno not in (EBADF, ENOTCONN):
                        raise

    def check(self) -> None:
        if self._cancelled.is_set():
            raise ConnectionAbortedError("BOM FTP session stopped")

    @contextmanager
    def open(self, host: str, *, timeout: float) -> Iterator[ftplib.FTP]:
        self.check()
        if self._may_connect is not None and not self._may_connect():
            raise ConnectionDeferred
        try:
            self.connect(host, timeout=timeout)
            with self:
                yield self
        finally:
            self.close()

    def putcmd(self, line: str) -> None:
        self.check()
        super().putcmd(line)

    def getline(self) -> str:
        # Also guards the server greeting after a blocking DNS lookup/connect.
        self.check()
        return super().getline()

    def transfercmd(self, cmd: str, rest: str | None = None) -> socket.socket:
        conn = super().transfercmd(cmd, rest)
        self._data_socket = conn
        try:
            self.check()
        except ConnectionAbortedError:
            conn.close()
            raise
        return conn


async def async_run_ftp(
    run_blocking: Callable[..., Awaitable[Any]], fetch: Callable, argument: Any,
    *, may_connect: Callable[[], bool] | None = None,
) -> Any:
    """Cancel the underlying FTP operation when its task stops or time runs out."""
    session = _Session(may_connect)
    loop = asyncio.get_running_loop()
    started = Event()
    finished = asyncio.Event()

    def run() -> Any:
        started.set()
        try:
            session.check()
            return fetch(argument, session.open)
        finally:
            loop.call_soon_threadsafe(finished.set)

    deadline = asyncio.timeout(SESSION_TIMEOUT_SECONDS)
    try:
        async with deadline:
            return await run_blocking(run)
    except (asyncio.CancelledError, TimeoutError) as err:
        session.cancel()
        if started.is_set():
            try:
                await asyncio.wait_for(finished.wait(), CANCEL_GRACE_SECONDS)
            except TimeoutError:
                logging.getLogger(__name__).warning("Stopped FTP worker is still unwinding a blocking operation")
        if deadline.expired() and isinstance(err, TimeoutError):
            raise TimeoutError(f"BOM FTP session exceeded {SESSION_TIMEOUT_SECONDS} seconds") from err
        raise
