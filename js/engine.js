/**
 * Pure state machine, phrase matcher, reward calculator, and storage migration
 * for Coach Bear's Baseball Arcade.
 * Zero DOM dependencies — 100% unit-testable in Node.js and browser.
 */
import { APP_CONFIG } from './config.js';
import { LESSONS, TEAMMATES, buildSessionQuestions, getLessonById } from './lessons.js';

export const ASSISTANCE_RANK = Object.freeze({
  independent: 0,
  clue: 1,
  model: 2,
  chunked_repeat: 3,
});

export const EFFECTIVE_OUTCOMES = new Set(['complete', 'partial']);

let _uidCounter = 0;
export function makeId(prefix = 'id') {
  _uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${_uidCounter.toString(36)}`;
}

export function normalizeUtterance(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsOrderedPhrase(text, phrase) {
  const normText = normalizeUtterance(text);
  const normPhrase = normalizeUtterance(phrase);
  if (!normText || !normPhrase) return false;
  // Exact word-boundary subsequence check (strict order, never bag-of-words)
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(normPhrase)}(?:$|\\s)`);
  return re.test(normText);
}

/**
 * Evaluate speech recognition alternatives against a question's rules.
 * NOTE: This is pattern recognition (句型辨識), NOT pronunciation scoring.
 */
