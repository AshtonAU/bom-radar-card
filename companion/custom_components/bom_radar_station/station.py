"""Retrieve BOM's standard single-station radar products from its anonymous FTP service.

This module has no Home Assistant imports so its parsing, validation, cache
and scheduling rules can be tested on their own. FTP access is blocking and
must run in an executor.
"""

from __future__ import annotations

import ftplib
import hashlib
import io
import json
import re
import struct
import zlib
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

# Pillow is a Home Assistant Core dependency, so the integration declares no
# requirements of its own.
from PIL import Image

FTP_HOST = "ftp.bom.gov.au"
RADAR_DIR = "/anon/gen/radar"
TRANSPARENCY_DIR = "/anon/gen/radar_transparencies"
COORDINATES_DIR = "/anon/gen/radar_transparencies/coordinates"
FTP_TIMEOUT_SECONDS = 20
CATALOGUE_PATH = Path(__file__).with_name("catalogue.json")

# BOM publishes a station frame every five or six minutes and keeps roughly
# 85 to 130 minutes of them. Two hours is the longest loop the card plays.
MAX_FRAMES = 24
# Frames further than this behind the newest listed frame are not part of the
# current loop. BOM's directory holds the odd frame file that is years old.
MAX_LOOP_SPAN = timedelta(hours=3)
MAX_IMAGE_BYTES = 256 * 1024
MAX_COORDINATES_BYTES = 4 * 1024
PRODUCT_IMAGE_SIZE = 512
# A few of BOM's overlays are a pixel or two short of 512 (for example
# IDR481.locations is 510x511). BOM's own pages draw them unscaled from the
# top-left corner, and the card does the same.
MIN_OVERLAY_SIZE = 500
STATIC_LAYERS = ("background", "topography", "range", "locations")
STATIC_REFRESH = timedelta(hours=24)
STALE_AFTER = timedelta(minutes=15)
FRAME_INTERVAL = timedelta(minutes=5)
PUBLICATION_ALLOWANCE = timedelta(seconds=75)
MIN_POLL = timedelta(seconds=30)
MAX_POLL = timedelta(minutes=7)
RETRY_POLL = timedelta(seconds=60)
MAX_RETRY_POLL = timedelta(minutes=10)
# The live catalogue counts a product as publishing when its newest frame is
# at most this old.
PUBLISHING_WINDOW = timedelta(minutes=30)
# Frame names carry BOM's issue time. This allows for a Home Assistant clock
# running behind BOM's; a name further in the future is not a real frame.
CLOCK_SKEW_ALLOWANCE = timedelta(minutes=10)

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# BOM radar image guide: the last digit of a standard product ID is its range.
RANGE_DIGITS = {"1": 512, "2": 256, "3": 128, "4": 64}
STANDARD_PRODUCT_ID = re.compile(r"^IDR(\d{2,3})([1-4])$")
FRAME_FILE = re.compile(r"^(IDR\d{3,4})\.T\.(\d{12})\.png$")


@dataclass(frozen=True)
class StationProduct:
    """One standard single-station rain product (512/256/128/64 km)."""

    product_id: str
    name: str
    radar_id: str
    radius_km: int


def load_catalogue(path: Path = CATALOGUE_PATH) -> dict[str, StationProduct]:
    """Load the bundled product catalogue shared with the card.

    Only products listed here are ever requested from BOM, so a card cannot
    make the integration fetch arbitrary files.
    """
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schema") != 1 or not isinstance(data.get("products"), dict):
        raise ValueError("unsupported catalogue")
    products = {}
    for product_id, entry in data["products"].items():
        match = STANDARD_PRODUCT_ID.match(product_id)
        if not match or str(int(match.group(1))) != entry["radar_id"] \
                or RANGE_DIGITS[match.group(2)] != entry["radius_km"]:
            raise ValueError(f"inconsistent catalogue entry {product_id}")
        products[product_id] = StationProduct(product_id, entry["name"], entry["radar_id"], entry["radius_km"])
    return products


def frame_id(issued: datetime) -> str:
    """Return the immutable frame identifier BOM uses in file names."""
    return issued.astimezone(UTC).strftime("%Y%m%d%H%M")


