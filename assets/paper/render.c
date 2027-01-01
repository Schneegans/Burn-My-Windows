// SPDX-FileCopyrightText: Kevin Langman <klangman@gmail.com>
// SPDX-License-Identifier: GPL-3.0-or-later

// A small software renderer for the crumpled paper, used (and compiled) by bake.py. Instead
// of colors, it writes what the shader needs to know for each pixel: which point of the
// sheet is visible, from which side, and how much light it gets.
//
// Light and shadows are calculated with depth maps: the sheet is rendered from many
// directions, and a point gets light from those from which it's visible. The first five
// directions are the (slightly soft) main light, all of them together are the ambient
// light.

#include <math.h>
#include <stdlib.h>
#include <string.h>
typedef float f;

// Renders a depth map of the n points X / m triangles T. The rows of B are the axes of the
// map and the direction. Z receives the largest depth for each of the S x S pixels.
static void dmap(const f *X, int n, const int *T, int m, const f *B, f sc, int S, f *Z,
                 f *tmp) {
  for (int i = 0; i < S * S; i++) {
    Z[i] = -1e9f;
  }
  for (int i = 0; i < n; i++) {
    for (int k = 0; k < 3; k++) {
      f d = X[3 * i] * B[3 * k] + X[3 * i + 1] * B[3 * k + 1] + X[3 * i + 2] * B[3 * k + 2];
      tmp[3 * i + k] = k < 2 ? d * sc + S * .5f : d;
    }
  }
  for (int t = 0; t < m; t++) {
    const f *a = tmp + 3 * T[3 * t], *b = tmp + 3 * T[3 * t + 1],
            *c = tmp + 3 * T[3 * t + 2];
    f A = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (fabsf(A) < 1e-6f) {
      continue;
    }
    f iA = 1 / A;
    int x0 = fmaxf(0, floorf(fminf(a[0], fminf(b[0], c[0])))),
        x1 = fminf(S - 1, ceilf(fmaxf(a[0], fmaxf(b[0], c[0]))));
    int y0 = fmaxf(0, floorf(fminf(a[1], fminf(b[1], c[1])))),
        y1 = fminf(S - 1, ceilf(fmaxf(a[1], fmaxf(b[1], c[1]))));
    for (int y = y0; y <= y1; y++) {
      for (int x = x0; x <= x1; x++) {
        f px = x + .5f, py = y + .5f;
        f w1 = ((px - a[0]) * (c[1] - a[1]) - (py - a[1]) * (c[0] - a[0])) * iA,
          w2 = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) * iA,
          w0 = 1 - w1 - w2;
        if (w0 < -.01f || w1 < -.01f || w2 < -.01f) {
          continue;
        }
        f z = w0 * a[2] + w1 * b[2] + w2 * c[2];
        if (z > Z[y * S + x]) {
          Z[y * S + x] = z;
        }
      }
    }
  }
}

// How visible is p from the direction of the depth map Z? With soft edges, 0 .. 1.
static f vis(const f *Z, int S, f sc, const f *B, const f *p, f bias) {
  f u = (p[0] * B[0] + p[1] * B[1] + p[2] * B[2]) * sc + S * .5f - .5f,
    v = (p[0] * B[3] + p[1] * B[4] + p[2] * B[5]) * sc + S * .5f - .5f,
    w = p[0] * B[6] + p[1] * B[7] + p[2] * B[8] + bias;
  int x = floorf(u), y = floorf(v);
  if (x < 0 || y < 0 || x >= S - 1 || y >= S - 1) {
    return 1;
  }
  f a = u - x, b = v - y;
  return (1 - b) * ((1 - a) * (w >= Z[y * S + x]) + a * (w >= Z[y * S + x + 1])) +
         b * ((1 - a) * (w >= Z[(y + 1) * S + x]) + a * (w >= Z[(y + 1) * S + x + 1]));
}

