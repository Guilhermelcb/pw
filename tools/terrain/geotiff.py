"""Minimal GeoTIFF reader for the terrain pilot (no GDAL dependency).

Supports the layouts used by ESA WorldCover v200 and Copernicus DEM COG tiles: little-endian classic TIFF,
tiled or stripped, DEFLATE (8), LZW (5) or no compression (1), horizontal (2) or floating-point (3) predictor,
a single band, and the ModelPixelScale/ModelTiepoint georeferencing tags. It reads the full-resolution image only.
"""
import struct
import zlib
import numpy as np

TYPES = {1: 'B', 2: 's', 3: 'H', 4: 'I', 5: 'II', 11: 'f', 12: 'd', 16: 'Q'}
SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8}


def lzw_decode(data: bytes) -> bytes:
    """TIFF LZW (MSB-first, early change)."""
    out = bytearray()
    table = [bytes([i]) for i in range(256)] + [b'', b'']
    bits, pos, width, previous = 0, 0, 9, None
    buffer = int.from_bytes(data, 'big')
    total = len(data) * 8
    while pos + width <= total:
        code = (buffer >> (total - pos - width)) & ((1 << width) - 1)
        pos += width
        if code == 256:
            table = table[:258]; width = 9; previous = None; continue
        if code == 257:
            break
        if previous is None:
            entry = table[code]
        elif code < len(table):
            entry = table[code]; table.append(previous + entry[:1])
        else:
            entry = previous + previous[:1]; table.append(entry)
        out += entry
        previous = entry
        if len(table) + 1 >= (1 << width) and width < 12:
            width += 1
    return bytes(out)


class GeoTiff:
    def __init__(self, path):
        self.raw = open(path, 'rb').read()
        if self.raw[:2] != b'II' or struct.unpack_from('<H', self.raw, 2)[0] != 42:
            raise ValueError('Only little-endian classic TIFF is supported.')
        offset = struct.unpack_from('<I', self.raw, 4)[0]
        self.tags = self._ifd(offset)
        t = self.tags
        self.width, self.height = t[256][0], t[257][0]
        self.bits = t[258][0]
        self.compression = t.get(259, [1])[0]
        self.predictor = t.get(317, [1])[0]
        self.sample_format = t.get(339, [1])[0]
        if t.get(277, [1])[0] != 1:
            raise ValueError('Only single-band rasters are supported.')
        scale, tie = t[33550], t[33922]
        self.pixel = (scale[0], scale[1])
        self.origin = (tie[3] - tie[0] * scale[0], tie[4] + tie[1] * scale[1])
        nodata = t.get(42113)
        self.nodata = float(nodata.strip('\x00')) if isinstance(nodata, str) and nodata.strip('\x00') else None
        kind = {1: 'u', 2: 'i', 3: 'f'}[self.sample_format]
        self.dtype = np.dtype('<' + kind + str(self.bits // 8))

    def _ifd(self, offset):
        count = struct.unpack_from('<H', self.raw, offset)[0]
        tags = {}
        for i in range(count):
            tag, kind, n, value = struct.unpack_from('<HHII', self.raw, offset + 2 + i * 12)
            size = SIZES.get(kind, 1) * n
            where = offset + 2 + i * 12 + 8 if size <= 4 else value
            if kind == 2:
                tags[tag] = self.raw[where:where + n].decode('latin-1')
            elif kind in TYPES:
                fmt = '<' + TYPES[kind] * n if kind != 5 else '<' + 'I' * 2 * n
                tags[tag] = list(struct.unpack_from(fmt, self.raw, where))
        return tags

    def _block(self, offset, length, rows, cols):
        data = self.raw[offset:offset + length]
        if self.compression == 8 or self.compression == 32946:
            data = zlib.decompress(data)
        elif self.compression == 5:
            data = lzw_decode(data)
        elif self.compression != 1:
            raise ValueError('Unsupported compression %d' % self.compression)
        size = self.dtype.itemsize
        if self.predictor == 3:
            raw = np.frombuffer(data, np.uint8)[:rows * cols * size].reshape(rows, cols * size).astype(np.uint8)
            raw = np.cumsum(raw, axis=1, dtype=np.uint8)
            # Bytes are stored most significant first for each sample (big-endian byte planes).
            planes = raw.reshape(rows, size, cols).transpose(0, 2, 1)[:, :, ::-1]
            return np.ascontiguousarray(planes).view('<' + self.dtype.kind + str(size)).reshape(rows, cols)
        array = np.frombuffer(data, self.dtype)[:rows * cols].reshape(rows, cols).copy()
        if self.predictor == 2:
            array = np.cumsum(array, axis=1, dtype=self.dtype)
        return array

    def read_window(self, col0, row0, cols, rows):
        """Read a pixel window (clipped to the image)."""
        col1, row1 = min(self.width, col0 + cols), min(self.height, row0 + rows)
        col0, row0 = max(0, col0), max(0, row0)
        out = np.zeros((row1 - row0, col1 - col0), self.dtype)
        t = self.tags
        if 322 in t:
            tw, th = t[322][0], t[323][0]
            across = (self.width + tw - 1) // tw
            for ty in range(row0 // th, (row1 - 1) // th + 1):
                for tx in range(col0 // tw, (col1 - 1) // tw + 1):
                    i = ty * across + tx
                    block = self._block(t[324][i], t[325][i], th, tw)
                    y0, x0 = ty * th, tx * tw
                    ys, ye = max(row0, y0), min(row1, y0 + th)
                    xs, xe = max(col0, x0), min(col1, x0 + tw)
                    out[ys - row0:ye - row0, xs - col0:xe - col0] = block[ys - y0:ye - y0, xs - x0:xe - x0]
        else:
            per = t.get(278, [self.height])[0]
            for s in range(row0 // per, (row1 - 1) // per + 1):
                rows_here = min(per, self.height - s * per)
                block = self._block(t[273][s], t[279][s], rows_here, self.width)
                y0 = s * per
                ys, ye = max(row0, y0), min(row1, y0 + rows_here)
                out[ys - row0:ye - row0] = block[ys - y0:ye - y0, col0:col1]
        return out

    def window_for(self, west, south, east, north):
        """Pixel window covering a geographic box (EPSG:4326 rasters)."""
        col0 = int(np.floor((west - self.origin[0]) / self.pixel[0]))
        col1 = int(np.ceil((east - self.origin[0]) / self.pixel[0]))
        row0 = int(np.floor((self.origin[1] - north) / self.pixel[1]))
        row1 = int(np.ceil((self.origin[1] - south) / self.pixel[1]))
        return col0, row0, col1 - col0, row1 - row0
