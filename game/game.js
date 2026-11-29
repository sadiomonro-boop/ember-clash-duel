/* Ember Clash Duel — an original two-player fighting game.
   Two elemental rivals, Ember (fire) and Tide (water), duel in the Ember
   Ring. One screen, two keyboards' worth of keys, health bars, three moves
   each with a different reach, projectiles, meter, rounds and a winner.
   No network, no libraries, no copied art: every pixel is drawn in code. */
'use strict';

const W = 1280, H = 720;
const GROUND_Y = 620;
const GRAVITY = 0.85;
const WALK_SPEED = 4.6;
const JUMP_VEL = -15.5;
const ROUND_TIME = 60;
const MAX_HP = 100;
const SPECIAL_COST = 30;
const ARENA_LEFT = 60, ARENA_RIGHT = 1220;

const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const nowMs = () => performance.now();

/* ---------------- sound: tiny WebAudio synth, no audio files ---------------- */
const Sound = {
  ctx: null, muted: false,
  ensure() {
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { this.ctx = null; }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  tone(freq, dur, type, vol, slideTo) {
    if (this.muted) return;
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    gain.gain.setValueAtTime(vol || 0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(t); osc.stop(t + dur + 0.02);
  },
  noise(dur, vol, low) {
    if (this.muted) return;
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime, len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = low || 900;
    const gain = ctx.createGain(); gain.gain.value = vol || 0.2;
    src.connect(filt); filt.connect(gain); gain.connect(ctx.destination);
    src.start(t);
  },
  jab() { this.noise(0.09, 0.25, 1400); this.tone(190, 0.08, 'square', 0.10, 90); },
  kick() { this.noise(0.14, 0.3, 700); this.tone(120, 0.14, 'triangle', 0.18, 55); },
  block() { this.tone(620, 0.07, 'square', 0.08, 480); },
  whoosh() { this.noise(0.18, 0.14, 2400); },
  bolt() { this.tone(880, 0.25, 'sawtooth', 0.10, 220); this.noise(0.2, 0.12, 3200); },
  hit() { this.tone(90, 0.16, 'sawtooth', 0.2, 45); this.noise(0.1, 0.22, 800); },
  ko() { this.tone(70, 0.7, 'sawtooth', 0.25, 30); this.noise(0.6, 0.3, 500); this.tone(440, 0.5, 'sine', 0.12, 880); },
  bell() { this.tone(1180, 0.5, 'sine', 0.16); this.tone(1560, 0.4, 'sine', 0.08); },
  jump() { this.tone(280, 0.12, 'sine', 0.07, 520); },
};

/* ---------------- input: two players share one keyboard ---------------- */
const KEYS = {};
const P1_KEYS = { left: 'KeyA', right: 'KeyD', jump: 'KeyW', block: 'KeyS', jab: 'KeyF', kick: 'KeyG', special: 'KeyH' };
const P2_KEYS = { left: 'ArrowLeft', right: 'ArrowRight', jump: 'ArrowUp', block: 'ArrowDown', jab: 'Comma', kick: 'Period', special: 'Slash' };
const PREVENT = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'Slash', 'Comma', 'Period']);
const justPressed = new Set();
window.addEventListener('keydown', (e) => {
  if (PREVENT.has(e.code)) e.preventDefault();
  if (!e.repeat) justPressed.add(e.code);
  KEYS[e.code] = true;
  if (e.code === 'KeyM') Sound.muted = !Sound.muted;
  if (e.code === 'Enter' || e.code === 'Space') Game.pressStart();
  if (e.code === 'KeyR') Game.pressRematch();
  if (e.code === 'KeyT') Game.toggleDemo();
});
window.addEventListener('keyup', (e) => { KEYS[e.code] = false; });
window.addEventListener('blur', () => { for (const k in KEYS) KEYS[k] = false; });

/* Click / tap: big buttons on the title and end screens. */
const canvas = document.getElementById('game');
canvas.addEventListener('click', (e) => {
  const r = canvas.getBoundingClientRect();
  const x = (e.clientX - r.left) * (W / r.width);
  const y = (e.clientY - r.top) * (H / r.height);
  Game.click(x, y);
});

/* ---------------- moves: reach is the point, not a label ----------------
   jab    — short reach (78px), fast, light. Wins up close.
   kick   — medium reach (118px), slower, heavier. Wins at mid range.
   bolt   — a projectile that crosses the whole arena. Wins at long range,
            but costs 30 meter, so it cannot be spammed. */
const MOVES = {
  jab:     { range: 78,  damage: 6,  startup: 4,  active: 4, recover: 10, stun: 14, knock: 2.5, meter: 8 },
  kick:    { range: 118, damage: 11, startup: 8,  active: 5, recover: 16, stun: 20, knock: 5,   meter: 12 },
  special: { range: 0,   damage: 13, startup: 12, active: 2, recover: 20, stun: 22, knock: 7,   meter: 0 },
};
const BOLT_SPEED = 9.5;

/* ---------------- fighters ---------------- */
function makeFighter(cfg) {
  return {
    name: cfg.name, title: cfg.title,
    color: cfg.color, dark: cfg.dark, glow: cfg.glow,
    x: cfg.x, y: GROUND_Y, vx: 0, vy: 0, w: 62, h: 118,
    facing: cfg.facing, hp: MAX_HP, hpGhost: MAX_HP, meter: 50,
    rounds: 0, state: 'idle', stateT: 0, move: null, moveT: 0, stunFrames: 16,
    hasHit: false, onGround: true, blocking: false,
    walkCycle: 0, ko: false, combo: 0, comboT: 0, wins: 0,
    jumpPower: cfg.jumpPower, speedMul: cfg.speedMul,
  };
}