def parse_frame_name(name: str, product_id: str) -> datetime | None:
    """Return the issued UTC time encoded in a frame file name, if valid."""
    match = re.fullmatch(rf"{re.escape(product_id)}\.T\.(\d{{12}})\.png", name)
    if not match:
        return None
    try:
        return datetime.strptime(match.group(1), "%Y%m%d%H%M").replace(tzinfo=UTC)
    except ValueError:
        return None


# Pillow's reasons for refusing a damaged image.
_PILLOW_ERRORS = (OSError, SyntaxError, EOFError, struct.error, Image.DecompressionBombError)
# Bit depths the PNG specification allows for each colour type, and the
# samples per pixel of that colour type.
_PNG_DEPTHS = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}
_PNG_CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
_PNG_CRITICAL = {b"IHDR", b"PLTE", b"IDAT", b"IEND"}
# Adam7 passes: first column, first row, column step, row step.
_ADAM7 = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))


def _open_png(data: bytes) -> Image.Image:
    return Image.open(io.BytesIO(data), formats=("PNG",))


def _corrupt(reason: str) -> ValueError:
    return ValueError(f"PNG is truncated or corrupt ({reason})")


def _png_chunks(data: bytes) -> list[tuple[bytes, bytes]]:
    """Split a PNG into (type, body) chunks, checking every CRC through IEND."""
    chunks = []
    offset = len(PNG_SIGNATURE)
    while offset < len(data):
        if offset + 12 > len(data):
            raise _corrupt("incomplete chunk")
        length, kind = struct.unpack_from(">I4s", data, offset)
        end = offset + 12 + length
        if end > len(data):
            raise _corrupt(f"incomplete {kind!r} chunk")
        body = data[offset + 8:end - 4]
        if zlib.crc32(kind + body) != struct.unpack_from(">I", data, end - 4)[0]:
            raise _corrupt(f"checksum mismatch in {kind!r} chunk")
        chunks.append((kind, body))
        offset = end
        if kind == b"IEND":
            break
    if not chunks or chunks[-1] != (b"IEND", b"") or offset != len(data):
        raise _corrupt("it does not end with an empty IEND")
    return chunks