export function evaluatePhraseMatch(alternatives, question) {
  const list = (Array.isArray(alternatives) ? alternatives : [alternatives])
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  if (list.length === 0) {
    return {
      matchType: 'unconfirmed',
      outcome: 'unconfirmed',
      matchedText: '',
      displayTranscript: '',
    };
  }

  const primary = list[0];
  const safeDisplay = question.doNotStoreTranscript ? '[自我介紹句型]' : primary;

  // 1. Check explicit word-order mistakes FIRST so bag-of-words never falsely passes
  for (const raw of list) {
    if ((question.wordOrderMistakes || []).some((m) => containsOrderedPhrase(raw, m))) {
      return {
        matchType: 'word_order_error',
        outcome: 'unconfirmed',
        matchedText: raw,
        displayTranscript: safeDisplay,
      };
    }
  }

  // 2. Check complete ordered target phrases
  for (const raw of list) {
    if ((question.acceptedComplete || []).some((p) => containsOrderedPhrase(raw, p))) {
      // Special guard for self_intro: "my name is" or "i'm" / "i am" can be prefix
      return {
        matchType: 'complete',
        outcome: 'complete',
        matchedText: raw,
        displayTranscript: safeDisplay,
      };
    }
    // Prefix match for open-ended self intro ("my name is ___" / "i'm ___")
    if (question.doNotStoreTranscript) {
      const norm = normalizeUtterance(raw);
      if (/^(my name is|i'm|i am)\b/.test(norm)) {
        return {
          matchType: 'complete',
          outcome: 'complete',
          matchedText: '[self_intro]',
          displayTranscript: safeDisplay,
        };
      }
    }
  }

  // 3. Check partial target phrases (e.g., "Nice meet you" missing "to", or missing "too")
  for (const raw of list) {
    if ((question.acceptedPartial || []).some((p) => containsOrderedPhrase(raw, p))) {
      return {
        matchType: 'partial',
        outcome: 'partial',
        matchedText: raw,
        displayTranscript: safeDisplay,
      };
    }
  }

  // 4. Check self-intro mismatch when question asks to question someone else
  for (const raw of list) {
    const norm = normalizeUtterance(raw);
    if (
      (question.selfIntroMismatch || []).some((p) => norm.startsWith(normalizeUtterance(p)))
    ) {
      return {
        matchType: 'self_intro_mismatch',
        outcome: 'unconfirmed',
        matchedText: '[self_intro_mismatch]',
        displayTranscript: '[自我介紹句型]',
      };
    }
  }

  // 5. Check valid social greeting on Nice to meet you (e.g. saying "Hi!" to Puppy)
  for (const raw of list) {
    if ((question.socialReplies || []).some((p) => containsOrderedPhrase(raw, p))) {
      return {
        matchType: 'social_reply',
        outcome: 'unconfirmed',
        matchedText: raw,
        displayTranscript: safeDisplay,
      };
    }
  }

  // 6. Check "too"-only response on Nice to meet you, too!
  for (const raw of list) {
    if ((question.onlyTooReplies || []).some((p) => normalizeUtterance(raw) === normalizeUtterance(p))) {
      return {
        matchType: 'only_too',
        outcome: 'unconfirmed',
        matchedText: raw,
        displayTranscript: safeDisplay,
      };
    }
  }

  // 7. Everything else -> unconfirmed (do not guess or invent accuracy)
  return {
    matchType: 'unconfirmed',
    outcome: 'unconfirmed',
    matchedText: primary,
    displayTranscript: safeDisplay,
  };
}

/**
 * Create a brand-new game session with unique sessionId and dynamic 1..N numbering.
 */
export function createSession(lesson, mode = 'quick', options = {}) {
  const normalizedMode = mode === 'full' ? 'full' : 'quick';
  const questionList = buildSessionQuestions(lesson, normalizedMode);
  const subsetIndices = Array.isArray(options.onlyIndices) ? options.onlyIndices : null;

  const selected = subsetIndices
    ? questionList.filter((_, idx) => subsetIndices.includes(idx)).map((q, newIdx, arr) => ({
        ...q,
        sessionIndex: newIdx,
        displayNumber: newIdx + 1,
        totalInSession: arr.length,
      }))
    : questionList;

  const balls = selected.map((q) => ({
    sessionIndex: q.sessionIndex,
    displayNumber: q.displayNumber,
    totalInSession: q.totalInSession,
    questionId: q.questionId,
    lessonId: q.lessonId,
    patternKey: q.patternKey,
    patternLabel: q.patternLabel,
    preModeled: Boolean(q.preModeled),
    // Pre-modeled items NEVER start as independent
    assistance: q.preModeled ? 'model' : 'independent',
    outcome: 'pending', // pending | complete | partial | unconfirmed | skipped | tech_error
    hintStage: q.preModeled ? 2 : 0, // 0=none, 1=clue, 2=model, 3=chunked_repeat, 4=rest
    chunkIndex: 0,
    attempts: [],
    activeAttemptId: null,
    question: q,
  }));

  return {
    sessionId: makeId('sess'),
    lessonId: lesson.lessonId,
    lessonDate: lesson.date,
    mode: normalizedMode,
    isMakeupSession: Boolean(options.isMakeupSession),
    startedAt: new Date().toISOString(),
    currentIndex: 0,
    paused: false,
    coReadMode: false, // Parent co-read fallback: explicit no auto-assessment
    settled: false,
    settledResult: null,
    balls,
  };
}

export function getCurrentBall(session) {
  if (!session || session.currentIndex < 0 || session.currentIndex >= session.balls.length) {
    return null;
  }
  return session.balls[session.currentIndex];
}

/**
 * Escalate assistance level monotonically.
 * Never downgrades assistance (e.g., once 'model' was given, retrying stays >= 'model').
 */
export function escalateAssistance(ball, nextLevel) {
  if (!ball || !(nextLevel in ASSISTANCE_RANK)) return ball?.assistance;
  if (ASSISTANCE_RANK[nextLevel] > ASSISTANCE_RANK[ball.assistance]) {
    ball.assistance = nextLevel;
  }
  return ball.assistance;
}

/**
 * Trigger next pedagogical hint stage (technical errors do NOT call this!).
 */
export function advanceHintStage(ball) {
  if (!ball) return { stage: 0 };
  if (ball.hintStage < 1) {
    ball.hintStage = 1;
    escalateAssistance(ball, 'clue');
    return { stage: 1, type: 'clue' };
  }
  if (ball.hintStage < 2) {
    ball.hintStage = 2;
    escalateAssistance(ball, 'model');
    return { stage: 2, type: 'model' };
  }
  if (ball.hintStage < 3) {
    ball.hintStage = 3;
    ball.chunkIndex = 0;
    escalateAssistance(ball, 'chunked_repeat');
    return { stage: 3, type: 'chunked_repeat' };
  }
  ball.hintStage = 4;
  return { stage: 4, type: 'rest' };
}

/**
 * Begin a new speech recognition attempt with a unique attemptId.
 * Invalidates any previous in-flight attemptId on this ball.
 */
export function startAttempt(session) {
  const ball = getCurrentBall(session);
  if (!ball || session.settled || session.paused) return null;
  const attemptId = makeId('att');
  ball.activeAttemptId = attemptId;
  return attemptId;
}

/**
 * Submit a speech recognition result.
 * Guards against:
 * - late/stale attemptId from an earlier ball or cancelled mic session
 * - settled session or paused state
 * - duplicate scoring on the same ball
 */
export function submitAttemptResult(session, attemptId, payload) {
  if (!session || session.settled || session.paused) {
    return { accepted: false, reason: 'session_inactive' };
  }
  const ball = getCurrentBall(session);
  if (!ball) return { accepted: false, reason: 'no_current_ball' };
  if (!attemptId || ball.activeAttemptId !== attemptId) {
    return { accepted: false, reason: 'stale_attempt' };
  }

  // Consume attemptId so duplicate callbacks from the same recognition event are ignored
  ball.activeAttemptId = null;

  const timestamp = new Date().toISOString();

  // Technical error path: does NOT consume hint stage, does NOT award progress
  if (payload.techError) {
    const attemptRec = {
      attemptId,
      timestamp,
      type: 'tech_error',
      errorKind: payload.techError, // not_allowed | unsupported | network | no_speech | noise
      assistance: ball.assistance,
      outcome: 'tech_error',
    };
    ball.attempts.push(attemptRec);
    if (ball.outcome === 'pending') {
      ball.outcome = 'tech_error';
    }
    return {
      accepted: true,
      advance: false,
      matchType: 'tech_error',
      errorKind: payload.techError,
      ball,
    };
  }

  const evalRes = evaluatePhraseMatch(payload.alternatives || [], ball.question);
  const storedTranscript = ball.question.doNotStoreTranscript
    ? undefined
    : evalRes.displayTranscript;

  // Handle chunked repeat sub-steps if active (stage 3)
  if (ball.hintStage === 3 && evalRes.matchType !== 'complete') {
    const chunks = ball.question.chunkSteps || [];
    const currentChunk = chunks[ball.chunkIndex];
    if (
      currentChunk &&
      (payload.alternatives || []).some((a) => containsOrderedPhrase(a, currentChunk))
    ) {
      ball.chunkIndex += 1;
      ball.attempts.push({
        attemptId,
        timestamp,
        type: 'chunk_step',
        assistance: 'chunked_repeat',
        outcome: 'unconfirmed',
        transcript: storedTranscript,
      });
      if (ball.chunkIndex < chunks.length) {
        return {
          accepted: true,
          advance: false,
          matchType: 'chunk_progress',
          nextChunk: chunks[ball.chunkIndex],
          ball,
        };
      }
      // Finished all chunks -> now ask for full sentence together
      return {
        accepted: true,
        advance: false,
        matchType: 'chunk_ready_full',
        ball,
      };
    }
  }

  // Record attempt (retaining full retry process; ball still counts only ONCE)
  ball.attempts.push({
    attemptId,
    timestamp,
    type: 'speech',
    matchType: evalRes.matchType,
    assistance: ball.assistance,
    outcome: evalRes.outcome,
    transcript: storedTranscript,
  });

  if (evalRes.matchType === 'complete') {
    // Update ball outcome to complete while preserving assistance level
    ball.outcome = 'complete';
    return {
      accepted: true,
      advance: true,
      matchType: 'complete',
      assistance: ball.assistance,
      evalRes,
      ball,
    };
  }

  if (evalRes.matchType === 'partial') {
    // Partial counts as effective practice (Base Hit), unless already complete
    if (ball.outcome !== 'complete') {
      ball.outcome = 'partial';
    }
    return {
      accepted: true,
      advance: true,
      matchType: 'partial',
      assistance: ball.assistance,
      evalRes,
      ball,
    };
  }

  // Social reply ("Hi!" on Puppy's ball): warm reply + show model -> escalates assistance to 'model'
  if (evalRes.matchType === 'social_reply') {
    escalateAssistance(ball, 'model');
    ball.hintStage = Math.max(ball.hintStage, 2);
    if (ball.outcome === 'pending') ball.outcome = 'unconfirmed';
    return {
      accepted: true,
      advance: false,
      matchType: 'social_reply',
      evalRes,
      ball,
    };
  }

  // Self-intro mismatch / only_too / word_order_error -> stays on ball for retry
  if (ball.outcome === 'pending') {
    ball.outcome = 'unconfirmed';
  }
  return {
    accepted: true,
    advance: false,
    matchType: evalRes.matchType,
    evalRes,
    ball,
  };
}

export function skipCurrentBall(session) {
  if (!session || session.settled) return null;
  const ball = getCurrentBall(session);
  if (!ball) return null;
  ball.activeAttemptId = null;
  ball.outcome = 'skipped';
  return advanceBallIndex(session);
}

export function advanceBallIndex(session) {
  if (!session || session.settled) return { finished: true };
  session.currentIndex += 1;
  if (session.currentIndex >= session.balls.length) {
    return { finished: true };
  }
  return { finished: false, currentBall: session.balls[session.currentIndex] };
}

export function getSessionMetrics(session) {
  const total = session.balls.length;
  let effectiveCount = 0;
  let completeCount = 0;
  let partialCount = 0;
  let independentCompleteCount = 0;
  let skippedCount = 0;
  let unconfirmedCount = 0;
  let techErrorCount = 0;

  for (const b of session.balls) {
    if (b.outcome === 'complete') {
      completeCount += 1;
      effectiveCount += 1;
      if (b.assistance === 'independent' && !b.preModeled) {
        independentCompleteCount += 1;
      }
    } else if (b.outcome === 'partial') {
      partialCount += 1;
      effectiveCount += 1;
    } else if (b.outcome === 'skipped') {
      skippedCount += 1;
    } else if (b.outcome === 'tech_error') {
      techErrorCount += 1;
    } else {
      unconfirmedCount += 1;
    }
  }

  const allSkipped = total > 0 && effectiveCount === 0 && skippedCount === total;
  const completedFullSession = total > 0 && effectiveCount === total && !session.coReadMode;

  return {
    total,
    effectiveCount,
    completeCount,
    partialCount,
    independentCompleteCount,
    skippedCount,
    unconfirmedCount,
    techErrorCount,
    allSkipped,
    completedFullSession,
    unassessed: effectiveCount === 0 || session.coReadMode,
  };
}

// ==================== PERSISTENT STORE & LEGACY MIGRATION ====================

export function createDefaultStore() {
  return {
    schemaVersion: APP_CONFIG.schemaVersion,
    selectedLessonId: 'l1-u15-hello',
    demoSeen: false,
    settings: {
      ttsRate: APP_CONFIG.ttsRateNormal,
      muted: false,
      reducedMotionOverride: false,
    },
    unlockedCardsByLesson: {},      // { [lessonId]: string[] }
    unlockedTeammates: ['coach_bear'],
    lessonEffectiveCount: {},       // { [lessonId]: number }
    completedGamesCount: {},        // { [lessonId]: number }
    todayPracticedBalls: {},        // { "YYYY-MM-DD": number }
    settledSessionIds: [],          // Idempotency guard!
    sessionHistory: [],             // Summarized session records for Parent Console
    privateParentNotesByLesson: {}, // Local-only imported private class analysis
  };
}

export function migrateLegacyState(raw) {
  const base = createDefaultStore();
  if (!raw || typeof raw !== 'object') return base;

  // Already v2
  if (raw.schemaVersion === APP_CONFIG.schemaVersion) {
    return {
      ...base,
      ...raw,
      settings: { ...base.settings, ...(raw.settings || {}) },
      unlockedCardsByLesson: { ...(raw.unlockedCardsByLesson || {}) },
      unlockedTeammates: Array.isArray(raw.unlockedTeammates)
        ? [...new Set(['coach_bear', ...raw.unlockedTeammates])]
        : base.unlockedTeammates,
      lessonEffectiveCount: { ...(raw.lessonEffectiveCount || {}) },
      completedGamesCount: { ...(raw.completedGamesCount || {}) },
      todayPracticedBalls: { ...(raw.todayPracticedBalls || {}) },
      settledSessionIds: Array.isArray(raw.settledSessionIds) ? [...raw.settledSessionIds] : [],
      sessionHistory: Array.isArray(raw.sessionHistory) ? [...raw.sessionHistory] : [],
      privateParentNotesByLesson: { ...(raw.privateParentNotesByLesson || {}) },
    };
  }

  // Legacy v1 migration: preserve old unlocked cards & history without losing rights
  const legacyCards = Array.isArray(raw.unlockedCards) ? raw.unlockedCards : [];
  if (legacyCards.length > 0) {
    base.unlockedCardsByLesson['l1-u15-hello'] = [...new Set(legacyCards)];
  }
  if (typeof raw.stars === 'number' && raw.stars > 0) {
    base.completedGamesCount['l1-u15-hello'] = raw.stars;
  }
  if (Array.isArray(raw.logs) && raw.logs.length > 0) {
    base.sessionHistory.push({
      sessionId: 'legacy_migrated_v1',
      lessonId: 'l1-u15-hello',
      date: new Date().toISOString().slice(0, 10),
      mode: 'legacy',
      effectiveCount: raw.logs.filter((l) => l.method === 'homerun' || l.method === 'hit').length,
      total: raw.logs.length,
      balls: [],
      migratedFromV1: true,
    });
  }
  return base;
}

export function loadStoreFromStorage(storage) {
  if (!storage) return createDefaultStore();
  try {
    const v2Raw = storage.getItem(APP_CONFIG.storageKey);
    if (v2Raw) {
      return migrateLegacyState(JSON.parse(v2Raw));
    }
    for (const legacyKey of APP_CONFIG.legacyStorageKeys) {
      const oldRaw = storage.getItem(legacyKey);
      if (oldRaw) {
        const migrated = migrateLegacyState(JSON.parse(oldRaw));
        storage.setItem(APP_CONFIG.storageKey, JSON.stringify(migrated));
        return migrated;
      }
    }
  } catch (_) {}
  return createDefaultStore();
}

export function saveStoreToStorage(storage, store) {
  if (!storage) return;
  try {
    storage.setItem(APP_CONFIG.storageKey, JSON.stringify(store));
  } catch (_) {}
}

/**
 * Settle a finished session ONCE (strictly idempotent).
 * Enforces:
 * - Zero effective practice -> zero hits/completions/cards unlocked
 * - c1..c4 unlock at 2, 4, 6, 8 cumulative effective balls for that lesson
 * - c5 unlocks ONLY on Full 10-ball game with 10/10 effective balls (NEVER in Quick mode!)
 * - Returns ONLY newlyUnlockedCardIds (never re-awards already owned cards)
 */
export function settleSession(store, session, todayDateStr = new Date().toISOString().slice(0, 10)) {
  if (!session) return null;
  if (session.settled && session.settledResult) {
    return session.settledResult;
  }
  if (store.settledSessionIds.includes(session.sessionId)) {
    session.settled = true;
    return session.settledResult;
  }

  const lesson = getLessonById(session.lessonId);
  const metrics = getSessionMetrics(session);
  const newlyUnlockedCardIds = [];
  const newlyUnlockedTeammateIds = [];

  if (!session.coReadMode && metrics.effectiveCount > 0) {
    // Update cumulative effective balls for this lesson (each ball in session counted at most once)
    const prevEffective = store.lessonEffectiveCount[session.lessonId] || 0;
    const newEffective = prevEffective + metrics.effectiveCount;
    store.lessonEffectiveCount[session.lessonId] = newEffective;

    // Update today's practiced balls counter
    store.todayPracticedBalls[todayDateStr] =
      (store.todayPracticedBalls[todayDateStr] || 0) + metrics.effectiveCount;

    // Only count a completed game if ALL balls in the session had effective practice
    if (metrics.completedFullSession) {
      store.completedGamesCount[session.lessonId] =
        (store.completedGamesCount[session.lessonId] || 0) + 1;
    }

    // Unlock teammates met in effective balls
    for (const b of session.balls) {
      if (EFFECTIVE_OUTCOMES.has(b.outcome) && b.question.unlockTeammateId) {
        if (!store.unlockedTeammates.includes(b.question.unlockTeammateId)) {
          store.unlockedTeammates.push(b.question.unlockTeammateId);
          newlyUnlockedTeammateIds.push(b.question.unlockTeammateId);
        }
      }
    }

    // Unlock cards strictly by cardId and rules
    const ownedSet = new Set(store.unlockedCardsByLesson[session.lessonId] || []);
    const lessonCards = lesson?.cards || [];

    for (const card of lessonCards) {
      if (ownedSet.has(card.cardId)) continue;
      if (card.requiresFullGame) {
        // Champion 10-ball card: ONLY in Full mode with all 10/10 effective balls!
        const qualifiesChampion =
          session.mode === 'full' &&
          metrics.total === APP_CONFIG.fullBallCount &&
          metrics.effectiveCount === APP_CONFIG.fullBallCount;
        if (qualifiesChampion) {
          ownedSet.add(card.cardId);
          newlyUnlockedCardIds.push(card.cardId);
        }
      } else if (newEffective >= card.requiredEffectiveBalls) {
        ownedSet.add(card.cardId);
        newlyUnlockedCardIds.push(card.cardId);
      }
    }
    store.unlockedCardsByLesson[session.lessonId] = [...ownedSet];
  }

  // Record clean privacy-safe session summary for Parent Console
  const sessionRecord = {
    sessionId: session.sessionId,
    lessonId: session.lessonId,
    date: todayDateStr,
    mode: session.mode,
    coReadMode: Boolean(session.coReadMode),
    total: metrics.total,
    effectiveCount: metrics.effectiveCount,
    completeCount: metrics.completeCount,
    partialCount: metrics.partialCount,
    independentCompleteCount: metrics.independentCompleteCount,
    skippedCount: metrics.skippedCount,
    unconfirmedCount: metrics.unconfirmedCount,
    techErrorCount: metrics.techErrorCount,
    unassessed: metrics.unassessed,
    newlyUnlockedCardIds,
    balls: session.balls.map((b) => ({
      displayNumber: b.displayNumber,
      questionId: b.questionId,
      patternKey: b.patternKey,
      patternLabel: b.patternLabel,
      preModeled: b.preModeled,
      assistance: b.assistance,
      outcome: b.outcome,
      attemptCount: b.attempts.length,
    })),
  };

  store.settledSessionIds.push(session.sessionId);
  store.sessionHistory.push(sessionRecord);

  const result = {
    sessionId: session.sessionId,
    metrics,
    newlyUnlockedCardIds,
    newlyUnlockedTeammateIds,
    skippedIndices: session.balls
      .filter((b) => b.outcome === 'skipped')
      .map((b) => b.sessionIndex),
  };

  session.settled = true;
  session.settledResult = result;
  return result;
}

// ==================== PARENT ANALYTICS MATRIX ====================

export function buildParentReport(store, filter = {}) {
  const { lessonId = 'all', date = 'all' } = filter;
  const filteredSessions = (store.sessionHistory || []).filter((s) => {
    if (lessonId !== 'all' && s.lessonId !== lessonId) return false;
    if (date !== 'all' && s.date !== date) return false;
    return true;
  });

  const rowsByPattern = new Map();
  let totalEffective = 0;
  let totalUnconfirmed = 0;
  let totalTechErrors = 0;
  let coReadSessions = 0;

  for (const s of filteredSessions) {
    if (s.coReadMode) {
      coReadSessions += 1;
      continue;
    }
    totalEffective += s.effectiveCount || 0;
    totalUnconfirmed += s.unconfirmedCount || 0;
    totalTechErrors += s.techErrorCount || 0;

    for (const b of s.balls || []) {
      const row = rowsByPattern.get(b.patternKey) || {
        patternKey: b.patternKey,
        patternLabel: b.patternLabel,
        independentComplete: 0,
        clueComplete: 0,
        repeatComplete: 0,
        partial: 0,
        skipped: 0,
        unconfirmed: 0,
        techError: 0,
        priorIndependentCount: 0,
        suggestionZh: '',
      };

      if (b.outcome === 'complete') {
        if (b.assistance === 'independent' && !b.preModeled) {
          row.independentComplete += 1;
        } else if (b.assistance === 'clue') {
          row.clueComplete += 1;
        } else {
          row.repeatComplete += 1;
        }
      } else if (b.outcome === 'partial') {
        row.partial += 1;
      } else if (b.outcome === 'skipped') {
        row.skipped += 1;
      } else if (b.outcome === 'tech_error') {
        row.techError += 1;
      } else {
        row.unconfirmed += 1;
      }
      rowsByPattern.set(b.patternKey, row);
    }
  }

  // Generate actionable next-step suggestions based on real observed rows
  const rows = [...rowsByPattern.values()].map((r) => {
    let suggestionZh = '保持輕鬆自然開口！';
    if (r.partial > 0) {
      suggestionZh = r.patternKey.includes('nice_to_meet_you')
        ? '用四拍節奏輕拍手練 to（Nice・to・meet・you）'
        : '肯定嘗試後，慢速自然帶出完整句';
    } else if (r.repeatComplete > 0 && r.independentComplete === 0) {
      suggestionZh = '已能跟讀，下次拉長等待時間鼓勵自己開口';
    } else if (r.clueComplete > 0 && r.independentComplete === 0) {
      suggestionZh = '給第一個開頭音就能接出來，快要獨立囉';
    } else if (r.skipped > 0 && r.independentComplete === 0) {
      suggestionZh = '改天用角色玩偶輕鬆帶過，不給壓力';
    } else if (r.independentComplete >= 2) {
      suggestionZh = '表現穩定，換生活新情境自然應用即可';
    }
    return { ...r, suggestionZh };
  });

  // Pick 1 tailored parent-child home activity for the pattern needing the most support
  const needingHelp = [...rows].sort((a, b) => {
    const scoreA = a.partial * 3 + a.repeatComplete * 2 + a.skipped * 2 - a.independentComplete * 3;
    const scoreB = b.partial * 3 + b.repeatComplete * 2 + b.skipped * 2 - b.independentComplete * 3;
    return scoreB - scoreA;
  })[0];

  let homePlayIdeaZh = '開始玩一場 5 球冒險，這裡就會依哥哥實際表現給出專屬親子小遊戲！';
  if (needingHelp && totalEffective > 0) {
    if (needingHelp.patternKey === 'whats_your_name') {
      homePlayIdeaZh = '🧸 親子小遊戲：拿兩隻新玩偶藏在背後，讓哥哥問兩次「What\'s your name?」玩偶才跳出來公布名字！';
    } else if (needingHelp.patternKey.includes('nice_to_meet_you')) {
      homePlayIdeaZh = '🤝 親子小遊戲：跟哥哥輪流戴棒球帽假裝新隊友，握手時一起用四拍節奏說「Nice・to・meet・you!」';
    } else {
      homePlayIdeaZh = `⚾ 親子小遊戲：洗澡或出門前，用生活小情境自然練一次「${needingHelp.patternLabel}」並擊掌！`;
    }
  }

  return {
    unassessed: totalEffective === 0,
    sessionCount: filteredSessions.length,
    coReadSessions,
    totalEffective,
    totalUnconfirmed,
    totalTechErrors,
    rows,
    homePlayIdeaZh,
    availableDates: [...new Set((store.sessionHistory || []).map((s) => s.date))].sort().reverse(),
  };
}

export function getCardById(cardId, lessonId = 'l1-u15-hello') {
  const lesson = getLessonById(lessonId) || LESSONS[0];
  return (lesson?.cards || []).find((c) => c.cardId === cardId) || null;
}

export function getTeammateById(teammateId) {
  return TEAMMATES.find((t) => t.id === teammateId) || null;
}