const Game = {
  phase: 'title', // title | intro | fight | roundEnd | matchEnd
  timer: ROUND_TIME, timerAcc: 0, round: 1, winsNeeded: 2,
  announce: '', announceT: 0, subAnnounce: '',
  shake: 0, slowmo: 1, slowmoT: 0,
  projectiles: [], particles: [], floats: [],
  demo: false, demoT: 0,
  p1: null, p2: null,
  winner: null, roundWinner: null,
  frame: 0,

  resetMatch() {
    this.p1 = makeFighter({ name: 'EMBER', title: 'the Spark Brawler', color: '#ff7a2f', dark: '#c33d00', glow: '#ffb347', x: 380, facing: 1, jumpPower: 1, speedMul: 1.05 });
    this.p2 = makeFighter({ name: 'TIDE', title: 'the Wave Brawler', color: '#2fa8ff', dark: '#0057a8', glow: '#7fe3ff', x: 900, facing: -1, jumpPower: 1.02, speedMul: 0.97 });
    this.p1.wins = 0; this.p2.wins = 0;
    this.projectiles = []; this.particles = []; this.floats = [];
    this.round = 1; this.winner = null; this.roundWinner = null;
    this.startRound();
  },
  startRound() {
    const p1 = this.p1, p2 = this.p2;
    for (const f of [p1, p2]) {
      f.hp = MAX_HP; f.hpGhost = MAX_HP; f.meter = 50; f.ko = false;
      f.state = 'idle'; f.stateT = 0; f.move = null; f.vx = 0; f.vy = 0; f.y = GROUND_Y; f.onGround = true;
    }
    p1.x = 380; p2.x = 900; p1.facing = 1; p2.facing = -1;
    this.projectiles = []; this.particles = []; this.floats = [];
    this.timer = ROUND_TIME; this.timerAcc = 0;
    this.phase = 'intro';
    this.announce = 'ROUND ' + this.round; this.subAnnounce = 'first to ' + this.winsNeeded + ' round wins takes the duel';
    this.announceT = 90;
    Sound.bell();
  },
  pressStart() {
    Sound.ensure();
    if (this.phase === 'title') { this.resetMatch(); }
    else if (this.phase === 'matchEnd') { this.resetMatch(); }
  },
  pressRematch() {
    if (this.phase === 'matchEnd' || this.phase === 'roundEnd') this.resetMatch();
  },
  toggleDemo() {
    if (this.phase === 'title') { this.demo = true; this.resetMatch(); }
    else this.demo = !this.demo;
  },
  click(x, y) {
    Sound.ensure();
    if (this.phase === 'title' && x > 490 && x < 790 && y > 520 && y < 580) this.resetMatch();
    else if (this.phase === 'title' && x > 490 && x < 790 && y > 595 && y < 640) { this.demo = true; this.resetMatch(); }
    else if (this.phase === 'matchEnd' && x > 490 && x < 790 && y > 520 && y < 580) this.resetMatch();
  },

  /* ---------------- combat ---------------- */
  tryMove(f, kind) {
    if (this.phase !== 'fight' || f.state === 'hit' || f.state === 'ko') return;
    if (f.move) return;
    if (kind === 'special' && f.meter < SPECIAL_COST) { this.addFloat(f.x, f.y - 150, 'NEED METER', '#ffffff'); return; }
    f.move = kind; f.moveT = 0; f.hasHit = false;
    f.state = 'attack'; f.stateT = 0;
    Sound.whoosh();
  },
  fireBolt(f) {
    f.meter -= SPECIAL_COST;
    this.projectiles.push({
      x: f.x + f.facing * 55, y: f.y - 78, vx: f.facing * BOLT_SPEED,
      owner: f, damage: MOVES.special.damage, color: f.glow, r: 16, life: 200,
    });
    Sound.bolt();
    this.burst(f.x + f.facing * 60, f.y - 78, f.glow, 10);
  },
  moveHitbox(f, kind) {
    const m = MOVES[kind];
    const reach = m.range;
    const x0 = f.facing === 1 ? f.x + f.w / 2 : f.x - f.w / 2 - reach;
    return { x: x0, y: f.y - 108, w: reach, h: 78 };
  },
  boxesOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  },
  hurtbox(f) { return { x: f.x - f.w / 2, y: f.y - f.h, w: f.w, h: f.h }; },

  dealDamage(att, def, dmg, knock, stun, isBolt) {
    if (def.state === 'ko') return;
    let final = dmg;
    let blocked = false;
    if (def.blocking && def.onGround && def.facing !== att.facing) {
      blocked = true;
      final = Math.max(1, Math.round(dmg * 0.25));
      Sound.block();
    } else {
      Sound.hit();
    }
    def.hp = Math.max(0, def.hp - final);
    def.meter = clamp(def.meter + 6, 0, 100);
    att.meter = clamp(att.meter + (isBolt ? 4 : MOVES[att.move || 'jab'].meter), 0, 100);
    if (!blocked) {
      def.state = 'hit'; def.stateT = 0; def.move = null;
      def.stunFrames = stun;
      def.vx = (att.facing) * knock;
      def.vy = def.onGround ? 0 : def.vy;
      att.combo = (att.comboT > 0 ? att.combo + 1 : 1); att.comboT = 150;
      this.shake = Math.max(this.shake, blocked ? 2 : 6);
      this.burst(def.x, def.y - 70, blocked ? '#cfe8ff' : '#ffd23f', blocked ? 6 : 14);
    } else {
      def.vx = att.facing * 1.2;
      this.burst(def.x + att.facing * 30, def.y - 70, '#cfe8ff', 6);
    }
    this.addFloat(def.x, def.y - 140, (blocked ? 'BLOCK ' : '') + '-' + final, blocked ? '#cfe8ff' : '#ffffff');
    if (def.hp <= 0) this.knockOut(att, def);
  },
  knockOut(att, def) {
    def.hp = 0; def.ko = true; def.state = 'ko'; def.stateT = 0; def.move = null;
    def.vx = att.facing * 7; def.vy = -9;
    this.roundWinner = att;
    this.phase = 'roundEnd';
    this.announce = 'K.O.!'; this.subAnnounce = att.name + ' takes round ' + this.round;
    this.announceT = 150;
    this.slowmo = 0.25; this.slowmoT = 40;
    this.shake = 14;
    Sound.ko();
    this.burst(def.x, def.y - 60, '#ffffff', 30);
    this.burst(def.x, def.y - 60, def.glow, 20);
  },
  endRoundByTime() {
    const p1 = this.p1, p2 = this.p2;
    if (p1.hp === p2.hp) {
      this.announce = 'DRAW'; this.subAnnounce = 'even — the round is fought again';
      this.announceT = 150; this.phase = 'roundEnd'; this.roundWinner = null;
      Sound.bell();
      return;
    }
    this.roundWinner = p1.hp > p2.hp ? p1 : p2;
    const loser = this.roundWinner === p1 ? p2 : p1;
    loser.ko = true; loser.state = 'ko'; loser.stateT = 0;
    this.phase = 'roundEnd';
    this.announce = 'TIME!'; this.subAnnounce = this.roundWinner.name + ' takes round ' + this.round + ' on health';
    this.announceT = 150;
    Sound.bell();
  },
  finishRound() {
    if (this.roundWinner) this.roundWinner.wins++;
    if (this.p1.wins >= this.winsNeeded || this.p2.wins >= this.winsNeeded) {
      this.winner = this.p1.wins >= this.winsNeeded ? this.p1 : this.p2;
      this.phase = 'matchEnd';
      this.announce = this.winner.name + ' WINS THE DUEL!';
      this.subAnnounce = 'final score ' + this.p1.wins + ' – ' + this.p2.wins + '  ·  press R or click REMATCH';
      this.announceT = 600;
      Sound.bell(); Sound.ko();
    } else {
      this.round++;
      this.startRound();
    }
  },

  /* ---------------- particles & floating text ---------------- */
  burst(x, y, color, n) {
    for (let i = 0; i < n; i++) {
      this.particles.push({ x, y, vx: rand(-5, 5), vy: rand(-6, 2), life: rand(18, 42), max: 42, size: rand(3, 8), color });
    }
  },
  addFloat(x, y, text, color) { this.floats.push({ x, y, text, color, life: 55 }); },
};

