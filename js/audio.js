/**
 * Audio controller: serialized SpeechSynthesis queue + gentle WebAudio SFX.
 * Prevents overlapping narration, respects mute, and cancels immediately on pause/background.
 */
import { APP_CONFIG } from './config.js';

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.baseRate = APP_CONFIG.ttsRateNormal;
    this.speakToken = 0;
    this.lastSpokenText = '';
  }

  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
    } catch (_) {}
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) this.cancelSpeech();
  }

  setRate(rate) {
    const n = Number(rate);
    if (!Number.isNaN(n) && n >= 0.5 && n <= 1.2) {
      this.baseRate = n;
    }
  }

  cancelSpeech() {
    this.speakToken += 1;
    try {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch (_) {}
  }

  pickEnglishVoice() {
    try {
      const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
      return (
        voices.find((v) => v.lang === 'en-US' && /Samantha|Karen|Google US English|Aria|Jenny|Natural/i.test(v.name)) ||
        voices.find((v) => v.lang === 'en-US') ||
        voices.find((v) => v.lang && v.lang.startsWith('en')) ||
        null
      );
    } catch (_) {
      return null;
    }
  }

  /**
   * Speak short English phrase cleanly without overlap.
   * Returns a Promise that resolves with { completed: boolean }.
   */
  speak(text, { slow = false, recordAsLast = true } = {}) {
    if (!text) return Promise.resolve({ completed: true });
    if (recordAsLast) this.lastSpokenText = text;
    this.cancelSpeech();
    const myToken = this.speakToken;

    if (this.muted || !('speechSynthesis' in window)) {
      return new Promise((resolve) => {
        setTimeout(() => resolve({ completed: myToken === this.speakToken }), 320);
      });
    }

    const chunks = String(text)
      .split('...')
      .map((s) => s.trim())
      .filter(Boolean);

    const voice = this.pickEnglishVoice();
    const rate = slow ? Math.max(0.55, this.baseRate - 0.18) : this.baseRate;

    return new Promise((resolve) => {
      let idx = 0;
      let done = false;

      // Safety fallback in case Safari/headless SpeechSynthesis never fires onend
      const safetyTimer = setTimeout(() => {
        if (!done) {
          done = true;
          resolve({ completed: myToken === this.speakToken });
        }
      }, Math.max(2200, chunks.length * 2600));

      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(safetyTimer);
        resolve({ completed: myToken === this.speakToken });
      };

      const next = () => {
        if (myToken !== this.speakToken) {
          finish();
          return;
        }
        if (idx >= chunks.length) {
          finish();
          return;
        }
        const u = new SpeechSynthesisUtterance(chunks[idx++]);
        u.lang = APP_CONFIG.ttsLang;
        if (voice) u.voice = voice;
        u.rate = rate;
        u.pitch = APP_CONFIG.ttsPitch;
        u.onend = () => {
          if (myToken !== this.speakToken) {
            finish();
            return;
          }
          setTimeout(next, slow ? 280 : 180);
        };
        u.onerror = () => finish();
        try {
          window.speechSynthesis.speak(u);
        } catch (_) {
          finish();
        }
      };

      next();
    });
  }

  /** Single gentle chime when it becomes the child's turn to speak. */
  playTurnCue() {
    if (this.muted) return;
    try {
      this.unlock();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.14);
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.19);
    } catch (_) {}
  }

  /** Crisp bat crack + cheerful mini organ fanfare on valid hit. */
  playHitCheer(isBig = true) {
    if (this.muted) return;
    try {
      this.unlock();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;

      // Wooden bat crack
      const nLen = Math.floor(this.ctx.sampleRate * 0.08);
      const buf = this.ctx.createBuffer(1, nLen, this.ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < nLen; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (nLen * 0.18));
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1480;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.32, now);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.ctx.destination);
      src.start(now);

      // Gentle cheerful chord arpeggio
      const notes = isBig
        ? [[523.25, 0.08], [659.25, 0.18], [783.99, 0.28], [1046.5, 0.40]]
        : [[523.25, 0.08], [659.25, 0.20], [783.99, 0.32]];
      for (const [freq, dt] of notes) {
        const osc = this.ctx.createOscillator();
        const og = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        og.gain.setValueAtTime(0.11, now + dt);
        og.gain.exponentialRampToValueAtTime(0.001, now + dt + 0.24);
        osc.connect(og);
        og.connect(this.ctx.destination);
        osc.start(now + dt);
        osc.stop(now + dt + 0.25);
      }
    } catch (_) {}
  }

  /** Soft gentle boop for encouragement (never a harsh error buzzer). */
  playGentleNudge() {
    if (this.muted) return;
    try {
      this.unlock();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(360, now);
      osc.frequency.exponentialRampToValueAtTime(440, now + 0.16);
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.21);
    } catch (_) {}
  }
}
