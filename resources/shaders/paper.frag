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

// SPDX-FileCopyrightText: Kevin Langman <klangman@gmail.com>
// SPDX-License-Identifier: GPL-3.0-or-later

// The content from common.glsl is automatically prepended to each shader effect.

// The window is a sheet of paper which gets crumpled into a ball. The crumpling has been
// simulated offline; this shader only plays it back. Two images contain one tile for each
// frame of the simulation:
//   uUvTexture:    which point of the sheet is visible (11 bits for x, 11 bits for y).
//                  Sampled with nearest filtering, as the bits must not be interpolated.
//                  It's empty where only the back is visible. This has to be lossless.
//   uLightTexture: r: brightness, g: distance to the silhouette, b: distance to the
//                  border between the front (positive) and the back of the sheet.
//                  Below these tiles, there is a row of smaller ones with the brightness
//                  for light coming from below. It's used if the crumpling is mirrored
//                  vertically, so that the light always comes from above. Each of these
//                  tiles contains three frames, one per color channel.
// Each tile covers the bounding box of the sheet in that frame. All positions are in
// sheet units: the sheet is 1.6 x 1.0 large and centred at the origin.

uniform sampler2D uUvTexture;
uniform sampler2D uLightTexture;

uniform vec4 uBackColor;
uniform vec2 uActorScale;  // How much the window's actor is scaled up ...
uniform vec2 uPivot;       // ... and around which point, in pixels.
uniform vec4 uFrameRect;  // The visible window (without shadow) in the actor: x, y, w, h.
uniform vec2 uCenter;  // Where the sheet's centre currently is in the actor, in pixels.
uniform vec2 uSheetScale;  // Pixels per sheet unit.
uniform float uAngle;      // Current rotation of the ball.
uniform vec2 uMirror;      // 1.0 or -1.0 for each axis, for some variety.
uniform float uCrumple;    // 0.0: flat, 1.0: a ball.
uniform float uTileA;      // The two baked frames to blend ...
uniform float uTileB;
uniform float uTileMix;  // ... and how much of the second one to use.
uniform vec4 uBox;       // The bounding box of the sheet: center and half size.

// These have to match the baked images.
const float TILE = 256.0;  // The distances in uLightTexture are in 1 / TILE of a tile.
const float IMAGE_TILE = 160.0;  // Size of the tiles in the images.
const vec2 TILES       = vec2(8.0, 6.0);
const float LOW_TILE   = 80.0;                  // Size of the tiles lit from below.
const vec2 LIGHT_SIZE  = vec2(1280.0, 1040.0);  // Size of uLightTexture.
const float MAX_LIGHT  = 1.7;
const float SHADOW     = 0.38;

// Returns the top-left corner of a tile in texels. The frames are stored row by row. This
// is the same in both images.
vec2 tileOrigin(float tile) {
  return vec2(mod(tile, TILES.x), floor(tile / TILES.x)) * IMAGE_TILE;
}

// Returns the sheet position (0..1) stored in one texel. z is 0.0 if there is none.
vec3 fetchSheetPos(vec2 origin, vec2 texel) {
  texel = clamp(texel, vec2(0.0), vec2(IMAGE_TILE - 1.0));

  // The image contains three planes below each other: the low bits of x, the low bits of
  // y and the high bits of both. This compresses better than using the color channels.
  vec2 plane = vec2(0.0, 1.0 / 3.0);
  vec2 pos   = (origin + texel + 0.5) / (TILES * IMAGE_TILE) * vec2(1.0, plane.y);
  vec3 c     = vec3(texture2D(uUvTexture, pos).r, texture2D(uUvTexture, pos + plane).r,
                    texture2D(uUvTexture, pos + 2.0 * plane).r);
  c          = floor(c * 255.0 + 0.5);

  // The upper four bits of the third plane belong to x, the lower ones to y. The
  // positions are stored with a small margin, so that zero can be used for empty texels.
  float x = c.r + 256.0 * floor(c.b / 16.0);
  float y = c.g + 256.0 * mod(c.b, 16.0);
  return vec3((vec2(x, y) / 2047.0 - 0.03125) / 0.9375, x + y > 0.0 ? 1.0 : 0.0);
}

