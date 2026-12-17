import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { LESSONS, getLessonById, getPlayableLessons } from '../js/lessons.js';
import {
  advanceBallIndex,
  advanceHintStage,
  buildParentReport,
  createDefaultStore,
  createSession,
  evaluatePhraseMatch,
  getCardById,
  getCurrentBall,
  migrateLegacyState,
  settleSession,
  skipCurrentBall,
  startAttempt,
  submitAttemptResult,
} from '../js/engine.js';

const lesson15 = getLessonById('l1-u15-hello');

test('Quick mode has exactly 5 balls (1/5..5/5) and no hardcoded Pitch 10 labels', () => {
  const session = createSession(lesson15, 'quick');
  assert.equal(session.balls.length, 5);
  assert.deepEqual(
    session.balls.map((b) => `${b.displayNumber}/${b.totalInSession}`),
    ['1/5', '2/5', '3/5', '4/5', '5/5']
  );
  for (const b of session.balls) {
    assert.ok(!/pitch\s*\d+/i.test(b.question.scenarioAudioEn));
    assert.ok(!/pitch\s*\d+/i.test(b.question.replyAudioEn));
    assert.ok(b.questionId.length > 0);
  }
});

test('Full mode has exactly 10 balls (1/10..10/10) and ball 4 is pre-modeled (never independent)', () => {
  const session = createSession(lesson15, 'full');
  assert.equal(session.balls.length, 10);
  assert.equal(session.balls[9].displayNumber, 10);
  assert.equal(session.balls[9].totalInSession, 10);
  assert.equal(session.balls[3].preModeled, true);
  assert.equal(session.balls[3].assistance, 'model');
});

test('All 5 balls skipped: 0 effective, 5 skipped, unassessed, 0 completions, 0 cards', () => {
  const store = createDefaultStore();
  const session = createSession(lesson15, 'quick');
  for (let i = 0; i < 5; i++) {
    skipCurrentBall(session);
  }
  const result = settleSession(store, session, '2026-12-17');
  assert.equal(result.metrics.effectiveCount, 0);
  assert.equal(result.metrics.skippedCount, 5);
  assert.equal(result.metrics.allSkipped, true);
  assert.equal(result.metrics.unassessed, true);
  assert.equal(result.newlyUnlockedCardIds.length, 0);
  assert.equal(store.completedGamesCount['l1-u15-hello'] || 0, 0);
  assert.equal((store.unlockedCardsByLesson['l1-u15-hello'] || []).length, 0);
  const report = buildParentReport(store);
  assert.equal(report.unassessed, true);
});

test('Quick mode cumulative 10 effective balls unlocks c1..c4 but NEVER unlocks c5 (10-Ball Champion)', () => {
  const store = createDefaultStore();
  const answers = ['Hello!', 'Nice to meet you!', 'Nice to meet you, too!', "What's your name?", 'Goodbye!'];

  for (let game = 0; game < 2; game++) {
    const session = createSession(lesson15, 'quick');
    for (let i = 0; i < 5; i++) {
      const att = startAttempt(session);
      const res = submitAttemptResult(session, att, { alternatives: [answers[i]] });
      assert.equal(res.accepted, true);
      assert.equal(res.matchType, 'complete');
      advanceBallIndex(session);
    }
    const settled = settleSession(store, session, '2026-12-17');
    assert.ok(!settled.newlyUnlockedCardIds.includes('c5'));
  }

  const owned = store.unlockedCardsByLesson['l1-u15-hello'] || [];
  assert.deepEqual(owned.sort(), ['c1', 'c2', 'c3', 'c4']);
  assert.ok(!owned.includes('c5'), 'Quick mode must NEVER unlock c5');
});

test('Full mode 10/10 effective unlocks c5 and re-settling does NOT duplicate cards or counts', () => {
  const store = createDefaultStore();
  const fullAnswers = [
    'Hello!',
    'My name is Superstar',
    'Good morning!',
    'Nice to meet you!',
    'Nice to meet you!',
    'Nice to meet you, too!',
    "What's your name?",
    'Nice to meet you!',
    'What is your name?',
    'Goodbye!',
  ];
  const session = createSession(lesson15, 'full');
  for (let i = 0; i < 10; i++) {
    const att = startAttempt(session);
    const res = submitAttemptResult(session, att, { alternatives: [fullAnswers[i]] });
    assert.equal(res.accepted, true, `Ball ${i + 1} should be accepted`);
    assert.equal(res.matchType, 'complete', `Ball ${i + 1} should be complete`);
    advanceBallIndex(session);
  }

  // Privacy check: Ball 2 (self_intro) must NEVER store spoken transcript
  assert.equal(session.balls[1].attempts[0].transcript, undefined);

  const settled1 = settleSession(store, session, '2026-12-17');
  assert.ok(settled1.newlyUnlockedCardIds.includes('c5'));
  assert.equal(settled1.metrics.independentCompleteCount, 9, 'Ball 4 is pre-modeled so only 9 can be independent');
  assert.equal(store.completedGamesCount['l1-u15-hello'], 1);

  // Re-settling the same session must be idempotent
  const settled2 = settleSession(store, session, '2026-12-17');
  assert.equal(settled2, settled1);
  assert.equal(store.completedGamesCount['l1-u15-hello'], 1);

  // Playing a second full game should NOT re-show c5 as newly unlocked
  const session2 = createSession(lesson15, 'full');
  for (let i = 0; i < 10; i++) {
    const att = startAttempt(session2);
    submitAttemptResult(session2, att, { alternatives: [fullAnswers[i]] });
    advanceBallIndex(session2);
  }
  const settled3 = settleSession(store, session2, '2026-12-17');
  assert.equal(settled3.newlyUnlockedCardIds.length, 0, 'Already owned cards must not be shown as new');
});