// Renders the sheet with a perspective camera at z = cam.
//   X, UV, T:       n points, their position on the sheet (0 .. 1), and m triangles
//   w, h:           size of the image
//   ppu, ppy:       pixels per unit, horizontally and vertically
//   cx, cy:         where the origin is in the image
//   Bs, nb:         the light directions, nine values each (see dmap)
//   out:            five values per pixel: the position on the sheet (x and y), the side
//                   (1: front, -1: back, 0: no paper), main light, ambient light
void render(const f *X, const f *UV, int n, const int *T, int m, int w, int h, f ppu, f ppy,
            f cx, f cy, f cam, const f *Bs, int nb, f *out) {
  int S = 360;
  f sc = 190;
  f *Z = malloc(sizeof(f) * S * S * nb), *tmp = malloc(sizeof(f) * 3 * n),
    *N = calloc(3 * n, sizeof(f)), *FN = malloc(sizeof(f) * 3 * m),
    *zb = malloc(sizeof(f) * w * h);

  // Shadows.
  for (int i = 0; i < nb; i++) {
    dmap(X, n, T, m, Bs + 9 * i, sc, S, Z + S * S * i, tmp);
  }

  // The normals of all triangles and points.
  for (int t = 0; t < m; t++) {
    const f *a = X + 3 * T[3 * t], *b = X + 3 * T[3 * t + 1], *c = X + 3 * T[3 * t + 2];
    f e[3], g[3];
    for (int k = 0; k < 3; k++) {
      e[k] = b[k] - a[k];
      g[k] = c[k] - a[k];
    }
    f q[3] = {e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2],
              e[0] * g[1] - e[1] * g[0]};
    f l = sqrtf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]) + 1e-12f;
    for (int k = 0; k < 3; k++) {
      FN[3 * t + k] = q[k] / l;
      for (int j = 0; j < 3; j++) {
        N[3 * T[3 * t + j] + k] += q[k];
      }
    }
  }
  for (int i = 0; i < n; i++) {
    f *q = N + 3 * i, l = sqrtf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]) + 1e-12f;
    q[0] /= l;
    q[1] /= l;
    q[2] /= l;
    f s = cam / (cam - X[3 * i + 2]);
    tmp[3 * i] = cx + X[3 * i] * s * ppu;
    tmp[3 * i + 1] = cy + X[3 * i + 1] * s * ppy;
    tmp[3 * i + 2] = 1 / (cam - X[3 * i + 2]);
  }

  // Find the closest triangle for each pixel.
  memset(out, 0, sizeof(f) * 5 * w * h);
  for (int i = 0; i < w * h; i++) {
    zb[i] = 0;
  }
  int *id = malloc(sizeof(int) * w * h);
  f *bw = malloc(sizeof(f) * 3 * w * h);
  for (int i = 0; i < w * h; i++) {
    id[i] = -1;
  }
  for (int t = 0; t < m; t++) {
    const f *a = tmp + 3 * T[3 * t], *b = tmp + 3 * T[3 * t + 1],
            *c = tmp + 3 * T[3 * t + 2];
    f A = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (fabsf(A) < 1e-7f) {
      continue;
    }
    f iA = 1 / A;
    int x0 = fmaxf(0, floorf(fminf(a[0], fminf(b[0], c[0])))),
        x1 = fminf(w - 1, ceilf(fmaxf(a[0], fmaxf(b[0], c[0]))));
    int y0 = fmaxf(0, floorf(fminf(a[1], fminf(b[1], c[1])))),
        y1 = fminf(h - 1, ceilf(fmaxf(a[1], fmaxf(b[1], c[1]))));
    for (int y = y0; y <= y1; y++) {
      for (int x = x0; x <= x1; x++) {
        f px = x + .5f, py = y + .5f;
        f w1 = ((px - a[0]) * (c[1] - a[1]) - (py - a[1]) * (c[0] - a[0])) * iA,
          w2 = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) * iA,
          w0 = 1 - w1 - w2;
        if (w0 < -1e-4f || w1 < -1e-4f || w2 < -1e-4f) {
          continue;
        }
        f z = w0 * a[2] + w1 * b[2] + w2 * c[2];
        int i = y * w + x;
        if (z > zb[i]) {
          zb[i] = z;
          id[i] = A > 0 ? t : t | (1 << 30);
          bw[3 * i] = w0 * a[2] / z;
          bw[3 * i + 1] = w1 * b[2] / z;
          bw[3 * i + 2] = w2 * c[2] / z;
        }
      }
    }
  }

  // Shade all pixels. The normals are a mix of smooth and flat ones, this makes the creases
  // look sharp.
  for (int i = 0; i < w * h; i++) {
    if (id[i] < 0) {
      continue;
    }
    int back = id[i] >> 30, t = id[i] & ((1 << 30) - 1);
    const int *q = T + 3 * t;
    const f *o = bw + 3 * i;
    f p[3], nn[3], uv[2] = {0, 0};
    for (int k = 0; k < 3; k++) {
      p[k] = nn[k] = 0;
      for (int j = 0; j < 3; j++) {
        p[k] += o[j] * X[3 * q[j] + k];
        nn[k] += o[j] * N[3 * q[j] + k];
      }
      nn[k] = .55f * nn[k] + .45f * FN[3 * t + k];
    }
    for (int j = 0; j < 3; j++) {
      uv[0] += o[j] * UV[2 * q[j]];
      uv[1] += o[j] * UV[2 * q[j] + 1];
    }
    f l = sqrtf(nn[0] * nn[0] + nn[1] * nn[1] + nn[2] * nn[2]) + 1e-9f, s = back ? -1 : 1;
    for (int k = 0; k < 3; k++) {
      nn[k] *= s / l;
      p[k] += nn[k] * .007f;
    }
    f ao = 0, aw = 0, df = 0;
    for (int j = 0; j < nb; j++) {
      const f *B = Bs + 9 * j;
      f c = nn[0] * B[6] + nn[1] * B[7] + nn[2] * B[8];
      if (c <= 0) {
        continue;
      }
      f v = vis(Z + S * S * j, S, sc, B, p, .006f);
      if (j < 5) {
        df += c * v / 5;
      }
      ao += c * v;
      aw += c;
    }
    out[5 * i] = uv[0];
    out[5 * i + 1] = uv[1];
    out[5 * i + 2] = back ? -1 : 1;
    out[5 * i + 3] = df;
    out[5 * i + 4] = aw > 0 ? ao / aw : 1;
  }
  free(Z);
  free(tmp);
  free(N);
  free(FN);
  free(zb);
  free(id);
  free(bw);
}
