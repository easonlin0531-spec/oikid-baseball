/**
 * Main UI controller for Coach Bear's Baseball Arcade.
 * Connects pure engine state machine, AudioManager, SpeechController, and StadiumRenderer.
 */
import { APP_CONFIG } from './config.js';
import { LESSONS, TEAMMATES, getLessonById, getPlayableLessons } from './lessons.js';
import {
  advanceBallIndex,
  advanceHintStage,
  buildParentReport,
  getCardById,
  getCurrentBall,
  loadStoreFromStorage,
  migrateLegacyState,
  saveStoreToStorage,
  settleSession,
  skipCurrentBall,
  startAttempt,
  submitAttemptResult,
  createSession,
} from './engine.js';
import { AudioManager } from './audio.js';
import { SpeechController } from './speech.js';
import { StadiumRenderer } from './canvas.js';

const audio = new AudioManager();
const speech = new SpeechController();
const lobbyRenderer = new StadiumRenderer(document.getElementById('lobby-canvas'));
const gameRenderer = new StadiumRenderer(document.getElementById('game-canvas'));

let store = loadStoreFromStorage(window.localStorage);
let activeSession = null;
let currentScreen = 'home';
let isTurnBusy = false;
let isDemoRunning = false;
let demoCancelToken = 0;
let hitAdvanceTimer = null;

// Sync initial audio & reduced motion settings
audio.setMuted(store.settings.muted);
audio.setRate(store.settings.ttsRate);
const systemReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;
function isReducedMotion() {
  return systemReducedMotion || Boolean(store.settings.reducedMotionOverride);
}
function syncMotionFlags() {
  const rm = isReducedMotion();
  lobbyRenderer.setReducedMotion(rm);
  gameRenderer.setReducedMotion(rm);
}
syncMotionFlags();

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function saveStore() {
  saveStoreToStorage(window.localStorage, store);
}

function getSelectedPlayableLesson() {
  const playable = getPlayableLessons(LESSONS);
  if (playable.length === 0) return null;
  return playable.find((l) => l.lessonId === store.selectedLessonId) || playable[0];
}

// ==================== SCREEN SWITCHING & LIFECYCLE ====================

function stopAllTurnActivity() {
  clearTimeout(hitAdvanceTimer);
  hitAdvanceTimer = null;
  demoCancelToken += 1;
  isDemoRunning = false;
  isTurnBusy = false;
  audio.cancelSpeech();
  speech.stop();
  document.getElementById('demo-banner').classList.add('hidden');
  gameRenderer.updateState({ speaking: false, listening: false });
}

function showScreen(name) {
  currentScreen = name;
  for (const id of ['home', 'game', 'summary', 'collection', 'parent']) {
    document.getElementById(`screen-${id}`).classList.toggle('hidden', id !== name);
  }
  document.getElementById('modal-pause').classList.add('hidden');
  document.getElementById('modal-more').classList.add('hidden');

  if (name === 'home') {
    gameRenderer.stop();
    lobbyRenderer.setMode('lobby');
    lobbyRenderer.start();
    renderHome();
  } else if (name === 'game') {
    lobbyRenderer.stop();
    gameRenderer.setMode('game');
    gameRenderer.start();
  } else {
    lobbyRenderer.stop();
    gameRenderer.stop();
  }
}

// Pause immediately when tab goes background / loses focus
document.addEventListener('visibilitychange', () => {
  if (document.hidden && currentScreen === 'game' && activeSession && !activeSession.settled) {
    pauseGame(false);
  }
});

// ==================== 1. CHILD HOME ====================

function renderHome() {
  const todayCount = store.todayPracticedBalls[todayStr()] || 0;
  document.getElementById('home-today-count').textContent = `今天練了 ${todayCount} 球`;
  document.getElementById('btn-mute').textContent = store.settings.muted ? '🔇' : '🔊';

  const playable = getPlayableLessons(LESSONS);
  const selected = getSelectedPlayableLesson();

  // Lesson switcher overlay (ONLY playable lessons!)
  const switcher = document.getElementById('home-lesson-switcher');
  if (playable.length > 0) {
    switcher.innerHTML = playable
      .map(
        (l) => `
        <button class="lesson-thumb ${selected && l.lessonId === selected.lessonId ? 'active' : ''}"
                data-lesson-id="${l.lessonId}" aria-label="選擇課程 ${l.titleZh}">
          <span aria-hidden="true">${l.thumbnailEmoji}</span>
          <span>${l.titleZh}</span>
        </button>`
      )
      .join('');
    switcher.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.selectedLessonId = btn.dataset.lessonId;
        saveStore();
        renderHome();
      });
    });
  } else {
    switcher.innerHTML = '';
  }

  // Handle no playable lesson state cleanly
  const heroBtn = document.getElementById('btn-hero-play');
  const noLessonEl = document.getElementById('home-no-lesson-notice');
  if (!selected) {
    heroBtn.classList.add('hidden');
    noLessonEl.classList.remove('hidden');
  } else {
    heroBtn.classList.remove('hidden');
    noLessonEl.classList.add('hidden');
  }

  // Resume banner if a session is paused
  const resumeBanner = document.getElementById('home-resume-banner');
  if (activeSession && !activeSession.settled && activeSession.paused) {
    resumeBanner.classList.remove('hidden');
  } else {
    resumeBanner.classList.add('hidden');
  }

  // 5 progress circles reflecting today's practiced balls (capped at 5 dots)
  const dotsEl = document.getElementById('home-progress-dots');
  const filled = Math.min(APP_CONFIG.quickBallCount, todayCount);
  dotsEl.innerHTML = Array.from({ length: APP_CONFIG.quickBallCount }, (_, i) => {
    return `<span class="home-dot ${i < filled ? 'filled' : ''}" aria-hidden="true"></span>`;
  }).join('');
}

// ==================== 2. START / DEMO / IN-GAME FLOW ====================