test('3 effective + 2 skipped does NOT mark completedFullSession', () => {
  const store = createDefaultStore();
  const session = createSession(lesson15, 'quick');
  const answers = ['Hello!', 'Nice to meet you!', 'Nice to meet you, too!'];
  for (let i = 0; i < 3; i++) {
    const att = startAttempt(session);
    submitAttemptResult(session, att, { alternatives: [answers[i]] });
    advanceBallIndex(session);
  }
  skipCurrentBall(session);
  skipCurrentBall(session);
  const settled = settleSession(store, session, '2026-12-17');
  assert.equal(settled.metrics.effectiveCount, 3);
  assert.equal(settled.metrics.skippedCount, 2);
  assert.equal(settled.metrics.completedFullSession, false);
  assert.equal(store.completedGamesCount['l1-u15-hello'] || 0, 0);
  assert.deepEqual(settled.skippedIndices, [3, 4]);
});

test('Repeat-only session counts 5 effective balls but 0 independentCompleteCount', () => {
  const store = createDefaultStore();
  const session = createSession(lesson15, 'quick');
  const answers = ['Hello!', 'Nice to meet you!', 'Nice to meet you, too!', "What's your name?", 'Goodbye!'];
  for (let i = 0; i < 5; i++) {
    const ball = getCurrentBall(session);
    advanceHintStage(ball); // clue
    advanceHintStage(ball); // model
    const att = startAttempt(session);
    submitAttemptResult(session, att, { alternatives: [answers[i]] });
    advanceBallIndex(session);
  }
  const settled = settleSession(store, session, '2026-12-17');
  assert.equal(settled.metrics.effectiveCount, 5);
  assert.equal(settled.metrics.independentCompleteCount, 0);
});

test('Phrase matcher: missing to (partial), word order error (NOT complete), synonym What is your name?, social reply Hi!, only too, self-intro mismatch', () => {
  const qPuppy = lesson15.questionsById.nice_to_meet_you_puppy;
  const qSquirrel = lesson15.questionsById.nice_to_meet_you_too_squirrel;
  const qFred = lesson15.questionsById.whats_your_name_fred;

  assert.equal(evaluatePhraseMatch(['Nice meet you'], qPuppy).matchType, 'partial');
  assert.equal(evaluatePhraseMatch(['Nice meet to you'], qPuppy).matchType, 'word_order_error');
  assert.equal(evaluatePhraseMatch(['Hi!'], qPuppy).matchType, 'social_reply');
  assert.equal(evaluatePhraseMatch(['too'], qSquirrel).matchType, 'only_too');
  assert.equal(evaluatePhraseMatch(['What is your name?'], qFred).matchType, 'complete');
  const mismatch = evaluatePhraseMatch(['My name is Alex'], qFred);
  assert.equal(mismatch.matchType, 'self_intro_mismatch');
  assert.ok(!mismatch.displayTranscript.includes('Alex'));
});

test('Stale attemptId rejected & tech errors do NOT consume hint stages', () => {
  const session = createSession(lesson15, 'quick');
  const att1 = startAttempt(session);
  const att2 = startAttempt(session); // supersedes att1

  const lateRes = submitAttemptResult(session, att1, { alternatives: ['Hello!'] });
  assert.equal(lateRes.accepted, false);
  assert.equal(lateRes.reason, 'stale_attempt');

  const ball = getCurrentBall(session);
  const errRes = submitAttemptResult(session, att2, { techError: 'network' });
  assert.equal(errRes.accepted, true);
  assert.equal(errRes.matchType, 'tech_error');
  assert.equal(ball.hintStage, 0, 'Technical errors must NOT advance hintStage');
  assert.equal(ball.assistance, 'independent');
});

test('Legacy v1 storage migration preserves old unlocked cards and card lookup uses single cardId source', () => {
  const migrated = migrateLegacyState({
    unlockedCards: ['c1', 'c2'],
    stars: 2,
    logs: [{ method: 'homerun' }],
  });
  assert.deepEqual(migrated.unlockedCardsByLesson['l1-u15-hello'], ['c1', 'c2']);
  assert.equal(migrated.completedGamesCount['l1-u15-hello'], 2);
  assert.equal(getCardById('c5').title, '10-Ball Champion');
  assert.equal(getPlayableLessons(LESSONS).length, 1);
});

test('Public lessons.js contains zero private timestamps or personal child names', () => {
  const src = fs.readFileSync(path.resolve('js/lessons.js'), 'utf8');
  for (const forbidden of ['04:48', '07:53', '23:51', '26:55', 'Rayson', 'Courtney']) {
    assert.ok(!src.includes(forbidden), `Public lessons.js must not contain private token: ${forbidden}`);
  }
});
