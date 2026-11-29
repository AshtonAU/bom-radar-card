"""Unit tests for the HA-independent station module. Run with:

    python3 -m unittest discover -s companion/tests
"""

from __future__ import annotations

import ftplib
import io
import struct
import unittest
import zlib
from datetime import UTC, datetime, timedelta
from unittest import mock

from PIL import Image, ImageFile, PngImagePlugin

from loader import station  # noqa: E402


def chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def png(width: int = 512, height: int = 512, *, colour: int = 3, depth: int = 8, interlace: int = 0,
        rows: bytes | None = None, extra: bytes = b"") -> bytes:
    """A complete PNG like BOM's: an 8-bit palette image unless told otherwise."""
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[colour]
    if rows is None:
        # Pixel positions per pass, counted directly (Adam7 when interlaced).
        passes = ([(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
                  if interlace else [(0, 0, 1, 1)])
        lengths = []
        for x0, y0, dx, dy in passes:
            columns = len(range(x0, width, dx))
            if columns:
                lengths += [1 + -(-columns * channels * depth // 8)] * len(range(y0, height, dy))
        rows = b"".join(bytes([index % 5]) + bytes(length - 1) for index, length in enumerate(lengths))
    header = struct.pack(">IIBBBBB", width, height, depth, colour, 0, 0, interlace)
    palette = chunk(b"PLTE", bytes(range(48))) if colour == 3 else b""
    data = zlib.compress(rows)
    # Split the image data over two chunks, as large encoders do.
    return (station.PNG_SIGNATURE + chunk(b"IHDR", header) + palette + extra
            + chunk(b"IDAT", data[:len(data) // 2]) + chunk(b"IDAT", data[len(data) // 2:]) + chunk(b"IEND", b""))


def bom_png(width: int = 512, height: int = 512, depth: int = 8, *, frame: bool = True) -> bytes:
    """A palette PNG with the chunk layout of BOM's own station products.

    Mirrors real IDR043, IDR642 and IDR713 frames (gAMA and cHRM before an
    8- or 4-bit palette; tRNS, bKGD, tIME and tEXt after it) and real IDR043,
    IDR481 and IDR944 overlays (sBIT, a 1-, 2-, 4- or 8-bit palette, tRNS and
    sometimes pHYs and tEXt; some 510-511 px).
    """
    if frame:
        before = chunk(b"gAMA", struct.pack(">I", 45455)) + chunk(b"cHRM", struct.pack(">8I", *range(8)))
        after = (chunk(b"tRNS", b"\0") + chunk(b"bKGD", b"\0") + chunk(b"tIME", struct.pack(">HBBBBB", 2026, 11, 22, 0, 34, 0))
                 + chunk(b"tEXt", b"Software\0BOM radar product"))
    else:
        before = chunk(b"sBIT", b"\x08\x08\x08")
        after = chunk(b"tRNS", b"\0\xff\xff") + chunk(b"pHYs", struct.pack(">IIB", 2835, 2835, 1))
    image = png(width, height, depth=depth, extra=after)
    ihdr_end = len(station.PNG_SIGNATURE) + 25
    return image[:ihdr_end] + before + image[ihdr_end:]


def flip_byte(data: bytes, index: int) -> bytes:
    return data[:index] + bytes([data[index] ^ 1]) + data[index + 1:]


def header_only_png(width: int = 512, height: int = 512) -> bytes:
    """The 33-byte prefix that used to pass validation without any pixels."""
    return station.PNG_SIGNATURE + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0))


# Real BOM coordinate files start with their own file name, then the title.
COORDINATES = (
    "IDR043.map\r\n04 Newcastle (128 km)\r\nprojection = Gnomonic\r\ncenter_longitude =     152.02499\r\n"
    "center_latitude  =     -32.73170\r\nlon0 = 150.64330\r\nlat0 = -33.86862\r\nlon1 = 150.67851\r\n"
    "lat1 = -31.56751\r\nlon2 = 153.37955\r\nlat2 = -31.56743\r\nlon3 = 153.41496\r\nlat3 = -33.86852\r\n"
)


class FakeFtp:
    """Minimal stand-in for ftplib.FTP that records what was downloaded."""

    def __init__(self, files: dict[str, bytes], fail_on: str | None = None) -> None:
        self.files = files
        self.fail_on = fail_on
        self.cwd_path = "/"
        self.retrieved: list[str] = []
        self.logged_in = False
        # Like ftplib, a transfer abandoned from its callback leaves the
        # server's transfer reply unread on the control connection; any later
        # command then reads that stale reply instead of its own.
        self.unread_reply: str | None = None
        self.aborted: list[str] = []

    def __call__(self, host: str, timeout: int) -> "FakeFtp":
        assert host == "ftp.bom.gov.au"
        assert timeout == station.FTP_TIMEOUT_SECONDS
        return self

    def __enter__(self) -> "FakeFtp":
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def close(self) -> None:
        self.closed = True

    def login(self) -> None:
        self.logged_in = True

    def _command(self) -> None:
        if self.unread_reply:
            raise ftplib.error_reply(f"{self.unread_reply} (reply to an earlier command)")

    def voidresp(self) -> str:
        reply, self.unread_reply = self.unread_reply, None
        if reply and reply.startswith("4"):
            raise ftplib.error_temp(reply)
        return reply or "226 Transfer complete"

    def cwd(self, path: str) -> None:
        self._command()
        self.cwd_path = path

    def nlst(self, pattern: str) -> list[str]:
        self._command()
        if self.fail_on == "nlst":
            raise EOFError("connection closed")
        prefix = pattern.rstrip("*")
        names = [name.rsplit("/", 1)[-1] for name in self.files if name.startswith(f"{self.cwd_path}/{prefix}")]
        if not names:
            raise ftplib.error_perm("550 No files found")
        return names

    def retrbinary(self, command: str, callback) -> None:
        self._command()
        name = command.removeprefix("RETR ")
        path = f"{self.cwd_path}/{name}"
        if self.fail_on == path:
            raise ftplib.error_temp("421 Service not available")
        if path not in self.files:
            raise ftplib.error_perm(f"550 {name}: No such file")
        data = self.files[path]
        self.retrieved.append(path)
        for start in range(0, len(data), 8192):
            try:
                callback(data[start:start + 8192])
            except BaseException:
                self.unread_reply = "426 Connection closed; transfer aborted"
                self.aborted.append(path)
                raise


class GlobFtp(FakeFtp):
    """FakeFtp whose NLST understands BOM-style IDR*.T.<prefix>* patterns."""

    def __init__(self, files: dict[str, bytes]) -> None:
        super().__init__(files)
        self.patterns: list[str] = []

    def nlst(self, pattern: str) -> list[str]:
        self._command()
        self.patterns.append(pattern)
        prefix = pattern.removeprefix("IDR*.T.").rstrip("*")
        names = [
            name.rsplit("/", 1)[-1] for name in self.files
            if name.startswith(f"{self.cwd_path}/IDR") and f".T.{prefix}" in name
        ]
        if not names:
            raise ftplib.error_perm("550 No files found")
        return names


def bom_files(stamps: list[str], frame: bytes | None = None) -> dict[str, bytes]:
    files = {f"{station.RADAR_DIR}/IDR043.T.{stamp}.png": frame or bom_png() for stamp in stamps}
    files[f"{station.RADAR_DIR}/IDR042.T.{stamps[-1]}.png"] = bom_png(depth=4)
    files[f"{station.RADAR_DIR}/IDR043.gif"] = b"GIF89a"
    for layer, depth in zip(station.STATIC_LAYERS + ("roads",), (8, 4, 1, 2, 2)):
        files[f"{station.TRANSPARENCY_DIR}/IDR043.{layer}.png"] = bom_png(depth=depth, frame=False)
    files[f"{station.COORDINATES_DIR}/IDR043.map"] = COORDINATES.encode("ascii")
    return files


CATALOGUE = station.load_catalogue()
PRODUCT = CATALOGUE["IDR043"]


class ParsingTests(unittest.TestCase):
    def test_frame_names_carry_issued_utc_times_for_the_exact_product(self) -> None:
        self.assertEqual(
            station.parse_frame_name("IDR043.T.202611210534.png", "IDR043"),
            datetime(2026, 11, 21, 5, 34, tzinfo=UTC),
        )
        self.assertIsNone(station.parse_frame_name("IDR042.T.202611210534.png", "IDR043"))
        self.assertIsNone(station.parse_frame_name("IDR043.T.202613210534.png", "IDR043"))
        self.assertIsNone(station.parse_frame_name("IDR043.gif", "IDR043"))
        self.assertIsNone(station.parse_frame_name("../IDR043.T.202611210534.png", "IDR043"))
        self.assertEqual(station.frame_id(datetime(2026, 11, 21, 5, 34, tzinfo=UTC)), "202611210534")

    def test_png_validation_requires_native_square_png(self) -> None:
        station.validate_png(png())
        for bad in (b"", b"GIF89a" + b"0" * 40, png(512, 256), png() + b"0" * station.MAX_IMAGE_BYTES):
            with self.assertRaises(ValueError):
                station.validate_png(bad)

    def test_png_validation_admits_bom_product_encodings(self) -> None:
        for depth in (8, 4):
            self.assertEqual(station.validate_png(bom_png(depth=depth)), (512, 512))
        for width, height, depth in ((512, 512, 8), (512, 512, 4), (512, 512, 2), (512, 512, 1), (510, 511, 2), (511, 511, 8)):
            overlay = bom_png(width, height, depth, frame=False)
            self.assertEqual(station.validate_png(overlay, min_size=station.MIN_OVERLAY_SIZE), (width, height))
        # Other colour types, bit depths and Adam7 interlacing a PNG encoder could use.
        for image in (png(), png(colour=6), png(colour=2, depth=16), png(colour=0, depth=1), png(interlace=1),
                      png(colour=6, interlace=1)):
            self.assertEqual(station.validate_png(image), (512, 512))

    def test_png_validation_admits_only_complete_intact_images(self) -> None:
        good = bom_png()
        idat = good.index(b"IDAT") - 4
        iend = good.rindex(b"IEND") - 4
        cases = {
            "header only (the 33-byte prefix)": (header_only_png(), "truncated or corrupt"),
            "cut off before the image data": (good[:idat], "truncated or corrupt"),
            "cut off in the image data": (good[:idat + 30], "truncated or corrupt"),
            "cut off before IEND": (good[:iend], "truncated or corrupt"),
            "image data chunk missing": (png()[:png().rindex(b"IDAT") - 4] + chunk(b"IEND", b""), "truncated or corrupt"),
            "corrupted image data": (flip_byte(good, idat + 20), "truncated or corrupt"),
            "image data checksum mismatch": (flip_byte(good, idat + 8 + struct.unpack(">I", good[idat:idat + 4])[0]),
                                             "truncated or corrupt"),
            "corrupted ancillary chunk": (flip_byte(good, 42), "truncated or corrupt"),
            "invalid scanline filter": (png(rows=bytes([7]) + bytes(512 * 513 - 1)), "truncated or corrupt"),
            "no IHDR": (station.PNG_SIGNATURE + good[33:], "truncated or corrupt"),
            "no image data": (good[:idat] + chunk(b"IEND", b""), "no image data"),
            "palette image without a palette": (png().replace(chunk(b"PLTE", bytes(range(48))), b""), "has no palette"),
        }
        for name, (image, reason) in cases.items():
            with self.subTest(name), self.assertRaisesRegex(ValueError, reason):
                station.validate_png(image)

    def test_a_cut_off_download_is_refused_even_if_pillow_is_told_to_load_truncated_images(self) -> None:
        # Another integration in the same Home Assistant process could set
        # this global. A file that stops before IEND must still be refused.
        good = bom_png()
        with mock.patch.object(ImageFile, "LOAD_TRUNCATED_IMAGES", True):
            for cut in (good.index(b"IDAT") + 30, len(good) - 12, len(good) - 2):
                with self.subTest(cut=cut), self.assertRaisesRegex(ValueError, "truncated or corrupt"):
                    station.validate_png(good[:cut])

    def test_image_data_must_be_one_complete_stream_of_the_described_size(self) -> None:
        # Every chunk has a valid CRC and the file ends with IEND, so only the
        # image data stream itself shows the damage. Pillow alone admits these
        # and draws the missing rows blank.
        rows = b"".join(bytes([0]) + bytes(range(256)) * 2 for _ in range(512))
        stream = zlib.compress(rows)

        def with_data(data: bytes, extra: bytes = b"") -> bytes:
            image = png()
            start = image.index(b"IDAT") - 4
            return image[:start] + extra + chunk(b"IDAT", data) + chunk(b"IEND", b"")

        self.assertEqual(station.validate_png(with_data(stream)), (512, 512))
        # Empty and many small image data chunks are valid encodings.
        split = b"".join(chunk(b"IDAT", stream[i:i + 997]) for i in range(0, len(stream), 997))
        self.assertEqual(station.validate_png(with_data(b"")[:-24] + split + chunk(b"IEND", b"")), (512, 512))
        # An unknown ancillary chunk may be ignored.
        self.assertEqual(station.validate_png(with_data(stream, chunk(b"prVt", b"x"))), (512, 512))
        cases = {
            "stream ends after half the rows": (with_data(zlib.compress(rows[:len(rows) // 2])), "has 131328 of 262656"),
            "stream cut off": (with_data(stream[:len(stream) // 2]), "ends early"),
            "stream missing its checksum": (with_data(stream[:-4]), "ends early"),
            "more rows than the header": (with_data(zlib.compress(rows + rows[:513])), "more image data"),
            "data after the stream": (with_data(stream + b"\0\0"), "after the end"),
            "unknown critical chunk": (with_data(stream, chunk(b"ZZZZ", b"x")), "unknown critical chunk"),
            "image data split by another chunk": (
                with_data(stream[:100])[:-12] + chunk(b"tEXt", b"a\0b") + chunk(b"IDAT", stream[100:])
                + chunk(b"IEND", b""), "not consecutive"),
            "data after IEND": (with_data(stream) + chunk(b"tEXt", b"a\0b"), "does not end with an empty IEND"),
            "IEND with a body": (with_data(stream)[:-12] + chunk(b"IEND", b"x"), "does not end with an empty IEND"),
            "a second IHDR": (with_data(stream, chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 3, 0, 0, 0))),
                              "does not start with one IHDR"),
            "invalid bit depth": (png().replace(chunk(b"IHDR", struct.pack(">IIBBBBB", 512, 512, 8, 3, 0, 0, 0)),
                                                chunk(b"IHDR", struct.pack(">IIBBBBB", 512, 512, 16, 3, 0, 0, 0))),
                                  "unsupported IHDR"),
        }
        for flag in (False, True):
            with mock.patch.object(ImageFile, "LOAD_TRUNCATED_IMAGES", flag):
                for name, (image, reason) in cases.items():
                    with self.subTest(name, load_truncated=flag), self.assertRaisesRegex(ValueError, reason):
                        station.validate_png(image)

    def test_png_validation_admits_images_written_by_a_standard_encoder(self) -> None:
        for mode in ("1", "L", "LA", "P", "RGB", "RGBA", "I;16"):
            for options in ({}, {"optimize": True}, {"compress_level": 1}):
                image = Image.new(mode, (512, 512))
                image.putpixel((7, 300), 1 if mode in ("1", "P", "L", "I;16") else (1,) * len(mode))
                buffer = io.BytesIO()
                image.save(buffer, "PNG", **options)
                with self.subTest(mode=mode, **options):
                    self.assertEqual(station.validate_png(buffer.getvalue()), (512, 512))

    def test_png_size_is_checked_before_any_decoding(self) -> None:
        decode = AssertionError("decoded an image that should have been refused first")
        with mock.patch.object(station, "_open_png", side_effect=decode):
            with self.assertRaisesRegex(ValueError, "larger than"):
                station.validate_png(png() + b"0" * station.MAX_IMAGE_BYTES)
        with mock.patch.object(ImageFile.ImageFile, "load", side_effect=decode), \
                mock.patch.object(PngImagePlugin.PngImageFile, "verify", side_effect=decode):
            for image, kwargs in ((png(2048, 2048), {}), (png(510, 511), {}), (png(499, 512), {"min_size": 500})):
                with self.subTest(size=image[16:24].hex()), self.assertRaisesRegex(ValueError, "unexpected image size"):
                    station.validate_png(image, **kwargs)
            # A header claiming an enormous image is refused from the header alone.
            huge = station.PNG_SIGNATURE + chunk(b"IHDR", struct.pack(">IIBBBBB", 60000, 60000, 8, 3, 0, 0, 0)) + png()[33:]
            with self.assertRaisesRegex(ValueError, "truncated or corrupt|unexpected image size"):
                station.validate_png(huge)

    def test_coordinates_file_gives_gnomonic_centre_and_corners(self) -> None:
        parsed = station.parse_coordinates(COORDINATES, PRODUCT)
        self.assertEqual(parsed["title"], "04 Newcastle (128 km)")
        self.assertEqual(parsed["projection"], "Gnomonic")
        self.assertEqual(parsed["center"], {"latitude": -32.7317, "longitude": 152.02499})
        self.assertEqual(len(parsed["corners"]), 4)
        with self.assertRaises(ValueError):
            station.parse_coordinates("04 Newcastle\nprojection = Gnomonic\n")

    def test_coordinates_must_describe_the_requested_station_and_range(self) -> None:
        with self.assertRaisesRegex(ValueError, "does not describe IDR042"):
            station.parse_coordinates(COORDINATES, CATALOGUE["IDR042"])
        with self.assertRaisesRegex(ValueError, "does not describe IDR713"):
            station.parse_coordinates(COORDINATES, CATALOGUE["IDR713"])
        townsville = COORDINATES.replace("IDR043.map", "IDR1063.map").replace("04 Newcastle", "106 Townsville")
        self.assertEqual(station.parse_coordinates(townsville, CATALOGUE["IDR1063"])["title"], "106 Townsville (128 km)")
        karratha = COORDINATES.replace("04 Newcastle (128 km)", "111  Karratha  (128 km)")
        self.assertEqual(station.parse_coordinates(karratha, CATALOGUE["IDR1113"])["title"], "111 Karratha (128 km)")

    def test_overlays_may_be_slightly_short_but_frames_must_be_native(self) -> None:
        self.assertEqual(station.validate_png(png(510, 511), min_size=station.MIN_OVERLAY_SIZE), (510, 511))
        with self.assertRaises(ValueError):
            station.validate_png(png(510, 511))
        for bad in (png(499, 512), png(513, 512)):
            with self.assertRaises(ValueError):
                station.validate_png(bad, min_size=station.MIN_OVERLAY_SIZE)


class CatalogueTests(unittest.TestCase):
    def test_catalogue_lists_standard_rain_products_with_consistent_ids(self) -> None:
        self.assertGreater(len(CATALOGUE), 200)
        for product_id, product in CATALOGUE.items():
            match = station.STANDARD_PRODUCT_ID.match(product_id)
            self.assertIsNotNone(match, product_id)
            self.assertEqual(str(int(match.group(1))), product.radar_id)
            self.assertEqual(station.RANGE_DIGITS[match.group(2)], product.radius_km)
        self.assertEqual(CATALOGUE["IDR043"], station.StationProduct("IDR043", "Newcastle", "4", 128))
        self.assertEqual(CATALOGUE["IDR1063"].radar_id, "106")
        # Doppler, accumulation, composite and retired-site products are not offered.
        for product_id in ("IDR04I", "IDR04A", "IDR00004", "IDR151", "IDR731", "IDR074"):
            self.assertFalse(product_id in CATALOGUE, product_id)
        self.assertEqual(sorted(p.radius_km for p in CATALOGUE.values() if p.radar_id == "7"), [128, 256, 512])


class SchedulingTests(unittest.TestCase):
    def test_polls_shortly_after_the_next_frame_is_due(self) -> None:
        newest = datetime(2026, 11, 21, 5, 34, tzinfo=UTC)
        self.assertEqual(station.next_poll_interval(newest, newest + timedelta(seconds=40)), timedelta(seconds=335))
        self.assertEqual(station.next_poll_interval(newest, newest + timedelta(minutes=6, seconds=10)), timedelta(seconds=30))
        self.assertEqual(station.next_poll_interval(newest, newest + timedelta(minutes=20)), timedelta(seconds=60))
        self.assertEqual(station.next_poll_interval(None, newest), timedelta(seconds=60))
        self.assertEqual(station.next_poll_interval(newest, newest - timedelta(minutes=10)), timedelta(minutes=7))

    def test_a_frame_is_current_until_the_next_one_is_overdue(self) -> None:
        newest = datetime(2026, 11, 21, 5, 34, tzinfo=UTC)
        self.assertTrue(station.has_current_frame(newest, newest + timedelta(minutes=6, seconds=14)))
        self.assertFalse(station.has_current_frame(newest, newest + timedelta(minutes=6, seconds=15)))
        self.assertFalse(station.has_current_frame(None, newest))

    def test_failures_back_off_to_ten_minutes(self) -> None:
        intervals = []
        interval = None
        for _ in range(6):
            interval = station.retry_interval(interval)
            intervals.append(int(interval.total_seconds() // 60))
        self.assertEqual(intervals, [1, 2, 4, 8, 10, 10])


class FetchAndCacheTests(unittest.TestCase):
    def test_first_update_downloads_newest_frames_static_layers_and_coordinates(self) -> None:
        # 28 five-minute frames, more than the two hours the cache keeps.
        newest = datetime(2026, 11, 21, 5, 9, tzinfo=UTC)
        stamps = [station.frame_id(newest - timedelta(minutes=5 * back)) for back in range(27, -1, -1)]
        ftp = FakeFtp(bom_files(stamps))
        result = station.fetch_update(PRODUCT, set(), True, connect=ftp)
        self.assertTrue(ftp.logged_in)
        self.assertEqual(len(result.available), station.MAX_FRAMES)
        self.assertEqual(station.MAX_FRAMES, 24, "two hours of five-minute frames")
        self.assertEqual((result.available[0], result.available[-1]), ("202611210314", "202611210509"))
        self.assertEqual(sorted(result.frames), result.available)
        self.assertEqual(sorted(result.layers), sorted(station.STATIC_LAYERS))
        self.assertEqual(result.coordinates["center"]["latitude"], -32.7317)
        self.assertNotIn(f"{station.TRANSPARENCY_DIR}/IDR043.roads.png", ftp.retrieved)

    def test_later_updates_download_only_new_frames(self) -> None:
        stamps = ["202611210524", "202611210529", "202611210534"]
        ftp = FakeFtp(bom_files(stamps))
        result = station.fetch_update(PRODUCT, {"202611210524", "202611210529"}, False, connect=ftp)
        self.assertEqual(ftp.retrieved, [f"{station.RADAR_DIR}/IDR043.T.202611210534.png"])
        self.assertIsNone(result.layers)

    def test_invalid_or_oversized_frames_are_never_admitted(self) -> None:
        for frame, reason in ((png(256, 256), "unexpected image size"),
                              (png() + b"0" * station.MAX_IMAGE_BYTES, "larger than")):
            result = station.fetch_update(PRODUCT, set(), False, connect=FakeFtp(bom_files(["202611210534"], frame=frame)))
            self.assertEqual(result.available, ["202611210534"])
            self.assertEqual(result.frames, {})
            self.assertRegex(result.rejected["202611210534"], reason)

    def test_an_aborted_oversized_download_leaves_the_shared_session_usable(self) -> None:
        stamps = ["202611210529", "202611210534"]
        files = bom_files(stamps)
        files[f"{station.RADAR_DIR}/IDR043.T.202611210529.png"] = png() + b"0" * station.MAX_IMAGE_BYTES
        files[f"{station.RADAR_DIR}/IDR713.T.202611210535.png"] = png()
        ftp = FakeFtp(files)
        results = station.fetch_updates([
            station.FetchRequest(PRODUCT, frozenset(), True),
            station.FetchRequest(CATALOGUE["IDR713"], frozenset(), False),
        ], connect=ftp)
        self.assertEqual(ftp.aborted, [f"{station.RADAR_DIR}/IDR043.T.202611210529.png"])
        self.assertIsNone(ftp.unread_reply, "the abort reply was read before the next command")
        self.assertEqual(sorted(results["IDR043"].frames), ["202611210534"], "the next frame still downloads")
        self.assertIsNotNone(results["IDR043"].layers, "and the static layers after it")
        self.assertEqual(sorted(results["IDR713"].frames), ["202611210535"], "and the next product in the session")

    def test_a_truncated_upload_is_skipped_then_admitted_once_complete(self) -> None:
        stamps = ["202611210524", "202611210529", "202611210534"]
        files = bom_files(stamps)
        newest = f"{station.RADAR_DIR}/IDR043.T.202611210534.png"
        files[newest] = png()[:900]  # BOM is still uploading it
        cache = station.StationCache(PRODUCT)
        now = datetime(2026, 11, 21, 5, 35, tzinfo=UTC)
        cache.apply(station.fetch_update(PRODUCT, set(cache.frames), True, connect=FakeFtp(files)), now)
        self.assertEqual(list(cache.frames), ["202611210524", "202611210529"], "the other new frames are kept")
        self.assertRegex(cache.manifest(now)["error"], r"frame 202611210534: ValueError: PNG")
        files[newest] = png()
        ftp = FakeFtp(files)
        cache.apply(station.fetch_update(PRODUCT, set(cache.frames), False, connect=ftp), now + timedelta(minutes=1))
        self.assertEqual(ftp.retrieved, [newest], "only the frame that was not admitted is fetched again")
        self.assertEqual(list(cache.frames), stamps)
        self.assertIsNone(cache.manifest(now)["error"])

    def test_ftp_errors_propagate_for_the_coordinator_to_retry(self) -> None:
        files = bom_files(["202611210534"])
        with self.assertRaises(EOFError):
            station.fetch_update(PRODUCT, set(), False, connect=FakeFtp(files, fail_on="nlst"))
        with self.assertRaises(ftplib.error_temp):
            station.fetch_update(PRODUCT, set(), False, connect=FakeFtp(files, fail_on=f"{station.RADAR_DIR}/IDR043.T.202611210534.png"))

    def test_one_session_updates_several_products_and_isolates_product_errors(self) -> None:
        files = bom_files(["202611210534"])
        files[f"{station.RADAR_DIR}/IDR713.T.202611210535.png"] = png(256, 256)
        files[f"{station.RADAR_DIR}/IDR042.T.202611210534.png"] = png()
        sessions = []

        def connect(host: str, timeout: int) -> FakeFtp:
            sessions.append(host)
            return FakeFtp(files)(host, timeout)

        requests = [
            station.FetchRequest(PRODUCT, frozenset(), False),
            station.FetchRequest(CATALOGUE["IDR713"], frozenset(), False),
            station.FetchRequest(CATALOGUE["IDR042"], frozenset(), False),
        ]
        results = station.fetch_updates(requests, connect=connect)
        self.assertEqual(len(sessions), 1)
        self.assertEqual(results["IDR043"].available, ["202611210534"])
        self.assertEqual((results["IDR713"].frames, list(results["IDR713"].rejected)), ({}, ["202611210535"]))
        self.assertEqual(results["IDR042"].available, ["202611210534"])
        with self.assertRaises(EOFError):
            station.fetch_updates(requests, connect=FakeFtp(files, fail_on="nlst"))
        # Once BOM corrects the frame it is admitted; overlays BOM lacks are
        # reported for that product without failing its frames.
        files[f"{station.RADAR_DIR}/IDR713.T.202611210535.png"] = png()
        results = station.fetch_updates([station.FetchRequest(CATALOGUE["IDR713"], frozenset(), True)], connect=connect)
        self.assertEqual(list(results["IDR713"].frames), ["202611210535"])
        self.assertRegex(results["IDR713"].static_error, "550 IDR713.background.png")

    def test_a_session_failure_part_way_keeps_the_products_already_fetched(self) -> None:
        files = bom_files(["202611210534"])
        failing = f"{station.RADAR_DIR}/IDR713.T.202611210535.png"
        files[failing] = png()
        files[f"{station.RADAR_DIR}/IDR042.T.202611210534.png"] = png()
        ftp = FakeFtp(files, fail_on=failing)
        requests = [
            station.FetchRequest(PRODUCT, frozenset(), False),
            station.FetchRequest(CATALOGUE["IDR713"], frozenset(), False),
            station.FetchRequest(CATALOGUE["IDR042"], frozenset(), False),
        ]
        results = station.fetch_updates(requests, connect=ftp)
        self.assertEqual(list(results["IDR043"].frames), ["202611210534"], "the first product's frame is kept")
        for product_id in ("IDR713", "IDR042"):
            self.assertIsInstance(results[product_id], ftplib.error_temp, product_id)
        self.assertNotIn(f"{station.RADAR_DIR}/IDR042.T.202611210534.png", ftp.retrieved,
                         "nothing more is requested on the failed session")
        self.assertTrue(ftp.closed, "the unusable connection is dropped without a QUIT")
        # A failure before any product completed still fails the whole session.
        with self.assertRaises(ftplib.error_temp):
            station.fetch_updates(requests[1:], connect=FakeFtp(files, fail_on=failing))

    def test_static_layers_with_mislabelled_coordinates_are_rejected(self) -> None:
        files = bom_files(["202611210534"])
        files[f"{station.COORDINATES_DIR}/IDR043.map"] = COORDINATES.replace("(128 km)", "(256 km)").encode()
        result = station.fetch_update(PRODUCT, set(), True, connect=FakeFtp(files))
        self.assertIsNone(result.layers)
        self.assertRegex(result.static_error, "does not describe")
        self.assertEqual(list(result.frames), ["202611210534"], "frames are still admitted")

    def test_a_truncated_overlay_is_never_cached_and_recovers_when_bom_replaces_it(self) -> None:
        files = bom_files(["202611210534"])
        locations = f"{station.TRANSPARENCY_DIR}/IDR043.locations.png"
        files[locations] = png(510, 511)[:200]
        cache = station.StationCache(PRODUCT)
        now = datetime(2026, 11, 21, 5, 36, tzinfo=UTC)
        cache.apply(station.fetch_update(PRODUCT, set(), cache.static_due(now), connect=FakeFtp(files)), now)
        manifest = cache.manifest(now)
        self.assertEqual((manifest["status"], manifest["layers"]), ("unavailable", []), "a bad overlay is not cached")
        self.assertRegex(manifest["error"], "static layers: ValueError: PNG is truncated")
        # Retried with backoff, not once a day and not on every poll.
        self.assertFalse(cache.static_due(now + timedelta(seconds=59)))
        self.assertTrue(cache.static_due(now + timedelta(minutes=1)))

        files[locations] = png(510, 511)
        later = now + timedelta(minutes=1)
        cache.apply(station.fetch_update(PRODUCT, set(cache.frames), cache.static_due(later), connect=FakeFtp(files)), later)
        manifest = cache.manifest(later)
        self.assertEqual((manifest["status"], manifest["layers"], manifest["error"]), ("ok", list(station.STATIC_LAYERS), None))
        self.assertFalse(cache.static_due(later + timedelta(hours=23)))

        # A day later BOM serves a truncated copy: the good overlays stay
        # cached and are replaced once an intact copy arrives.
        day = later + station.STATIC_REFRESH
        good = cache.layers["locations"]
        files[locations] = png(510, 511)[:-20]
        cache.apply(station.fetch_update(PRODUCT, set(cache.frames), cache.static_due(day), connect=FakeFtp(files)), day)
        self.assertEqual(cache.layers["locations"], good)
        self.assertEqual(cache.manifest(day)["layers"], list(station.STATIC_LAYERS))
        self.assertFalse(cache.static_due(day + timedelta(seconds=30)))
        replacement = png(511, 511)
        files[locations] = replacement
        retry = day + timedelta(minutes=1)
        cache.apply(station.fetch_update(PRODUCT, set(cache.frames), cache.static_due(retry), connect=FakeFtp(files)), retry)
        self.assertEqual(cache.layers["locations"], replacement)
        self.assertFalse(cache.static_due(retry + timedelta(minutes=1)), "back on the daily refresh")

    def test_publishing_check_lists_recent_hours_of_standard_products(self) -> None:
        files = {
            f"{station.RADAR_DIR}/IDR043.T.202611210434.png": png(),
            f"{station.RADAR_DIR}/IDR043.T.202611210459.png": png(),
            f"{station.RADAR_DIR}/IDR043.T.202611210504.png": png(),
            f"{station.RADAR_DIR}/IDR1063.T.202611210440.png": png(),
            f"{station.RADAR_DIR}/IDR04I.T.202611210504.png": png(),
            f"{station.RADAR_DIR}/IDR00004.T.202611210500.png": png(),
            f"{station.RADAR_DIR}/IDR713.T.202611210300.png": png(),
        }
        ftp = GlobFtp(files)
        newest = station.fetch_publishing(datetime(2026, 11, 21, 5, 6, tzinfo=UTC), connect=ftp)
        self.assertEqual(newest, {"IDR043": "202611210504", "IDR1063": "202611210440"})
        self.assertEqual(ftp.patterns, ["IDR*.T.2026112104*", "IDR*.T.2026112105*"])

    def test_publishing_check_ignores_impossible_and_future_frame_names(self) -> None:
        now = datetime(2026, 11, 21, 5, 6, tzinfo=UTC)
        files = {
            f"{station.RADAR_DIR}/IDR043.T.202611210504.png": png(),
            f"{station.RADAR_DIR}/IDR043.T.202611210559.png": png(),  # 53 minutes ahead
            f"{station.RADAR_DIR}/IDR042.T.202611210599.png": png(),  # minute 99
            # BOM's clock a few minutes ahead of this host's is still a frame.
            f"{station.RADAR_DIR}/IDR713.T.202611210510.png": png(),
        }
        newest = station.fetch_publishing(now, connect=GlobFtp(files))
        self.assertEqual(newest, {"IDR043": "202611210504", "IDR713": "202611210510"})

    def test_frames_named_too_far_in_the_future_are_not_listed(self) -> None:
        now = datetime.now(UTC).replace(second=0, microsecond=0)
        stamps = [station.frame_id(now - timedelta(minutes=5)), station.frame_id(now + timedelta(minutes=3)),
                  station.frame_id(now + timedelta(hours=2))]
        result = station.fetch_update(PRODUCT, set(), False, connect=FakeFtp(bom_files(stamps)))
        self.assertEqual(result.available, stamps[:2])

    def test_a_stray_frame_file_from_long_ago_is_not_part_of_the_loop(self) -> None:
        # BOM's directory holds the odd frame that is years old next to the
        # current ones (seen for IDR703 and IDR073).
        stamps = ["202109140350", "202611210204", "202611210524", "202611210529", "202611210534"]
        ftp = FakeFtp(bom_files(stamps))
        result = station.fetch_update(PRODUCT, set(), False, connect=ftp)
        self.assertEqual(result.available, ["202611210524", "202611210529", "202611210534"],
                         "only frames within three hours of the newest are listed")
        self.assertNotIn(f"{station.RADAR_DIR}/IDR043.T.202109140350.png", ftp.retrieved)
        # A cached copy of such a frame is dropped by the next listing.
        cache = station.StationCache(PRODUCT, frames={"202109140350": b"old", "202611210529": b"kept"})
        cache.apply(result, datetime(2026, 11, 21, 5, 36, tzinfo=UTC))
        self.assertEqual(sorted(cache.frames), ["202611210524", "202611210529", "202611210534"])

    def test_empty_listing_is_not_an_error(self) -> None:
        files = {key: value for key, value in bom_files(["202611210534"]).items() if "IDR043.T." not in key}
        self.assertEqual(station.fetch_update(PRODUCT, set(), False, connect=FakeFtp(files)).available, [])

    def test_cache_is_bounded_follows_bom_retention_and_reports_freshness(self) -> None:
        cache = station.StationCache(PRODUCT)
        now = datetime(2026, 11, 21, 5, 36, tzinfo=UTC)
        self.assertEqual(cache.manifest(now)["status"], "loading")
        failed = station.StationCache(PRODUCT)
        failed.record_failure("EOFError: connection closed")
        self.assertEqual(failed.manifest(now)["status"], "unavailable")
        stamps = [f"20261121{hour:02d}{minute:02d}" for hour in (2, 3, 4, 5) for minute in range(4, 60, 5)]
        stamps = [stamp for stamp in stamps if stamp <= "202611210534"]
        self.assertGreater(len(stamps), station.MAX_FRAMES)
        result = station.FetchResult(available=stamps[-station.MAX_FRAMES:],
                                     frames={stamp: png() for stamp in stamps},
                                     layers={layer: png() for layer in station.STATIC_LAYERS},
                                     coordinates=station.parse_coordinates(COORDINATES, PRODUCT))
        cache.apply(result, now)
        manifest = cache.manifest(now)
        self.assertEqual(len(cache.frames), station.MAX_FRAMES)
        self.assertEqual(manifest["status"], "ok")
        self.assertEqual(manifest["frames"][-1], {"id": "202611210534", "time": "2026-11-21T05:34:00Z"})
        self.assertEqual(manifest["center"], {"latitude": -32.7317, "longitude": 152.02499})
        self.assertEqual(manifest["title"], "04 Newcastle (128 km)")
        self.assertEqual((manifest["radar_id"], manifest["radius_km"]), ("4", 128))
        self.assertEqual(manifest["layers"], list(station.STATIC_LAYERS))
        self.assertNotIn("data", repr(manifest).lower().replace("schema", ""))

        # Frames BOM no longer lists are dropped; static layers persist.
        cache.apply(station.FetchResult(available=["202611210534"]), now)
        self.assertEqual(list(cache.frames), ["202611210534"])
        self.assertEqual(len(cache.layers), len(station.STATIC_LAYERS))
        # A listing with no frames at all keeps the cached ones on screen.
        cache.apply(station.FetchResult(available=[]), now)
        self.assertEqual(list(cache.frames), ["202611210534"])
        self.assertEqual(cache.manifest(now)["status"], "ok")

        cache.record_failure("EOFError: connection closed")
        later = now + timedelta(minutes=16)
        stale = cache.manifest(later)
        self.assertEqual(stale["status"], "stale")
        self.assertEqual(stale["error"], "EOFError: connection closed")
        self.assertFalse(cache.static_due(now + timedelta(hours=23)))
        self.assertTrue(cache.static_due(now + timedelta(hours=24)))

    def test_manifest_overlay_version_changes_only_when_bom_changes_an_overlay(self) -> None:
        cache = station.StationCache(PRODUCT)
        now = datetime(2026, 11, 21, 5, 36, tzinfo=UTC)
        self.assertIsNone(cache.manifest(now)["layers_version"])
        layers = {layer: bom_png(frame=False) for layer in station.STATIC_LAYERS}
        cache.apply(station.FetchResult(available=[], layers=dict(layers)), now)
        version = cache.manifest(now)["layers_version"]
        self.assertRegex(version, r"^[0-9a-f]{16}$")
        # The daily refresh downloads the same overlays: cards keep theirs.
        later = now + timedelta(hours=24)
        cache.apply(station.FetchResult(available=[], layers=dict(layers)), later)
        self.assertEqual(cache.manifest(later)["layers_version"], version)
        # A failed refresh keeps the cached overlays and their version.
        cache.apply(station.FetchResult(available=[], static_error="ValueError: truncated"), later)
        self.assertEqual(cache.manifest(later)["layers_version"], version)
        cache.apply(station.FetchResult(available=[], layers={**layers, "locations": bom_png(510, 511, 2, frame=False)}),
                    later)
        self.assertNotEqual(cache.manifest(later)["layers_version"], version)


if __name__ == "__main__":
    unittest.main()
