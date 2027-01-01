#!/usr/bin/env python3

# SPDX-FileCopyrightText: Kevin Langman <klangman@gmail.com>
# SPDX-License-Identifier: GPL-3.0-or-later

"""Simulates a sheet of paper which gets crumpled into a ball.

The sheet is a mesh of irregular triangles. It hardly stretches, and bending it too far
leaves a permanent, weakened crease. It's crumpled by a sphere which shrinks around it, and
it cannot pass through itself. To get the sharp facets of real paper, the mesh contains a
network of random creases (the edges of a Voronoi diagram) which are folded a bit from the
beginning.

This is position based dynamics: in each step, all points move on and then get corrected
until the constraints are (roughly) fulfilled.

The result is written to an .npz file: X (the points of all frames), P (the points on the
flat sheet), T (the triangles), W and H (the size of the sheet).
"""

import argparse
import time

import numpy as np
from numba import njit
from scipy.spatial import Delaunay, Voronoi, cKDTree

# ------------------------------------------------------------------- things to play with

WIDTH, HEIGHT = 1.6, 1.0  # Size of the sheet. All other lengths are relative to this.
SPACING       = 0.0145    # Distance of the mesh points. Smaller is finer, but slower.
FRAMES        = 72        # Number of frames which are written.

CREASES       = 95            # Number of facets of the crease network (roughly).
CREASE_ANGLES = (0.4, 1.7)    # Range of the fold angles in the crease network, in radians.

START_RADIUS  = 0.93   # The sphere at the beginning ...
END_RADIUS    = 0.255  # ... and at the end. This is the size of the ball.

# How the four corners are pulled. Positive values fold the corner over the front, so that
# the back gets visible; negative values fold it behind the sheet. Assigned at random.
CORNER_PULL   = [1, -1, -0.7, -0.4]

STIFFNESS     = 0.12   # Resistance against bending.
YIELD_ANGLE   = 0.22   # Bending further than this (radians) leaves a permanent crease.
FRICTION      = 0.25   # If paper touches paper.
DAMPING       = 0.985  # Velocity which is kept after each step.
MAX_SPEED     = 0.0035 # Per step, to keep it stable.


# ------------------------------------------------------------------------------ the mesh

def create_mesh(rng):
    """Returns the points, the triangles, the crease lines and the crease points' range."""
    h = SPACING

    bx = np.linspace(0, WIDTH, int(WIDTH / h) + 1)
    by = np.linspace(0, HEIGHT, int(HEIGHT / h) + 1)
    border = np.array([(x, y) for x in bx for y in (0, HEIGHT)] +
                      [(x, y) for y in by[1:-1] for x in (0, WIDTH)])

    # A jittered hexagonal grid. A regular one would only fold along its own directions.
    inner = []
    for j, y in enumerate(np.arange(h * .85, HEIGHT - h * .6, h * .87)):
        for x in np.arange(h * (.8 + .5 * (j % 2)), WIDTH - h * .6, h):
            inner.append((x, y))
    inner = np.array(inner)
    inner += rng.uniform(-.22, .22, inner.shape) * h
    inner[:, 0] = inner[:, 0].clip(h * .6, WIDTH - h * .6)
    inner[:, 1] = inner[:, 1].clip(h * .6, HEIGHT - h * .6)

    # The crease network. Cells which are very close to each other are pushed apart.
    cells = rng.uniform([-.2, -.2], [WIDTH + .2, HEIGHT + .2], (int(CREASES * 1.9), 2))
    dist, index = cKDTree(cells).query(cells, k=2)
    away  = cells - cells[index[:, 1]]
    cells = cells + (away / np.linalg.norm(away, axis=1)[:, None] *
                     np.maximum(0, .09 - dist[:, 1:2]) * .7)
    voronoi = Voronoi(cells)

    # Put mesh points onto the creases, so that there are triangle edges along them.
    points = []
    for a, b in voronoi.ridge_vertices:
        if a < 0 or b < 0:
            continue
        A, B = voronoi.vertices[a], voronoi.vertices[b]
        n = max(1, int(np.ceil(np.linalg.norm(B - A) / h)))
        if n > 60:
            continue
        for t in np.linspace(0, 1, n + 1):
            p = A + (B - A) * t
            if h * .6 < p[0] < WIDTH - h * .6 and h * .6 < p[1] < HEIGHT - h * .6:
                points.append(p)
    points = np.array(points)

    keep, tree, removed = [], cKDTree(points), np.zeros(len(points), bool)
    for i in range(len(points)):
        if removed[i]:
            continue
        keep.append(i)
        for j in tree.query_ball_point(points[i], h * .5):
            if j > i:
                removed[j] = True
    creases = points[keep]
    inner   = inner[cKDTree(creases).query(inner)[0] > h * .68]

    P = np.vstack([border, creases, inner])
    T = Delaunay(P).simplices

    # Remove degenerated triangles and make sure that all of them face to the front.
    a, b, c = P[T[:, 0]], P[T[:, 1]], P[T[:, 2]]
    area = ((b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) -
            (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]))
    T, area = T[np.abs(area) > 1e-7], area[np.abs(area) > 1e-7]
    T[area < 0] = T[area < 0][:, ::-1]

    return P, T, voronoi, (len(border), len(border) + len(creases))