/* ---------------- per-frame update ---------------- */
Game.updateFighter = function (f, foe, keys) {
  f.stateT++;
  if (f.moveT !== undefined && f.move) f.moveT++;
  if (f.comboT > 0) { f.comboT--; if (f.comboT === 0) f.combo = 0; }
  f.hpGhost = Math.max(f.hp, f.hpGhost - 0.25);

  if (f.state === 'ko') {
    f.vy += GRAVITY; f.y += f.vy; f.x += f.vx; f.vx *= 0.92;
    if (f.y > GROUND_Y) { f.y = GROUND_Y; f.vy = 0; }
    f.x = clamp(f.x, ARENA_LEFT, ARENA_RIGHT);
    return;
  }
  if (f.state === 'hit') {
    f.vy += GRAVITY; f.y += f.vy; f.x += f.vx; f.vx *= 0.86;
    if (f.y > GROUND_Y) { f.y = GROUND_Y; f.vy = 0; f.vx = 0; }
    if (f.stateT > (f.stunFrames || 16)) { f.state = 'idle'; f.stateT = 0; }
    f.x = clamp(f.x, ARENA_LEFT, ARENA_RIGHT);
    return;
  }

  // facing: always turn toward the foe
  if (!f.move) f.facing = foe.x >= f.x ? 1 : -1;

  if (f.move) {
    const m = MOVES[f.move];
    const t = f.moveT;
    if (t === m.startup + 1 && f.move === 'special' && !f.hasHit) { this.fireBolt(f); f.hasHit = true; }
    if (t >= m.startup && t < m.startup + m.active && !f.hasHit && f.move !== 'special') {
      if (this.boxesOverlap(this.moveHitbox(f, f.move), this.hurtbox(foe))) {
        f.hasHit = true;
        this.dealDamage(f, foe, m.damage, m.knock, m.stun, false);
      }
    }
    if (t >= m.startup + m.active + m.recover) { f.move = null; f.state = 'idle'; f.stateT = 0; }
    f.vx = 0;
  } else {
    f.blocking = !!keys.block && f.onGround;
    if (f.blocking) { f.state = 'block'; f.vx = 0; }
    else {
      let dir = 0;
      if (keys.left) dir -= 1;
      if (keys.right) dir += 1;
      f.vx = dir * WALK_SPEED * f.speedMul;
      if (dir !== 0) { f.state = 'walk'; f.walkCycle += 0.25; }
      else f.state = 'idle';
      if (keys.jump && f.onGround) { f.vy = JUMP_VEL * f.jumpPower; f.onGround = false; f.state = 'jump'; Sound.jump(); }
      if (keys.map && justPressed.has(keys.map.jab)) this.tryMove(f, 'jab');
      else if (keys.map && justPressed.has(keys.map.kick)) this.tryMove(f, 'kick');
      else if (keys.map && justPressed.has(keys.map.special)) this.tryMove(f, 'special');
    }
  }

  f.vy += GRAVITY;
  f.x += f.vx; f.y += f.vy;
  if (f.y >= GROUND_Y) { f.y = GROUND_Y; f.vy = 0; f.onGround = true; if (f.state === 'jump') f.state = 'idle'; }
  else f.onGround = false;
  f.x = clamp(f.x, ARENA_LEFT, ARENA_RIGHT);
  // fighters cannot pass through each other
  const minGap = 58;
  if (Math.abs(f.x - foe.x) < minGap && Math.abs(f.y - foe.y) < 90) {
    const push = (minGap - Math.abs(f.x - foe.x)) / 2;
    if (f.x < foe.x) { f.x -= push; foe.x += push; } else { f.x += push; foe.x -= push; }
    f.x = clamp(f.x, ARENA_LEFT, ARENA_RIGHT);
    foe.x = clamp(foe.x, ARENA_LEFT, ARENA_RIGHT);
  }
};

