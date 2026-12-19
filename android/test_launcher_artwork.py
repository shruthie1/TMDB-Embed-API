"""Verify the exported RGBA launcher files without third-party image libraries."""
from pathlib import Path
import struct
import unittest
import zlib


def rgba_png(path):
    data = path.read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('Not PNG')
    offset = 8
    packed = bytearray()
    width = height = None
    while offset < len(data):
        length = struct.unpack_from('>I', data, offset)[0]
        kind = data[offset + 4:offset + 8]
        chunk = data[offset + 8:offset + 8 + length]
        if kind == b'IHDR':
            width, height, depth, color, compression, filtering, interlace = struct.unpack('>IIBBBBB', chunk)
            if (depth, color, compression, filtering, interlace) != (8, 6, 0, 0, 0):
                raise ValueError('Launcher must be non-interlaced 8-bit RGBA PNG')
        elif kind == b'IDAT':
            packed.extend(chunk)
        offset += 12 + length
    raw = zlib.decompress(packed)
    stride = width * 4
    if len(raw) != height * (stride + 1):
        raise ValueError('Unexpected PNG data length')
    rows = []
    previous = bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        mode = raw[start]
        row = bytearray(raw[start + 1:start + 1 + stride])
        for x in range(stride):
            left = row[x - 4] if x >= 4 else 0
            above = previous[x]
            corner = previous[x - 4] if x >= 4 else 0
            if mode == 0:
                predictor = 0
            elif mode == 1:
                predictor = left
            elif mode == 2:
                predictor = above
            elif mode == 3:
                predictor = (left + above) // 2
            elif mode == 4:
                estimate = left + above - corner
                distances = [abs(estimate - value) for value in (left, above, corner)]
                predictor = (left, above, corner)[distances.index(min(distances))]
            else:
                raise ValueError('Unknown PNG row filter')
            row[x] = (row[x] + predictor) & 255
        rows.append(row)
        previous = row
    return width, height, rows


class LauncherArtworkTests(unittest.TestCase):
    def test_all_densities_keep_clear_padding_white_glyph_and_dark_contrast_edge(self):
        res = Path(__file__).parent / 'app/src/main/res'
        for density, size in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
            with self.subTest(density=density):
                width, height, rows = rgba_png(res / f'mipmap-{density}/ic_launcher.png')
                self.assertEqual((width, height), (size, size))
                visible = light = dark = 0
                padding = size // 12
                for y, row in enumerate(rows):
                    for x in range(width):
                        r, g, b, alpha = row[x * 4:x * 4 + 4]
                        if x < padding or y < padding or x >= width - padding or y >= height - padding:
                            self.assertEqual(alpha, 0, 'Launcher safe area must stay transparent')
                        visible += alpha > 0
                        light += alpha > 200 and min(r, g, b) > 220
                        dark += alpha > 100 and max(r, g, b) < 80
                self.assertGreater(visible, size * size // 10, 'Missing monogram')
                self.assertLess(visible, size * size // 2, 'Opaque canvas regression')
                self.assertGreater(light, size * size // 10, 'Missing white glyph')
                self.assertGreater(dark, 0, 'Missing dark contrast edge')


if __name__ == '__main__':
    unittest.main()