async function startNewGame(mode = 'quick', options = {}) {
  const lesson = getSelectedPlayableLesson();
  if (!lesson) return;
  audio.unlock();
  stopAllTurnActivity();

  activeSession = createSession(lesson, mode, options);
  showScreen('game');

  if (!store.demoSeen && !options.skipDemo) {
    await runFirstTimeDemo();
  }
  loadCurrentBall();
}

async function runFirstTimeDemo() {
  isDemoRunning = true;
  const myToken = ++demoCancelToken;
  const banner = document.getElementById('demo-banner');
  const label = document.getElementById('demo-step-label');
  banner.classList.remove('hidden');
  setMicVisual('idle', '👀');
  setHintText('🐻 熊教練示範：聽 → 說 → 擊球！');

  // Step 1: Wave & speak
  label.textContent = '👋 1. 先聽角色說';
  gameRenderer.updateState({
    scene: 'morning_field',
    character: 'coach_bear',
    speaking: true,
    listening: false,
    phase: 'idle',
    bubbleText: 'Hello!',
    nametagText: '',
    showHandshake: false,
    showCoachHelper: false,
  });
  await audio.speak('Hello!', { recordAsLast: false });
  if (myToken !== demoCancelToken) return;

  // Step 2: Mic ready visual
  label.textContent = '🎙️ 2. 輪到你開口';
  gameRenderer.updateState({ speaking: false, listening: true, bubbleText: '🎙️' });
  setMicVisual('ready', 'SPEAK');
  audio.playTurnCue();
  await new Promise((r) => setTimeout(r, isReducedMotion() ? 350 : 750));
  if (myToken !== demoCancelToken) return;

  // Step 3: Hit baseball!
  label.textContent = '⚾ 3. 把球打出去！';
  gameRenderer.updateState({ speaking: false, listening: false, bubbleText: '⭐' });
  gameRenderer.triggerHit(true);
  audio.playHitCheer(true);
  await new Promise((r) => setTimeout(r, isReducedMotion() ? 400 : 1000));
  if (myToken !== demoCancelToken) return;

  finishDemo();
}

function finishDemo() {
  isDemoRunning = false;
  store.demoSeen = true;
  saveStore();
  document.getElementById('demo-banner').classList.add('hidden');
}

function renderGameProgressDots() {
  const el = document.getElementById('game-progress-dots');
  if (!activeSession) return;
  el.innerHTML = activeSession.balls
    .map((b, idx) => {
      let cls = 'prog-dot';
      let sym = '';
      if (idx === activeSession.currentIndex) {
        cls += ' current';
        sym = `${b.displayNumber}`;
      } else if (b.outcome === 'complete') {
        cls += ' done';
        sym = '✓';
      } else if (b.outcome === 'partial') {
        cls += ' partial';
        sym = '✓';
      } else if (b.outcome === 'skipped') {
        cls += ' skipped';
        sym = '–';
      }
      return `<span class="${cls}" aria-label="第 ${b.displayNumber} 球 / 共 ${b.totalInSession} 球">${sym}</span>`;
    })
    .join('');
}

function setHintText(text) {
  const dock = document.getElementById('hint-dock');
  dock.innerHTML = `<span id="hint-dock-text" class="hint-status-text">${text}</span>`;
}

function renderRhythmBalls(beats, activeIndex = -1) {
  const dock = document.getElementById('hint-dock');
  dock.innerHTML = `<div class="rhythm-row">${(beats || [])
    .map((b, i) => {
      const classes = ['rhythm-ball'];
      if (b.star) classes.push('star-ball');
      if (b.gold) classes.push('gold-ball');
      if (i === activeIndex) classes.push('active-beat');
      return `<span class="${classes.join(' ')}">${b.star ? '<span style="font-size:10px;line-height:1;">⭐</span>' : ''}<span>${b.word}</span></span>`;
    })
    .join('')}</div>`;
}

function renderRestControls() {
  const dock = document.getElementById('hint-dock');
  dock.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:nowrap;">
      <button id="btn-dock-listen" class="btn btn-secondary" style="min-height:48px;padding:0 12px;font-size:13px;">👂 再聽</button>
      <button id="btn-dock-retry" class="btn btn-primary" style="min-height:48px;padding:0 12px;font-size:13px;">🎙️ 再試</button>
      <button id="btn-dock-rest" class="btn btn-amber" style="min-height:48px;padding:0 12px;font-size:13px;">⏸️ 先休息</button>
    </div>`;
  document.getElementById('btn-dock-listen')?.addEventListener('click', () => triggerHelperBear(true));
  document.getElementById('btn-dock-retry')?.addEventListener('click', () => beginChildTurn(true));
  document.getElementById('btn-dock-rest')?.addEventListener('click', () => pauseGame(true));
}

function renderTechErrorRecovery(errorKind) {
  const msgMap = {
    not_allowed: '🔒 請允許麥克風權限',
    unsupported: '📱 此瀏覽器不支援自動語音辨識',
    network: '🌐 語音辨識連線中斷',
    no_speech: '🎙️ 還沒收到聲音',
    noise: '🔊 環境聲音有點大',
  };
  const ball = activeSession ? getCurrentBall(activeSession) : null;
  const dock = document.getElementById('hint-dock');
  if (ball && ball.hintStage >= 2 && ball.question.rhythmBeats?.length) {
    // Keep 4-beat rhythm balls visible while offering compact retry/co-read buttons
    const beatsHtml = ball.question.rhythmBeats
      .map((b, i) => {
        const classes = ['rhythm-ball'];
        if (b.star) classes.push('star-ball');
        if (b.gold) classes.push('gold-ball');
        if (i === 1) classes.push('active-beat');
        return `<span class="${classes.join(' ')}">${b.star ? '<span style="font-size:10px;line-height:1;">⭐</span>' : ''}<span>${b.word}</span></span>`;
      })
      .join('');
    dock.innerHTML = `
      <div class="rhythm-row">${beatsHtml}</div>
      <button id="btn-tech-retry" class="btn btn-primary" style="min-height:40px;padding:0 10px;font-size:12px;">🔄</button>
      <button id="btn-tech-coread" class="btn btn-secondary" style="min-height:40px;padding:0 10px;font-size:12px;">👨‍👦 陪讀</button>`;
  } else {
    dock.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;">
        <span style="font-size:12px;font-weight:800;color:#475569;">${msgMap[errorKind] || '請再試一次'}</span>
        <button id="btn-tech-retry" class="btn btn-primary" style="min-height:44px;padding:0 12px;font-size:12px;">🔄 重試</button>
        <button id="btn-tech-coread" class="btn btn-secondary" style="min-height:44px;padding:0 12px;font-size:12px;">👨‍👦 親子陪讀（無自動評量）</button>
      </div>`;
  }
  document.getElementById('btn-tech-retry')?.addEventListener('click', () => beginChildTurn(true));
  document.getElementById('btn-tech-coread')?.addEventListener('click', () => enterCoReadMode());
}