/* Demo AI: both fighters play themselves, so one person can watch a full
   round end. It walks into range, picks the move that fits the distance,
   blocks sometimes and fires a bolt when the meter is full. */
Game.demoBrain = function (f, foe) {
  const d = Math.abs(foe.x - f.x);
  const map = f === this.p1 ? P1_KEYS : P2_KEYS;
  const keys = { left: false, right: false, jump: false, block: false, map };
  const toward = foe.x > f.x ? 'right' : 'left';
  if (this.frame % 90 < 12 && Math.random() < 0.3) keys.block = true;
  else if (d > 130) keys[toward] = true;
  else if (d > 60 && Math.random() < 0.06) keys.jump = true;
  if (f.meter >= SPECIAL_COST && d > 220 && Math.random() < 0.05) justPressed.add(map.special);
  else if (d <= 80 && Math.random() < 0.09) justPressed.add(map.jab);
  else if (d <= 125 && d > 80 && Math.random() < 0.08) justPressed.add(map.kick);
  if (Math.random() < 0.02) keys[toward === 'right' ? 'left' : 'right'] = true;
  return keys;
};

Game.keysFor = function (map) {
  return {
    left: !!KEYS[map.left], right: !!KEYS[map.right],
    jump: !!KEYS[map.jump], block: !!KEYS[map.block], map,
  };
};

Game.update = function () {
  this.frame++;
  if (this.slowmoT > 0) { this.slowmoT--; if (this.slowmoT === 0) this.slowmo = 1; }
  if (this.shake > 0) this.shake *= 0.88;
  if (this.announceT > 0) this.announceT--;

  for (const p of this.particles) { p.x += p.vx; p.y += p.vy; p.vy += 0.25; p.life--; }
  this.particles = this.particles.filter((p) => p.life > 0);
  for (const fl of this.floats) { fl.y -= 1.2; fl.life--; }
  this.floats = this.floats.filter((fl) => fl.life > 0);
  for (const b of this.projectiles) {
    b.x += b.vx; b.life--;
    if (Math.random() < 0.6) this.particles.push({ x: b.x, y: b.y + rand(-8, 8), vx: -b.vx * 0.15, vy: rand(-1, 1), life: 16, max: 16, size: rand(2, 5), color: b.color });
  }

  if (this.phase === 'intro') {
    if (this.announceT <= 0) { this.phase = 'fight'; this.announce = 'FIGHT!'; this.announceT = 45; Sound.bell(); }
  } else if (this.phase === 'fight') {
    this.timerAcc += 1 / 60;
    if (this.timerAcc >= 1) { this.timerAcc -= 1; this.timer -= 1; if (this.timer <= 0) { this.timer = 0; this.endRoundByTime(); } }
    const k1 = this.demo ? this.demoBrain(this.p1, this.p2) : this.keysFor(P1_KEYS);
    const k2 = this.demo ? this.demoBrain(this.p2, this.p1) : this.keysFor(P2_KEYS);
    this.updateFighter(this.p1, this.p2, k1);
    this.updateFighter(this.p2, this.p1, k2);
    // projectiles vs fighters
    for (const b of this.projectiles) {
      const foe = b.owner === this.p1 ? this.p2 : this.p1;
      if (foe.state !== 'ko' && Math.abs(b.x - foe.x) < 42 && b.y > foe.y - foe.h - 6 && b.y < foe.y + 6) {
        b.life = 0;
        this.dealDamage(b.owner, foe, b.damage, MOVES.special.knock, MOVES.special.stun, true);
      }
    }
    this.projectiles = this.projectiles.filter((b) => b.life > 0 && b.x > -40 && b.x < W + 40);
  } else if (this.phase === 'roundEnd') {
    this.updateFighter(this.p1, this.p2, { left: false, right: false, jump: false, block: false });
    this.updateFighter(this.p2, this.p1, { left: false, right: false, jump: false, block: false });
    if (this.announceT <= 0) this.finishRound();
  }
  justPressed.clear();
};