def create_constraints(rng, P, T):
    """Returns the edges, their lengths and the hinges (two triangles sharing an edge)."""
    edges = {}
    for t in T:
        for k in range(3):
            i, j, opposite = t[k], t[(k + 1) % 3], t[(k + 2) % 3]
            edges.setdefault((min(i, j), max(i, j)), []).append((opposite, i))

    hinges = []
    for (i, j), sides in edges.items():
        if len(sides) == 2:
            (o1, first), (o2, _) = sides
            hinges.append((o1, o2, i, j) if first == i else (o2, o1, i, j))

    E = np.array(list(edges))
    L = np.linalg.norm(P[E[:, 0]] - P[E[:, 1]], axis=1)
    hinges = np.array(hinges)

    # The constraints are solved one after the other, a random order avoids a bias.
    order = rng.permutation(len(E))
    return E[order], L[order], hinges[rng.permutation(len(hinges))]


def create_crease_angles(rng, P, hinges, voronoi, crease_range):
    """Returns the fold angle for all hinges on the crease network, 0 for all others."""
    h      = SPACING
    mid    = (P[hinges[:, 2]] + P[hinges[:, 3]]) / 2
    along  = P[hinges[:, 3]] - P[hinges[:, 2]]
    along /= np.linalg.norm(along, axis=1)[:, None]
    on_crease = lambda i: (i >= crease_range[0]) & (i < crease_range[1])

    n      = len(voronoi.ridge_vertices)
    angles = rng.choice([-1, 1], n) * rng.uniform(*CREASE_ANGLES, n)
    target = np.zeros(len(hinges))

    for k, (a, b) in enumerate(voronoi.ridge_vertices):
        if a < 0 or b < 0:
            continue
        A, B   = voronoi.vertices[a], voronoi.vertices[b]
        length = np.linalg.norm(B - A)
        u      = (B - A) / max(length, 1e-9)
        r      = mid - A
        t      = r @ u
        dist   = np.abs(r[:, 0] * u[1] - r[:, 1] * u[0])
        target[(t > -.2 * h) & (t < length + .2 * h) & (dist < .3 * h) &
               (np.abs(along @ u) > .8) &
               on_crease(hinges[:, 2]) & on_crease(hinges[:, 3])] = angles[k]
    return target


# ----------------------------------------------------------------------- the constraints

