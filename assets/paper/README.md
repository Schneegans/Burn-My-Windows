<!--
SPDX-FileCopyrightText: Kevin Langman <klangman@gmail.com>
SPDX-License-Identifier: CC-BY-4.0
-->

# Paper

These scripts create the two images used by the Paper effect, `paper-uv.png` and `paper-light.jpg`. There is no Blender file: the crumpling is simulated by a Python script.

* `simulate.py` simulates a sheet of paper which gets crumpled into a ball.
* `bake.py` renders 48 frames of it into the images.
* `render.c` is the renderer used by `bake.py`. It's compiled automatically.

## Usage

This requires Python 3 and `gcc`. It takes a few minutes.

```bash
pip install numpy scipy numba opencv-python pillow pyoxipng

python3 simulate.py paper.npz
python3 bake.py paper.npz baked --preset small
```

Then copy the images from `baked/` to `resources/img/`, and replace the `BOXES` array in `src/effects/Paper.js` with the one in `baked/paper-boxes.txt`. The images and this array always belong together. There's also `baked/paper-preview.png`, which shows all frames with a checkerboard on the front of the paper.

## Getting a different ball

Each seed results in a completely different ball:

```bash
python3 simulate.py paper.npz --seed 12
```

The effect uses seed 33. Most of the other seeds which were tried show a lot more of the back of the paper, so it's worth trying a few.

The most interesting values are at the top of `simulate.py`:

| Value | Effect |
|---|---|
| `CREASES`, `CREASE_ANGLES` | How many facets the paper has, and how sharp they are |
| `END_RADIUS` | The size of the ball |
| `CORNER_PULL` | Which corners fold over the front. More positive values show more of the back |
| `STIFFNESS`, `YIELD_ANGLE` | How stiff the paper is, and how easily it gets permanent creases |

The direction of the light is at the top of `bake.py`.

## Size of the images

`bake.py` has two presets. They need different constants in the shader. This extension uses the small one, the large one is for the Cinnamon version of Burn-My-Windows:

| Preset | Tiles | Images |
|---|---|---|
| `--preset small` (default) | 160 px | about 1 MB |
| `--preset large` | 256 px | about 2.3 MB |