// Interpolates the sheet position between the four closest texels. Texels which belong to
// another fold of the paper are ignored.
vec3 getSheetPos(float tile, vec2 q) {
  vec2 origin = tileOrigin(tile);
  vec2 pos    = q * IMAGE_TILE - 0.5;
  vec2 base   = floor(pos);
  vec2 f      = pos - base;

  vec3 a = fetchSheetPos(origin, base);
  vec3 b = fetchSheetPos(origin, base + vec2(1.0, 0.0));
  vec3 c = fetchSheetPos(origin, base + vec2(0.0, 1.0));
  vec3 d = fetchSheetPos(origin, base + vec2(1.0, 1.0));

  vec4 w =
    vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  w *= vec4(a.z, b.z, c.z, d.z);

  // The texel with the largest weight decides which fold is visible here. Only those of
  // the others which show a nearby part of the sheet are used.
  float best = max(max(w.x, w.y), max(w.z, w.w));
  if (best <= 0.0) {
    return vec3(0.0);
  }

  vec2 ref = w.x == best ? a.xy : (w.y == best ? b.xy : (w.z == best ? c.xy : d.xy));

  const float MAX_DIST = 0.02;
  w *= vec4(distance(a.xy, ref) < MAX_DIST ? 1.0 : 0.0,
            distance(b.xy, ref) < MAX_DIST ? 1.0 : 0.0,
            distance(c.xy, ref) < MAX_DIST ? 1.0 : 0.0,
            distance(d.xy, ref) < MAX_DIST ? 1.0 : 0.0);

  return vec3(
    (a.xy * w.x + b.xy * w.y + c.xy * w.z + d.xy * w.w) / (w.x + w.y + w.z + w.w), 1.0);
}

// Returns brightness, silhouette distance and front / back distance (both in texels).
vec3 getLight(float tile, vec2 q) {
  vec2 pos = tileOrigin(tile) + clamp(q * IMAGE_TILE, vec2(0.5), vec2(IMAGE_TILE - 0.5));
  vec3 c   = texture2D(uLightTexture, pos / LIGHT_SIZE).rgb;

  // If the crumpling is mirrored vertically, the brightness is taken from the small tiles
  // at the bottom of the image. There are three frames in each of them.
  if (uMirror.y < 0.0) {
    float column  = floor(tile / 3.0);
    float channel = tile - 3.0 * column;

    pos = clamp(q * LOW_TILE, vec2(0.5), vec2(LOW_TILE - 0.5));
    pos += vec2(column * LOW_TILE, TILES.y * IMAGE_TILE);
    vec3 low = texture2D(uLightTexture, pos / LIGHT_SIZE).rgb;
    c.r      = channel < 0.5 ? low.r : (channel < 1.5 ? low.g : low.b);
  }

  // The distances have been scaled to 0..1 for the image, this is reverted here.
  return vec3(c.r * MAX_LIGHT, c.g * 18.0 - 14.0, c.b * 8.0 - 4.0);
}

// The same, but blended between the two current frames. Outside of the tiles, there is no
// paper: this returns a point far away from the silhouette.
vec3 getLightAt(vec2 q) {
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) {
    return vec3(1.0, -14.0, 0.0);
  }
  return mix(getLight(uTileA, q), getLight(uTileB, q), uTileMix);
}

// The window's color at the given position in the actor (in pixels). The window's texture
// is a bit larger than the actor, uTexRect (see common.glsl) is where it is.
vec4 getActorColor(vec2 px) { return getInputColor((px - uTexRect.xy) / uTexRect.zw); }

// The window's color at the given sheet position.
vec4 getWindowColor(vec2 sheetPos) {
  sheetPos = (sheetPos - 0.5) * uMirror + 0.5;
  sheetPos = clamp(sheetPos, vec2(0.0), vec2(1.0));

  // Stay half a pixel away from the edge, or whatever is outside bleeds in.
  vec2 px = clamp(sheetPos * uFrameRect.zw, vec2(0.5), uFrameRect.zw - 0.5);
  return getActorColor(uFrameRect.xy + px);
}