def _scanline_bytes(width: int, height: int, depth: int, colour: int, interlace: int) -> int:
    """Length of the decompressed image data: each scanline plus its filter byte."""
    passes = _ADAM7 if interlace else ((0, 0, 1, 1),)
    total = 0
    for x0, y0, dx, dy in passes:
        columns, rows = len(range(x0, width, dx)), len(range(y0, height, dy))
        if columns and rows:
            row_bits = columns * _PNG_CHANNELS[colour] * depth
            total += rows * (1 + (row_bits + 7) // 8)
    return total


def validate_png(data: bytes, size: int = PRODUCT_IMAGE_SIZE, min_size: int | None = None) -> tuple[int, int]:
    """Admit only a complete, intact PNG of the expected dimensions.

    Frames must be exactly ``size`` square. Overlays pass ``min_size`` and may
    be up to that many pixels short on either side. The byte size and then the
    header dimensions are checked before any pixel data is decompressed, so
    validation never needs more than one product-sized image in memory.

    Every chunk's CRC is checked through a final IEND, and unknown critical
    chunks are refused. The image data must decompress to a complete stream of
    exactly the size the header describes: Pillow alone accepts a stream that
    ends early (and, with LOAD_TRUNCATED_IMAGES, a cut-off one), drawing the
    missing rows blank. Pillow then decodes the image in full, which checks
    each scanline's filter. A damaged download is rejected here instead of
    being cached and served to dashboards.
    """
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError(f"image is larger than {MAX_IMAGE_BYTES} bytes")
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("not a PNG image")
    chunks = _png_chunks(data)
    kinds = [kind for kind, _ in chunks]
    # Exactly one IHDR, first, so this is the header Pillow decodes with.
    header = chunks[0][1]
    if kinds[0] != b"IHDR" or kinds.count(b"IHDR") != 1 or len(header) != 13:
        raise _corrupt("it does not start with one IHDR")
    width, height, depth, colour, compression, filtering, interlace = struct.unpack(">IIBBBBB", header)
    low = size if min_size is None else min_size
    if not (low <= width <= size and low <= height <= size):
        raise ValueError(f"unexpected image size {width}x{height}")
    if depth not in _PNG_DEPTHS.get(colour, ()) or compression or filtering or interlace > 1:
        raise _corrupt("unsupported IHDR values")
    unknown = sorted({kind for kind in kinds if kind not in _PNG_CRITICAL and not kind[0] & 0x20})
    if unknown:
        raise _corrupt(f"unknown critical chunk {unknown[0]!r}")
    if b"IDAT" not in kinds:
        raise ValueError("PNG has no image data")
    first, last = kinds.index(b"IDAT"), len(kinds) - 1 - kinds[::-1].index(b"IDAT")
    if kinds[first:last + 1].count(b"IDAT") != last - first + 1:
        raise _corrupt("image data chunks are not consecutive")
    if colour == 3 and b"PLTE" not in kinds[:first]:
        raise ValueError("PNG palette image has no palette")
    expected = _scanline_bytes(width, height, depth, colour, interlace)
    stream = zlib.decompressobj()
    try:
        # Never inflates more than one byte past the expected size.
        pixels = stream.decompress(b"".join(body for kind, body in chunks if kind == b"IDAT"), expected + 1)
    except zlib.error as err:
        raise _corrupt(f"image data: {err}") from None
    if len(pixels) > expected:
        raise _corrupt("more image data than the header describes")
    if not stream.eof:
        raise _corrupt("image data ends early")
    if len(pixels) < expected:
        raise _corrupt(f"image data has {len(pixels)} of {expected} bytes")
    if stream.unused_data:
        raise _corrupt("data after the end of the image data")
    try:
        with _open_png(data) as image:
            if image.size != (width, height):
                raise _corrupt(f"decoded size {image.size} differs from the header")
            image.load()
    except _PILLOW_ERRORS as err:
        raise _corrupt(str(err)) from None
    return width, height


def parse_coordinates(text: str, product: StationProduct | None = None) -> dict:
    """Parse a BOM radar_transparencies/coordinates/*.map file.

    The first line repeats the file name; the second is BOM's title, such as
    "04 Newcastle (128 km)". When a product is given, the title must name the
    same radar and range so mislabelled metadata is never served.
    """
    values: dict[str, str] = {}
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if lines and lines[0].lower().endswith(".map"):
        lines = lines[1:]
    if not lines:
        raise ValueError("empty coordinates file")
    for line in lines[1:]:
        key, separator, value = line.partition("=")
        if separator:
            values[key.strip()] = value.strip()
    try:
        center = {
            "latitude": float(values["center_latitude"]),
            "longitude": float(values["center_longitude"]),
        }
        corners = [
            {"latitude": float(values[f"lat{index}"]), "longitude": float(values[f"lon{index}"])}
            for index in range(4)
        ]
    except (KeyError, ValueError) as err:
        raise ValueError("incomplete coordinates file") from err
    if not (-90 <= center["latitude"] <= 90 and -180 <= center["longitude"] <= 180):
        raise ValueError("coordinates out of range")
    title = " ".join(lines[0].split())
    if product is not None:
        match = re.fullmatch(r"(\d+)\s+.+\((\d+) km\)", title)
        if not match or str(int(match.group(1))) != product.radar_id or int(match.group(2)) != product.radius_km:
            raise ValueError(f"coordinates title {title!r} does not describe {product.product_id}")
    return {
        "title": title,
        "projection": values.get("projection", ""),
        "center": center,
        "corners": corners,
    }


def next_poll_interval(newest: datetime | None, now: datetime) -> timedelta:
    """Poll shortly after the next frame should be published, within bounds."""
    if newest is None:
        return RETRY_POLL
    due = newest + FRAME_INTERVAL + PUBLICATION_ALLOWANCE - now
    if due <= timedelta(0):
        return RETRY_POLL
    return max(MIN_POLL, min(MAX_POLL, due))


def has_current_frame(newest: datetime | None, now: datetime) -> bool:
    """True until the frame after ``newest`` is overdue.

    While this is false, polling backs off: BOM is not publishing the product
    or has stopped, and checking every minute would not bring it back sooner.
    """
    return newest is not None and now < newest + FRAME_INTERVAL + PUBLICATION_ALLOWANCE


def retry_interval(previous: timedelta | None) -> timedelta:
    """Back off after failures or outages: 1, 2, 4, 8 then 10 minutes."""
    if previous is None or previous < RETRY_POLL:
        return RETRY_POLL
    return min(MAX_RETRY_POLL, previous * 2)


@dataclass
class FetchResult:
    """Everything one FTP session retrieved for one product."""

    available: list[str]
    frames: dict[str, bytes] = field(default_factory=dict)
    layers: dict[str, bytes] | None = None
    coordinates: dict | None = None
    # Listed frames that were not admitted (truncated, corrupt, wrong size or
    # gone), by frame ID. They are not cached, so the next poll retries them.
    rejected: dict[str, str] = field(default_factory=dict)
    # Why requested static layers were not admitted; the cache keeps any it has.
    static_error: str | None = None

    def problems(self) -> str | None:
        notes = [f"frame {identifier}: {error}" for identifier, error in sorted(self.rejected.items())]
        if self.static_error:
            notes.append(f"static layers: {self.static_error}")
        return "; ".join(notes) or None


# Errors that end the whole FTP session (and so every product in it).
SESSION_ERRORS = (OSError, EOFError, ftplib.error_temp, ftplib.error_reply, ftplib.error_proto)
# Errors confined to one product: bad or missing files, mislabelled metadata.
PRODUCT_ERRORS = (ValueError, UnicodeDecodeError, ftplib.error_perm)


class _TooLarge(Exception):
    """Raised inside a transfer callback to stop an oversized download."""


def _retrieve(ftp: ftplib.FTP, name: str, limit: int) -> bytes:
    chunks: list[bytes] = []
    total = 0

    def collect(block: bytes) -> None:
        nonlocal total
        total += len(block)
        if total > limit:
            raise _TooLarge
        chunks.append(block)

    try:
        ftp.retrbinary(f"RETR {name}", collect)
    except _TooLarge:
        # retrbinary closed the data connection without reading the server's
        # reply to the transfer. Read it now so the next command in this
        # shared session is not answered with it; the abort is reported as
        # 426/451 (or 226 if the file had finished sending).
        try:
            ftp.voidresp()
        except ftplib.Error:
            pass
        raise ValueError(f"{name} is larger than {limit} bytes") from None
    return b"".join(chunks)


def _nlst(ftp: ftplib.FTP, pattern: str) -> list[str]:
    try:
        return [name.rsplit("/", 1)[-1] for name in ftp.nlst(pattern)]
    except ftplib.error_perm as err:
        # Servers answer an empty wildcard listing with 550.
        if str(err).startswith("550"):
            return []
        raise


def _list_frames(ftp: ftplib.FTP, product: StationProduct) -> list[tuple[str, str]]:
    frames: dict[str, str] = {}
    latest = datetime.now(UTC) + CLOCK_SKEW_ALLOWANCE
    issued_at: dict[str, datetime] = {}
    for name in _nlst(ftp, f"{product.product_id}.T.*"):
        issued = parse_frame_name(name, product.product_id)
        if issued is not None and issued <= latest:
            frames[frame_id(issued)] = name
            issued_at[frame_id(issued)] = issued
    if issued_at:
        earliest = max(issued_at.values()) - MAX_LOOP_SPAN
        frames = {identifier: name for identifier, name in frames.items() if issued_at[identifier] >= earliest}
    return sorted(frames.items())[-MAX_FRAMES:]


def _describe(err: Exception) -> str:
    return f"{type(err).__name__}: {err}"


def _fetch_static(ftp: ftplib.FTP, product: StationProduct) -> tuple[dict[str, bytes], dict]:
    ftp.cwd(TRANSPARENCY_DIR)
    layers = {}
    for layer in STATIC_LAYERS:
        data = _retrieve(ftp, f"{product.product_id}.{layer}.png", MAX_IMAGE_BYTES)
        validate_png(data, min_size=MIN_OVERLAY_SIZE)
        layers[layer] = data
    ftp.cwd(COORDINATES_DIR)
    text = _retrieve(ftp, f"{product.product_id}.map", MAX_COORDINATES_BYTES)
    return layers, parse_coordinates(text.decode("ascii", errors="strict"), product)


def _fetch_product(ftp: ftplib.FTP, product: StationProduct, known_frames: Iterable[str],
                   include_static: bool) -> FetchResult:
    """Download what one product's cache lacks, admitting only intact images.

    A bad frame or overlay set is reported in the result and skipped, so one
    truncated upload neither discards the product's other new frames nor
    replaces good cached overlays.
    """
    known = set(known_frames)
    ftp.cwd(RADAR_DIR)
    listing = _list_frames(ftp, product)
    result = FetchResult(available=[identifier for identifier, _ in listing])
    for identifier, name in listing:
        if identifier in known:
            continue
        try:
            data = _retrieve(ftp, name, MAX_IMAGE_BYTES)
            validate_png(data)
        except PRODUCT_ERRORS as err:
            result.rejected[identifier] = _describe(err)
            continue
        result.frames[identifier] = data
    if include_static:
        try:
            result.layers, result.coordinates = _fetch_static(ftp, product)
        except PRODUCT_ERRORS as err:
            result.static_error = _describe(err)
    return result


@dataclass(frozen=True)
class FetchRequest:
    product: StationProduct
    known_frames: frozenset[str]
    include_static: bool


def fetch_updates(
    requests: list[FetchRequest],
    connect: Callable[..., ftplib.FTP] = ftplib.FTP,
) -> dict[str, FetchResult | Exception]:
    """Update several products in one FTP session.

    A product-specific problem, such as a malformed image, is returned in
    place of that product's result only. A session failure (connection,
    timeout, temporary server error) before any product completed propagates.
    One that strikes later keeps what was already fetched: the remaining
    products are returned with that error instead, so a timeout on one product
    does not throw away another's new frame.
    """
    results: dict[str, FetchResult | Exception] = {}
    with connect(FTP_HOST, timeout=FTP_TIMEOUT_SECONDS) as ftp:
        ftp.login()
        for index, request in enumerate(requests):
            try:
                results[request.product.product_id] = _fetch_product(
                    ftp, request.product, request.known_frames, request.include_static)
            except PRODUCT_ERRORS as err:
                results[request.product.product_id] = err
            except SESSION_ERRORS as err:
                if not any(isinstance(result, FetchResult) for result in results.values()):
                    raise
                for unfinished in requests[index:]:
                    results[unfinished.product.product_id] = err
                # The control connection is not usable; skip the polite QUIT.
                ftp.close()
                break
    return results


def fetch_update(
    product: StationProduct,
    known_frames: set[str],
    include_static: bool,
    connect: Callable[..., ftplib.FTP] = ftplib.FTP,
) -> FetchResult:
    """List one product's current frames and download only what the cache lacks."""
    result = fetch_updates([FetchRequest(product, frozenset(known_frames), include_static)], connect)[
        product.product_id]
    if isinstance(result, Exception):
        raise result
    return result


def fetch_publishing(
    now: datetime,
    connect: Callable[..., ftplib.FTP] = ftplib.FTP,
) -> dict[str, str]:
    """Return {product ID: newest frame ID} for products that published recently.

    Lists only the current and, when needed, the previous UTC hour of frames,
    which keeps the check to two small directory listings.
    """
    since = now - PUBLISHING_WINDOW
    hours = sorted({since.strftime("%Y%m%d%H"), now.strftime("%Y%m%d%H")})
    window = (frame_id(since), frame_id(now + CLOCK_SKEW_ALLOWANCE))
    newest: dict[str, str] = {}
    with connect(FTP_HOST, timeout=FTP_TIMEOUT_SECONDS) as ftp:
        ftp.login()
        ftp.cwd(RADAR_DIR)
        for hour in hours:
            for name in _nlst(ftp, f"IDR*.T.{hour}*"):
                match = FRAME_FILE.match(name)
                if not match or not STANDARD_PRODUCT_ID.match(match.group(1)):
                    continue
                # A name with an impossible or future time is not a frame.
                if parse_frame_name(name, match.group(1)) is None:
                    continue
                identifier = match.group(2)
                if window[0] <= identifier <= window[1] and identifier > newest.get(match.group(1), ""):
                    newest[match.group(1)] = identifier
    return newest


def frame_time(identifier: str) -> str:
    return datetime.strptime(identifier, "%Y%m%d%H%M").replace(tzinfo=UTC).isoformat().replace("+00:00", "Z")


@dataclass
class StationCache:
    """Bounded in-memory copy of one product, shared by every dashboard card."""

    product: StationProduct
    frames: dict[str, bytes] = field(default_factory=dict)
    layers: dict[str, bytes] = field(default_factory=dict)
    coordinates: dict | None = None
    static_fetched_at: datetime | None = None
    # After static layers fail to download intact, they are retried with
    # backoff (while any good copy stays cached) rather than on every poll.
    static_retry_at: datetime | None = None
    static_backoff: timedelta | None = None
    checked_at: datetime | None = None
    last_error: str | None = None
    # (the layers dict a version was computed for, that version)
    _version: tuple[dict, str] | None = field(default=None, repr=False, compare=False)

    def static_due(self, now: datetime) -> bool:
        if self.static_retry_at is not None and now < self.static_retry_at:
            return False
        return self.static_fetched_at is None or now - self.static_fetched_at >= STATIC_REFRESH

    def apply(self, result: FetchResult, now: datetime) -> None:
        available = set(result.available)
        # A listing with no frames at all may be a momentary gap rather than
        # an outage. Keep the cached frames: they are reported stale as they
        # age, whereas dropping them would blank every card showing the product
        # and download the whole sequence again.
        merged = {key: value for key, value in self.frames.items() if not available or key in available}
        merged.update(result.frames)
        self.frames = dict(sorted(merged.items())[-MAX_FRAMES:])
        if result.layers is not None:
            self.layers = dict(result.layers)
            self.coordinates = result.coordinates
            self.static_fetched_at = now
            self.static_retry_at = None
            self.static_backoff = None
        elif result.static_error is not None:
            self.static_backoff = retry_interval(self.static_backoff)
            self.static_retry_at = now + self.static_backoff
        self.checked_at = now
        self.last_error = result.problems()

    def record_failure(self, error: str) -> None:
        self.last_error = error

    def layers_version(self) -> str | None:
        """Identify the cached overlays' content, so cards reload them only when it changes."""
        if not self.layers:
            return None
        # Every manifest request asks for this; hash a set of overlays once.
        # `apply` replaces the dict whenever the overlays change.
        if self._version is None or self._version[0] is not self.layers:
            digest = hashlib.sha256()
            for name in STATIC_LAYERS:
                data = self.layers.get(name, b"")
                digest.update(len(data).to_bytes(4, "big") + data)
            self._version = (self.layers, digest.hexdigest()[:16])
        return self._version[1]

    def newest(self) -> datetime | None:
        if not self.frames:
            return None
        return datetime.strptime(max(self.frames), "%Y%m%d%H%M").replace(tzinfo=UTC)

    def status(self, now: datetime) -> str:
        if self.checked_at is None and self.last_error is None:
            return "loading"
        newest = self.newest()
        if newest is None or not self.layers:
            return "unavailable"
        return "ok" if now - newest <= STALE_AFTER else "stale"

    def manifest(self, now: datetime) -> dict:
        """Describe the cached product for the card; never includes image data."""
        product = self.product
        return {
            "schema": 1,
            "product": product.product_id,
            "name": product.name,
            "radar_id": product.radar_id,
            "radius_km": product.radius_km,
            "size": PRODUCT_IMAGE_SIZE,
            "title": (self.coordinates or {}).get("title"),
            "projection": (self.coordinates or {}).get("projection"),
            "center": (self.coordinates or {}).get("center"),
            "status": self.status(now),
            "checked": self.checked_at.isoformat().replace("+00:00", "Z") if self.checked_at else None,
            "error": self.last_error,
            "frames": [{"id": identifier, "time": frame_time(identifier)} for identifier in sorted(self.frames)],
            "layers": [layer for layer in STATIC_LAYERS if layer in self.layers],
            "layers_version": self.layers_version(),
        }
