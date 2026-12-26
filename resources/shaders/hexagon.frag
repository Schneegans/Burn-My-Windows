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

uniform bool uAdditiveBlending;
uniform vec2 uSeed;
uniform float uScale;
uniform float uLineWidth;
uniform vec4 uGlowColor;
uniform vec4 uLineColor;

void main() {
  // We simply inverse the progress for opening windows.
  float progress = uForOpening ? 1.0 - uProgress : uProgress;

  // Add some smooth noise to the progress so that not every tile behaves the
  // same.
  float noise = simplex2D(iTexCoord.st + uSeed);
  progress    = clamp(mix(noise - 1.0, noise + 1.0, progress), 0.0, 1.0);

  // glowProgress fades in in the first half of the animation, tileProgress fades
  // in in the second half.
  float glowProgress = smoothstep(0.0, 1.0, clamp(progress / 0.5, 0.0, 1.0));
  float tileProgress = smoothstep(0.0, 1.0, clamp((progress - 0.5) / 0.5, 0.0, 1.0));

  vec2 texScale = 0.1 * uSize / uScale;
  vec4 hex      = getHexagons(iTexCoord.st * texScale);

  vec4 oColor = vec4(0.0);

  // Crop outer parts of the shrinking tiles.
  if (tileProgress < hex.z) {

    // Make the tiles shrink by offsetting the texture lookup towards the edge
    // of the cell.
    vec2 lookupOffset = tileProgress * hex.xy / texScale / (1.0 - tileProgress);
    oColor            = getInputColor(iTexCoord.st + lookupOffset);

    vec4 glow = uGlowColor;
    vec4 line = uLineColor;

    // For the glow, we accumulate a few exponentially scaled versions of hex.w.
    glow.a *= pow(hex.w, 20.0) * 10.0 + pow(hex.w, 10.0) * 5.0 + pow(hex.w, 2.0) * 0.5;

    // Using step(uLineWidth, hex.z) would be simpler, but the below creates some
    // fake antialiasing.
    line.a *= 1.0 - smoothstep(uLineWidth * 0.02 * 0.5, uLineWidth * 0.02, hex.z);

    // Fade in the glowing lines.
    glow.a *= glowProgress;
    line.a *= glowProgress;

    // Do not add the hexagon lines onto transparent parts of the window.
    glow *= oColor.a;
    line *= oColor.a;

    if (uAdditiveBlending) {
      oColor.rgb += glow.rgb * glow.a;
      oColor.rgb += line.rgb * line.a;
    } else {
      oColor.rgb = mix(oColor.rgb, glow.rgb, glow.a);
      oColor.rgb = mix(oColor.rgb, line.rgb, line.a);
    }
  }

  setOutputColor(oColor);
}