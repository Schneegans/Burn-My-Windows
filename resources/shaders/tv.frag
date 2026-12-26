//////////////////////////////////////////////////////////////////////////////////////////
//          )                                                   (                       //
//       ( /(   (  (               )    (       (  (  (         )\ )    (  (            //
//       )\()) ))\ )(   (         (     )\ )    )\))( )\  (    (()/( (  )\))(  (        //
//      ((_)\ /((_|()\  )\ )      )\  '(()/(   ((_)()((_) )\ )  ((_)))\((_)()\ )\       //
//      | |(_|_))( ((_)_(_/(    _((_))  )(_))  _(()((_|_)_(_/(  _| |((_)(()((_|(_)      //
//      | '_ \ || | '_| ' \))  | '  \()| || |  \ V  V / | ' \)) _` / _ \ V  V (_-<      //
//      |_.__/\_,_|_| |_||_|   |_|_|_|  \_, |   \_/\_/|_|_||_|\__,_\___/\_/\_//__/      //
//                                 |__/                                                 //
//////////////////////////////////////////////////////////////////////////////////////////

// SPDX-FileCopyrightText: Simon Schneegans <code@simonschneegans.de>
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-License-Identifier: MIT

// The content from common.glsl is automatically prepended to each shader effect.

uniform vec4 uColor;
uniform float uScaling;     // Additional vertical scaling of the window.
uniform bool uGlowingLine;  // The window collapses to a glowing line.

const float BLUR_WIDTH = 0.01;  // Width of the gradients.
const float TB_TIME    = 0.7;   // Relative time for the top/bottom animation.
const float LR_TIME    = 0.4;   // Relative time for the left/right animation.
const float LR_DELAY   = 0.6;   // Delay after which the left/right animation starts.
const float FF_TIME    = 0.1;   // Relative time for the final fade to transparency.

// These are only used for the glowing line. The first three are in pixels.
const float LINE_WIDTH    = 3.0;   // Thickness of the line.
const float LINE_SOFTNESS = 2.0;   // Softness of the edges of the line.
const float GLOW_RADIUS   = 12.0;  // The glow gets darker by 1/e over this distance.
const float GLOW_STRENGTH = 0.6;
const float LINE_LR_TIME  = 0.25;  // Used instead of LR_TIME, so that a dot remains.

void main() {
  float prog = uForOpening ? 1.0 - easeOutQuad(uProgress) : easeOutQuad(uProgress);

  // Scale down the window vertically.
  float scale = 1.0 / mix(1.0, uScaling, prog) - 1.0;
  vec2 coords = iTexCoord.st;
  coords.y    = coords.y * (scale + 1.0) - scale * 0.5;

  // All of these are in [0..1] during the different stages of the animation.
  // tb refers to the top-bottom animation.
  // lr refers to the left-right animation.
  // ff refers to the final fade animation.
  float tbProg = smoothstep(0.0, 1.0, clamp(prog / TB_TIME, 0.0, 1.0));
  float lrTime = uGlowingLine ? LINE_LR_TIME : LR_TIME;
  float lrProg = smoothstep(0.0, 1.0, clamp((prog - LR_DELAY) / lrTime, 0.0, 1.0));
  float ffProg = smoothstep(0.0, 1.0, clamp((prog - 1.0 + FF_TIME) / FF_TIME, 0.0, 1.0));

  // This is a top-center-bottom gradient in [0..1..0]
  float tb = coords.y * 2.0;
  tb       = tb < 1.0 ? tb : 2.0 - tb;

  // This is a left-center-right gradient in [0..1..0]
  float lr = coords.x * 2.0;
  lr       = lr < 1.0 ? lr : 2.0 - lr;

  // Combine the progress values with the gradients to create the alpha masks.
  float tbMask = 1.0 - smoothstep(0.0, 1.0, clamp((tbProg - tb) / BLUR_WIDTH, 0.0, 1.0));
  float lrMask = 1.0 - smoothstep(0.0, 1.0, clamp((lrProg - lr) / BLUR_WIDTH, 0.0, 1.0));
  float ffMask = 1.0 - smoothstep(0.0, 1.0, ffProg);

  // Assemble the final alpha value.
  float mask = tbMask * lrMask * ffMask;

  vec4 oColor = getInputColor(coords);
  oColor.rgb =
    mix(oColor.rgb, uColor.rgb * oColor.a, uColor.a * smoothstep(0.0, 1.0, prog));
  oColor.a *= mask;

  if (uGlowingLine) {
    // This is the size of the visible part of the window in pixels, without the shadow.
    // It never gets smaller than the line.
    vec2 size = uSize * vec2(1.0 - lrProg, (1.0 - tbProg) / (scale + 1.0));
    size      = clamp(size, vec2(LINE_WIDTH), uSize - 2.0 * uPadding);

    // The distance to the visible part in pixels.
    vec2 pos   = abs(iTexCoord.st - 0.5) * uSize;
    float dist = length(max(pos - 0.5 * size, 0.0));

    // The glow must not be cut off at the edges of the texture. This is required if there
    // is no or only a small shadow around the window.
    vec2 border = 0.5 * uSize - pos;
    float glow  = exp(-dist / GLOW_RADIUS) * GLOW_STRENGTH;
    glow *= smoothstep(0.0, GLOW_RADIUS, min(border.x, border.y));

    float line = 1.0 - smoothstep(0.0, LINE_SOFTNESS, dist);
    float fade = smoothstep(0.3, 1.0, tbProg) * ffMask * uColor.a;
    oColor     = alphaOver(oColor, vec4(uColor.rgb, max(line, glow) * fade));
  }

  // These are pretty useful for understanding how this works.
  // oColor = vec4(vec3(tbMask), 1);
  // oColor = vec4(vec3(lrMask), 1);
  // oColor = vec4(vec3(ffMask), 1);
  // oColor = vec4(vec3(mask), 1);

  setOutputColor(oColor);
}