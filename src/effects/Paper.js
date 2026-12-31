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

'use strict';

import * as utils from '../utils.js';

// We import some modules only in the Shell process as they are not available in the
// preferences process. They are used only in the creator function of the ShaderFactory
// which is only called within GNOME Shell's process.
const ShaderFactory = await utils.importInShellOnly('./ShaderFactory.js');
const Cogl          = await utils.importInShellOnly('gi://Cogl');
const St            = await utils.importInShellOnly('gi://St');

const _ = await utils.importGettext();

//////////////////////////////////////////////////////////////////////////////////////////
// Paper: the window is a sheet of paper which gets crumpled into a ball. The ball is   //
// tossed up a bit and falls off the bottom of the screen. Opening plays it backwards.  //
//                                                                                      //
// The crumpling is a simulation which has been baked into two images (paper-uv.png and //
// paper-light.jpg), see resources/shaders/paper.frag. It's mirrored at random, so there//
// are four different looks.                                                            //
//////////////////////////////////////////////////////////////////////////////////////////

// The parts of the animation, as fractions of the total time. The crumpling and the fall
// overlap, so that it looks like one movement: the paper is about 90% crumpled when the
// ball starts to move. For opening windows, it starts to unfold just before the ball
// arrives.
const CRUMPLE_END = 0.66;  // The ball is finished ...
const FALL_START  = 0.55;  // ... and has already started to move.

const BALL_RADIUS = 0.36;  // Upper bound of the ball's size (+ shadow), in sheet units.
const FALL_ANGLE  = -1.1;  // How far the ball rotates while falling, in radians.

// How high the ball is tossed before it falls: relative to the ball's size (in sheet
// units), but never more than this many logical pixels.
const TOSS_HEIGHT     = 0.07;
const TOSS_HEIGHT_MAX = 45;

// The bounding box of the sheet in each baked frame: center x, center y, half width, half
// height. In sheet units, the flat sheet is 1.6 x 1.0 large.
// Each tile of the baked images only covers this box, so that the resolution is not
// wasted on empty space once the paper is crumpled. The values belong to the images: if
// these are baked again, the table has to be replaced as well.
const BOXES = [
  [0.0000, 0.0000, 0.8982, 0.5614],  [-0.0029, 0.0003, 0.8954, 0.5614],
  [-0.0120, 0.0007, 0.8859, 0.5618], [-0.0307, 0.0029, 0.8640, 0.5612],
  [-0.0503, 0.0064, 0.8406, 0.5609], [-0.0533, 0.0100, 0.8238, 0.5609],
  [-0.0507, 0.0123, 0.7987, 0.5606], [-0.0437, 0.0143, 0.7800, 0.5605],
  [-0.0306, 0.0163, 0.7645, 0.5609], [-0.0192, 0.0181, 0.7460, 0.5616],
  [-0.0121, 0.0202, 0.7225, 0.5624], [-0.0082, 0.0222, 0.6966, 0.5623],
  [-0.0050, 0.0233, 0.6709, 0.5619], [-0.0016, 0.0237, 0.6456, 0.5612],
  [0.0009, 0.0230, 0.6185, 0.5602],  [0.0031, 0.0228, 0.5907, 0.5596],
  [0.0040, 0.0226, 0.5619, 0.5589],  [0.0056, 0.0221, 0.5357, 0.5571],
  [0.0062, 0.0213, 0.5067, 0.5534],  [0.0080, 0.0178, 0.4774, 0.5436],
  [0.0024, 0.0168, 0.4577, 0.5303],  [-0.0010, 0.0152, 0.4429, 0.5189],
  [-0.0024, 0.0151, 0.4300, 0.5109], [-0.0026, 0.0114, 0.4174, 0.5017],
  [-0.0051, 0.0097, 0.4039, 0.4882], [-0.0081, 0.0103, 0.3908, 0.4711],
  [-0.0060, 0.0095, 0.3756, 0.4542], [-0.0040, 0.0072, 0.3619, 0.4429],
  [-0.0015, 0.0106, 0.3508, 0.4242], [-0.0011, 0.0212, 0.3397, 0.3974],
  [-0.0033, 0.0178, 0.3316, 0.3879], [-0.0059, 0.0200, 0.3251, 0.3716],
  [-0.0069, 0.0286, 0.3193, 0.3481], [-0.0059, 0.0309, 0.3152, 0.3319],
  [-0.0050, 0.0287, 0.3118, 0.3214], [-0.0043, 0.0276, 0.3072, 0.3102],
  [-0.0038, 0.0271, 0.3035, 0.3005], [-0.0048, 0.0261, 0.3003, 0.2865],
  [-0.0038, 0.0280, 0.2937, 0.2777], [-0.0050, 0.0236, 0.2874, 0.2750],
  [-0.0061, 0.0204, 0.2814, 0.2713], [-0.0071, 0.0142, 0.2756, 0.2729],
  [-0.0054, 0.0111, 0.2726, 0.2714], [-0.0053, 0.0102, 0.2692, 0.2695],
  [-0.0067, 0.0095, 0.2673, 0.2693], [-0.0069, 0.0096, 0.2671, 0.2692],
  [-0.0071, 0.0098, 0.2669, 0.2691], [-0.0072, 0.0100, 0.2669, 0.2690]
];

