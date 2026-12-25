// SPDX-FileCopyrightText: Simon Schneegans <code@simonschneegans.de>
// SPDX-License-Identifier: GPL-3.0-or-later

// This part is automatically included in the effect's source during the build process.
// The code below is called whenever the user changes something in the configuration of
// the effect.

effect.setUniform(this.shader, 'uColor', this.readRGBAConfig('Color'));
effect.setUniform(this.shader, 'uScaling', effect.readConfig('Scaling', 0.5));
effect.setUniform(this.shader, 'uGlowingLine',
                  effect.readConfig('GlowingLine', false) ? 1.0 : 0.0);