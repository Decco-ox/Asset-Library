"""Small header-only image budget checks for restricted preview generation."""
import struct

MAX_PIXELS = 16_777_216
MAX_TOTAL_PIXELS = 134_217_728
MAX_SIDE = 8192

def dimensions(data, mime):
    if mime == 'image/png':
        if len(data) < 33 or data[:8] != b'\x89PNG\r\n\x1a\n' or data[8:16] != b'\x00\x00\x00\x0dIHDR':
            raise ValueError('Invalid PNG header')
        width, height = struct.unpack_from('>II', data, 16)
    elif mime == 'image/jpeg':
        if data[:2] != b'\xff\xd8':
            raise ValueError('Invalid JPEG header')
        pos = 2
        sof = {0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf}
        while pos < len(data):
            if data[pos] != 0xff:
                raise ValueError('Invalid JPEG marker')
            while pos < len(data) and data[pos] == 0xff:
                pos += 1
            if pos + 3 > len(data):
                raise ValueError('Truncated JPEG marker')
            marker = data[pos]
            pos += 1
            if marker in (0xda, 0xd9, 0, 0xd8) or 0xd0 <= marker <= 0xd7:
                raise ValueError('JPEG lacks a valid frame header')
            length = struct.unpack_from('>H', data, pos)[0]
            if length < 2 or pos + length > len(data):
                raise ValueError('Invalid JPEG segment length')
            if marker in sof:
                if length < 8:
                    raise ValueError('Truncated JPEG frame header')
                height, width = struct.unpack_from('>HH', data, pos + 3)
                break
            pos += length
        else:
            raise ValueError('JPEG lacks a frame header')
    else:
        raise ValueError('Unsupported preview texture format')
    if not 0 < width <= MAX_SIDE or not 0 < height <= MAX_SIDE or width * height > MAX_PIXELS:
        raise ValueError('Preview texture exceeds the decoded image budget; retain Full')
    return width, height

def check_budget(images):
    """Consume (encoded bytes, MIME type) lazily; never decode an image here."""
    total = 0
    for data, mime in images:
        width, height = dimensions(data, mime)
        total += width * height
        if total > MAX_TOTAL_PIXELS:
            raise ValueError('Preview textures exceed the cumulative pixel budget; retain Full')
    return total