@njit(fastmath=True)
def bend(X, hinges, rest, damage, stiffness, yield_angle):
    """Keeps the angle between neighboring triangles. Bending too far changes the rest
    angle and weakens the hinge, so that the paper folds there again."""
    for q in range(len(hinges)):
        i1, i2, i3, i4 = hinges[q]
        ex = X[i4, 0] - X[i3, 0]; ey = X[i4, 1] - X[i3, 1]; ez = X[i4, 2] - X[i3, 2]
        l = np.sqrt(ex * ex + ey * ey + ez * ez) + 1e-12
        ax = X[i1, 0] - X[i3, 0]; ay = X[i1, 1] - X[i3, 1]; az = X[i1, 2] - X[i3, 2]
        bx = X[i1, 0] - X[i4, 0]; by = X[i1, 1] - X[i4, 1]; bz = X[i1, 2] - X[i4, 2]
        cx = X[i2, 0] - X[i4, 0]; cy = X[i2, 1] - X[i4, 1]; cz = X[i2, 2] - X[i4, 2]
        dx = X[i2, 0] - X[i3, 0]; dy = X[i2, 1] - X[i3, 1]; dz = X[i2, 2] - X[i3, 2]

        # The normals of both triangles and the angle between them.
        n1x = ay * bz - az * by; n1y = az * bx - ax * bz; n1z = ax * by - ay * bx
        n2x = cy * dz - cz * dy; n2y = cz * dx - cx * dz; n2z = cx * dy - cy * dx
        s1 = n1x * n1x + n1y * n1y + n1z * n1z + 1e-14
        s2 = n2x * n2x + n2y * n2y + n2z * n2z + 1e-14
        inv = 1 / np.sqrt(s1 * s2)
        co = (n1x * n2x + n1y * n2y + n1z * n2z) * inv
        si = ((n1y * n2z - n1z * n2y) * ex + (n1z * n2x - n1x * n2z) * ey +
              (n1x * n2y - n1y * n2x) * ez) * inv / l
        d = np.arctan2(si, co) - rest[q]
        if d > np.pi: d -= 2 * np.pi
        if d < -np.pi: d += 2 * np.pi

        if abs(d) > yield_angle:
            excess = (abs(d) - yield_angle) * (1 if d > 0 else -1)
            rest[q] = min(2.7, max(-2.7, rest[q] + excess))
            damage[q] = min(1., damage[q] + abs(excess) * .8)
            d -= excess

        # Move the four points along the gradient of the angle.
        k = stiffness * (1 - .85 * damage[q])
        A1 = l / s1; A2 = l / s2
        a3 = (bx * ex + by * ey + bz * ez) / l / s1
        b3 = (cx * ex + cy * ey + cz * ez) / l / s2
        a4 = -(ax * ex + ay * ey + az * ez) / l / s1
        b4 = -(dx * ex + dy * ey + dz * ez) / l / s2
        g1 = (A1 * n1x, A1 * n1y, A1 * n1z)
        g2 = (A2 * n2x, A2 * n2y, A2 * n2z)
        g3 = (a3 * n1x + b3 * n2x, a3 * n1y + b3 * n2y, a3 * n1z + b3 * n2z)
        g4 = (a4 * n1x + b4 * n2x, a4 * n1y + b4 * n2y, a4 * n1z + b4 * n2z)
        w = 0.
        for m in range(3):
            w += g1[m]**2 + g2[m]**2 + g3[m]**2 + g4[m]**2
        s = k * d / (w + 1e-9)
        for m in range(3):
            X[i1, m] += s * g1[m]; X[i2, m] += s * g2[m]
            X[i3, m] += s * g3[m]; X[i4, m] += s * g4[m]


@njit(fastmath=True)
def stretch(X, E, L):
    """Keeps the length of all edges."""
    for q in range(len(E)):
        i, j = E[q]
        dx = X[i, 0] - X[j, 0]; dy = X[i, 1] - X[j, 1]; dz = X[i, 2] - X[j, 2]
        l = np.sqrt(dx * dx + dy * dy + dz * dz) + 1e-12
        s = .5 * (l - L[q]) / l
        X[i, 0] -= s * dx; X[i, 1] -= s * dy; X[i, 2] -= s * dz
        X[j, 0] += s * dx; X[j, 1] += s * dy; X[j, 2] += s * dz