/* ---------------- rendering ---------------- */
const ctx = canvas.getContext('2d');

function drawBackground() {
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#2b1055'); sky.addColorStop(0.55, '#7b2d5e'); sky.addColorStop(1, '#1a0f2e');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
  // dusk sun
  const sun = ctx.createRadialGradient(640, 300, 10, 640, 300, 220);
  sun.addColorStop(0, 'rgba(255, 190, 90, 0.9)'); sun.addColorStop(0.5, 'rgba(255, 110, 60, 0.35)'); sun.addColorStop(1, 'rgba(255, 110, 60, 0)');
  ctx.fillStyle = sun; ctx.fillRect(380, 40, 520, 520);
  ctx.fillStyle = '#ffd9a0'; ctx.beginPath(); ctx.arc(640, 300, 62, 0, Math.PI * 2); ctx.fill();
  // distant torii-like pillars and mountains
  ctx.fillStyle = '#241239';
  ctx.beginPath(); ctx.moveTo(0, 520); ctx.lineTo(180, 380); ctx.lineTo(360, 520); ctx.lineTo(560, 420); ctx.lineTo(760, 520); ctx.lineTo(980, 390); ctx.lineTo(1280, 520); ctx.lineTo(1280, 720); ctx.lineTo(0, 720); ctx.closePath(); ctx.fill();
  // torches
  for (const tx of [120, 1160]) {
    ctx.fillStyle = '#3a2410'; ctx.fillRect(tx - 5, 470, 10, 90);
    const fl = ctx.createRadialGradient(tx, 458, 2, tx, 458, 42);
    fl.addColorStop(0, 'rgba(255, 220, 120, 0.95)'); fl.addColorStop(1, 'rgba(255, 120, 30, 0)');
    ctx.fillStyle = fl; ctx.beginPath(); ctx.arc(tx, 458, 42, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffcf5e'; ctx.beginPath(); ctx.ellipse(tx, 462, 7, 12 + Math.sin(nowMs() / 130 + tx) * 3, 0, 0, Math.PI * 2); ctx.fill();
  }
  // arena floor
  const floor = ctx.createLinearGradient(0, GROUND_Y, 0, H);
  floor.addColorStop(0, '#4a2c6d'); floor.addColorStop(1, '#241239');
  ctx.fillStyle = floor; ctx.fillRect(0, GROUND_Y, W, H - GROUND_Y);
  ctx.strokeStyle = 'rgba(255, 200, 120, 0.5)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, GROUND_Y); ctx.lineTo(W, GROUND_Y); ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'; ctx.lineWidth = 2;
  for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.moveTo(0, GROUND_Y + 18 + i * 16); ctx.lineTo(W, GROUND_Y + 18 + i * 16); ctx.stroke(); }
  // centre emblem
  ctx.save(); ctx.globalAlpha = 0.25; ctx.strokeStyle = '#ffd9a0'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(640, GROUND_Y + 42, 46, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(640, GROUND_Y - 4); ctx.lineTo(640, GROUND_Y + 88); ctx.stroke(); ctx.restore();
}

function drawFighter(f) {
  const x = f.x, ground = f.y;
  const bob = f.state === 'walk' ? Math.sin(f.walkCycle * 2) * 3 : Math.sin(nowMs() / 400 + (f === Game.p1 ? 0 : 2)) * 1.5;
  const down = f.state === 'ko' ? 0 : bob;
  ctx.save();
  ctx.translate(x, ground + down);
  if (f.state === 'ko') { ctx.rotate(f.facing * 1.35); ctx.translate(0, -14); }
  else ctx.scale(f.facing, 1);
  const flash = f.state === 'hit' && (f.stateT % 4 < 2);
  const body = flash ? '#ffffff' : f.color;
  const dark = flash ? '#dddddd' : f.dark;
  // shadow is drawn separately; legs
  const step = f.state === 'walk' ? Math.sin(f.walkCycle * 2) * 14 : 0;
  ctx.fillStyle = dark;
  ctx.fillRect(-16 + step, -46, 13, 46);
  ctx.fillRect(3 - step, -46, 13, 46);
  // torso
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.roundRect(-26, -104, 52, 64, 12); ctx.fill();
  ctx.fillStyle = dark; ctx.fillRect(-26, -62, 52, 8);
  // belt + emblem
  ctx.fillStyle = '#ffd23f'; ctx.fillRect(-26, -72, 52, 6);
  ctx.beginPath(); ctx.arc(0, -82, 9, 0, Math.PI * 2); ctx.fillStyle = f.glow; ctx.fill();
  // arms: pose by state
  ctx.fillStyle = body;
  const armSwing = f.state === 'walk' ? Math.sin(f.walkCycle * 2) * 8 : 0;
  if (f.move === 'jab' && f.moveT >= MOVES.jab.startup) {
    ctx.fillRect(18, -96, 46, 13); // extended punch
    ctx.fillStyle = f.glow; ctx.beginPath(); ctx.arc(66, -89, 9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = body; ctx.fillRect(-34, -96, 16, 13);
  } else if (f.move === 'kick' && f.moveT >= MOVES.kick.startup) {
    ctx.fillRect(-34, -96, 16, 13);
    ctx.fillStyle = dark; ctx.fillRect(10, -58, 62, 15); // extended leg
    ctx.fillStyle = f.glow; ctx.fillRect(66, -60, 12, 19);
    ctx.fillStyle = body; ctx.fillRect(14, -100, 16, 13);
  } else if (f.move === 'special' && f.moveT >= MOVES.special.startup) {
    ctx.fillRect(16, -98, 34, 13); ctx.fillRect(-32, -98, 16, 13);
    ctx.fillStyle = f.glow; ctx.beginPath(); ctx.arc(56, -91, 12 + Math.sin(nowMs() / 60) * 3, 0, Math.PI * 2); ctx.fill();
  } else if (f.state === 'block' || f.blocking) {
    ctx.fillRect(-34, -100, 14, 34); ctx.fillRect(20, -100, 14, 34);
    ctx.strokeStyle = 'rgba(207, 232, 255, 0.85)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, -80, 46, -1.1, 1.1); ctx.stroke();
  } else {
    ctx.fillRect(-34 + armSwing * 0.4, -98, 14, 36);
    ctx.fillRect(20 - armSwing * 0.4, -98, 14, 36);
  }
  // head + crest
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(2, -122, 21, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = f.glow;
  if (f === Game.p1) { // flame crest
    ctx.beginPath(); ctx.moveTo(-14, -136); ctx.quadraticCurveTo(-22, -162, -6, -152); ctx.quadraticCurveTo(-2, -168, 4, -152); ctx.quadraticCurveTo(14, -164, 12, -138); ctx.closePath(); ctx.fill();
  } else { // wave crest
    ctx.beginPath(); ctx.moveTo(-18, -134); ctx.quadraticCurveTo(-8, -158, 2, -140); ctx.quadraticCurveTo(10, -160, 18, -136); ctx.closePath(); ctx.fill();
  }
  // eyes
  ctx.fillStyle = '#1a0f2e';
  ctx.beginPath(); ctx.arc(9, -124, 3.4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(10, -125, 1.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  // shadow
  ctx.save(); ctx.globalAlpha = 0.35; ctx.fillStyle = '#000000';
  ctx.beginPath(); ctx.ellipse(x, GROUND_Y + 8, 42, 8, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
}

function bar(x, y, w, h, frac, ghost, color, flip) {
  ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  ctx.fillStyle = '#3a0d0d'; ctx.fillRect(x, y, w, h);
  const gw = w * clamp(ghost, 0, 1), hw = w * clamp(frac, 0, 1);
  ctx.fillStyle = '#ffb3b3'; // ghost of damage just taken
  if (flip) ctx.fillRect(x + w - gw, y, gw, h); else ctx.fillRect(x, y, gw, h);
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, '#ffe08a'); grad.addColorStop(0.45, color); grad.addColorStop(1, '#7a0e0e');
  ctx.fillStyle = grad;
  if (flip) ctx.fillRect(x + w - hw, y, hw, h); else ctx.fillRect(x, y, hw, h);
  ctx.strokeStyle = '#f5e9d0'; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
}

function meterBar(x, y, w, h, frac, color, flip) {
  ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
  ctx.fillStyle = '#101830'; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  const fw = w * clamp(frac, 0, 1);
  if (flip) ctx.fillRect(x + w - fw, y, fw, h); else ctx.fillRect(x, y, fw, h);
  if (frac * 100 >= SPECIAL_COST) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, w, h); }
}

function drawPip(x, y, filled, color) {
  ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2);
  ctx.fillStyle = filled ? color : 'rgba(0,0,0,0.5)'; ctx.fill();
  ctx.strokeStyle = '#f5e9d0'; ctx.lineWidth = 2; ctx.stroke();
}

function drawHUD() {
  const p1 = Game.p1, p2 = Game.p2;
  // name plates
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.font = 'bold 26px "Trebuchet MS", sans-serif';
  ctx.fillStyle = p1.color; ctx.fillText('P1 · ' + p1.name, 44, 44);
  ctx.textAlign = 'right'; ctx.fillStyle = p2.color; ctx.fillText(p2.name + ' · P2', 1236, 44);
  // health bars
  bar(44, 56, 500, 26, p1.hp / MAX_HP, p1.hpGhost / MAX_HP, '#ff5a2f', false);
  bar(736, 56, 500, 26, p2.hp / MAX_HP, p2.hpGhost / MAX_HP, '#2f9dff', true);
  // meter bars
  meterBar(44, 90, 300, 12, p1.meter / 100, '#ffb347', false);
  meterBar(936, 90, 300, 12, p2.meter / 100, '#7fe3ff', true);
  ctx.font = 'bold 12px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#f5e9d0';
  ctx.textAlign = 'left'; ctx.fillText('METER — special costs 30', 44, 118);
  ctx.textAlign = 'right'; ctx.fillText('METER — special costs 30', 1236, 118);
  // timer + round pips
  ctx.fillStyle = '#0d0714'; ctx.beginPath(); ctx.arc(640, 66, 38, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.font = 'bold 34px "Trebuchet MS", sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(String(Math.max(0, Math.ceil(Game.timer))), 640, 78);
  ctx.font = 'bold 15px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#ffd23f';
  ctx.fillText('ROUND ' + Game.round, 640, 122);
  drawPip(596, 138, p1.wins >= 1, p1.color); drawPip(620, 138, p1.wins >= 2, p1.color);
  drawPip(660, 138, p2.wins >= 1, p2.color); drawPip(684, 138, p2.wins >= 2, p2.color);
  // combo counters
  if (p1.combo >= 2) { ctx.textAlign = 'left'; ctx.font = 'bold 24px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#ffd23f'; ctx.fillText(p1.combo + ' HITS!', 44, 170); }
  if (p2.combo >= 2) { ctx.textAlign = 'right'; ctx.font = 'bold 24px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#ffd23f'; ctx.fillText(p2.combo + ' HITS!', 1236, 170); }
  // move-range legend, always visible so range matters on screen
  ctx.textAlign = 'center'; ctx.font = '15px "Trebuchet MS", sans-serif'; ctx.fillStyle = 'rgba(245, 233, 208, 0.85)';
  ctx.fillText('JAB short  ·  KICK medium  ·  BOLT full screen (30 meter)', 640, 700);
}

function drawProjectiles() {
  for (const b of Game.projectiles) {
    const g = ctx.createRadialGradient(b.x, b.y, 2, b.x, b.y, b.r + 10);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.4, b.color); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 10, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(b.x, b.y, 7, 0, Math.PI * 2); ctx.fill();
  }
}

function drawParticles() {
  for (const p of Game.particles) {
    ctx.save(); ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color; ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    ctx.restore();
  }
  ctx.textAlign = 'center'; ctx.font = 'bold 20px "Trebuchet MS", sans-serif';
  for (const fl of Game.floats) {
    ctx.save(); ctx.globalAlpha = Math.min(1, fl.life / 30);
    ctx.fillStyle = fl.color; ctx.fillText(fl.text, fl.x, fl.y); ctx.restore();
  }
}

function bigText(text, y, size, color) {
  ctx.font = 'bold ' + size + 'px "Trebuchet MS", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  // No stroke: an 8px stroke on dark button text rendered as a solid bar
  // across the button in headless Chromium (verified by screenshot test).
  // A soft drop shadow gives the same contrast without the artefact.
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillText(text, 640 + 3, y + 3);
  ctx.fillStyle = color; ctx.fillText(text, 640, y);
  ctx.textBaseline = 'alphabetic';
}

function drawTitle() {
  ctx.fillStyle = 'rgba(13, 7, 20, 0.45)'; ctx.fillRect(0, 0, W, H);
  bigText('EMBER CLASH', 190, 92, '#ffb347');
  bigText('D U E L', 268, 44, '#7fe3ff');
  ctx.font = '22px "Trebuchet MS", sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#f5e9d0';
  ctx.fillText('Two elemental rivals. One ring. No mercy — and no rematch excuses.', 640, 330);
  ctx.font = 'bold 24px "Trebuchet MS", sans-serif';
  ctx.fillStyle = '#ff7a2f'; ctx.textAlign = 'left'; ctx.fillText('EMBER — P1', 300, 400);
  ctx.fillStyle = '#2fa8ff'; ctx.textAlign = 'right'; ctx.fillText('P2 — TIDE', 980, 400);
  ctx.font = '17px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#e8dcc8';
  ctx.textAlign = 'left';
  ctx.fillText('A/D move · W jump · S block', 300, 432);
  ctx.fillText('F jab (short) · G kick (mid) · H emberbolt (far)', 300, 458);
  ctx.textAlign = 'right';
  ctx.fillText('←/→ move · ↑ jump · ↓ block', 980, 432);
  ctx.fillText(', jab (short) · . kick (mid) · / tidebolt (far)', 980, 458);
  // start button
  ctx.fillStyle = '#ff7a2f'; ctx.beginPath(); ctx.roundRect(490, 520, 300, 60, 12); ctx.fill();
  ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 3; ctx.stroke();
  bigText('FIGHT!', 551, 34, '#1a0f2e');
  ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.beginPath(); ctx.roundRect(490, 595, 300, 45, 12); ctx.fill();
  ctx.strokeStyle = '#7fe3ff'; ctx.lineWidth = 2; ctx.stroke();
  ctx.font = 'bold 18px "Trebuchet MS", sans-serif'; ctx.fillStyle = '#7fe3ff'; ctx.textAlign = 'center';
  ctx.fillText('WATCH DEMO FIGHT  (T)', 640, 623);
  ctx.font = '15px "Trebuchet MS", sans-serif'; ctx.fillStyle = 'rgba(245, 233, 208, 0.75)';
  ctx.fillText('Best of 3 rounds · 60 seconds a round · first to 2 round wins takes the duel', 640, 672);
}

function drawEnd() {
  ctx.fillStyle = 'rgba(13, 7, 20, 0.55)'; ctx.fillRect(0, 0, W, H);
  const w = Game.winner;
  bigText(w.name + ' WINS!', 250, 84, w.glow);
  ctx.font = '24px "Trebuchet MS", sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#f5e9d0';
  ctx.fillText(w.title + ' takes the duel ' + Game.p1.wins + ' – ' + Game.p2.wins, 640, 330);
  ctx.fillText('The Ember Ring has a new champion.', 640, 364);
  ctx.fillStyle = '#ff7a2f'; ctx.beginPath(); ctx.roundRect(490, 520, 300, 60, 12); ctx.fill();
  ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 3; ctx.stroke();
  bigText('REMATCH', 551, 34, '#1a0f2e');
  ctx.font = '16px "Trebuchet MS", sans-serif'; ctx.fillStyle = 'rgba(245, 233, 208, 0.8)';
  ctx.fillText('or press R', 640, 612);
}

Game.render = function () {
  ctx.save();
  if (this.shake > 0.5) ctx.translate(rand(-this.shake, this.shake), rand(-this.shake, this.shake));
  drawBackground();
  if (this.phase !== 'title') {
    drawFighter(this.p2);
    drawFighter(this.p1);
    drawProjectiles();
    drawParticles();
    drawHUD();
  } else {
    // title screen: the two rivals idle in the ring behind the menu
    drawFighter(this.p2);
    drawFighter(this.p1);
    drawTitle();
  }
  if (this.phase === 'matchEnd') drawEnd();
  if (this.announceT > 0 && this.phase !== 'title' && this.phase !== 'matchEnd') {
    const a = Math.min(1, this.announceT / 20);
    ctx.save(); ctx.globalAlpha = a;
    bigText(this.announce, 330, this.announce === 'K.O.!' || this.announce === 'TIME!' ? 96 : 64, this.announce === 'K.O.!' ? '#ff3b30' : '#ffd23f');
    if (this.subAnnounce) {
      ctx.font = '22px "Trebuchet MS", sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#f5e9d0';
      ctx.fillText(this.subAnnounce, 640, 400);
    }
    ctx.restore();
  }
  ctx.restore();
};

/* ---------------- deterministic screenshot states ----------------
   ?shot=start   title screen
   ?shot=play    mid-fight: both hurt, Ember mid-kick, Tide blocking
   ?shot=special Ember's bolt crossing the ring, sparks flying
   ?shot=end     K.O. banner, Tide down, Ember champion
   ?demo=1      the AI plays both fighters for real */
function applyShotMode() {
  const q = new URLSearchParams(location.search);
  const shot = q.get('shot');
  if (q.get('demo') === '1') Game.demo = true;
  if (!shot) return;
  Game.resetMatch();
  Game.phase = 'fight';
  Game.announceT = 0;
  // Freeze the staged state: a screenshot must show the kick mid-swing
  // and the bolt mid-flight, not the state 2 seconds later when the
  // move has finished and the bolt has already hit.
  Game.shotFrozen = true;
  if (shot === 'start') { Game.phase = 'title'; }
  else if (shot === 'play') {
    Game.p1.hp = 84; Game.p1.hpGhost = 88; Game.p1.meter = 64; Game.p1.x = 560;
    Game.p2.hp = 62; Game.p2.hpGhost = 70; Game.p2.meter = 41; Game.p2.x = 700; Game.p2.facing = -1;
    Game.p2.state = 'block'; Game.p2.blocking = true;
    Game.p1.move = 'kick'; Game.p1.moveT = 9; Game.p1.state = 'attack';
    Game.timer = 41;
    Game.burst(700, 540, '#ffd23f', 12);
    Game.addFloat(660, 470, '-11', '#ffffff');
  } else if (shot === 'special') {
    Game.p1.hp = 91; Game.p1.meter = 20; Game.p1.x = 420;
    Game.p2.hp = 78; Game.p2.meter = 55; Game.p2.x = 880;
    Game.timer = 33;
    Game.projectiles.push({ x: 640, y: 542, vx: BOLT_SPEED, owner: Game.p1, damage: 13, color: Game.p1.glow, r: 16, life: 200 });
    Game.p1.move = 'special'; Game.p1.moveT = 13; Game.p1.state = 'attack';
    Game.burst(640, 542, '#ffb347', 10);
  } else if (shot === 'end') {
    Game.p1.hp = 47; Game.p1.meter = 80; Game.p1.x = 600; Game.p1.wins = 2;
    Game.p2.hp = 0; Game.p2.hpGhost = 0; Game.p2.ko = true; Game.p2.state = 'ko'; Game.p2.x = 780;
    Game.p2.wins = 0; Game.round = 3;
    Game.winner = Game.p1; Game.roundWinner = Game.p1;
    Game.phase = 'matchEnd';
    Game.announce = 'EMBER WINS THE DUEL!'; Game.announceT = 600;
    Game.burst(780, 560, '#ffffff', 24);
  }
}

/* ---------------- boot & main loop ---------------- */
Game.p1 = makeFighter({ name: 'EMBER', title: 'the Spark Brawler', color: '#ff7a2f', dark: '#c33d00', glow: '#ffb347', x: 380, facing: 1, jumpPower: 1, speedMul: 1.05 });
Game.p2 = makeFighter({ name: 'TIDE', title: 'the Wave Brawler', color: '#2fa8ff', dark: '#0057a8', glow: '#7fe3ff', x: 900, facing: -1, jumpPower: 1.02, speedMul: 0.97 });
applyShotMode();

let last = nowMs(), acc = 0;
function loop(t) {
  requestAnimationFrame(loop);
  const dt = Math.min(100, t - last); last = t;
  acc += dt * Game.slowmo;
  if (!Game.shotFrozen) {
    while (acc >= 1000 / 60) { acc -= 1000 / 60; Game.update(); }
  } else acc = 0;
  Game.render();
  const dbg = document.getElementById('debug');
  if (dbg) dbg.textContent = JSON.stringify({
    phase: Game.phase, round: Game.round,
    p1hp: Game.p1.hp, p2hp: Game.p2.hp,
    p1wins: Game.p1.wins, p2wins: Game.p2.wins,
    timer: Math.ceil(Game.timer), demo: Game.demo,
    winner: Game.winner ? Game.winner.name : null,
  });
}
requestAnimationFrame(loop);

/* test hook: headless play-tests read this, players never see it */
window.__game = Game;
