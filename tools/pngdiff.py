#!/usr/bin/env python3
"""Minimal dependency-free PNG reader/writer + pixel diff.

Used by tools/accept.py to compare screenshots with committed baselines.
Supports the 8-bit, non-interlaced RGB/RGBA/grayscale PNGs that Playwright and
macOS produce. No Pillow, no network, no third-party packages.

CLI:
    python3 tools/pngdiff.py baseline.png current.png --diff out.png
    -> JSON: {"width", "height", "ratio", "pixels", "bbox", "max_delta"}

Exit codes (CLI): 0 = identical within --threshold, 1 = differ, 2 = bad input.
"""
import argparse
import json
import struct
import sys
import zlib

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _chunks(data):
    position = 8
    while position < len(data):
        length = struct.unpack(">I", data[position:position + 4])[0]
        kind = data[position + 4:position + 8]
        payload = data[position + 8:position + 8 + length]
        yield kind, payload
        position += 12 + length


def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def read_png(path):
    """Return (width, height, rgba_bytes)."""
    with open(path, "rb") as handle:
        data = handle.read()
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError(f"{path}: not a PNG")
    width = height = bit_depth = colour_type = interlace = None
    idat = bytearray()
    for kind, payload in _chunks(data):
        if kind == b"IHDR":
            width, height, bit_depth, colour_type, compression, filtering, interlace = struct.unpack(
                ">IIBBBBB", payload)
            if bit_depth != 8 or interlace != 0 or colour_type not in (0, 2, 6):
                raise ValueError(
                    f"{path}: unsupported PNG (bit_depth={bit_depth}, colour_type={colour_type}, "
                    f"interlace={interlace})")
            if compression != 0 or filtering != 0:
                raise ValueError(f"{path}: unsupported PNG compression/filter method")
        elif kind == b"IDAT":
            idat.extend(payload)
        elif kind == b"IEND":
            break
    if width is None:
        raise ValueError(f"{path}: missing IHDR")
    channels = {0: 1, 2: 3, 6: 4}[colour_type]
    stride = width * channels
    raw = zlib.decompress(bytes(idat))
    if len(raw) != (stride + 1) * height:
        raise ValueError(f"{path}: unexpected pixel data length")
    previous = bytearray(stride)
    rgba = bytearray(width * height * 4)
    offset = 0
    for row in range(height):
        filter_type = raw[offset]
        offset += 1
        line = bytearray(raw[offset:offset + stride])
        offset += stride
        if filter_type == 1:  # Sub
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 0xFF
        elif filter_type == 2:  # Up
            for i in range(stride):
                line[i] = (line[i] + previous[i]) & 0xFF
        elif filter_type == 3:  # Average
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + previous[i]) >> 1)) & 0xFF
        elif filter_type == 4:  # Paeth
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                upper_left = previous[i - channels] if i >= channels else 0
                line[i] = (line[i] + _paeth(left, previous[i], upper_left)) & 0xFF
        elif filter_type != 0:
            raise ValueError(f"{path}: unsupported filter type {filter_type}")
        previous = line
        base = row * width * 4
        if channels == 4:
            rgba[base:base + width * 4] = line
        elif channels == 3:
            for x in range(width):
                rgba[base + x * 4:base + x * 4 + 3] = line[x * 3:x * 3 + 3]
                rgba[base + x * 4 + 3] = 255
        else:
            for x in range(width):
                value = line[x]
                rgba[base + x * 4:base + x * 4 + 4] = bytes((value, value, value, 255))
    return width, height, bytes(rgba)


def write_png(path, width, height, rgba):
    raw = bytearray()
    stride = width * 4
    for row in range(height):
        raw.append(0)  # filter: none
        raw.extend(rgba[row * stride:(row + 1) * stride])

    def chunk(kind, payload):
        return (struct.pack(">I", len(payload)) + kind + payload +
                struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF))

    with open(path, "wb") as handle:
        handle.write(PNG_SIGNATURE)
        handle.write(chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)))
        handle.write(chunk(b"IDAT", zlib.compress(bytes(raw), 6)))
        handle.write(chunk(b"IEND", b""))