// Transforms a position in the actor (in pixels) to the coordinates of the baked tiles.
vec2 toTile(vec2 px) {
  // This is the inverse of what happens to the sheet, so it's done in reverse order.
  vec2 p  = px - uCenter;
  float c = cos(uAngle);
  float s = sin(uAngle);
  p       = vec2(c * p.x + s * p.y, c * p.y - s * p.x) / uSheetScale;
  p *= uMirror;
  return (p - uBox.xy) / (2.0 * uBox.zw) + 0.5;
}

void main() {
  // The position in the window's actor in pixels. The actor is scaled up to get a larger
  // canvas, this has to be reverted here. This has to be exact, else the window would
  // jump at the end of the animation.
  vec2 px = (getLayerPx() - uPivot) * uActorScale + uPivot;
  vec2 q  = toTile(px);

  vec4 oColor = vec4(0.0);

  // How strong the lighting is. The flat sheet looks exactly like the window.
  float lit = smoothstep(0.0, 0.09, uCrumple);

  // Pixels per texel of the baked tiles.
  vec2 texelSize = 2.0 * uBox.zw * uSheetScale / TILE;
  float ppt      = min(texelSize.x, texelSize.y);

  // The soft shadow on whatever is behind the paper.
  float shadowDist = getLightAt(toTile(px - vec2(0.0, 0.02 * uSheetScale.y))).y;
  oColor.a         = SHADOW * lit * smoothstep(-13.0, 4.0, shadowDist);

  if (q.x > 0.0 && q.y > 0.0 && q.x < 1.0 && q.y < 1.0) {
    vec3 light  = getLightAt(q);
    float alpha = clamp(light.y * ppt + 0.5, 0.0, 1.0);

    if (alpha > 0.0) {
      vec3 a = getSheetPos(uTileA, q);
      vec3 b = getSheetPos(uTileB, q);
      // If only one of the frames has a position here, it's used for both.
      a = a.z > 0.0 ? a : b;
      b = b.z > 0.0 ? b : a;

      // Usually, the same part of the paper is visible in both baked frames and has just
      // moved a bit. Else it's another fold, and we have to cross-fade.
      vec4 color = getWindowColor(mix(a.xy, b.xy, uTileMix));
      float fade = smoothstep(0.03, 0.08, distance(a.xy, b.xy));
      if (fade > 0.0) {
        color =
          mix(color, mix(getWindowColor(a.xy), getWindowColor(b.xy), uTileMix), fade);
      }

      // The back of the paper has a plain color. Its border is antialiased.
      float front = clamp(light.z * ppt + 0.5, 0.0, 1.0);
      color.rgb   = mix(uBackColor.rgb, color.rgb, front);

      // Apply the light in linear space. The last part is a slight sheen, else there are
      // no creases visible on black windows.
      vec3 linear = pow(color.rgb, vec3(2.2)) * light.x;
      linear += 0.05 * pow(clamp(light.x - 0.55, 0.0, 1.0), 1.5);
      linear    = pow(clamp(linear, 0.0, 1.0), vec3(1.0 / 2.2));
      color.rgb = mix(color.rgb, linear, lit);

      // No sheet position is stored where only the back of the paper is visible.
      color.a = a.z > 0.0 ? color.a * alpha : alpha * (1.0 - front);
      oColor  = alphaOver(oColor, color);
    }
  }

  // Exactly the original window at rest, including any shadow around it.
  if (uCrumple < 0.01) {
    vec4 rest = vec4(0.0);
    vec2 pos  = px - uTexRect.xy;
    if (pos.x >= 0.0 && pos.y >= 0.0 && pos.x <= uTexRect.z && pos.y <= uTexRect.w) {
      rest = getActorColor(px);
    }
    float t   = smoothstep(0.0, 0.01, uCrumple);
    float sum = mix(rest.a, oColor.a, t);
    oColor.rgb =
      sum > 0.0 ? mix(rest.rgb * rest.a, oColor.rgb * oColor.a, t) / sum : vec3(0.0);
    oColor.a = sum;
  }

  setOutputColor(oColor);
}
