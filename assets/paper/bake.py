#!/usr/bin/env python3

# SPDX-FileCopyrightText: Kevin Langman <klangman@gmail.com>
# SPDX-License-Identifier: GPL-3.0-or-later

"""Bakes a simulation (see simulate.py) into the two images used by paper.frag.

Each image contains one tile for each frame, and each tile covers the bounding box of the
sheet in this frame:

  paper-uv.png:    Which point of the sheet is visible, 11 bits for x and 11 bits for y. Must
                   be lossless, and must not be interpolated.
  paper-light.jpg: red: brightness, green: distance to the silhouette, blue: distance to the
                   border between the front and the back. Below is a row of smaller tiles with
                   the brightness for light from below, three frames per tile. It's used if
                   the effect is mirrored vertically.

It also writes paper-boxes.txt, this is the BOXES array in Paper.js, and paper-preview.png.
"""

import argparse
import ctypes
import os
import subprocess
import tempfile

import cv2
import numpy as np
from numba import njit
from PIL import Image

# The layouts have to match the constants in the corresponding paper.frag.
#   size:          Size of the tiles in the images.
#   quality:       Quality of the JPEG.
#   tolerance:     How much the sheet positions may be off to get a smaller file. The unit is
#                  1 / 2047 of the sheet's size, 0 is lossless.
#   planes:        Store the sheet position in three gray planes instead of the color channels.
PRESETS = {
    'large': dict(size=256, quality=85, tolerance=0, planes=False),   # About 2.3 MB.
    'small': dict(size=160, quality=65, tolerance=1.01, planes=True)  # About 1 MB.
}

FRAMES, COLUMNS, ROWS = 48, 8, 6

LIGHT_SIZE   = 256          # The distances in the light image are in pixels of such a tile.
PADDING      = 14           # Empty pixels around the sheet in such a tile, for the shadow.
SUPERSAMPLE  = 3
CAMERA       = 4.0          # Distance of the camera.
POSITION_MAX = 2047         # 11 bits.
MAX_LIGHT    = 1.7
LIGHT_DIR    = np.array([-.5, -.62, .75])  # To the top left, y points downwards.
AMBIENT      = 0.42         # The rest is the main light.


# ------------------------------------------------------------------------- the renderer

def load_renderer():
    here   = os.path.dirname(os.path.abspath(__file__))
    target = os.path.join(tempfile.mkdtemp(), 'render.so')
    subprocess.run(['gcc', '-O3', '-march=native', '-ffast-math', '-shared', '-fPIC',
                    os.path.join(here, 'render.c'), '-o', target, '-lm'], check=True)
    f = np.ctypeslib.ndpointer(np.float32, flags='C')
    i = np.ctypeslib.ndpointer(np.int32, flags='C')
    library = ctypes.CDLL(target)
    library.render.argtypes = ([f, f, ctypes.c_int, i] + [ctypes.c_int] * 3 +
                               [ctypes.c_float] * 5 + [f, ctypes.c_int, f])
    return library.render


def basis(w):
    w = np.array(w, float)
    w /= np.linalg.norm(w)
    u = np.cross([0, 1, 0] if abs(w[1]) < .9 else [1, 0, 0], w)
    u /= np.linalg.norm(u)
    return np.r_[u, np.cross(w, u), w]


def create_lights():
    """Returns the light directions, and the same with light coming from below."""
    rng    = np.random.default_rng(0)
    lights = [basis(LIGHT_DIR + rng.normal(0, .06, 3)) for _ in range(5)]
    for i in range(43):
        z = 1 - (i + .5) / 43 * 1.25
        r, a = np.sqrt(max(0, 1 - z * z)), np.pi * (3 - 5**.5) * i
        lights.append(basis([r * np.cos(a), r * np.sin(a), z]))
    lights = np.array(lights, np.float32)
    below  = np.array([basis(l[6:9] * [1, -1, 1]) for l in lights], np.float32)
    return lights, below


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Sheet:
    def __init__(self, path):
        data       = np.load(path)
        self.X     = data['X']
        self.T     = np.ascontiguousarray(data['T'].astype(np.int32))
        size       = [float(data['W']), float(data['H'])]
        self.uv    = np.ascontiguousarray((data['P'] / size).astype(np.float32))
        self.flat  = np.c_[data['P'] - np.array(size) / 2, np.zeros(len(self.uv))]
        self.render = load_renderer()
        self.lights, self.lights_below = create_lights()

    def get_points(self, crumple):
        """The points at any time (0 .. 1). It starts exactly flat."""
        steps = len(self.X) - 1
        t     = crumple * steps
        i     = min(int(t), steps - 1)
        Y     = self.X[i] + (self.X[i + 1] - self.X[i]) * (t - i)
        return (self.flat + (Y - self.flat) * smoothstep(0, .09, crumple)).astype(np.float32)

    def get_bounds(self, Y):
        projected = Y[:, :2] * (CAMERA / (CAMERA - Y[:, 2]))[:, None]
        return projected.min(0), projected.max(0)

    def render_tile(self, Y, size, lights):
        lo, hi  = self.get_bounds(Y)
        padding = PADDING * size / LIGHT_SIZE
        scale   = SUPERSAMPLE / ((hi - lo) / (size - 2 * padding))
        center  = (lo + hi) / 2
        w       = size * SUPERSAMPLE
        out     = np.zeros((w, w, 5), np.float32)
        self.render(np.ascontiguousarray(Y), self.uv, len(Y), self.T, len(self.T), w, w,
                    scale[0], scale[1], w / 2 - center[0] * scale[0],
                    w / 2 - center[1] * scale[1], CAMERA, lights, len(lights), out)
        return out