def _ignored(x, y, rects):
    for rect in rects or ():
        if rect["x"] <= x < rect["x"] + rect["w"] and rect["y"] <= y < rect["y"] + rect["h"]:
            return True
    return False


def compare(baseline_path, current_path, threshold=8, ignore=()):
    width_a, height_a, pixels_a = read_png(baseline_path)
    width_b, height_b, pixels_b = read_png(current_path)
    if (width_a, height_a) != (width_b, height_b):
        return {
            "width": width_b, "height": height_b,
            "size_mismatch": True, "ratio": 1.0, "pixels": width_b * height_b,
            "changed": width_b * height_b, "max_delta": 255, "bbox": None,
        }
    total = width_a * height_a
    changed = 0
    max_delta = 0
    left = top = 10 ** 9
    right = bottom = -1
    for pixel in range(total):
        x, y = pixel % width_a, pixel // width_a
        if _ignored(x, y, ignore):
            continue
        base = pixel * 4
        delta = max(
            abs(pixels_a[base] - pixels_b[base]),
            abs(pixels_a[base + 1] - pixels_b[base + 1]),
            abs(pixels_a[base + 2] - pixels_b[base + 2]),
            abs(pixels_a[base + 3] - pixels_b[base + 3]),
        )
        if delta > max_delta:
            max_delta = delta
        if delta > threshold:
            changed += 1
            if x < left:
                left = x
            if x > right:
                right = x
            if y < top:
                top = y
            if y > bottom:
                bottom = y
    return {
        "width": width_a, "height": height_a,
        "size_mismatch": False, "ratio": changed / total if total else 0.0,
        "pixels": total, "changed": changed, "max_delta": max_delta,
        "bbox": None if right < 0 else {"x": left, "y": top, "w": right - left + 1, "h": bottom - top + 1},
    }


def diff_image(baseline_path, current_path, out_path, threshold=8, ignore=()):
    """Write a 3-panel image: baseline | current | changed-pixels-in-red."""
    width_a, height_a, pixels_a = read_png(baseline_path)
    width_b, height_b, pixels_b = read_png(current_path)
    if (width_a, height_a) != (width_b, height_b):
        raise ValueError("cannot compose images of different sizes")
    width, height = width_a, height_a
    gap = 8
    total_width = width * 3 + gap * 2
    out = bytearray(total_width * height * 4)
    out_stride = total_width * 4
    for y in range(height):
        row = y * out_stride
        out[row:row + width * 4] = pixels_a[y * width * 4:(y + 1) * width * 4]
        current_row = row + (width + gap) * 4
        out[current_row:current_row + width * 4] = pixels_b[y * width * 4:(y + 1) * width * 4]
        diff_row = current_row + (width + gap) * 4
        for x in range(width):
            base = (y * width + x) * 4
            changed = max(abs(pixels_a[base + c] - pixels_b[base + c]) for c in range(3)) > threshold
            target = diff_row + x * 4
            if _ignored(x, y, ignore):
                out[target:target + 4] = b"\x20\x20\x20\xff"
            elif changed:
                out[target:target + 4] = b"\xff\x00\x00\xff"
            else:
                out[target:target + 4] = b"\x10\x10\x10\xff"
        # separator columns stay transparent black
    write_png(out_path, total_width, height, bytes(out))


def main(argv=None):
    parser = argparse.ArgumentParser(description="Compare two PNG screenshots")
    parser.add_argument("baseline")
    parser.add_argument("current")
    parser.add_argument("--diff", dest="diff_path")
    parser.add_argument("--threshold", type=int, default=8)
    parser.add_argument("--max-ratio", type=float, default=0.0,
                        help="exit 0 when changed ratio is at or below this value")
    args = parser.parse_args(argv)
    try:
        stats = compare(args.baseline, args.current, args.threshold)
        if args.diff_path:
            diff_image(args.baseline, args.current, args.diff_path, args.threshold)
    except (ValueError, OSError) as error:
        print(json.dumps({"error": str(error)}))
        return 2
    print(json.dumps(stats))
    if stats["size_mismatch"] or stats["ratio"] > args.max_ratio:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