// These two do the same as their GLSL counterparts.
function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

// Returns either 1 or -1.
function randomSign() {
  return Math.random() < 0.5 ? 1 : -1;
}

// Where the visible window is inside its actor: x, y, width, height.
function getFrameInActor(actor) {
  const f = actor.meta_window.get_frame_rect();
  return [f.x - actor.x, f.y - actor.y, f.width, f.height];
}

// Where the window is drawn on the stage. The actor is scaled around `pivot` (in the
// actor's coordinates) to get a larger canvas (see getActorScale()), and this point is at
// `pivotY` on the stage. In the overview, not the actor but a clone of it is visible,
// somewhere else and `scaling` times as large. This clone is scaled around the center of
// the preview.
function getPlacement(actor) {
  const container = actor._bmwOverviewCloneContainer;

  if (container) {
    // The bounding box is the window's frame in stage coordinates, the extents are where
    // the preview is currently drawn. The container may already be scaled up for the
    // animation. This is no part of the preview's size, so it's divided out.
    const box     = container.layout_manager.bounding_box;
    const extents = container.get_transformed_extents();
    const scaling = extents.size.height / container.scale_y / (box.y2 - box.y1);

    // The preview may not have been laid out yet.
    if (scaling > 0.05 && scaling < Infinity) {
      return {
        pivot: [(box.x1 + box.x2) / 2 - actor.x, (box.y1 + box.y2) / 2 - actor.y],
        pivotY: extents.origin.y + extents.size.height / 2,
        scaling
      };
    }
  }

  return {
    pivot: [actor.width / 2, actor.height / 2],
    pivotY: actor.y + actor.height / 2,
    scaling: 1
  };
}

// Where the window's texture is, relative to its actor: x, y, width, height. Usually,
// it's just the actor and Clutter's padding, but some windows draw something outside of
// it.
function getTextureRect(shader, actor) {
  let [x, y, w, h] = [0, 0, actor.width, actor.height];

  // The paint volume contains everything the actor draws. If it's not available, we
  // assume that nothing is drawn outside of the actor.
  const volume = actor.get_paint_volume?.();
  if (volume) {
    const origin = volume.get_origin();
    [x, y, w, h] = [origin.x, origin.y, volume.get_width(), volume.get_height()];
  }

  const rect = shader.getTextureRect(w, h, 'enlarged') || [0, 0, w, h];
  return [x + rect[0], y + rect[1], rect[2], rect[3]];
}

// How many stage pixels make up one logical pixel. On X11, the stage is in physical
// pixels, so this is the UI scale. On Wayland, the stage is usually logical and the
// actor's resource scale cancels the UI scale out.
function getUiScale(actor) {
  const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
  return Math.max(1, uiScale / actor.get_resource_scale());
}

// The position of the ball if it's tossed: it rises by `height`, and has fallen by
// `distance` (relative to the start) once t is 1. This is a single arc with constant
// gravity.
// The height is (distance + speed) * t^2 - speed * t, with positive values pointing down.
// The initial speed is chosen so that the highest point of this parabola is at -height.
function getArc(height, distance, t) {
  const speed = 2 * (height + Math.sqrt(Math.max(0, height * (height + distance))));
  return ((distance + speed) * t - speed) * t;
}

// The effect class can be used to get some metadata (like the effect's name or supported
// GNOME Shell versions), to initialize the respective page of the settings dialog, as
// well as to create the actual shader for the effect.
export default class Effect {