# --------------------------------------------------------------------------- the images

def signed_distance(mask):
    """Distance to the border of the mask in pixels of the tile, positive inside."""
    inside  = mask.astype(np.uint8)
    d_in    = cv2.distanceTransform(inside, cv2.DIST_L2, 5)
    d_out   = cv2.distanceTransform(1 - inside, cv2.DIST_L2, 5)
    result  = np.where(inside > 0, d_in - .5, .5 - d_out) / SUPERSAMPLE
    return result.astype(np.float32)[SUPERSAMPLE // 2::SUPERSAMPLE,
                                     SUPERSAMPLE // 2::SUPERSAMPLE]


def encode(value, low, high):
    return np.clip(np.round((value - low) / (high - low) * 255), 0, 255)


def get_brightness(rendered, crumple):
    flat = LIGHT_DIR[2] / np.linalg.norm(LIGHT_DIR)
    full = AMBIENT * rendered[..., 4] + (1 - AMBIENT) * rendered[..., 3] / flat
    return 1 + smoothstep(0, .09, crumple) * (full - 1)


def average(image):
    return cv2.blur(image.astype(np.float32), (SUPERSAMPLE, SUPERSAMPLE))[
        1::SUPERSAMPLE, 1::SUPERSAMPLE]


def grow(known, values):
    """Extrapolates the sheet position and side by one pixel into the empty area."""
    for shift in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)):
        twice = (2 * shift[0], 2 * shift[1])
        new   = np.roll(known, shift, (0, 1)) & ~known
        near  = np.roll(values, shift, (0, 1))
        delta = near - np.roll(values, twice, (0, 1))
        delta[..., 2] = 0
        same_fold = np.roll(known, twice, (0, 1)) & (np.abs(delta[..., :2]).max(-1) < .03)
        delta = np.where(same_fold[..., None], delta, 0)
        values[new] = (near + delta)[new]
        known = known | new
    return known