@njit
def find_pairs(X, P, radius, flat_radius, max_pairs):
    """Returns all pairs of points which are closer than radius, but are not neighbors on
    the flat sheet. Uses a spatial hash."""
    n = len(X); inv = 1 / radius; M = 1 << 16
    head = -np.ones(M, np.int64); nxt = -np.ones(n, np.int64)
    C = np.floor(X * inv).astype(np.int64)
    out = np.empty((max_pairs, 2), np.int64); c = 0
    for i in range(n):
        for a in range(-1, 2):
            for b in range(-1, 2):
                for d in range(-1, 2):
                    x, y, z = C[i, 0] + a, C[i, 1] + b, C[i, 2] + d
                    j = head[((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) & (M - 1)]
                    while j >= 0:
                        if C[j, 0] == x and C[j, 1] == y and C[j, 2] == z:
                            near = ((X[i, 0] - X[j, 0])**2 + (X[i, 1] - X[j, 1])**2 +
                                    (X[i, 2] - X[j, 2])**2 < radius * radius)
                            far = ((P[i, 0] - P[j, 0])**2 + (P[i, 1] - P[j, 1])**2 >
                                   flat_radius * flat_radius)
                            if near and far and c < max_pairs:
                                out[c, 0] = i; out[c, 1] = j; c += 1
                        j = nxt[j]
        k = ((C[i, 0] * 73856093) ^ (C[i, 1] * 19349663) ^ (C[i, 2] * 83492791)) & (M - 1)
        nxt[i] = head[k]; head[k] = i
    return out[:c]


@njit(fastmath=True)
def collide(X, previous, pairs, thickness, friction):
    """Pushes points of different folds apart."""
    for q in range(len(pairs)):
        i, j = pairs[q]
        dx = X[i, 0] - X[j, 0]; dy = X[i, 1] - X[j, 1]; dz = X[i, 2] - X[j, 2]
        l2 = dx * dx + dy * dy + dz * dz
        if l2 < thickness * thickness and l2 > 1e-16:
            l = np.sqrt(l2); s = .5 * (thickness - l) / l
            for m, g in ((0, dx), (1, dy), (2, dz)):
                f = friction * .5 * ((X[i, m] - previous[i, m]) - (X[j, m] - previous[j, m]))
                X[i, m] += s * g - f; X[j, m] -= s * g - f


@njit(fastmath=True)
def confine(X, radius, bumps):
    """Pushes all points into the sphere. The bumps make it a bit irregular."""
    for i in range(len(X)):
        r = np.sqrt(X[i, 0]**2 + X[i, 1]**2 + X[i, 2]**2) + 1e-9
        x, y, z = X[i, 0] / r, X[i, 1] / r, X[i, 2] / r
        g = 0.
        for b in range(len(bumps)):
            c = x * bumps[b, 0] + y * bumps[b, 1] + z * bumps[b, 2]
            if c > .75: g += bumps[b, 3] * (c - .75) / .25
        limit = radius * (1 - g)
        if r > limit:
            s = 1 - .35 * (1 - limit / r)
            X[i, 0] *= s; X[i, 1] *= s; X[i, 2] *= s


# ----------------------------------------------------------------------- the simulation

def simulate(seed, substeps):
    rng = np.random.default_rng(seed)

    P, T, voronoi, crease_range = create_mesh(rng)
    E, L, hinges = create_constraints(rng, P, T)
    target = create_crease_angles(rng, P, hinges, voronoi, crease_range)

    pull = np.zeros(len(P))
    for s, (x, y) in zip(rng.permutation(CORNER_PULL),
                         [(0, 0), (WIDTH, 0), (0, HEIGHT), (WIDTH, HEIGHT)]):
        pull += s * np.exp(-((P[:, 0] - x)**2 + (P[:, 1] - y)**2) / .3**2)

    # Start with some tiny waves. A perfectly flat sheet would not know where to fold.
    X = np.c_[P - [WIDTH / 2, HEIGHT / 2], np.zeros(len(P))]
    for _ in range(14):
        k = rng.normal(0, 5, 2)
        X[:, 2] += .004 * np.sin(X[:, :2] @ k + rng.uniform(0, 6.28))

    bumps  = rng.normal(size=(9, 3))
    bumps /= np.linalg.norm(bumps, axis=1)[:, None]
    bumps  = np.c_[bumps, rng.uniform(.08, .3, 9)]

    print(f'{len(P)} points, {len(T)} triangles, {(target != 0).sum()} crease edges')

    V, rest, damage = np.zeros_like(X), np.zeros(len(hinges)), np.zeros(len(hinges))
    thickness, creased = SPACING * 1.05, target != 0
    frames, start = [X.copy()], time.time()

    for f in range(FRAMES):
        for s in range(substeps):
            t      = (f + s / substeps) / FRAMES
            radius = START_RADIUS + (END_RADIUS - START_RADIUS) * (
                1 - (1 - min(1, t / .93))**1.6)

            previous = X.copy()
            X += V

            if t < .7:
                X[:, 2] += 5e-6 * pull
                fold   = min(1, t / .4)
                change = (np.clip(target * fold - rest, -.002, .002) *
                          (np.abs(rest) < np.abs(target) * fold))
                rest[creased]  += change[creased]
                damage[creased] = np.maximum(damage[creased], .35 * fold)

            if s % 4 == 0:
                pairs = find_pairs(X, P, thickness * 1.6, thickness * 1.15, 3000000)

            bend(X, hinges, rest, damage, STIFFNESS, YIELD_ANGLE)
            stretch(X, E, L)
            confine(X, radius, bumps)
            collide(X, previous, pairs, thickness, FRICTION)
            stretch(X, E, L)

            V     = (X - previous) * DAMPING
            speed = np.linalg.norm(V, axis=1)
            V    *= np.minimum(1, MAX_SPEED / (speed + 1e-12))[:, None]

        frames.append(X.copy())
        if f % 9 == 8:
            error = np.abs(np.linalg.norm(X[E[:, 0]] - X[E[:, 1]], axis=1) / L - 1).mean()
            print(f'frame {f + 1} / {FRAMES}, stretched by {error:.2%}, '
                  f'{time.time() - start:.0f} s', flush=True)

    return dict(X=np.array(frames, np.float32), P=P, T=T, W=WIDTH, H=HEIGHT)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Simulates the crumpling of a sheet of paper.')
    parser.add_argument('output', nargs='?', default='paper.npz')
    parser.add_argument('--seed', type=int, default=33,
                        help='each seed gives a different ball (default: %(default)s)')
    parser.add_argument('--substeps', type=int, default=150,
                        help='steps per frame (default: %(default)s)')
    args = parser.parse_args()
    np.savez_compressed(args.output, **simulate(args.seed, args.substeps))
    print('wrote', args.output)
