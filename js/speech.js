/**
 * Speech recognition wrapper with strict attemptId isolation,
 * post-onstart silence timer, mid-sentence pause tolerance,
 * and distinct technical error classification.
 */
import { APP_CONFIG } from './config.js';

export class SpeechController {
  constructor() {
    this.recognition = null;
    this.activeAttemptId = null;
    this.isListening = false;
    this.speechStarted = false;
    this.silenceTimer = null;
    this.hardTimeoutTimer = null;
  }

  isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  stop() {
    clearTimeout(this.silenceTimer);
    clearTimeout(this.hardTimeoutTimer);
    this.silenceTimer = null;
    this.hardTimeoutTimer = null;
    this.isListening = false;
    this.speechStarted = false;
    this.activeAttemptId = null;
    if (this.recognition) {
      try {
        this.recognition.onstart = null;
        this.recognition.onspeechstart = null;
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.abort();
      } catch (_) {}
      this.recognition = null;
    }
  }

  /**
   * Start listening for a specific attemptId.
   * Callbacks receive attemptId so stale events are always ignored.
   */
  start({
    attemptId,
    silenceWaitMs = APP_CONFIG.silenceWaitMs,
    onStarted,
    onSpeechStart,
    onResult,
    onSilence,
    onTechError,
    onEnded,
  }) {
    this.stop();

    if (!this.isSupported()) {
      onTechError?.(attemptId, 'unsupported');
      return false;
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = APP_CONFIG.sttLang;
    rec.interimResults = false;
    rec.continuous = false;
    rec.maxAlternatives = 4;

    this.recognition = rec;
    this.activeAttemptId = attemptId;
    this.speechStarted = false;

    rec.onstart = () => {
      if (this.activeAttemptId !== attemptId) return;
      this.isListening = true;
      onStarted?.(attemptId);

      // Start silence timer ONLY AFTER recognizer is genuinely ready!
      clearTimeout(this.silenceTimer);
      this.silenceTimer = setTimeout(() => {
        if (this.activeAttemptId !== attemptId || this.speechStarted) return;
        this.stop();
        onSilence?.(attemptId);
      }, silenceWaitMs);

      clearTimeout(this.hardTimeoutTimer);
      this.hardTimeoutTimer = setTimeout(() => {
        if (this.activeAttemptId !== attemptId) return;
        this.stop();
        onTechError?.(attemptId, 'no_speech');
      }, APP_CONFIG.recognitionTimeoutMs);
    };

    rec.onspeechstart = () => {
      if (this.activeAttemptId !== attemptId) return;
      // Child started speaking -> cancel silence timer so mid-sentence pauses aren't cut off!
      this.speechStarted = true;
      clearTimeout(this.silenceTimer);
      onSpeechStart?.(attemptId);
    };

    rec.onresult = (ev) => {
      if (this.activeAttemptId !== attemptId) return;
      const alts = [];
      const firstResult = ev.results && ev.results[0];
      if (firstResult) {
        for (let i = 0; i < firstResult.length; i++) {
          const t = firstResult[i]?.transcript?.trim();
          if (t) alts.push(t);
        }
      }
      this.stop();
      if (alts.length === 0) {
        onTechError?.(attemptId, 'noise');
      } else {
        onResult?.(attemptId, alts);
      }
    };

    rec.onerror = (ev) => {
      if (this.activeAttemptId !== attemptId) return;
      const err = ev?.error || 'unknown';
      this.stop();
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        onTechError?.(attemptId, 'not_allowed');
      } else if (err === 'network') {
        onTechError?.(attemptId, 'network');
      } else if (err === 'no-speech') {
        onSilence?.(attemptId);
      } else if (err === 'audio-capture') {
        onTechError?.(attemptId, 'not_allowed');
      } else {
        onTechError?.(attemptId, 'noise');
      }
    };

    rec.onend = () => {
      if (this.activeAttemptId !== attemptId) return;
      const hadSpeech = this.speechStarted;
      this.stop();
      onEnded?.(attemptId, { hadSpeech });
    };

    try {
      rec.start();
      return true;
    } catch (_) {
      this.stop();
      onTechError?.(attemptId, 'not_allowed');
      return false;
    }
  }
}
