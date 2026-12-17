/**
 * Centralized tunable defaults for Coach Bear's Baseball Arcade.
 * All timing, speech, UI sizing, and reward thresholds live here.
 */
export const APP_CONFIG = Object.freeze({
  schemaVersion: 2,
  storageKey: 'oikid_baseball_state_v2',
  legacyStorageKeys: ['oikid_baseball_state_v1', 'oikid_review_state'],

  // Timings (ms)
  silenceWaitMs: 4000,         // Wait after recognizer.onstart before gentle clue
  clueWaitMs: 4000,            // Wait after clue before full model
  recognitionTimeoutMs: 12000, // Guard against stuck speech recognizer
  hitAnimationMs: 1650,        // Baseball hit & flight duration (1~2s)
  parentHoldMs: 3000,          // Long-press duration to open Parent Console

  // Speech defaults (adjustable in Parent Console)
  ttsRateNormal: 0.84,
  ttsRateSlow: 0.66,
  ttsPitch: 1.08,
  ttsLang: 'en-US',
  sttLang: 'en-US',

  // Touch target minimums (CSS px)
  micDiameterPx: 104,
  minTouchTargetPx: 64,
  minControlGapPx: 12,
  heroButtonMinHeightPx: 84,

  // Game lengths & reward thresholds
  quickBallCount: 5,
  fullBallCount: 10,
  cardUnlockThresholds: [
    { cardId: 'c1', effectiveBalls: 2 },
    { cardId: 'c2', effectiveBalls: 4 },
    { cardId: 'c3', effectiveBalls: 6 },
    { cardId: 'c4', effectiveBalls: 8 },
  ],
  championCardId: 'c5', // Unlocked ONLY by completing all 10/10 effective balls in a Full Game
});
