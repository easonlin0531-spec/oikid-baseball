/**
 * 60fps HTML5 Canvas stadium & character renderer for Coach Bear's Baseball Arcade.
 * Supports Home Lobby, In-Game Turn Cues, Pitcher->Growing Ball->Swing Hit Arc,
 * Nametag Flip Reveal (??? -> FRED/MAX), Team Bus, and Reduced Motion.
 */

export class StadiumRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.animId = null;
    this.t = 0;
    this.particles = [];
    this.reducedMotion = false;
    this.mode = 'lobby'; // 'lobby' | 'game'
    this.state = {
      scene: 'morning_field',
      character: 'coach_bear',
      speaking: false,
      listening: false,
      phase: 'idle', // 'idle' | 'hit' | 'demo'
      phaseStart: 0,
      bubbleText: '',
      nametagText: '',
      nametagRevealed: false,
      showHandshake: false,
      showCoachHelper: false,
      highlightBeatIndex: -1,
    };
  }

  setReducedMotion(val) {
    this.reducedMotion = Boolean(val);
  }

  setMode(mode) {
    this.mode = mode;
  }

  updateState(patch) {
    Object.assign(this.state, patch);
  }

  triggerHit(isBig = true) {
    this.state.phase = 'hit';
    this.state.phaseStart = performance.now();
    const w = this.canvas?.width || 640;
    const h = this.canvas?.height || 280;
    if (!this.reducedMotion) {
      this.spawnSparkles(w * 0.52, h * 0.48, isBig ? 42 : 22);
    }
  }

  spawnSparkles(x, y, count = 30) {
    const colors = ['#facc15', '#38bdf8', '#4ade80', '#f472b6', '#ffffff'];
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 2 + Math.random() * 6.5;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 2.5,
        size: 4 + Math.random() * 5,
        color: colors[i % colors.length],
        life: 48 + Math.random() * 20,
      });
    }
  }

  start() {
    if (!this.canvas || !this.ctx) return;
    this.stop();
    const loop = () => {
      this.draw();
      this.animId = requestAnimationFrame(loop);
    };
    loop();
  }

  stop() {
    if (this.animId) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
  }

  draw() {
    if (!this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const w = this.canvas.clientWidth || 640;
    const h = this.canvas.clientHeight || 260;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    if (!this.reducedMotion) {
      this.t += 0.028;
    }

    if (this.mode === 'lobby') {
      this.drawLobby(ctx, w, h);
    } else {
      this.drawGameStage(ctx, w, h);
    }
  }

  drawSkyAndField(ctx, w, h, scene) {
    const isSunset = scene === 'sunset_field';
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    if (isSunset) {
      sky.addColorStop(0, '#f97316');
      sky.addColorStop(0.55, '#fdba74');
      sky.addColorStop(1, '#fef3c7');
    } else {
      sky.addColorStop(0, '#0284c7');
      sky.addColorStop(0.62, '#7dd3fc');
      sky.addColorStop(1, '#fef9c3');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Sun
    const sx = w * 0.85;
    const sy = isSunset ? h * 0.36 : h * 0.22;
    ctx.fillStyle = 'rgba(253, 224, 71, 0.3)';
    ctx.beginPath();
    ctx.arc(sx, sy, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(sx, sy, 23, 0, Math.PI * 2);
    ctx.fill();

    // Stadium fence
    ctx.fillStyle = '#1e3a8a';
    ctx.fillRect(0, h * 0.54, w, h * 0.12);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, h * 0.54, w, 4);

    // Green outfield & warm infield
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(0, h * 0.65, w, h * 0.35);
    ctx.fillStyle = 'rgba(217, 119, 6, 0.36)';
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.96, w * 0.42, h * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Team bus prop for Mama Bear scene
    if (scene === 'team_bus') {
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.roundRect(w * 0.62, h * 0.36, Math.min(148, w * 0.26), 74, 14);
      ctx.fill();
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(w * 0.65, h * 0.42, Math.min(82, w * 0.14), 28);
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.arc(w * 0.67, h * 0.63, 12, 0, Math.PI * 2);
      ctx.arc(w * 0.78, h * 0.63, 12, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawBaseball(ctx, x, y, r, rot = 0) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = '#fef08a';
    ctx.strokeStyle = '#ca8a04';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(-r * 0.62, 0, r * 0.55, -0.7, 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(r * 0.62, 0, r * 0.55, Math.PI - 0.7, Math.PI + 0.7);
    ctx.stroke();
    ctx.restore();
  }

  drawCharacter(ctx, id, x, y, scale, { speaking = false, wave = false, extendHand = false, jump = false } = {}) {
    const bob = jump ? -Math.abs(Math.sin(this.t * 8)) * 18 : Math.sin(this.t * 2) * 3;
    ctx.save();
    ctx.translate(x, y + bob);
    ctx.scale(scale, scale);

    const palette = {
      coach_bear: { head: '#b45309', ear: '#92400e', body: '#dc2626', muzzle: '#fde68a', cap: '#1d4ed8' },
      puppy: { head: '#f97316', ear: '#ea580c', body: '#2563eb', muzzle: '#fff7ed', cap: null, pointy: true },
      squirrel: { head: '#a16207', ear: '#854d0e', body: '#7c3aed', muzzle: '#fef3c7', cap: null },
      hippo_fred: { head: '#64748b', ear: '#475569', body: '#334155', muzzle: '#cbd5e1', cap: null, big: true },
      mama_bear: { head: '#b45309', ear: '#92400e', body: '#ec4899', muzzle: '#fde68a', cap: null },
      cap_max: { head: '#ea580c', ear: '#c2410c', body: '#0284c7', muzzle: '#fff7ed', cap: '#16a34a', pointy: true },
    }[id] || { head: '#b45309', ear: '#92400e', body: '#dc2626', muzzle: '#fde68a', cap: '#1d4ed8' };

    // Ears
    ctx.fillStyle = palette.ear;
    if (palette.pointy) {
      ctx.beginPath();
      ctx.moveTo(-24, -32);
      ctx.lineTo(-15, -56);
      ctx.lineTo(-4, -36);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(24, -32);
      ctx.lineTo(15, -56);
      ctx.lineTo(4, -36);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(-22, -44, 11, 0, Math.PI * 2);
      ctx.arc(22, -44, 11, 0, Math.PI * 2);
      ctx.fill();
    }

    // Body
    ctx.fillStyle = palette.body;
    ctx.beginPath();
    ctx.roundRect(-24, -4, 48, 46, 18);
    ctx.fill();

    // Head
    const hr = palette.big ? 32 : 28;
    ctx.fillStyle = palette.head;
    ctx.beginPath();
    ctx.arc(0, -24, hr, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.muzzle;
    ctx.beginPath();
    ctx.ellipse(0, -15, palette.big ? 22 : 15, 11, 0, 0, Math.PI * 2);
    ctx.fill();

    // Cap
    if (palette.cap) {
      ctx.fillStyle = palette.cap;
      ctx.beginPath();
      ctx.arc(0, -34, 26, Math.PI, 0);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-4, -38, 35, 7, 3);
      ctx.fill();
    }

    // Eyes
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-10, -27, 3.6, 0, Math.PI * 2);
    ctx.arc(10, -27, 3.6, 0, Math.PI * 2);
    ctx.fill();

    // Mouth (animates when speaking)
    if (speaking && !this.reducedMotion) {
      const openH = 3 + Math.abs(Math.sin(this.t * 11)) * 6;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.ellipse(0, -11, 6, openH, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, -13, 6.5, 0.2, Math.PI - 0.2);
      ctx.stroke();
    }

    // Arm gesture (wave or handshake reach)
    ctx.save();
    ctx.translate(22, 6);
    if (wave) {
      ctx.rotate((this.reducedMotion ? -0.6 : Math.sin(this.t * 5) * 0.35 - 0.7));
      ctx.strokeStyle = palette.head;
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(22, -16);
      ctx.stroke();
    } else if (extendHand) {
      ctx.strokeStyle = palette.head;
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 2);
      ctx.lineTo(28, 4);
      ctx.stroke();
      ctx.fillStyle = '#fde68a';
      ctx.beginPath();
      ctx.arc(31, 4, 7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.restore();
  }

  drawLobby(ctx, w, h) {
    this.drawSkyAndField(ctx, w, h, 'morning_field');
    const scale = Math.min(1.08, Math.max(0.75, h / 235));
    // Coach Bear waving on left, Puppy holding baseball on right
    this.drawCharacter(ctx, 'coach_bear', w * 0.36, h * 0.66, scale, { wave: true });
    this.drawCharacter(ctx, 'puppy', w * 0.64, h * 0.68, scale * 0.94, {});
    this.drawBaseball(ctx, w * 0.64 - 28 * scale, h * 0.68 + 8 * scale, 12 * scale, 0.3);
  }

  drawGameStage(ctx, w, h) {
    const s = this.state;
    this.drawSkyAndField(ctx, w, h, s.scene);
    const scale = Math.min(1.12, Math.max(0.74, h / 250));
    const charX = w * 0.5;
    const charY = h * 0.61;
    const isHit = s.phase === 'hit';
    const elapsed = isHit ? (performance.now() - s.phaseStart) / 1000 : 0;

    // Draw main character
    this.drawCharacter(ctx, s.character, charX, charY, scale, {
      speaking: s.speaking,
      wave: s.character === 'coach_bear' || isHit,
      extendHand: s.showHandshake,
      jump: isHit,
    });

    // Helper Coach Bear peeking in when assisting
    if (s.showCoachHelper && s.character !== 'coach_bear') {
      this.drawCharacter(ctx, 'coach_bear', w * 0.2, h * 0.66, scale * 0.78, {
        speaking: s.speaking,
        wave: true,
      });
    }

    // Mystery Nametag (??? -> FRED / MAX)
    if (s.nametagText) {
      const tagW = 88;
      const tagH = 30;
      const tx = charX - tagW / 2;
      const ty = charY + 12 * scale;
      ctx.fillStyle = s.nametagRevealed ? '#facc15' : '#ffffff';
      ctx.strokeStyle = s.nametagRevealed ? '#b45309' : '#334155';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(tx, ty, tagW, tagH, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = '900 15px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(s.nametagText, charX, ty + tagH / 2 + 1);
    }

    // Speaking Ear Cue + Speech Bubble near character
    if (s.bubbleText) {
      const bw = Math.min(w * 0.72, Math.max(150, s.bubbleText.length * 10 + 44));
      const bh = 38;
      const bx = charX - bw / 2;
      const by = Math.max(10, charY - 98 * scale);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = s.speaking ? '#0284c7' : '#cbd5e1';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 19);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 15px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(s.bubbleText, charX, by + bh / 2);
    }

    // Blue ear badge when character speaks
    if (s.speaking) {
      ctx.fillStyle = '#0284c7';
      ctx.beginPath();
      ctx.arc(w - 34, 30, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '16px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('👂', w - 34, 31);
    }

    // Baseball & Bat (scene props — NO clickable glow ring!)
    const batX = w * 0.68;
    const batY = h * 0.88;
    ctx.save();
    ctx.translate(batX, batY);
    const batAngle = isHit
      ? -2.1 + Math.min(elapsed * 10, 2.5)
      : s.listening
        ? -0.75
        : -0.35;
    ctx.rotate(batAngle);
    ctx.fillStyle = '#d97706';
    ctx.beginPath();
    ctx.roundRect(-64, -6, 64, 12, 6);
    ctx.fill();
    ctx.restore();

    if (isHit) {
      if (elapsed < 0.45) {
        // Pitcher -> growing ball toward home plate
        const p = elapsed / 0.45;
        const bx = w * 0.5;
        const by = h * 0.56 + p * (h * 0.28);
        this.drawBaseball(ctx, bx, by, 8 + p * 12, elapsed * 14);
      } else {
        // Bat swing -> ball flies out in an arc!
        const p = Math.min((elapsed - 0.45) / 1.1, 1);
        const bx = w * 0.5 + p * (w * 0.38);
        const by = h * 0.84 - Math.sin(p * Math.PI * 0.85) * (h * 0.68);
        this.drawBaseball(ctx, bx, by, Math.max(5, 20 * (1 - p * 0.72)), elapsed * 22);
      }
    }

    // Sparkle particles
    this.particles = this.particles.filter((pt) => pt.life > 0);
    for (const pt of this.particles) {
      pt.x += pt.vx;
      pt.y += pt.vy;
      pt.vy += 0.2;
      pt.life -= 1;
      ctx.globalAlpha = Math.max(0, pt.life / 60);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x, pt.y, pt.size, pt.size);
    }
    ctx.globalAlpha = 1;
  }
}