  // The constructor creates a ShaderFactory which will be used by extension.js to create
  // shader instances for this effect. The shaders will be automagically created using the
  // GLSL file in resources/shaders/<nick>.glsl. The callback will be called for each
  // newly created shader instance.
  constructor() {
    this.shaderFactory = new ShaderFactory(Effect.getNick(), (shader) => {
      // The baked images are loaded in the first call and shared by all shaders.
      if (!this._uvTexture) {
        this._uvTexture    = utils.getImageResource('/img/paper-uv.png');
        this._lightTexture = utils.getImageResource('/img/paper-light.jpg');
      }

      // Store uniform locations of newly created shaders.
      shader._uUvTexture    = shader.get_uniform_location('uUvTexture');
      shader._uLightTexture = shader.get_uniform_location('uLightTexture');
      shader._uBackColor    = shader.get_uniform_location('uBackColor');
      shader._uActorScale   = shader.get_uniform_location('uActorScale');
      shader._uPivot        = shader.get_uniform_location('uPivot');
      shader._uFrameRect    = shader.get_uniform_location('uFrameRect');
      shader._uCenter       = shader.get_uniform_location('uCenter');
      shader._uSheetScale   = shader.get_uniform_location('uSheetScale');
      shader._uAngle        = shader.get_uniform_location('uAngle');
      shader._uMirror       = shader.get_uniform_location('uMirror');
      shader._uCrumple      = shader.get_uniform_location('uCrumple');
      shader._uTileA        = shader.get_uniform_location('uTileA');
      shader._uTileB        = shader.get_uniform_location('uTileB');
      shader._uTileMix      = shader.get_uniform_location('uTileMix');
      shader._uBox          = shader.get_uniform_location('uBox');

      // Write all uniform values at the start of each animation.
      shader.connect(
        'begin-animation', (shader, settings, forOpening, testMode, actor) => {
          // The crumpling can be mirrored along both axes, so there are four different
          // looks.
          const mirror = testMode ? [1, 1] : [randomSign(), randomSign()];

          // clang-format off
        shader.set_uniform_float(shader._uBackColor,  4, utils.parseColor(settings.get_string('paper-back-color')));
        shader.set_uniform_float(shader._uMirror,     2, mirror);
        shader.set_uniform_float(shader._uActorScale, 2, [actor.scale_x, actor.scale_y]);
          // clang-format on

          // A closing window's geometry is read only once, as Mutter may change it while
          // the window is being removed. An opening window may still be moved or resized.
          shader._paperActor   = actor;
          shader._paperOpening = forOpening;
          shader._paperAngle   = FALL_ANGLE * mirror[0];
          shader._paperToss    = TOSS_HEIGHT_MAX * getUiScale(actor);
          shader._paperGeo     = this._getGeometry(actor);
        });

      shader.connect('update-animation', (shader, progress) => {
        this._update(shader, progress);
      });

      shader.connect('end-animation', (shader) => {
        shader._paperActor = null;
      });
    });
  }

  // The point around which the window's actor is scaled, the visible window in the actor
  // and how far the ball has to fall until it's off the screen.
  _getGeometry(actor) {
    const [x, y, w, h]             = getFrameInActor(actor);
    const {pivot, pivotY, scaling} = getPlacement(actor);
    // The ball gets the same size as if the window had the proportions of the baked
    // sheet, but the same area. All distances are in the window's pixels. In the
    // overview, these are smaller than the pixels of the stage.
    const ballScale = Math.sqrt(w / 1.6 * h);
    const toBottom  = (global.stage.height - pivotY) / scaling;
    return {
      pivot,
      frame: [x, y, w, h],
      ballScale,
      fall: toBottom + pivot[1] - (y + h / 2) + BALL_RADIUS * ballScale
    };
  }

