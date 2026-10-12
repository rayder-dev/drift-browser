// "Drift": a bird glides to the right, a tap lifts it and it settles by itself;
// clouds come the other way with a gap to fly through, stars hang between them,
// and the sky goes from day to dusk to night to a night of rain as the score
// grows. For the "no connection" page, where there is nothing else to do.
//
// Two halves in one file. The *logic* (a world, one step of it, the rules)
// touches nothing of the page and is what the tests run. The *drawing*, sound
// and input start only where there is a canvas called `game`, so loading this
// anywhere else (the tests, a page without the game) just defines the logic.
//
// Self-contained on purpose: the page it goes into has no network, no
// bridge and no stylesheet but its own.
(function (root) {
  'use strict';

  // ---- the rules ---------------------------------------------------------
  var WIDTH = 520;
  var HEIGHT = 180;
  var PLANE_X = 118;
  var RADIUS = 9;
  var PIPE_WIDTH = 52;
  var PIPE_SPACING = 214;
  var STAR_RADIUS = 8;
  /** What a collected star is worth in points (a cloud passed is worth one). */
  var STAR_POINTS = 2;
  // Soft on purpose: a tap sets the climb, gravity pulls it back, and a cap on
  // the fall keeps the bird gliding rather than dropping.
  var GRAVITY = 780;
  var LIFT = -255;
  var MAX_FALL = 310;

  function seeded(seed) {
    return function () {
      seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Gaps narrow and the wind picks up as clouds are passed, up to a limit. */
  function gapFor(score) {
    return Math.max(64, 94 - score * 1.2);
  }
  function speedFor(score) {
    return Math.min(300, 140 + score * 5);
  }

  /** The sky for a number of clouds passed: 0 day, 1 dusk, 2 night, 3 night
   * with rain. A new one every ten clouds. */
  function stageFor(score) {
    return Math.max(0, Math.min(3, Math.floor(score / 10)));
  }

  /** A number from 0 to 1 that depends on nothing but its two arguments, so a
   * cloud or a star looks and sits the same on every frame without anything
   * having to be stored (and without drawing on the game's own random numbers,
   * which would move every gap that comes after). */
  function hash(id, k) {
    var x = Math.sin(id * 12.9898 + k * 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  function createWorld(seed) {
    return {
      y: HEIGHT / 2,
      vy: 0,
      score: 0,
      stars: 0,
      points: 0,
      time: 0,
      pipes: [],
      bonuses: [],
      alive: true,
      random: seeded(seed == null ? Date.now() : seed),
      lastGapY: HEIGHT / 2,
      nextId: 1,
    };
  }

  function spawn(world) {
    var gap = gapFor(world.score);
    var margin = gap / 2 + 16;
    var wanted = margin + world.random() * (HEIGHT - 2 * margin);
    // Never further from the last gap than a few taps can climb or settle.
    var near = Math.max(world.lastGapY - 70, Math.min(world.lastGapY + 70, wanted));
    var gapY = Math.max(margin, Math.min(HEIGHT - margin, near));
    var last = world.pipes[world.pipes.length - 1];
    var id = world.nextId++;
    var x = last ? last.x + PIPE_SPACING : WIDTH + 40;
    // A star hangs between this cloud and the last about half the time, on the
    // line between their gaps: where the bird is going to be anyway, so taking
    // it is a matter of care and not of detour. Placed by `hash`, not by the
    // game's random numbers, so the clouds are where they always were.
    if (last && hash(id, 31) < 0.55) {
      var y = (world.lastGapY + gapY) / 2 + (hash(id, 37) - 0.5) * 24;
      world.bonuses.push({
        x: last.x + PIPE_WIDTH / 2 + PIPE_SPACING / 2,
        y: Math.max(STAR_RADIUS + 8, Math.min(HEIGHT - STAR_RADIUS - 8, y)),
        taken: false,
      });
    }
    world.lastGapY = gapY;
    world.pipes.push({ id: id, x: x, gapY: gapY, gap: gap, passed: false });
  }

  /** Advances the world by `dt` seconds; `tap` is whether a lift was asked for. */
  function step(world, dt, tap) {
    if (!world.alive) return world;
    world.time += dt;
    if (tap) world.vy = LIFT;
    world.vy = Math.min(world.vy + GRAVITY * dt, MAX_FALL);
    world.y += world.vy * dt;

    // The ceiling is a ceiling, not a wall of death: the bird rides along it.
    if (world.y < RADIUS) {
      world.y = RADIUS;
      if (world.vy < 0) world.vy = 0;
    }
    if (world.y > HEIGHT - RADIUS) {
      world.y = HEIGHT - RADIUS;
      world.alive = false;
      return world;
    }

    var speed = speedFor(world.score);
    for (var i = 0; i < world.pipes.length; i++) world.pipes[i].x -= speed * dt;
    for (var b = 0; b < world.bonuses.length; b++) world.bonuses[b].x -= speed * dt;
    while (world.pipes.length && world.pipes[0].x + PIPE_WIDTH < -4) world.pipes.shift();
    while (world.bonuses.length && world.bonuses[0].x < -STAR_RADIUS * 2) world.bonuses.shift();
    while (!world.pipes.length || world.pipes[world.pipes.length - 1].x < WIDTH + 20) spawn(world);

    // Stars are taken by touching them; the bird's own size counts, a little.
    for (var s = 0; s < world.bonuses.length; s++) {
      var star = world.bonuses[s];
      if (star.taken) continue;
      var dx = PLANE_X - star.x;
      var dy = world.y - star.y;
      var reach = RADIUS + STAR_RADIUS;
      if (dx * dx + dy * dy < reach * reach) {
        star.taken = true;
        world.stars += 1;
        world.lastStar = { x: star.x, y: star.y };
      }
    }

    var half = RADIUS - 2; // a little forgiving: the wing tips are not solid
    for (var j = 0; j < world.pipes.length; j++) {
      var p = world.pipes[j];
      if (!p.passed && p.x + PIPE_WIDTH < PLANE_X - RADIUS) {
        p.passed = true;
        world.score += 1;
      }
      var overlapsX = PLANE_X + half > p.x && PLANE_X - half < p.x + PIPE_WIDTH;
      if (overlapsX && (world.y - half < p.gapY - p.gap / 2 || world.y + half > p.gapY + p.gap / 2)) {
        world.alive = false;
        world.points = world.score + STAR_POINTS * world.stars;
        return world;
      }
    }
    world.points = world.score + STAR_POINTS * world.stars;
    return world;
  }

  /** How far the nose is tipped: up while climbing, down while it settles. */
  function tilt(world) {
    return Math.max(-0.45, Math.min(0.8, world.vy / 420));
  }

  /** A player that holds the bird level with the next gap – used to check the
   * game can be played at all. */
  function autopilot(world) {
    var target = HEIGHT / 2;
    for (var i = 0; i < world.pipes.length; i++) {
      if (world.pipes[i].x + PIPE_WIDTH > PLANE_X - RADIUS) {
        target = world.pipes[i].gapY;
        break;
      }
    }
    // A tap lifts by about forty pixels and the bird then settles back, so
    // tapping once it is twenty below the target keeps it swinging around it.
    return world.y > target + 20;
  }

  /**
   * The bumps along the sides of one cloud column, from its free end towards
   * the wall: where each sits (`d`, the distance from the free end), on which
   * side, and how big. Pure, so every cloud keeps its own outline.
   */
  function cloudBumps(id, length, width) {
    var bumps = [];
    var d = width * 0.7;
    var k = 0;
    while (d < length + 12) {
      for (var side = -1; side <= 1; side += 2) {
        var r = width * (0.17 + 0.16 * hash(id, k * 2 + (side > 0 ? 1 : 0)));
        bumps.push({ side: side, d: d + (hash(id, k * 5 + 3) - 0.5) * 10, r: r, inset: width * 0.06 * hash(id, k * 7 + 1) });
      }
      d += width * (0.42 + 0.3 * hash(id, k * 3 + 9));
      k += 1;
    }
    return bumps;
  }

  root.DriftGameLogic = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    PLANE_X: PLANE_X,
    RADIUS: RADIUS,
    PIPE_WIDTH: PIPE_WIDTH,
    STAR_RADIUS: STAR_RADIUS,
    STAR_POINTS: STAR_POINTS,
    createWorld: createWorld,
    step: step,
    tilt: tilt,
    autopilot: autopilot,
    gapFor: gapFor,
    speedFor: speedFor,
    stageFor: stageFor,
    cloudBumps: cloudBumps,
  };

  // ---- the picture, the sound and the controls -----------------------------------
  var canvas = root.document && root.document.getElementById && root.document.getElementById('game');
  if (!canvas || !canvas.getContext) return;
  var doc = root.document;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var dpr = Math.max(1, Math.min(2, root.devicePixelRatio || 1));
  canvas.width = Math.round(WIDTH * dpr);
  canvas.height = Math.round(HEIGHT * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  var style = root.getComputedStyle(doc.documentElement);
  function colour(name, fallback) {
    return style.getPropertyValue(name).trim() || fallback;
  }
  var ACCENT = colour('--accent', '#6c87f5');
  var FG = colour('--fg', '#ecedef');
  var MUTED = colour('--muted', '#9ba0aa');
  var BG = colour('--bg', '#17181c');
  var AMBER = '#f5a524';

  var hint = canvas.getAttribute('data-hint') || '';
  var overText = canvas.getAttribute('data-over') || '';
  var bestLabel = canvas.getAttribute('data-best') || 'Best';
  var calm = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Two things are kept for the next time the page is shown, and this page has
  // no storage of its own (it is refused one): the best score and whether sound
  // is on. The browser holds them, writes them into the page when it is shown
  // (`data-saved-best`, `data-sound`), and takes a change by being asked for an
  // address that goes nowhere, which it reads off and does not follow.
  var KEY = 'drift.offlineGame.best';
  var REPORT = 'https://drift-game-best.invalid/?';
  var best = parseInt(canvas.getAttribute('data-saved-best'), 10) || 0;
  try {
    best = Math.max(best, parseInt(root.localStorage.getItem(KEY), 10) || 0);
  } catch (e) {
    /* refused: the browser's copy is the one that counts */
  }
  function report(query) {
    try {
      root.location.href = REPORT + query;
    } catch (e) {
      /* nothing to do: it lasts as long as the page */
    }
  }
  function saveBest() {
    try {
      root.localStorage.setItem(KEY, String(best));
    } catch (e) {
      /* the report below is what keeps it */
    }
    report('best=' + best);
  }

  // ---- sound ----------------------------------------------------------------
  // Off until asked for: a page that has just failed to load should not be
  // the one that makes a noise. Everything is made on the spot, with no files.
  var soundOn = canvas.getAttribute('data-sound') === '1';
  var audio = null;
  function context() {
    if (audio) return audio;
    var Audio = root.AudioContext || root.webkitAudioContext;
    if (!Audio) return null;
    try {
      audio = new Audio();
    } catch (e) {
      audio = null;
    }
    return audio;
  }
  function tone(from, to, seconds, type, volume, delay) {
    if (!soundOn) return;
    var c = context();
    if (!c) return;
    try {
      var t = c.currentTime + (delay || 0);
      var osc = c.createOscillator();
      var gain = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(from, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(to, 30), t + seconds);
      gain.gain.setValueAtTime(volume, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(t);
      osc.stop(t + seconds + 0.03);
    } catch (e) {
      /* a sound that does not play is no loss */
    }
  }
  function thud(seconds, volume) {
    if (!soundOn) return;
    var c = context();
    if (!c) return;
    try {
      var length = Math.floor(c.sampleRate * seconds);
      var buffer = c.createBuffer(1, length, c.sampleRate);
      var data = buffer.getChannelData(0);
      for (var i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
      var source = c.createBufferSource();
      var filter = c.createBiquadFilter();
      var gain = c.createGain();
      source.buffer = buffer;
      filter.type = 'lowpass';
      filter.frequency.value = 420;
      gain.gain.value = volume;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(c.destination);
      source.start();
    } catch (e) {
      /* see above */
    }
  }
  var sounds = {
    flap: function () {
      tone(520, 260, 0.08, 'triangle', 0.045);
    },
    star: function () {
      tone(880, 1320, 0.12, 'sine', 0.06);
      tone(1320, 1760, 0.16, 'sine', 0.05, 0.09);
    },
    sky: function () {
      tone(660, 660, 0.14, 'sine', 0.04);
      tone(830, 830, 0.14, 'sine', 0.04, 0.1);
      tone(990, 990, 0.2, 'sine', 0.04, 0.2);
    },
    crash: function () {
      thud(0.38, 0.22);
      tone(170, 45, 0.32, 'sawtooth', 0.05);
    },
  };

  // ---- state -----------------------------------------------------------------
  var mode = 'idle'; // 'idle' | 'run' | 'dead'
  var world = createWorld();
  var wantTap = false;
  var last = 0;
  var diedAt = 0;
  var shownAngle = 0; // the nose angle as drawn, eased towards `tilt`
  var lastFlapAt = -1; // world time of the last wingbeat
  var stage = 0;
  var starsSeen = 0;
  // How far into dusk, night and rain the sky is: eased towards what the
  // stage asks for, so a change of sky is a fade and not a cut.
  var sky = { dusk: 0, night: 0, rain: 0 };
  var streaks = [];
  for (var s = 0; s < 7; s++) streaks.push({ x: Math.random() * WIDTH, y: 10 + Math.random() * (HEIGHT - 20), len: 18 + Math.random() * 30 });
  // Far-off clouds, slow and faint, for depth.
  var far = [];
  for (var f = 0; f < 5; f++) far.push({ x: (f + Math.random()) * (WIDTH / 4), y: 18 + Math.random() * (HEIGHT - 60), r: 14 + Math.random() * 16 });
  // Stars of the night sky, and rain: fixed in number, moved and reused.
  var night = [];
  for (var n = 0; n < 26; n++) night.push({ x: Math.random() * WIDTH, y: Math.random() * (HEIGHT - 30), r: 0.9 + Math.random() * 1.4, tw: 1.5 + Math.random() * 3, ph: Math.random() * 6.28 });
  var rain = [];
  for (var q = 0; q < 38; q++) rain.push({ x: Math.random() * WIDTH, y: Math.random() * HEIGHT, len: 8 + Math.random() * 10, v: 320 + Math.random() * 180 });
  // Sparks from a star taken.
  var sparks = [];

  // The bird can be a picture of the person's own (see `data-sprite`): a PNG
  // facing right, one frame, or two side by side – wings up, wings down.
  var sprite = null;
  var spriteFrames = 1;
  var spriteSource = canvas.getAttribute('data-sprite');
  if (spriteSource && root.Image) {
    var image = new root.Image();
    image.onload = function () {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        spriteFrames = image.naturalWidth / image.naturalHeight >= 1.6 ? 2 : 1;
        sprite = image;
        if (mode !== 'run') draw();
      }
    };
    image.src = spriteSource;
  }

  /** One cloud column: a wall of cloud with a rounded free end and bumps down
   * its sides, drawn as a single shape so the overlaps do not show. `edge` is
   * the free end at the gap, `wall` the side it grows from. */
  function cloudColumn(p, edge, wall) {
    var hangs = wall < edge;
    var dir = hangs ? 1 : -1; // from the wall towards the free end
    var length = Math.abs(edge - wall);
    if (length <= 2) return;
    var x = p.x;
    var w = PIPE_WIDTH;
    var capR = Math.min(w * 0.42, length);

    function shape(grow) {
      ctx.beginPath();
      // The core, from beyond the wall to where the rounded end begins: narrow,
      // only there to fill what the puffs leave between them.
      var bodyEnd = edge - dir * capR;
      ctx.rect(x + w * 0.16 - grow, Math.min(wall - dir * 8, bodyEnd), w * 0.68 + 2 * grow, Math.abs(bodyEnd - (wall - dir * 8)));
      // A chain of large puffs down the whole length, each a little off the
      // line of the last, which is what makes the edges scalloped.
      var pd = capR * 1.1;
      var pk = 0;
      while (pd < length + w * 0.4) {
        var px = x + w / 2 + (hash(p.id, pk * 11 + 4) - 0.5) * w * 0.26;
        var pr = w * (0.47 + 0.1 * hash(p.id, pk * 13 + 6)) + grow;
        var py = edge - dir * pd;
        if ((py - wall) * dir >= -8) {
          ctx.moveTo(px + pr, py);
          ctx.arc(px, py, pr, 0, Math.PI * 2);
        }
        pd += w * (0.46 + 0.14 * hash(p.id, pk * 17 + 2));
        pk += 1;
      }
      // The rounded free end: three overlapping puffs, the middle one largest.
      var caps = [[0.2, 0.3], [0.5, 0.42], [0.8, 0.3]];
      for (var i = 0; i < caps.length; i++) {
        var r = w * caps[i][1] + grow;
        var cy = edge - dir * (w * caps[i][1]);
        ctx.moveTo(x + w * caps[i][0] + r, cy);
        ctx.arc(x + w * caps[i][0], cy, r, 0, Math.PI * 2);
      }
      // Bumps down both sides, each cloud its own.
      var bumps = cloudBumps(p.id, length, w);
      for (var j = 0; j < bumps.length; j++) {
        var b = bumps[j];
        var bx = b.side < 0 ? x + b.inset : x + w - b.inset;
        var by = edge - dir * b.d;
        if ((by - wall) * dir < -8) continue; // beyond the wall
        ctx.moveTo(bx + b.r + grow, by);
        ctx.arc(bx, by, b.r + grow, 0, Math.PI * 2);
      }
    }

    // A soft glow in the accent colour round the whole shape, then its body.
    ctx.save();
    ctx.shadowColor = ACCENT;
    ctx.shadowBlur = 9;
    shape(0);
    ctx.globalAlpha = 0.26;
    ctx.fillStyle = FG;
    ctx.fill();
    ctx.restore();
    // The lit side: a narrower copy, shifted towards the top left.
    ctx.save();
    ctx.translate(-2.5, -2);
    shape(-6);
    ctx.globalAlpha = 0.13;
    ctx.fillStyle = FG;
    ctx.fill();
    ctx.restore();
  }

  function drawStar(cx, cy, turn, scale) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(turn);
    ctx.scale(scale, scale);
    ctx.shadowColor = AMBER;
    ctx.shadowBlur = 10;
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var r = i % 2 === 0 ? STAR_RADIUS : STAR_RADIUS * 0.45;
      var a = (Math.PI / 5) * i - Math.PI / 2;
      if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(-1.5, -1.5, 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawBirdVector(flap, dead) {
    ctx.shadowColor = ACCENT;
    ctx.shadowBlur = dead ? 0 : 10;
    // Tail: two feathers.
    ctx.fillStyle = ACCENT;
    ctx.beginPath();
    ctx.moveTo(-9, 1);
    ctx.lineTo(-19, -4);
    ctx.lineTo(-16, 1);
    ctx.lineTo(-19, 6);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    // The far wing, behind the body.
    ctx.globalAlpha = (dead ? 0.6 : 1) * 0.55;
    ctx.beginPath();
    ctx.moveTo(-2, -2);
    ctx.quadraticCurveTo(-7, -2 - 12 * flap, -15, -3 - 7 * flap);
    ctx.quadraticCurveTo(-9, -1, -2, 2);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = dead ? 0.6 : 1;
    // Body and head.
    ctx.fillStyle = FG;
    ctx.beginPath();
    ctx.ellipse(0, 1, 11.5, 7.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(8, -3.5, 5.6, 0, Math.PI * 2);
    ctx.fill();
    // A little shade under the belly, so it is round.
    ctx.globalAlpha = (dead ? 0.6 : 1) * 0.22;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(0, 4.5, 9.5, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = dead ? 0.6 : 1;
    // Beak and eye.
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    ctx.moveTo(12.6, -4.6);
    ctx.lineTo(19.5, -2.6);
    ctx.lineTo(12.6, -0.8);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = BG;
    ctx.beginPath();
    ctx.arc(9.6, -4.6, dead ? 0.9 : 1.5, 0, Math.PI * 2);
    ctx.fill();
    // The near wing, in front: it beats while climbing.
    ctx.fillStyle = ACCENT;
    ctx.beginPath();
    ctx.moveTo(-1, -1);
    ctx.quadraticCurveTo(-5, -1 - 15 * flap, -14, -2 - 9 * flap);
    ctx.quadraticCurveTo(-8, 3, 0, 4);
    ctx.closePath();
    ctx.fill();
  }

  function drawBird(y, angle, flap, dead) {
    ctx.save();
    ctx.translate(PLANE_X, y);
    ctx.rotate(angle + (dead ? 1.1 : 0));
    ctx.globalAlpha = dead ? 0.6 : 1;
    if (sprite) {
      // The picture as it is (no glow: its own colours are meant to sit in the
      // scene), and the first frame (wings up) while they beat, the second (wings down) otherwise.
      var frameWidth = sprite.naturalWidth / spriteFrames;
      var height = 44;
      var width = (frameWidth / sprite.naturalHeight) * height;
      var frame = spriteFrames === 2 && flap <= 0.3 ? 1 : 0;
      ctx.drawImage(sprite, frame * frameWidth, 0, frameWidth, sprite.naturalHeight, -width * 0.5, -height * 0.5, width, height);
    } else {
      drawBirdVector(flap, dead);
    }
    ctx.restore();
  }

  function text(value, x, y, size, colourValue, align, weight) {
    ctx.font = (weight || 600) + ' ' + size + 'px system-ui, "Segoe UI", sans-serif';
    ctx.textAlign = align || 'left';
    ctx.fillStyle = colourValue;
    ctx.fillText(value, x, y);
  }

  /** The loudspeaker in the top left corner: a click on it, or M, turns sound
   * on and off. */
  function drawSpeaker() {
    ctx.save();
    ctx.translate(14, 14);
    ctx.globalAlpha = soundOn ? 0.9 : 0.55;
    ctx.strokeStyle = soundOn ? FG : MUTED;
    ctx.fillStyle = soundOn ? FG : MUTED;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -3);
    ctx.lineTo(3, -3);
    ctx.lineTo(7, -6);
    ctx.lineTo(7, 6);
    ctx.lineTo(3, 3);
    ctx.lineTo(0, 3);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    if (soundOn) {
      ctx.arc(8, 0, 4, -0.9, 0.9);
      ctx.moveTo(8 + 7 * Math.cos(-0.9), 7 * Math.sin(-0.9));
      ctx.arc(8, 0, 7, -0.9, 0.9);
    } else {
      ctx.moveTo(10, -3);
      ctx.lineTo(16, 3);
      ctx.moveTo(16, -3);
      ctx.lineTo(10, 3);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawSky(now) {
    // Dusk: a warm glow from below, and a low sun.
    if (sky.dusk > 0.01) {
      var glow = ctx.createLinearGradient(0, HEIGHT, 0, HEIGHT * 0.2);
      glow.addColorStop(0, AMBER);
      glow.addColorStop(1, 'rgba(245,165,36,0)');
      ctx.globalAlpha = 0.2 * sky.dusk;
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      ctx.globalAlpha = 0.28 * sky.dusk;
      ctx.fillStyle = AMBER;
      ctx.beginPath();
      ctx.arc(WIDTH * 0.78, HEIGHT * 0.9, 34, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // Night: a veil, stars that twinkle, a moon.
    if (sky.night > 0.01) {
      ctx.globalAlpha = 0.34 * sky.night;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      ctx.fillStyle = FG;
      for (var i = 0; i < night.length; i++) {
        var st = night[i];
        var twinkle = calm ? 0.7 : 0.45 + 0.45 * Math.sin(now / 1000 * st.tw + st.ph);
        ctx.globalAlpha = twinkle * sky.night * 0.95;
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 0.85 * sky.night;
      ctx.fillStyle = FG;
      ctx.beginPath();
      ctx.arc(WIDTH - 128, 36, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.16 * sky.night;
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.arc(WIDTH - 131, 33, 2.6, 0, Math.PI * 2);
      ctx.arc(WIDTH - 124, 40, 1.8, 0, Math.PI * 2);
      ctx.arc(WIDTH - 125, 31, 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  function drawRain() {
    if (sky.rain < 0.02 || calm) return;
    ctx.strokeStyle = FG;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.2 * sky.rain;
    ctx.beginPath();
    for (var i = 0; i < rain.length; i++) {
      ctx.moveTo(rain[i].x, rain[i].y);
      ctx.lineTo(rain[i].x - rain[i].len * 0.28, rain[i].y + rain[i].len);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function draw(nowOverride) {
    var now = nowOverride == null ? root.performance.now() : nowOverride;
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    drawSky(now);
    if (!calm) {
      // Distant clouds, then streaks of wind.
      ctx.fillStyle = FG;
      ctx.globalAlpha = 0.05;
      for (var n2 = 0; n2 < far.length; n2++) {
        var c = far[n2];
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
        ctx.arc(c.x + c.r * 0.9, c.y + c.r * 0.2, c.r * 0.75, 0, Math.PI * 2);
        ctx.arc(c.x - c.r * 0.9, c.y + c.r * 0.25, c.r * 0.65, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = FG;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.07;
      for (var i = 0; i < streaks.length; i++) {
        ctx.beginPath();
        ctx.moveTo(streaks[i].x, streaks[i].y);
        ctx.lineTo(streaks[i].x + streaks[i].len, streaks[i].y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    for (var j = 0; j < world.pipes.length; j++) {
      var p = world.pipes[j];
      cloudColumn(p, p.gapY - p.gap / 2, 0);
      cloudColumn(p, p.gapY + p.gap / 2, HEIGHT);
    }
    for (var b = 0; b < world.bonuses.length; b++) {
      var star = world.bonuses[b];
      if (star.taken) continue;
      var bob = calm ? 0 : Math.sin(now / 380 + b * 1.7) * 2.2;
      drawStar(star.x, star.y + bob, calm ? 0 : now / 900 + b, 1 + (calm ? 0 : 0.08 * Math.sin(now / 260 + b)));
    }
    for (var k = 0; k < sparks.length; k++) {
      ctx.globalAlpha = Math.max(0, 1 - sparks[k].age);
      ctx.fillStyle = AMBER;
      ctx.beginPath();
      ctx.arc(sparks[k].x, sparks[k].y, 2.2 * (1 - sparks[k].age) + 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Wings beat while the bird climbs and hold out as it settles.
    // One beat per tap, up and back down smoothly, then a glide with the wings
    // held a little up – not a flutter that restarts with the climb.
    var since = world.time - lastFlapAt;
    var flapAmount = mode === 'idle' ? Math.sin(now / 420) * 0.5 : since < 0.34 ? Math.sin((Math.PI * since) / 0.34) : 0.12;
    drawRain();
    if (mode === 'dead') {
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      ctx.globalAlpha = 1;
    }
    drawBird(world.y, mode === 'idle' ? -0.05 : shownAngle, mode === 'dead' ? 0 : flapAmount, mode === 'dead');
    drawSpeaker();
    if (mode !== 'idle') {
      text(String(world.points), WIDTH - 14, 26, 20, FG, 'right', 700);
      if (world.stars > 0) {
        text('★ ' + world.stars, WIDTH - 14, 43, 12, AMBER, 'right', 700);
        if (best > 0) text(bestLabel + ' ' + best, WIDTH - 14, 58, 12, MUTED, 'right', 600);
      } else if (best > 0) {
        text(bestLabel + ' ' + best, WIDTH - 14, 44, 12, MUTED, 'right', 600);
      }
    } else if (best > 0) {
      text(bestLabel + ' ' + best, WIDTH - 14, 24, 12, MUTED, 'right', 600);
    }
    if (mode === 'idle') text(hint, WIDTH / 2, HEIGHT - 16, 13, MUTED, 'center', 600);
    if (mode === 'dead') text(overText, WIDTH / 2, HEIGHT / 2 + 5, 14, FG, 'center', 700);
  }

  function frame(now) {
    if (mode !== 'run') return;
    var dt = Math.min(0.033, (now - last) / 1000);
    last = now;
    var speed = speedFor(world.score);
    for (var i = 0; i < streaks.length; i++) {
      streaks[i].x -= speed * 0.55 * dt;
      if (streaks[i].x + streaks[i].len < 0) {
        streaks[i].x = WIDTH + Math.random() * 40;
        streaks[i].y = 10 + Math.random() * (HEIGHT - 20);
      }
    }
    for (var k = 0; k < far.length; k++) {
      far[k].x -= speed * 0.18 * dt;
      if (far[k].x + far[k].r * 2 < 0) {
        far[k].x = WIDTH + far[k].r * 2 + Math.random() * 60;
        far[k].y = 18 + Math.random() * (HEIGHT - 60);
      }
    }
    for (var a = 0; a < night.length; a++) {
      night[a].x -= speed * 0.06 * dt;
      if (night[a].x < -2) night[a].x = WIDTH + 2;
    }
    for (var d = 0; d < rain.length; d++) {
      rain[d].y += rain[d].v * dt;
      rain[d].x -= rain[d].v * 0.28 * dt;
      if (rain[d].y > HEIGHT || rain[d].x < -10) {
        rain[d].y = -10;
        rain[d].x = Math.random() * (WIDTH + 60);
      }
    }
    for (var m = sparks.length - 1; m >= 0; m--) {
      sparks[m].x += sparks[m].vx * dt;
      sparks[m].y += sparks[m].vy * dt;
      sparks[m].age += dt * 2.4;
      if (sparks[m].age >= 1) sparks.splice(m, 1);
    }

    var wasTap = wantTap;
    step(world, dt, wantTap);
    wantTap = false;
    if (wasTap) {
      lastFlapAt = world.time;
      sounds.flap();
    }
    // The nose follows the climb with a little lag, so a tap does not snap it.
    shownAngle += (tilt(world) - shownAngle) * Math.min(1, dt * 9);

    // A star taken: sparks, and the sound.
    if (world.stars > starsSeen) {
      starsSeen = world.stars;
      sounds.star();
      if (!calm && world.lastStar) {
        for (var s2 = 0; s2 < 10; s2++) {
          var angle = (Math.PI * 2 * s2) / 10;
          sparks.push({ x: PLANE_X, y: world.y, vx: Math.cos(angle) * 60, vy: Math.sin(angle) * 60, age: 0 });
        }
      }
    }
    // A new sky every ten clouds.
    var nextStage = stageFor(world.score);
    if (nextStage !== stage) {
      stage = nextStage;
      sounds.sky();
    }
    var target = { dusk: stage === 1 ? 1 : 0, night: stage >= 2 ? 1 : 0, rain: stage >= 3 ? 1 : 0 };
    var ease = Math.min(1, dt * 1.3);
    sky.dusk += (target.dusk - sky.dusk) * ease;
    sky.night += (target.night - sky.night) * ease;
    sky.rain += (target.rain - sky.rain) * ease;

    if (!world.alive) {
      mode = 'dead';
      diedAt = now;
      root.__driftGamePlaying = false;
      sounds.crash();
      if (world.points > best) {
        best = world.points;
        saveBest();
      }
      draw(now);
      return;
    }
    draw(now);
    root.requestAnimationFrame(frame);
  }

  function flap() {
    // The first press is the first thing the page may play sound for.
    if (soundOn && audio && audio.state === 'suspended') {
      try {
        audio.resume();
      } catch (e) {
        /* ignore */
      }
    } else if (soundOn) {
      context();
    }
    if (mode === 'run') {
      wantTap = true;
      return;
    }
    // A press that arrives right after a crash is the finger still coming
    // down on the last one, not a wish to go again.
    if (mode === 'dead' && root.performance.now() - diedAt < 450) return;
    world = createWorld();
    sparks = [];
    shownAngle = 0;
    lastFlapAt = -1;
    stage = 0;
    starsSeen = 0;
    mode = 'run';
    wantTap = true;
    root.__driftGamePlaying = true;
    last = root.performance.now();
    root.requestAnimationFrame(frame);
  }

  function toggleSound() {
    soundOn = !soundOn;
    report('sound=' + (soundOn ? 1 : 0));
    if (soundOn) {
      context();
      sounds.star();
    }
    if (mode !== 'run') draw();
  }

  // Whether the field is on screen. It is not on a page that shows it only
  // while offline, or in a window too low for it; there the keys are the
  // page's own, and Space must still press the focused button.
  function visible() {
    return canvas.getClientRects().length > 0;
  }

  doc.addEventListener(
    'keydown',
    function (e) {
      var isFlap = e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW';
      if (!isFlap && e.code !== 'KeyM') return;
      if (!visible()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // The page has a focused button, and Space would press it: the game
      // takes the key, and the button is let go of.
      e.preventDefault();
      if (e.repeat) return;
      if (e.code === 'KeyM') {
        toggleSound();
        return;
      }
      var active = doc.activeElement;
      if (active && active.tagName === 'BUTTON') active.blur();
      flap();
    },
    true,
  );
  doc.addEventListener(
    'keyup',
    function (e) {
      if (e.code === 'Space' && visible()) e.preventDefault();
    },
    true,
  );
  canvas.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    var box = canvas.getBoundingClientRect();
    var x = ((e.clientX - box.left) * WIDTH) / (box.width || WIDTH);
    var y = ((e.clientY - box.top) * HEIGHT) / (box.height || HEIGHT);
    if (x < 40 && y < 32) {
      toggleSound();
      return;
    }
    flap();
  });

  draw();
})(window);