function enterCoReadMode() {
  if (!activeSession) return;
  activeSession.coReadMode = true;
  const ball = getCurrentBall(activeSession);
  if (!ball) return;
  const dock = document.getElementById('hint-dock');
  dock.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;">
      <span style="font-size:12px;font-weight:800;color:#0369a1;">👨‍👦 親子陪讀（無自動評量，不計口說成就）</span>
      <button id="btn-coread-next" class="btn btn-amber" style="min-height:44px;padding:0 12px;font-size:12px;">聽下一球 ▶</button>
    </div>`;
  document.getElementById('btn-coread-next')?.addEventListener('click', () => {
    audio.cancelSpeech();
    const step = advanceBallIndex(activeSession);
    if (step.finished) finishCurrentSession();
    else loadCurrentBall();
  });
  audio.speak(ball.question.modelAudioEn, { slow: true });
}

function setMicVisual(state, label) {
  const btn = document.getElementById('btn-mic');
  const icon = document.getElementById('mic-icon');
  const lbl = document.getElementById('mic-label');
  btn.classList.remove('ready-pulse', 'listening', 'processing');
  btn.disabled = false;

  if (state === 'listening') {
    btn.classList.add('listening');
    icon.textContent = '〰️';
    lbl.textContent = label || 'LISTENING';
  } else if (state === 'processing') {
    btn.classList.add('processing');
    btn.disabled = true;
    icon.textContent = '⚾';
    lbl.textContent = label || '...';
  } else if (state === 'ready') {
    btn.classList.add('ready-pulse');
    icon.textContent = '🎙️';
    lbl.textContent = label || 'SPEAK';
  } else {
    icon.textContent = '🎙️';
    lbl.textContent = label || 'SPEAK';
  }
}

async function loadCurrentBall() {
  if (!activeSession || activeSession.settled || activeSession.paused) return;
  stopAllTurnActivity();
  const ball = getCurrentBall(activeSession);
  if (!ball) {
    finishCurrentSession();
    return;
  }

  renderGameProgressDots();
  const q = ball.question;
  const isMystery = q.action === 'mystery_tag' || q.action === 'cap_mystery_tag';

  gameRenderer.updateState({
    scene: q.scene,
    character: q.character,
    speaking: true,
    listening: false,
    phase: 'idle',
    bubbleText: q.scenarioAudioEn,
    nametagText: isMystery ? '???' : '',
    nametagRevealed: false,
    showHandshake: q.action.includes('hand'),
    showCoachHelper: false,
  });

  setMicVisual('idle', '👂');
  setHintText(activeSession.coReadMode ? '👨‍👦 親子陪讀模式（無自動評量）' : '👂 先聽角色說...');

  isTurnBusy = true;
  const spoke = await audio.speak(q.scenarioAudioEn);
  isTurnBusy = false;
  if (!spoke.completed || !activeSession || activeSession.paused || currentScreen !== 'game') return;

  if (activeSession.coReadMode) {
    enterCoReadMode();
    return;
  }

  // If pre-modeled item (e.g. Ball 4 of Full Game), show 4 rhythm balls immediately
  if (ball.preModeled) {
    renderRhythmBalls(q.rhythmBeats);
  }

  beginChildTurn(false);
}

function beginChildTurn(userInitiated) {
  if (!activeSession || activeSession.settled || activeSession.paused || isDemoRunning) return;
  const ball = getCurrentBall(activeSession);
  if (!ball) return;

  // Stop any playing audio before starting mic (never let coach answer for child!)
  audio.cancelSpeech();
  speech.stop();
  gameRenderer.updateState({ speaking: false, listening: false });

  const attemptId = startAttempt(activeSession);
  if (!attemptId) return;

  if (!userInitiated) {
    audio.playTurnCue();
  }
  setMicVisual('ready', 'SPEAK');
  if (ball.hintStage === 0) {
    setHintText('🎙️ 輪到你囉！');
  }

  const waitMs = ball.hintStage >= 1 ? APP_CONFIG.clueWaitMs : APP_CONFIG.silenceWaitMs;

  speech.start({
    attemptId,
    silenceWaitMs: waitMs,
    onStarted: (id) => {
      if (!activeSession || getCurrentBall(activeSession)?.activeAttemptId !== id) return;
      // Show listening state ONLY after recognizer genuinely started!
      setMicVisual('listening', 'LISTENING');
      gameRenderer.updateState({ listening: true });
    },
    onSpeechStart: () => {
      setMicVisual('listening', '...');
    },
    onResult: (id, alternatives) => {
      handleSpeechSubmission(id, { alternatives });
    },
    onSilence: (id) => {
      if (!activeSession || getCurrentBall(activeSession)?.activeAttemptId !== id) return;
      getCurrentBall(activeSession).activeAttemptId = null;
      gameRenderer.updateState({ listening: false });
      setMicVisual('ready', 'SPEAK');
      triggerHelperBear(false);
    },
    onTechError: (id, errorKind) => {
      handleSpeechSubmission(id, { techError: errorKind });
    },
    onEnded: (id, { hadSpeech }) => {
      if (!activeSession || getCurrentBall(activeSession)?.activeAttemptId !== id) return;
      getCurrentBall(activeSession).activeAttemptId = null;
      gameRenderer.updateState({ listening: false });
      setMicVisual('ready', 'SPEAK');
      if (hadSpeech) {
        setHintText('🎙️ 沒聽清楚，按麥克風再說一次');
      }
    },
  });
}

async function triggerHelperBear(replayOnly = false) {
  if (!activeSession || activeSession.settled || activeSession.paused || isTurnBusy) return;
  const ball = getCurrentBall(activeSession);
  if (!ball) return;

  speech.stop();
  ball.activeAttemptId = null;
  const q = ball.question;

  const step = replayOnly ? { stage: ball.hintStage } : advanceHintStage(ball);
  gameRenderer.updateState({
    showCoachHelper: true,
    speaking: true,
    listening: false,
  });

  isTurnBusy = true;
  if (step.stage === 1) {
    // Stage 1: Gentle clue (gesture + first word)
    setHintText(`🐻 ${q.clueAudioEn}`);
    await audio.speak(q.clueAudioEn, { slow: true });
  } else if (step.stage === 2) {
    // Stage 2: Slow model + 4 bouncing rhythm baseballs (star on #2 "to", golden #5 "too")
    renderRhythmBalls(q.rhythmBeats, 1);
    await audio.speak(q.modelAudioEn, { slow: true });
  } else if (step.stage === 3) {
    // Stage 3: Chunked repeat ("Nice to" -> "meet you" -> full)
    const chunk = (q.chunkSteps || [q.modelAudioEn])[ball.chunkIndex] || q.modelAudioEn;
    renderRhythmBalls(q.rhythmBeats);
    await audio.speak(chunk, { slow: true });
  } else {
    // Stage 4: Stop auto-looping, offer calm Rest / Listen / Retry buttons
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false, listening: false });
    renderRestControls();
    return;
  }

  isTurnBusy = false;
  if (!activeSession || activeSession.paused || currentScreen !== 'game') return;
  gameRenderer.updateState({ speaking: false });
  beginChildTurn(false);
}

async function handleSpeechSubmission(attemptId, payload) {
  if (!activeSession || activeSession.settled || activeSession.paused) return;
  setMicVisual('processing', '...');
  gameRenderer.updateState({ listening: false });

  const res = submitAttemptResult(activeSession, attemptId, payload);
  if (!res.accepted) {
    setMicVisual('ready', 'SPEAK');
    return;
  }

  const ball = res.ball;
  const q = ball.question;

  // Technical error -> recover without consuming hint stages
  if (res.matchType === 'tech_error') {
    setMicVisual('ready', 'SPEAK');
    renderTechErrorRecovery(res.errorKind);
    return;
  }

  // Chunked repeat sub-step progression
  if (res.matchType === 'chunk_progress') {
    audio.playGentleNudge();
    isTurnBusy = true;
    gameRenderer.updateState({ speaking: true });
    await audio.speak(res.nextChunk, { slow: true });
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false });
    beginChildTurn(false);
    return;
  }
  if (res.matchType === 'chunk_ready_full') {
    audio.playGentleNudge();
    isTurnBusy = true;
    gameRenderer.updateState({ speaking: true });
    renderRhythmBalls(q.rhythmBeats);
    await audio.speak(q.modelAudioEn, { slow: true });
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false });
    beginChildTurn(false);
    return;
  }

  // Valid Complete OR Partial Answer -> Character responds -> Baseball hit animation!
  if (res.matchType === 'complete' || res.matchType === 'partial') {
    isTurnBusy = true;
    renderGameProgressDots();

    const isMystery = Boolean(q.revealName);
    gameRenderer.updateState({
      speaking: true,
      bubbleText: q.replyAudioEn,
      nametagText: isMystery ? q.revealName : '',
      nametagRevealed: isMystery,
    });

    if (res.matchType === 'partial') {
      // Affirm attempt, give Base Hit, naturally model full sentence & highlight 2nd star ball!
      renderRhythmBalls(q.rhythmBeats, 1);
      audio.playHitCheer(false);
      gameRenderer.triggerHit(false);
      await audio.speak(`${q.modelAudioEn} ... ${q.replyAudioEn}`, { slow: true, recordAsLast: false });
    } else {
      // Complete hit!
      setHintText(`⭐ ${q.targetSentence}`);
      audio.playHitCheer(true);
      gameRenderer.triggerHit(true);
      await audio.speak(q.replyAudioEn, { recordAsLast: false });
    }

    isTurnBusy = false;
    if (!activeSession || activeSession.paused || currentScreen !== 'game') return;

    hitAdvanceTimer = setTimeout(() => {
      if (!activeSession || activeSession.paused || currentScreen !== 'game') return;
      const step = advanceBallIndex(activeSession);
      if (step.finished) {
        finishCurrentSession();
      } else {
        loadCurrentBall();
      }
    }, isReducedMotion() ? 350 : 650);
    return;
  }

  // Valid social greeting (e.g. "Hi!" on Puppy's ball) -> warm reply, then invite target sentence
  if (res.matchType === 'social_reply') {
    audio.playGentleNudge();
    isTurnBusy = true;
    gameRenderer.updateState({
      speaking: true,
      showHandshake: true,
      bubbleText: q.socialReplyAudioEn,
    });
    renderRhythmBalls(q.rhythmBeats, 1);
    await audio.speak(q.socialReplyAudioEn, { slow: true });
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false });
    beginChildTurn(false);
    return;
  }

  // Word-order mistake ("Nice meet to you") -> show correct ordered balls, invite repeat
  if (res.matchType === 'word_order_error') {
    audio.playGentleNudge();
    isTurnBusy = true;
    gameRenderer.updateState({ speaking: true, showCoachHelper: true });
    renderRhythmBalls(q.rhythmBeats, 1);
    await audio.speak(q.modelAudioEn, { slow: true });
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false });
    beginChildTurn(false);
    return;
  }

  // Self-intro mismatch when supposed to ask "What's your name?"
  if (res.matchType === 'self_intro_mismatch') {
    audio.playGentleNudge();
    isTurnBusy = true;
    gameRenderer.updateState({ speaking: true, showCoachHelper: true, bubbleText: "What's your name?" });
    renderRhythmBalls(q.rhythmBeats);
    await audio.speak("Ask your friend! ... What's your name?", { slow: true });
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false });
    beginChildTurn(false);
    return;
  }

  // Only "too" -> character responds and models full sentence
  if (res.matchType === 'only_too') {
    audio.playGentleNudge();
    isTurnBusy = true;
    gameRenderer.updateState({ speaking: true, showCoachHelper: true });
    renderRhythmBalls(q.rhythmBeats, 4);
    await audio.speak(q.modelAudioEn, { slow: true });
    isTurnBusy = false;
    gameRenderer.updateState({ speaking: false });
    beginChildTurn(false);
    return;
  }

  // Unconfirmed (noise / unrelated) -> gentle encouragement, NO harsh red X or buzzer!
  audio.playGentleNudge();
  setMicVisual('ready', 'SPEAK');
  setHintText('🐻 沒關係，聽小熊再試一次！');
  triggerHelperBear(false);
}

// ==================== 3. PAUSE & SUMMARY ====================

function pauseGame(openModal = true) {
  if (!activeSession || activeSession.settled) return;
  activeSession.paused = true;
  stopAllTurnActivity();
  if (openModal) {
    document.getElementById('modal-pause').classList.remove('hidden');
  }
}

function resumeGame() {
  if (!activeSession || activeSession.settled) return;
  activeSession.paused = false;
  document.getElementById('modal-pause').classList.add('hidden');
  showScreen('game');
  loadCurrentBall();
}

function finishCurrentSession() {
  stopAllTurnActivity();
  if (!activeSession) {
    showScreen('home');
    return;
  }

  const settled = settleSession(store, activeSession, todayStr());
  saveStore();
  const m = settled.metrics;

  const emojiEl = document.getElementById('summary-emoji');
  const titleEl = document.getElementById('summary-title');
  const subEl = document.getElementById('summary-subtitle');
  const pillsEl = document.getElementById('summary-pills');
  const newCardsWrap = document.getElementById('summary-new-cards-wrap');
  const newCardsGrid = document.getElementById('summary-new-cards');
  const actionsEl = document.getElementById('summary-actions');

  if (m.allSkipped) {
    emojiEl.textContent = '🐻⚾';
    titleEl.textContent = '熊教練下次等你！';
    subEl.textContent = '這一局都先休息跳過了，想打的時候隨時回來！';
  } else if (activeSession.coReadMode) {
    emojiEl.textContent = '👨‍👦⚾';
    titleEl.textContent = '親子陪讀完成！';
    subEl.textContent = '本次為親子陪讀模式（無自動評量，不授予口說獎卡）。';
  } else if (m.skippedCount > 0) {
    emojiEl.textContent = '⚾✨';
    titleEl.textContent = `今天練了 ${m.effectiveCount} 球！`;
    subEl.textContent = `還有 ${m.skippedCount} 球剛才先跳過，可以馬上補玩喔！`;
  } else {
    emojiEl.textContent = activeSession.mode === 'full' ? '🏆⚾🎆' : '⚾🎉';
    titleEl.textContent = activeSession.mode === 'full' ? '十球完整賽練完囉！' : '五球冒險練完囉！';
    subEl.textContent = `共完成 ${m.effectiveCount} / ${m.total} 球有效練習！`;
    audio.playHitCheer(true);
  }

  pillsEl.innerHTML = `
    <span class="pill pill-green">有效練習：${m.effectiveCount} 球</span>
    ${m.skippedCount > 0 ? `<span class="pill pill-amber">略過：${m.skippedCount} 球</span>` : ''}
    ${m.unassessed ? `<span class="pill">本次未評量</span>` : ''}
  `;

  // Show ONLY newly unlocked cards read strictly by cardId!
  if (settled.newlyUnlockedCardIds.length > 0) {
    newCardsWrap.classList.remove('hidden');
    newCardsGrid.innerHTML = settled.newlyUnlockedCardIds
      .map((cid) => {
        const c = getCardById(cid, activeSession.lessonId);
        if (!c) return '';
        return `
          <div class="collect-card owned" data-card-id="${c.cardId}">
            <span class="collect-emoji">${c.emoji}</span>
            <strong style="font-size:14px;color:#fde047;">${c.title}</strong>
            <span style="font-size:12px;color:#86efac;">${c.titleZh}</span>
          </div>`;
      })
      .join('');
  } else {
    newCardsWrap.classList.add('hidden');
    newCardsGrid.innerHTML = '';
  }

  // Summary actions
  const buttons = [];
  buttons.push(
    `<button id="btn-sum-home" class="btn modal-btn btn-primary" style="flex:1;min-width:160px;">${
      settled.newlyUnlockedCardIds.length > 0 ? '🃏 收卡回家' : '🏠 回家'
    }</button>`
  );
  if (settled.skippedIndices.length > 0 && !m.allSkipped) {
    buttons.push(
      `<button id="btn-sum-makeup" class="btn modal-btn btn-amber" style="flex:1;min-width:160px;">⚾ 補玩略過題 (${settled.skippedIndices.length})</button>`
    );
  }
  if (activeSession.mode === 'quick' && !m.allSkipped) {
    buttons.push(
      `<button id="btn-sum-full" class="btn modal-btn btn-secondary" style="flex:1;min-width:180px;">🏆 挑戰新的一局（十球賽）</button>`
    );
  } else {
    buttons.push(
      `<button id="btn-sum-again" class="btn modal-btn btn-secondary" style="flex:1;min-width:150px;">🔁 再玩一場</button>`
    );
  }

  actionsEl.innerHTML = buttons.join('');
  const finishedLessonMode = activeSession.mode;
  const skippedToMakeup = [...settled.skippedIndices];

  document.getElementById('btn-sum-home')?.addEventListener('click', () => {
    activeSession = null;
    showScreen('home');
  });
  document.getElementById('btn-sum-makeup')?.addEventListener('click', () => {
    startNewGame(finishedLessonMode, { onlyIndices: skippedToMakeup, isMakeupSession: true, skipDemo: true });
  });
  document.getElementById('btn-sum-full')?.addEventListener('click', () => {
    startNewGame('full', { skipDemo: true });
  });
  document.getElementById('btn-sum-again')?.addEventListener('click', () => {
    startNewGame(finishedLessonMode, { skipDemo: true });
  });

  showScreen('summary');
}

// ==================== 4. COLLECTION (CARDS & TEAMMATES) ====================

function openCollection(tab = 'cards') {
  showScreen('collection');
  switchCollectionTab(tab);
}

function switchCollectionTab(tab) {
  const isCards = tab === 'cards';
  document.getElementById('panel-cards').classList.toggle('hidden', !isCards);
  document.getElementById('panel-teammates').classList.toggle('hidden', isCards);
  document.getElementById('tab-col-cards').className = `btn ${isCards ? 'btn-primary' : 'btn-secondary'}`;
  document.getElementById('tab-col-teammates').className = `btn ${!isCards ? 'btn-primary' : 'btn-secondary'}`;
  document.getElementById('tab-col-cards').style.cssText = 'min-height:48px;padding:0 16px;';
  document.getElementById('tab-col-teammates').style.cssText = 'min-height:48px;padding:0 16px;';

  const lesson = getSelectedPlayableLesson() || LESSONS[0];
  const ownedIds = new Set(store.unlockedCardsByLesson[lesson.lessonId] || []);

  document.getElementById('album-cards-grid').innerHTML = (lesson.cards || [])
    .map((c) => {
      const owned = ownedIds.has(c.cardId);
      if (owned) {
        return `
          <button class="collect-card owned" data-say="${c.sampleSentence}" aria-label="${c.titleZh}，點擊聽例句">
            <span class="collect-emoji">${c.emoji}</span>
            <strong style="font-size:14px;color:#fde047;">${c.title}</strong>
            <span style="font-size:12px;color:#86efac;">${c.titleZh}</span>
            <span style="font-size:11px;color:#e2e8f0;">🔊 ${c.sampleSentence}</span>
          </button>`;
      }
      return `
        <div class="collect-card locked" aria-label="尚未解鎖 ${c.titleZh}">
          <span class="collect-emoji silhouette">${c.emoji}</span>
          <strong style="font-size:13px;">尚未解鎖</strong>
          <span style="font-size:11px;color:#475569;">${c.ruleZh}</span>
        </div>`;
    })
    .join('');

  document.querySelectorAll('#album-cards-grid button[data-say]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.unlock();
      audio.speak(btn.dataset.say, { slow: true, recordAsLast: false });
    });
  });

  const metSet = new Set(store.unlockedTeammates || ['coach_bear']);
  document.getElementById('album-teammates-grid').innerHTML = TEAMMATES.map((tm) => {
    const met = metSet.has(tm.id);
    if (met) {
      return `
        <button class="collect-card owned" data-say="${tm.introEn}" aria-label="${tm.labelZh}，點擊聽自我介紹">
          <span class="collect-emoji">${tm.emoji}</span>
          <strong style="font-size:14px;color:#fde047;">${tm.name}</strong>
          <span style="font-size:12px;color:#86efac;">${tm.labelZh}</span>
          <span style="font-size:11px;color:#e2e8f0;">🔊 點我打招呼</span>
        </button>`;
    }
    return `
      <div class="collect-card locked" aria-label="尚未認識的隊友">
        <span class="collect-emoji silhouette">${tm.emoji}</span>
        <strong style="font-size:13px;">???</strong>
        <span style="font-size:11px;color:#475569;">在球場上認識他！</span>
      </div>`;
  }).join('');

  document.querySelectorAll('#album-teammates-grid button[data-say]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.unlock();
      audio.speak(btn.dataset.say, { slow: true, recordAsLast: false });
    });
  });
}

// ==================== 5. PARENT CONSOLE ====================

function openParentConsole() {
  if (activeSession && !activeSession.settled) {
    activeSession.paused = true;
  }
  stopAllTurnActivity();
  showScreen('parent');
  renderParentConsole();
}

function renderParentConsole() {
  const filterLessonEl = document.getElementById('filter-lesson');
  const filterDateEl = document.getElementById('filter-date');
  const prevLesson = filterLessonEl.value || 'all';
  const prevDate = filterDateEl.value || 'all';

  const allReport = buildParentReport(store);
  filterLessonEl.innerHTML =
    `<option value="all">全部課程</option>` +
    LESSONS.map((l) => `<option value="${l.lessonId}">${l.dateLabel} ${l.titleZh}</option>`).join('');
  filterLessonEl.value = prevLesson;

  filterDateEl.innerHTML =
    `<option value="all">全部日期</option>` +
    allReport.availableDates.map((d) => `<option value="${d}">${d}</option>`).join('');
  filterDateEl.value = prevDate;

  const report = buildParentReport(store, {
    lessonId: filterLessonEl.value,
    date: filterDateEl.value,
  });

  document.getElementById('parent-summary-badges').innerHTML = report.unassessed
    ? `<span class="pill pill-amber">目前狀態：未評量（尚無有效辨識樣本）</span>
       <span class="pill">未確認：${report.totalUnconfirmed}</span>
       <span class="pill">設備異常：${report.totalTechErrors}</span>`
    : `<span class="pill pill-green">有效練習：${report.totalEffective} 球</span>
       <span class="pill">未確認：${report.totalUnconfirmed}</span>
       <span class="pill">設備異常：${report.totalTechErrors}</span>
       ${report.coReadSessions > 0 ? `<span class="pill pill-sky">親子陪讀：${report.coReadSessions} 場</span>` : ''}`;

  const matrixWrap = document.getElementById('parent-matrix-wrap');
  if (report.rows.length === 0) {
    matrixWrap.innerHTML = `<p style="margin:0;font-size:13px;color:#475569;">尚無紀錄（未評量）。讓哥哥完成一場五球冒險，這裡就會自動整理每個句型的獨立／提示／跟讀表現。</p>`;
  } else {
    matrixWrap.innerHTML = `
      <table class="parent-table">
        <thead>
          <tr>
            <th>句型</th>
            <th class="num">獨立完整</th>
            <th class="num">提示後完整</th>
            <th class="num">跟讀完整</th>
            <th class="num">部分回答</th>
            <th class="num">略過</th>
            <th>下次建議</th>
          </tr>
        </thead>
        <tbody>
          ${report.rows
            .map(
              (r) => `
            <tr>
              <td><strong>${r.patternLabel}</strong></td>
              <td class="num">${r.independentComplete}</td>
              <td class="num">${r.clueComplete}</td>
              <td class="num">${r.repeatComplete}</td>
              <td class="num">${r.partial}</td>
              <td class="num">${r.skipped}</td>
              <td class="wrap">${r.suggestionZh}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  document.getElementById('parent-home-play').textContent = report.homePlayIdeaZh;

  // Course list (includes pending courses hidden from child)
  const courseList = document.getElementById('parent-course-list');
  courseList.innerHTML = LESSONS.map((l) => {
    const isSel = store.selectedLessonId === l.lessonId;
    const eff = store.lessonEffectiveCount[l.lessonId] || 0;
    const cardsCnt = (store.unlockedCardsByLesson[l.lessonId] || []).length;
    return `
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px;border:1.5px solid ${
        isSel ? '#16a34a' : '#e2e8f0'
      };border-radius:14px;font-size:13px;">
        <div>
          <strong>${l.date}｜${l.unitLabel}</strong>（${l.titleZh}）
          <div style="font-size:12px;color:#475569;">${
            l.playable ? `累積有效練習 ${eff} 球・已解鎖 ${cardsCnt}/${l.cards.length} 張卡` : `⏳ ${l.pendingStatusZh}`
          }</div>
        </div>
        ${
          l.playable
            ? `<button class="btn ${isSel ? 'btn-primary' : 'btn-secondary'}" data-select-course="${l.lessonId}" style="min-height:40px;padding:0 12px;font-size:12px;">${
                isSel ? '✓ 今日指定' : '指定今天玩'
              }</button>`
            : `<span class="pill">尚未開課</span>`
        }
      </div>`;
  }).join('');

  courseList.querySelectorAll('button[data-select-course]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.selectedLessonId = btn.dataset.selectCourse;
      saveStore();
      renderParentConsole();
    });
  });

  // Speech & motion controls
  const rateInput = document.getElementById('input-tts-rate');
  rateInput.value = String(store.settings.ttsRate);
  document.getElementById('readout-tts-rate').textContent = `${Number(store.settings.ttsRate).toFixed(2)}x`;
  document.getElementById('chk-reduced-motion').checked = Boolean(store.settings.reducedMotionOverride);

  // Render local-only imported private analysis (if parent imported one)
  const privBox = document.getElementById('private-analysis-view');
  const privNote = store.privateParentNotesByLesson[store.selectedLessonId];
  if (privNote) {
    privBox.classList.remove('hidden');
    privBox.innerHTML = `
      <strong>🔒 本機已匯入私人課堂分析（${privNote.lessonDate || ''}｜${privNote.courseLabel || ''}）</strong>
      <div style="margin-top:4px;color:#475569;">${privNote.sourceSummary || ''}</div>
      ${
        Array.isArray(privNote.priorities)
          ? `<ul style="margin:6px 0 0 18px;padding:0;">${privNote.priorities
              .map((p) => `<li><strong>${p.pattern}</strong>：${p.reason}</li>`)
              .join('')}</ul>`
          : ''
      }`;
  } else {
    privBox.classList.add('hidden');
    privBox.innerHTML = '';
  }
}

// ==================== EVENT WIRING ====================

// 3-second Parent Lock long-press with circular progress ring
(function setupParentLock() {
  const btn = document.getElementById('btn-parent-lock');
  const ring = document.getElementById('lock-ring-progress');
  const circumference = 62.83;
  let holdStart = 0;
  let rafId = null;

  const cancelHold = () => {
    holdStart = 0;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    ring.style.strokeDashoffset = String(circumference);
  };

  const tick = () => {
    if (!holdStart) return;
    const elapsed = performance.now() - holdStart;
    const ratio = Math.min(1, elapsed / APP_CONFIG.parentHoldMs);
    ring.style.strokeDashoffset = String(circumference * (1 - ratio));
    if (ratio >= 1) {
      cancelHold();
      openParentConsole();
    } else {
      rafId = requestAnimationFrame(tick);
    }
  };

  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    holdStart = performance.now();
    tick();
  });
  btn.addEventListener('pointerup', cancelHold);
  btn.addEventListener('pointerleave', cancelHold);
  btn.addEventListener('pointercancel', cancelHold);
})();

document.getElementById('btn-mute').addEventListener('click', () => {
  store.settings.muted = !store.settings.muted;
  audio.setMuted(store.settings.muted);
  saveStore();
  renderHome();
});

document.getElementById('btn-hero-play').addEventListener('click', () => startNewGame('quick'));
document.getElementById('btn-resume-game').addEventListener('click', () => resumeGame());
document.getElementById('btn-discard-game').addEventListener('click', () => {
  activeSession = null;
  renderHome();
});

document.getElementById('btn-open-cards').addEventListener('click', () => openCollection('cards'));
document.getElementById('btn-open-teammates').addEventListener('click', () => openCollection('teammates'));
document.getElementById('btn-open-more').addEventListener('click', () => {
  document.getElementById('modal-more').classList.remove('hidden');
});
document.getElementById('btn-close-more').addEventListener('click', () => {
  document.getElementById('modal-more').classList.add('hidden');
});
document.getElementById('btn-start-quick-modal').addEventListener('click', () => startNewGame('quick'));
document.getElementById('btn-start-full-modal').addEventListener('click', () => startNewGame('full'));

// In-Game buttons
document.getElementById('btn-skip-demo').addEventListener('click', () => {
  demoCancelToken += 1;
  audio.cancelSpeech();
  finishDemo();
  loadCurrentBall();
});

document.getElementById('btn-pause').addEventListener('click', () => pauseGame(true));
document.getElementById('btn-pause-resume').addEventListener('click', () => resumeGame());
document.getElementById('btn-pause-skip').addEventListener('click', () => {
  document.getElementById('modal-pause').classList.add('hidden');
  if (!activeSession) return;
  activeSession.paused = false;
  const step = skipCurrentBall(activeSession);
  if (step?.finished) finishCurrentSession();
  else loadCurrentBall();
});
document.getElementById('btn-pause-home').addEventListener('click', () => {
  document.getElementById('modal-pause').classList.add('hidden');
  showScreen('home');
});

// Top Ear: Replay scenario ONLY (does NOT spoil answer on independent items!)
document.getElementById('btn-replay-scenario').addEventListener('click', async () => {
  if (!activeSession || activeSession.paused || isTurnBusy) return;
  const ball = getCurrentBall(activeSession);
  if (!ball) return;
  speech.stop();
  ball.activeAttemptId = null;
  isTurnBusy = true;
  gameRenderer.updateState({ speaking: true, listening: false });
  await audio.speak(ball.question.scenarioAudioEn);
  isTurnBusy = false;
  gameRenderer.updateState({ speaking: false });
  beginChildTurn(false);
});

// Bottom Slow Replay: replays last spoken audio slowly
document.getElementById('btn-slow-replay').addEventListener('click', async () => {
  if (!activeSession || activeSession.paused || isTurnBusy) return;
  const ball = getCurrentBall(activeSession);
  if (!ball) return;
  const toPlay = audio.lastSpokenText || ball.question.scenarioAudioEn;
  speech.stop();
  ball.activeAttemptId = null;
  isTurnBusy = true;
  gameRenderer.updateState({ speaking: true, listening: false });
  await audio.speak(toPlay, { slow: true, recordAsLast: false });
  isTurnBusy = false;
  gameRenderer.updateState({ speaking: false });
  beginChildTurn(false);
});

// Fixed-position Big Mic: sole manual voice input trigger
document.getElementById('btn-mic').addEventListener('click', () => {
  if (isTurnBusy || isDemoRunning) return;
  audio.unlock();
  beginChildTurn(true);
});

// Helper Bear: advances pedagogical scaffolding (clue -> model -> chunked -> rest)
document.getElementById('btn-helper-bear').addEventListener('click', () => {
  if (isTurnBusy || isDemoRunning) return;
  audio.unlock();
  triggerHelperBear(false);
});

// Collection buttons
document.getElementById('btn-collection-back').addEventListener('click', () => showScreen('home'));
document.getElementById('tab-col-cards').addEventListener('click', () => switchCollectionTab('cards'));
document.getElementById('tab-col-teammates').addEventListener('click', () => switchCollectionTab('teammates'));

// Parent Console buttons
document.getElementById('btn-parent-back').addEventListener('click', () => {
  if (activeSession && !activeSession.settled) {
    resumeGame();
  } else {
    showScreen('home');
  }
});
document.getElementById('filter-lesson').addEventListener('change', () => renderParentConsole());
document.getElementById('filter-date').addEventListener('change', () => renderParentConsole());
document.getElementById('input-tts-rate').addEventListener('input', (e) => {
  const rate = Number(e.target.value);
  store.settings.ttsRate = rate;
  audio.setRate(rate);
  document.getElementById('readout-tts-rate').textContent = `${rate.toFixed(2)}x`;
  saveStore();
});
document.getElementById('btn-test-tts').addEventListener('click', () => {
  audio.unlock();
  audio.speak('Nice to meet you!', { recordAsLast: false });
});
document.getElementById('chk-reduced-motion').addEventListener('change', (e) => {
  store.settings.reducedMotionOverride = e.target.checked;
  syncMotionFlags();
  saveStore();
});

// Private local JSON import & backup export
document.getElementById('input-import-json').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  const msgEl = document.getElementById('parent-import-msg');
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed.type === 'oikid_private_parent_analysis' && parsed.lessonId) {
      store.privateParentNotesByLesson[parsed.lessonId] = parsed;
      saveStore();
      msgEl.textContent = '✅ 已於本機匯入私人課堂分析（僅存於此裝置，不會上傳雲端）。';
    } else if (parsed.schemaVersion || parsed.unlockedCards || parsed.unlockedCardsByLesson) {
      store = migrateLegacyState(parsed);
      saveStore();
      msgEl.textContent = '✅ 已還原本機學習備份資料。';
    } else {
      msgEl.textContent = '⚠️ 無法辨識的 JSON 格式。';
    }
    renderParentConsole();
  } catch (_) {
    msgEl.textContent = '⚠️ 檔案解析失敗，請確認為有效 JSON。';
  }
  e.target.value = '';
});

document.getElementById('btn-export-backup').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `oikid_baseball_backup_${todayStr()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

document.getElementById('btn-clear-private').addEventListener('click', () => {
  store.privateParentNotesByLesson = {};
  saveStore();
  document.getElementById('parent-import-msg').textContent = '🧹 已清除本機匯入的私人分析。';
  renderParentConsole();
});

// Expose clean diagnostic/E2E hook for automated Playwright testing (no production side effects)
window.__OIKID_APP__ = {
  getStore: () => store,
  getSession: () => activeSession,
  openParentConsoleForTest: () => openParentConsole(),
  simulateSpeech: (alternatives) => {
    if (!activeSession) return false;
    const ball = getCurrentBall(activeSession);
    if (!ball) return false;
    const id = ball.activeAttemptId || startAttempt(activeSession);
    handleSpeechSubmission(id, { alternatives: Array.isArray(alternatives) ? alternatives : [alternatives] });
    return true;
  },
  simulateTechError: (errorKind) => {
    if (!activeSession) return false;
    const ball = getCurrentBall(activeSession);
    if (!ball) return false;
    const id = ball.activeAttemptId || startAttempt(activeSession);
    handleSpeechSubmission(id, { techError: errorKind });
    return true;
  },
  triggerHelperForTest: () => triggerHelperBear(false),
};

// Boot
showScreen('home');