  // Called once a frame. For opening windows, everything runs backwards: the ball is
  // thrown up from below the screen and unfolds.
  _update(shader, progress) {
    if (!shader._paperActor) return;

    if (shader._paperOpening) {
      shader._paperGeo = this._getGeometry(shader._paperActor);
    }
    const geo = shader._paperGeo;

    // t is the time since the window started to close. The crumpling starts and ends a
    // bit slower, but mostly it's linear. Easing it completely would look like two
    // separate movements, as the ball starts to fall before the crumpling is finished.
    const t       = shader._paperOpening ? 1 - progress : progress;
    const u       = Math.min(1, t / CRUMPLE_END);
    const crumple = mix(u, smoothstep(0, 1, u), 0.75);
    const fall    = Math.max(0, (t - FALL_START) / (1 - FALL_START));

    // The two baked frames to blend.
    const pos     = crumple * (BOXES.length - 1);
    const tile    = Math.min(BOXES.length - 2, Math.floor(pos));
    const tileMix = pos - tile;
    const box     = BOXES[tile].map((v, i) => mix(v, BOXES[tile + 1][i], tileMix));

    // The sheet has the window's shape in the beginning, but the ball should be round.
    const [x, y, w, h] = geo.frame;
    const round        = smoothstep(0.1, 0.8, crumple);
    const scale = [mix(w / 1.6, geo.ballScale, round), mix(h, geo.ballScale, round)];

    const center = [x + w / 2, y + h / 2];
    const angle  = shader._paperAngle * fall;

    // The ball is tossed up a bit and then falls off the screen.
    const height = Math.min(shader._paperToss, TOSS_HEIGHT * geo.ballScale);
    center[1] += getArc(height, geo.fall, fall);

    // clang-format off
    shader.set_uniform_float(shader._uTexRect,    4, getTextureRect(shader, shader._paperActor));
    shader.set_uniform_float(shader._uPivot,      2, geo.pivot);
    shader.set_uniform_float(shader._uFrameRect,  4, geo.frame);
    shader.set_uniform_float(shader._uCenter,     2, center);
    shader.set_uniform_float(shader._uSheetScale, 2, scale);
    shader.set_uniform_float(shader._uAngle,      1, [angle]);
    shader.set_uniform_float(shader._uCrumple,    1, [crumple]);
    shader.set_uniform_float(shader._uTileA,      1, [tile]);
    shader.set_uniform_float(shader._uTileB,      1, [tile + 1]);
    shader.set_uniform_float(shader._uTileMix,    1, [tileMix]);
    shader.set_uniform_float(shader._uBox,        4, box);
    // clang-format on

    const pipeline          = shader.get_pipeline();
    const {LINEAR, NEAREST} = Cogl.PipelineFilter;
    const CLAMP             = Cogl.PipelineWrapMode.CLAMP_TO_EDGE;

    // Layer 0 is the window itself.
    pipeline.set_layer_filters(0, LINEAR, LINEAR);

    // The bits of the sheet positions must not be interpolated.
    pipeline.set_layer_texture(1, this._uvTexture.get_texture());
    pipeline.set_layer_filters(1, NEAREST, NEAREST);
    pipeline.set_layer_wrap_mode(1, CLAMP);
    shader.setUniform1i(shader._uUvTexture, 1);

    // The brightness and the distances are smooth, so these can be interpolated.
    pipeline.set_layer_texture(2, this._lightTexture.get_texture());
    pipeline.set_layer_filters(2, LINEAR, LINEAR);
    pipeline.set_layer_wrap_mode(2, CLAMP);
    shader.setUniform1i(shader._uLightTexture, 2);
  }

  // ---------------------------------------------------------------------------- metadata

  // This effect is only available on GNOME Shell 40+.
  static getMinShellVersion() {
    return [40, 0];
  }

  // This will be called in various places where a unique identifier for this effect is
  // required. It should match the prefix of the settings keys which store whether the
  // effect is enabled currently (e.g. '*-enable-effect'), and its animation time
  // (e.g. '*-animation-time').
  static getNick() {
    return 'paper';
  }

  // This will be shown in the sidebar of the preferences dialog as well as in the
  // drop-down menus where the user can choose the effect.
  static getLabel() {
    return _('Paper');
  }

  // -------------------------------------------------------------------- API for prefs.js

  // This is called by the preferences dialog whenever a new effect profile is loaded. It
  // binds all user interface elements to the respective settings keys of the profile.
  static bindPreferences(dialog) {
    dialog.bindAdjustment('paper-animation-time');
    dialog.bindColorButton('paper-back-color');
  }

  // ---------------------------------------------------------------- API for extension.js

  // The getActorScale() is called from extension.js to adjust the actor's size during the
  // animation. This is useful if the effect requires drawing something beyond the usual
  // bounds of the actor. This only works for GNOME 3.38+.
  static getActorScale(settings, forOpening, actor) {
    // The ball falls off the screen, wherever the window is.
    const height = global.stage.height / getPlacement(actor).scaling;
    return {x: 1.5, y: 2.0 * Math.max(1.0, height / actor.height)};
  }
}