def bake_tile(rendered, crumple, rendered_below=None):
    """Returns sheet position (and where it's known), the distances and the brightness."""
    covered = rendered[..., 2] != 0
    center  = rendered[SUPERSAMPLE // 2::SUPERSAMPLE, SUPERSAMPLE // 2::SUPERSAMPLE]
    values, known = center[..., :3].copy(), center[..., 2] != 0
    for _ in range(3):
        known = grow(known, values)

    w          = len(rendered)
    side       = cv2.resize(values[..., 2], (w, w), interpolation=cv2.INTER_NEAREST)
    silhouette = signed_distance(covered)
    front      = signed_distance(np.where(covered, rendered[..., 2] > 0, side > 0))

    light = None
    if rendered_below is not None:
        amount = average(covered)
        light  = np.dstack([average(np.where(covered, get_brightness(r, crumple), 0))
                            for r in (rendered, rendered_below)])
        light  = np.where(amount[..., None] > 0,
                          light / np.maximum(amount, 1e-6)[..., None], 0)
        amount = (amount > 0).astype(np.float32)
        for _ in range(3):
            n      = cv2.blur(amount, (3, 3))
            light  = np.where(amount[..., None] > 0, light,
                              cv2.blur(light * amount[..., None], (3, 3)) /
                              np.maximum(n, 1e-6)[..., None])
            amount = ((amount > 0) | (n > 1e-4)).astype(np.float32)

    return values[..., :2], known, silhouette, front, light


def fill_empty(channel):
    """Sets all empty (zero) pixels to the closest value, else the JPEG has dark fringes."""
    empty = (channel == 0).astype(np.uint8)
    if empty.all() or not empty.any():
        return channel
    _, labels = cv2.distanceTransformWithLabels(empty, cv2.DIST_L2, 5,
                                                labelType=cv2.DIST_LABEL_PIXEL)
    values = np.zeros(labels.max() + 1, channel.dtype)
    values[labels[empty == 0]] = channel[empty == 0]
    return values[labels]


def shrink_half(tile):
    """Half the size, ignoring empty (zero) pixels."""
    size    = len(tile) // 2
    resize  = lambda i: cv2.resize(i, (size, size), interpolation=cv2.INTER_AREA)
    tile    = tile.astype(np.float32)
    weight  = resize((tile > 0).astype(np.float32))
    result  = np.where(weight > 0, resize(tile) / np.maximum(weight, 1e-6), 0)
    known   = weight > 0
    for _ in range(2):
        n      = cv2.blur(known.astype(np.float32), (3, 3))
        spread = cv2.blur(np.where(known, result, 0).astype(np.float32), (3, 3))
        new    = ~known & (n > 1e-3)
        result[new] = (spread / np.maximum(n, 1e-6))[new]
        known |= new
    return np.round(result)


@njit
def simplify(values, known, tolerance):
    """Replaces each row by runs which increase by a constant integer. All values stay within
    the tolerance, but a PNG of them is a lot smaller."""
    H, W = values.shape
    out = np.zeros((H, W), np.int64)
    for y in range(H):
        x = 0
        while x < W:
            if not known[y, x]:
                x += 1
                continue
            best = 0.; best_start = 0; best_slope = 0; best_error = 1e9
            guess = 0
            if x + 4 < W and known[y, x + 4]:
                guess = int(np.floor((values[y, x + 4] - values[y, x]) / 4))
            previous = out[y, x - 1] if x > 0 and known[y, x - 1] else -99999
            for start in range(int(np.ceil(values[y, x] - tolerance)),
                               int(np.floor(values[y, x] + tolerance)) + 1):
                for slope in range(guess - 1, guess + 3):
                    n = 0; error = 0.
                    while (x + n < W and known[y, x + n] and
                           abs(start + slope * n - values[y, x + n]) <= tolerance):
                        error += abs(start + slope * n - values[y, x + n])
                        n += 1
                    error /= max(n, 1)
                    score = n + (.9 if start - previous == slope else 0.)
                    if score > best + 1e-9 or (abs(score - best) < 1e-9 and error < best_error):
                        best = score; best_start = start; best_slope = slope; best_error = error
            n = 0
            while (x + n < W and known[y, x + n] and
                   abs(best_start + best_slope * n - values[y, x + n]) <= tolerance):
                out[y, x + n] = best_start + best_slope * n
                n += 1
            if n == 0:
                out[y, x] = int(round(values[y, x]))
                n = 1
            x += n
    return out


def encode_positions(tiles, size, tolerance, planes):
    image = np.zeros((ROWS * size, COLUMNS * size, 3), np.uint8)
    for f, (position, known) in enumerate(tiles):
        q = np.clip(np.round((position * .9375 + .03125) * POSITION_MAX), 0,
                    POSITION_MAX).astype(np.int64)
        channels = []
        for c in range(2):
            v = np.where(known, q[..., c], 0)
            if tolerance > 0:
                v = simplify(v.astype(float), known, tolerance)
                v = np.clip(v, 1, POSITION_MAX) * known
            channels.append(v)
        x, y = channels
        r, c = f // COLUMNS * size, f % COLUMNS * size
        image[r:r + size, c:c + size] = np.dstack([x & 255, y & 255, (x >> 8) << 4 | y >> 8])
    return np.vstack([image[..., i] for i in range(3)]) if planes else image


def encode_light(tiles, size):
    """tiles: brightness, silhouette, front, brightness from below (all of them encoded)."""
    resize = lambda i, s: i if len(i) == s else cv2.resize(i, (s, s),
                                                           interpolation=cv2.INTER_AREA)
    low   = size // 2
    image = np.zeros((ROWS * size + low, COLUMNS * size, 3), np.uint8)
    below = np.zeros((LIGHT_SIZE // 2, LIGHT_SIZE // 2, 3), np.uint8)
    for f, (light, silhouette, front, light_below) in enumerate(tiles):
        tile = np.dstack([fill_empty(light.astype(np.uint8)), silhouette, front])
        r, c = f // COLUMNS * size, f % COLUMNS * size
        image[r:r + size, c:c + size] = resize(tile.astype(np.uint8), size)

        below[..., f % 3] = fill_empty(shrink_half(light_below).astype(np.uint8))
        if f % 3 == 2:
            c = f // 3 * low
            image[ROWS * size:, c:c + low] = resize(below, low)
    return image


def create_preview(tiles, positions):
    """All frames with a checkerboard on the front, to see what's going on."""
    image = np.zeros((ROWS * LIGHT_SIZE, COLUMNS * LIGHT_SIZE, 3), np.uint8)
    for f, ((light, silhouette, front, _), (position, _)) in enumerate(zip(tiles, positions)):
        checker = ((np.floor(position[..., 0] * 16) + np.floor(position[..., 1] * 10)) % 2)
        color   = np.where(checker[..., None] > 0, (90, 140, 200), (225, 230, 240))
        color   = np.where(front[..., None] > 127, color, (240, 236, 228)) / 255.
        color   = np.clip(color**2.2 * (light / 255 * MAX_LIGHT)[..., None], 0, 1)**(1 / 2.2)
        covered = silhouette > encode(0, -PADDING, 4)
        r, c    = f // COLUMNS * LIGHT_SIZE, f % COLUMNS * LIGHT_SIZE
        image[r:r + LIGHT_SIZE, c:c + LIGHT_SIZE] = np.where(covered[..., None],
                                                             color * 255, 60)
    return image


def save_png(image, path):
    Image.fromarray(image).save(path)
    try:
        import oxipng
        oxipng.optimize(path, path, level=4)
    except ImportError:
        print('Install pyoxipng to get smaller PNG files.')


def bake(simulation, output, size, quality, tolerance, planes):
    sheet = Sheet(simulation)
    positions, preview_positions, lights, boxes = [], [], [], []

    for f in range(FRAMES):
        crumple = f / (FRAMES - 1)
        Y       = sheet.get_points(crumple)

        rendered = sheet.render_tile(Y, LIGHT_SIZE, sheet.lights)
        position, known, silhouette, front, light = bake_tile(
            rendered, crumple, sheet.render_tile(Y, LIGHT_SIZE, sheet.lights_below))
        lights.append((encode(light[..., 0], 0, MAX_LIGHT), encode(silhouette, -PADDING, 4),
                       encode(front, -4, 4), encode(light[..., 1], 0, MAX_LIGHT)))
        preview_positions.append((position, known))

        if size != LIGHT_SIZE:
            position, known, _, front, _ = bake_tile(
                sheet.render_tile(Y, size, sheet.lights), crumple)

        # No position is required where only the back is visible.
        only_back = np.round(encode(front, -4, 4)) * 8 / 255 - 4 < -2.2
        positions.append((position, known & ~only_back))

        lo, hi = sheet.get_bounds(Y)
        half   = (hi - lo) / 2 * LIGHT_SIZE / (LIGHT_SIZE - 2 * PADDING)
        boxes.append([*(lo + hi) / 2, *half])
        print(f'\rframe {f + 1} / {FRAMES}', end='', flush=True)
    print()

    os.makedirs(output, exist_ok=True)
    path = lambda name: os.path.join(output, name)

    save_png(encode_positions(positions, size, tolerance, planes), path('paper-uv.png'))
    Image.fromarray(encode_light(lights, size)).save(
        path('paper-light.jpg'), quality=quality, subsampling=0, optimize=True,
        progressive=True)
    Image.fromarray(create_preview(lights, preview_positions)).save(path('paper-preview.png'))

    with open(path('paper-boxes.txt'), 'w') as file:
        rows = ['[' + ', '.join(f'{v:.4f}' for v in box) + ']' for box in boxes]
        file.write('const BOXES = [\n' + ',\n'.join(
            '  ' + ', '.join(rows[i:i + 2]) for i in range(0, FRAMES, 2)) + '\n];\n')

    for name in ('paper-uv.png', 'paper-light.jpg'):
        print(f'{path(name)}: {os.path.getsize(path(name)) / 1e6:.2f} MB')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Bakes a simulation into the images for paper.frag.')
    parser.add_argument('simulation', nargs='?', default='paper.npz')
    parser.add_argument('output', nargs='?', default='baked', help='an output directory')
    parser.add_argument('--preset', choices=PRESETS, default='small',
                        help='the layout of the images (default: %(default)s)')
    args = parser.parse_args()
    bake(args.simulation, args.output, **PRESETS[args.preset])
