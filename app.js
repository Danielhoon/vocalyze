/* ============================================================
   Vocalyze AI — singing analysis (vanilla JS, Web Audio API)
   ============================================================ */
'use strict';

/* ---------- tiny helpers ---------- */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

function freqToNote(freq) {
  // MIDI note number from frequency (A4 = 440Hz = MIDI 69)
  const midi = 69 + 12 * Math.log2(freq / 440);
  const rounded = Math.round(midi);
  const cents = Math.round((midi - rounded) * 100);
  const name = NOTE_NAMES[(rounded % 12 + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return { name: name + octave, midi: rounded, cents, raw: midi };
}
function noteToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

/* ---------- pitch detection: autocorrelation (ACF2+) ---------- */
function detectPitch(buf, sampleRate) {
  const SIZE = buf.length;
  let rms = 0;
  for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / SIZE);
  if (rms < 0.01) return -1; // too quiet

  let r1 = 0, r2 = SIZE - 1;
  const thres = 0.2;
  for (let i = 0; i < SIZE / 2; i++) if (Math.abs(buf[i]) < thres) { r1 = i; break; }
  for (let i = 1; i < SIZE / 2; i++) if (Math.abs(buf[SIZE - i]) < thres) { r2 = SIZE - i; break; }
  const b = buf.slice(r1, r2);
  const n = b.length;
  const c = new Array(n).fill(0);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n - i; j++) c[i] += b[j] * b[j + i];

  let d = 0;
  while (c[d] > c[d + 1]) d++;
  let maxval = -1, maxpos = -1;
  for (let i = d; i < n; i++) {
    if (c[i] > maxval) { maxval = c[i]; maxpos = i; }
  }
  let T0 = maxpos;
  // parabolic interpolation
  const x1 = c[T0 - 1] || 0, x2 = c[T0] || 0, x3 = c[T0 + 1] || 0;
  const a = (x1 + x3 - 2 * x2) / 2;
  const bb = (x3 - x1) / 2;
  if (a) T0 = T0 - bb / (2 * a);
  if (!T0) return -1;
  const freq = sampleRate / T0;
  if (freq < 60 || freq > 1500) return -1; // human singing range guard
  return freq;
}

/* ============================================================
   App state
   ============================================================ */
const state = {
  audioCtx: null,
  analyser: null,
  stream: null,
  source: null,
  rafId: null,
  recording: false,
  mediaRecorder: null,
  chunks: [],
  pitchSamples: [],
  startTime: 0,
  timerId: null,
  lastResult: null,
  pendingRecordingId: null,
  sessions: loadSessions(),
  exercise: { active: false, targetMidi: 69, holdStart: null, locked: false, streak: 0, difficulty: 'medium' },
};

/* ---------- persistence (in-memory + best-effort localStorage) ---------- */
function loadSessions() {
  try { return JSON.parse(localStorage.getItem('vocalyze_sessions') || '[]'); }
  catch { return []; }
}
function saveSessions() {
  try { localStorage.setItem('vocalyze_sessions', JSON.stringify(state.sessions)); } catch {}
}

/* ---------- Pro status & upload-limit helpers ---------- */
const FREE_UPLOAD_LIMIT = 5;

function isProUser() {
  const user = window.VocalyzeAuth ? window.VocalyzeAuth.getCurrentUser() : null;
  if (!user) return false;
  try { return localStorage.getItem('vocalyze_pro_' + user.email) === 'true'; } catch { return false; }
}
function getUploadCount() {
  const user = window.VocalyzeAuth ? window.VocalyzeAuth.getCurrentUser() : null;
  if (!user) return 0;
  try { return parseInt(localStorage.getItem('vocalyze_uploads_' + user.email) || '0', 10); } catch { return 0; }
}
function incrementUploadCount() {
  const user = window.VocalyzeAuth ? window.VocalyzeAuth.getCurrentUser() : null;
  if (!user) return;
  try { localStorage.setItem('vocalyze_uploads_' + user.email, String(getUploadCount() + 1)); } catch {}
}
function updateUploadUI() {
  const btn     = $('#uploadBtn');
  const counter = $('#uploadCounter');
  if (!btn || !counter) return;
  const pro       = isProUser();
  const used      = getUploadCount();
  const remaining = Math.max(0, FREE_UPLOAD_LIMIT - used);
  if (pro) {
    btn.disabled = false;
    btn.title    = '';
    counter.textContent = '';
    counter.className   = 'upload-counter';
  } else if (remaining > 0) {
    btn.disabled = false;
    btn.title    = '';
    counter.textContent = remaining + '/' + FREE_UPLOAD_LIMIT + ' uploads left';
    counter.className   = 'upload-counter';
  } else {
    btn.disabled = true;
    btn.title    = 'Upgrade to Pro for unlimited uploads';
    counter.textContent = 'Limit reached — upgrade to Pro';
    counter.className   = 'upload-counter exhausted';
  }
}

/* ============================================================
   IndexedDB — persistent audio recording storage
   ============================================================ */
const AudioDB = (() => {
  let _db = null;
  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise((res, rej) => {
      const req = indexedDB.open('vocalyze_audio', 1);
      req.onupgradeneeded = (e) => e.target.result.createObjectStore('recordings', { keyPath: 'id' });
      req.onsuccess = (e) => { _db = e.target.result; res(_db); };
      req.onerror   = (e) => rej(e.target.error);
    });
  }
  function run(mode, fn) {
    return open().then(db => new Promise((res, rej) => {
      const t = db.transaction('recordings', mode);
      t.onerror = (e) => rej(e.target.error);
      fn(t.objectStore('recordings'), res);
    }));
  }
  return {
    save(id, blob) { return run('readwrite', (s, r) => { s.put({ id, blob, ts: Date.now() }); s.transaction.oncomplete = r; }); },
    get(id)       { return open().then(db => new Promise((res, rej) => { const q = db.transaction('recordings','readonly').objectStore('recordings').get(id); q.onsuccess = (e) => res(e.target.result ? e.target.result.blob : null); q.onerror = (e) => rej(e.target.error); })); },
    delete(id)    { return run('readwrite', (s, r) => { s.delete(id); s.transaction.oncomplete = r; }); },
  };
})();

/* ============================================================
   Audio context / mic
   ============================================================ */
async function ensureMic() {
  if (state.stream) return true;
  try {
    state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (state.audioCtx.state === 'suspended') await state.audioCtx.resume();
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    state.source = state.audioCtx.createMediaStreamSource(state.stream);
    state.analyser = state.audioCtx.createAnalyser();
    state.analyser.fftSize = 2048;
    state.source.connect(state.analyser);
    return true;
  } catch (err) {
    toast('🎤 Microphone access denied or unavailable.');
    console.error(err);
    return false;
  }
}

function setMicLive(live) {
  const el = $('#micStatus');
  el.classList.toggle('live', live);
  el.querySelector('.dot');
  el.lastChild.textContent = live ? ' Mic live' : ' Mic idle';
}

/* ============================================================
   Visualizer + live readout loop
   ============================================================ */
let vizCanvas, vizCtx;

function sizeCanvas() {
  const r = vizCanvas.getBoundingClientRect();
  vizCanvas.width = r.width * devicePixelRatio;
  vizCanvas.height = 220 * devicePixelRatio;
  vizCtx.scale(devicePixelRatio, devicePixelRatio);
}

function analysisLoop() {
  if (!state.analyser) return;
  const buf = new Float32Array(state.analyser.fftSize);
  const freqBuf = new Uint8Array(state.analyser.frequencyBinCount);
  state.analyser.getFloatTimeDomainData(buf);
  state.analyser.getByteFrequencyData(freqBuf);

  // ---- draw frequency bars ----
  const w = vizCanvas.width / devicePixelRatio;
  const h = 220;
  vizCtx.clearRect(0, 0, w, h);
  const bars = 64;
  const step = Math.floor(freqBuf.length / bars);
  const bw = w / bars;
  for (let i = 0; i < bars; i++) {
    const v = freqBuf[i * step] / 255;
    const bh = v * h * 0.9;
    const grad = vizCtx.createLinearGradient(0, h, 0, h - bh);
    grad.addColorStop(0, '#7c5cff');
    grad.addColorStop(1, '#00e0c6');
    vizCtx.fillStyle = grad;
    vizCtx.globalAlpha = 0.85;
    vizCtx.fillRect(i * bw + 1, h - bh, bw - 2, bh);
  }
  vizCtx.globalAlpha = 1;

  // ---- pitch ----
  const freq = detectPitch(buf, state.audioCtx.sampleRate);
  if (freq > 0) {
    const note = freqToNote(freq);
    $('#noteName').textContent = note.name;
    $('#noteFreq').textContent = freq.toFixed(1) + ' Hz';
    updateCents(note.cents);
    if (state.recording) state.pitchSamples.push({ t: performance.now(), freq, midi: note.raw, cents: note.cents });
    if (state.exercise.active) updateExercise(note);
    if (holdEx.active) updateHoldEx(note);
  } else {
    updateCents(null);
    if (state.exercise.active) updateExercise(null);
    if (holdEx.active) updateHoldEx(null);
  }

  state.rafId = requestAnimationFrame(analysisLoop);
}

function updateCents(cents) {
  const needle = $('#centsNeedle');
  const label = $('#centsValue');
  if (cents === null) { label.textContent = '—'; return; }
  const pct = 50 + Math.max(-50, Math.min(50, cents)); // -50..50 cents -> 0..100%
  needle.style.left = pct + '%';
  label.textContent = (cents > 0 ? '+' : '') + cents + '¢';
  const close = Math.abs(cents) <= 10;
  needle.style.background = close ? 'var(--good)' : Math.abs(cents) <= 25 ? 'var(--warn)' : 'var(--bad)';
  needle.style.boxShadow = `0 0 14px ${close ? 'var(--good)' : 'var(--warn)'}`;
}

/* ============================================================
   Recording
   ============================================================ */
async function toggleRecord() {
  if (state.recording) { stopRecord(); return; }
  const ok = await ensureMic();
  if (!ok) return;

  state.pitchSamples = [];
  state.chunks = [];
  try {
    state.mediaRecorder = new MediaRecorder(state.stream);
    state.mediaRecorder.ondataavailable = (e) => { if (e.data.size) state.chunks.push(e.data); };
    state.mediaRecorder.onstop = () => {
      const blob = new Blob(state.chunks, { type: 'audio/webm' });
      const url = URL.createObjectURL(blob);
      const player = $('#player');
      player.src = url; player.hidden = false;
      const rid = 'rec_' + Date.now();
      state.pendingRecordingId = rid;
      AudioDB.save(rid, blob).catch(console.warn);
    };
    state.mediaRecorder.start();
  } catch (e) { console.warn('MediaRecorder unavailable, analysis still works', e); }

  state.recording = true;
  state.startTime = performance.now();
  setMicLive(true);
  const btn = $('#recordBtn');
  btn.classList.add('recording');
  $('#recordLabel').textContent = 'Stop';
  startTimer();
  if (!state.rafId) analysisLoop();
}

function stopRecord() {
  state.recording = false;
  if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') state.mediaRecorder.stop();
  stopTimer();
  setMicLive(false);
  const btn = $('#recordBtn');
  btn.classList.remove('recording');
  $('#recordLabel').textContent = 'Record';
  cancelAnimationFrame(state.rafId);
  state.rafId = null;
  $('#noteName').textContent = '—';
  $('#noteFreq').textContent = '0 Hz';
  analyzeTake();
}

function startTimer() {
  $('#timer').textContent = '00:00';
  state.timerId = setInterval(() => {
    const s = Math.floor((performance.now() - state.startTime) / 1000);
    const m = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('#timer').textContent = `${m}:${ss}`;
  }, 250);
}
function stopTimer() { clearInterval(state.timerId); }

/* ============================================================
   Analysis of a completed take
   ============================================================ */
function analyzeTake() {
  const samples = state.pitchSamples;
  if (samples.length < 8) {
    toast('Clip too short or too quiet to analyze. Try again!');
    return;
  }
  const midis = samples.map((s) => s.midi);
  const centsArr = samples.map((s) => Math.abs(s.cents));
  const signedCents = samples.map((s) => s.cents);

  // pitch accuracy: how close to nearest semitone, on average
  const avgCentsOff = centsArr.reduce((a, b) => a + b, 0) / centsArr.length;
  const accuracy = Math.max(0, Math.round(100 - avgCentsOff * 1.6)); // 0 off -> 100

  // signed bias (sharp = +, flat = -) and intonation consistency
  const avgCentsSigned = Math.round(signedCents.reduce((a, b) => a + b, 0) / signedCents.length);
  const centsStdev = Math.round(Math.sqrt(variance(signedCents)));

  // range
  const lo = Math.min(...midis), hi = Math.max(...midis);
  const loNote = freqToNote(noteToFreq(Math.round(lo))).name;
  const hiNote = freqToNote(noteToFreq(Math.round(hi))).name;
  const semis = Math.round(hi - lo);

  // stability: low variance of pitch in short windows = stable
  const stdev = Math.sqrt(variance(midis));
  const stability = Math.max(0, Math.round(100 - stdev * 14));

  const duration = (samples[samples.length - 1].t - samples[0].t) / 1000;
  const notesDetected = new Set(midis.map((m) => Math.round(m))).size;

  const overall = Math.round(accuracy * 0.5 + stability * 0.3 + Math.min(100, semis * 8) * 0.2);

  const result = {
    accuracy, stability, overall,
    range: `${loNote} – ${hiNote}`, semis,
    notesDetected, duration: duration.toFixed(1),
    avgCentsSigned, centsStdev,
    date: new Date().toISOString(),
  };
  state.lastResult = result;
  renderResult(result);
}

function variance(arr) {
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length;
}

function renderResult(r) {
  $('#resultEmpty').hidden = true;
  $('#resultBody').hidden = false;
  $('#overallScore').textContent = r.overall;
  $('#rAccuracy').textContent = r.accuracy + '%';
  $('#rRange').textContent = `${r.range} (${r.semis} semitones)`;
  $('#rStability').textContent = r.stability + '%';
  $('#rNotes').textContent = r.notesDetected;
  $('#rDuration').textContent = r.duration + 's';

  // animate ring
  const ring = $('#scoreRing');
  const circ = 2 * Math.PI * 52;
  ring.style.strokeDasharray = circ;
  requestAnimationFrame(() => { ring.style.strokeDashoffset = circ * (1 - r.overall / 100); });

  $('#feedback').innerHTML = buildFeedback(r);
  renderVoiceProfile(r);
}

/* ------------------------------------------------------------
   Voice Profile: advantages, disadvantages + improvement plan
   ------------------------------------------------------------ */
function buildVoiceProfile(r) {
  const strengths = [];
  const weaknesses = [];
  const plan = [];

  // --- accuracy / intonation ---
  if (r.accuracy >= 85) {
    strengths.push('Strong pitch accuracy — you consistently land on the correct notes.');
  } else if (r.accuracy < 65) {
    weaknesses.push('Pitch accuracy is low — notes are often off-target.');
    plan.push('Practice with a reference drone: play one note, sing it back, and match it before moving on. 10 minutes daily.');
  } else {
    weaknesses.push('Pitch accuracy is moderate — some notes land slightly off.');
    plan.push('Use the Pitch Match exercise here daily; aim to stay within ±15 cents on every target.');
  }

  // --- sharp / flat tendency ---
  if (r.avgCentsSigned >= 12) {
    weaknesses.push(`You tend to sing sharp (about +${r.avgCentsSigned} cents on average).`);
    plan.push('Singing sharp usually means over-pushing/too much breath pressure. Relax the throat and aim a touch lower; record again and watch the cents meter settle near 0.');
  } else if (r.avgCentsSigned <= -12) {
    weaknesses.push(`You tend to sing flat (about ${r.avgCentsSigned} cents on average).`);
    plan.push('Singing flat usually means weak breath support. Engage your diaphragm, take fuller breaths, and "lift" each note slightly. Lip-trill scales before singing.');
  } else {
    strengths.push('Balanced intonation — no consistent sharp or flat bias.');
  }

  // --- stability / wobble ---
  if (r.stability >= 80) {
    strengths.push('Steady, well-controlled held notes.');
  } else if (r.stability < 60) {
    weaknesses.push('Held notes wobble — pitch isn’t steady when sustaining.');
    plan.push('Build breath control: sustain a single comfortable note for 8–10 seconds keeping the cents needle still. Add "sirens" (gliding up and down) to smooth transitions.');
  }

  // --- intonation consistency (cents spread) ---
  if (r.centsStdev <= 12) {
    strengths.push('Very consistent tuning from note to note.');
  } else if (r.centsStdev >= 28) {
    weaknesses.push('Tuning is inconsistent — accuracy varies a lot between notes.');
    plan.push('Slow everything down. Sing scales at half speed, checking each note against the meter before the next. Speed comes after consistency.');
  }

  // --- range ---
  if (r.semis >= 12) {
    strengths.push(`Wide vocal range — you covered ${r.semis} semitones (over an octave).`);
  } else if (r.semis < 5) {
    weaknesses.push(`Narrow range in this clip (${r.semis} semitones).`);
    plan.push('Expand range gradually with 5-note scales, moving up/down a semitone each round. Never strain at the edges — stop where it gets uncomfortable.');
  }

  // --- duration / data quality note ---
  if (parseFloat(r.duration) < 4) {
    plan.push('Record a longer take (10–20 seconds) next time for a more reliable profile.');
  }

  // fallbacks so the panel is never empty
  if (!strengths.length) strengths.push('You produced a clear, detectable tone the analyzer could track.');
  if (!weaknesses.length) weaknesses.push('No major weaknesses detected in this take — keep it up!');
  if (!plan.length) plan.push('Maintain your routine and gradually increase difficulty: faster scales, wider intervals, longer phrases.');

  // always-useful closing habit
  plan.push('Warm up 5 minutes before singing and re-test weekly to track your scores over time.');

  return { strengths, weaknesses, plan };
}

function renderVoiceProfile(r) {
  const { strengths, weaknesses, plan } = buildVoiceProfile(r);
  $('#vpStrengths').innerHTML = strengths.map((s) => `<li>${s}</li>`).join('');
  $('#vpWeaknesses').innerHTML = weaknesses.map((s) => `<li>${s}</li>`).join('');
  $('#vpPlan').innerHTML = plan.map((s) => `<li>${s}</li>`).join('');
}

function buildFeedback(r) {
  const tips = [];
  if (r.accuracy >= 85) tips.push('Excellent pitch accuracy — you land notes cleanly.');
  else if (r.accuracy >= 65) tips.push('Decent pitch accuracy. Slow practice with a drone note will tighten it up.');
  else tips.push('Pitch is drifting off target — try matching single sustained notes first.');

  if (r.stability >= 80) tips.push('Your held notes are steady.');
  else tips.push('Work on breath support to reduce pitch wobble on held notes.');

  if (r.semis >= 12) tips.push(`Strong range — you covered over an octave (${r.semis} semitones).`);
  return `<strong>AI feedback</strong><br>${tips.join(' ')}`;
}

/* ============================================================
   File upload analysis
   ============================================================ */
async function analyzeFile(file) {
  if (!isProUser() && getUploadCount() >= FREE_UPLOAD_LIMIT) {
    toast('Upload limit reached (' + FREE_UPLOAD_LIMIT + '/' + FREE_UPLOAD_LIMIT + '). Upgrade to Pro for unlimited uploads!');
    const overlay = document.getElementById('proOverlay');
    if (overlay) { overlay.hidden = false; document.body.style.overflow = 'hidden'; }
    return;
  }
  incrementUploadCount();
  updateUploadUI();
  const rid = 'rec_' + Date.now();
  state.pendingRecordingId = rid;
  AudioDB.save(rid, file).catch(console.warn);
  try {
    state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const arrayBuf = await file.arrayBuffer();
    const audioBuf = await state.audioCtx.decodeAudioData(arrayBuf);
    const data = audioBuf.getChannelData(0);
    const sr = audioBuf.sampleRate;
    const win = 2048;
    const hop = 1024;
    state.pitchSamples = [];
    for (let i = 0; i + win < data.length; i += hop) {
      const slice = data.slice(i, i + win);
      const f = detectPitch(slice, sr);
      if (f > 0) {
        const n = freqToNote(f);
        state.pitchSamples.push({ t: (i / sr) * 1000, freq: f, midi: n.raw, cents: n.cents });
      }
    }
    const player = $('#player');
    player.src = URL.createObjectURL(file); player.hidden = false;
    analyzeTake();
    toast('File analyzed ✓');
  } catch (e) {
    console.error(e);
    toast('Could not decode that audio file.');
  }
}

/* ============================================================
   History
   ============================================================ */
function saveCurrentSession() {
  if (!state.lastResult) { toast('Nothing to save yet.'); return; }
  const entry = Object.assign({}, state.lastResult, { recordingId: state.pendingRecordingId });
  state.pendingRecordingId = null;
  state.sessions.unshift(entry);
  saveSessions();
  renderHistory();
  renderDashboard();
  toast('Session saved to history ✓');
}

function renderHistory() {
  const body  = $('#historyBody');
  const empty = $('#historyEmpty');
  const table = $('#historyTable');
  if (!state.sessions.length) { empty.hidden = false; table.hidden = true; return; }
  empty.hidden = true; table.hidden = false;

  body.innerHTML = state.sessions.map((s, i) => {
    const d     = new Date(s.date);
    const color = s.overall >= 80 ? 'var(--good)' : s.overall >= 60 ? 'var(--warn)' : 'var(--bad)';
    const playBtn = s.recordingId
      ? `<button class="play-row" data-rid="${s.recordingId}" title="Play recording">&#9654;</button>`
      : `<span class="no-rec" title="No recording saved">—</span>`;
    return `<tr>
      <td>${d.toLocaleDateString()} ${d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</td>
      <td><span class="score-pill" style="background:${color}22;color:${color}">${s.overall}</span></td>
      <td>${s.accuracy}%</td><td>${s.range}</td><td>${s.stability}%</td>
      <td>${playBtn}</td>
      <td><button class="del-row" data-i="${i}">Delete</button></td>
    </tr>`;
  }).join('');

  let activeAudio = null;
  $$('.play-row').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (activeAudio && !activeAudio.paused) {
        activeAudio.pause();
        $$('.play-row').forEach(b => { if (b !== btn) b.textContent = '▶'; });
        btn.textContent = '▶';
        activeAudio = null;
        return;
      }
      btn.textContent = '…';
      try {
        const blob = await AudioDB.get(btn.dataset.rid);
        if (!blob) { toast('Recording not found.'); btn.textContent = '▶'; return; }
        const url = URL.createObjectURL(blob);
        activeAudio = new Audio(url);
        activeAudio.play();
        btn.textContent = '⏸';
        activeAudio.onended = () => { btn.textContent = '▶'; URL.revokeObjectURL(url); activeAudio = null; };
      } catch { toast('Could not play recording.'); btn.textContent = '▶'; }
    });
  });

  $$('.del-row').forEach(b => b.addEventListener('click', () => {
    const s = state.sessions[+b.dataset.i];
    if (s.recordingId) AudioDB.delete(s.recordingId).catch(console.warn);
    state.sessions.splice(+b.dataset.i, 1);
    saveSessions(); renderHistory(); renderDashboard();
  }));
}

/* ============================================================
   Dashboard
   ============================================================ */
function renderDashboard() {
  const s = state.sessions;
  $('#statSessions').textContent = s.length;
  if (!s.length) {
    $('#statAccuracy').textContent = '—';
    $('#statRange').textContent = '—';
    $('#statStability').textContent = '—';
    $('#statAccuracyTrend').textContent = 'No sessions yet';
    $('#trendEmpty').style.display = 'block';
    clearChart();
    return;
  }
  $('#trendEmpty').style.display = 'none';
  const avgAcc = Math.round(s.reduce((a, b) => a + b.accuracy, 0) / s.length);
  const avgStab = Math.round(s.reduce((a, b) => a + b.stability, 0) / s.length);
  $('#statAccuracy').textContent = avgAcc + '%';
  $('#statStability').textContent = avgStab + '%';
  // widest range
  const widest = s.reduce((a, b) => (b.semis > a.semis ? b : a));
  $('#statRange').textContent = widest.range;
  $('#statAccuracyTrend').textContent = `Across ${s.length} session${s.length > 1 ? 's' : ''}`;
  drawTrend(s.slice(0, 12).reverse().map((x) => x.overall));
}

/* simple line chart on canvas (no libs) */
let trendCanvas, tctx;
function clearChart() {
  trendCanvas.width = trendCanvas.getBoundingClientRect().width * devicePixelRatio;
  trendCanvas.height = 180 * devicePixelRatio;
  tctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  tctx.clearRect(0, 0, trendCanvas.width, trendCanvas.height);
}
function drawTrend(values) {
  clearChart();
  const w = trendCanvas.getBoundingClientRect().width;
  const h = 180, pad = 28;
  if (values.length < 2) return;
  const max = 100, min = 0;
  const xStep = (w - pad * 2) / (values.length - 1);
  const y = (v) => h - pad - ((v - min) / (max - min)) * (h - pad * 2);

  // grid
  tctx.strokeStyle = 'rgba(255,255,255,0.06)';
  tctx.lineWidth = 1;
  for (let g = 0; g <= 4; g++) {
    const gy = pad + ((h - pad * 2) / 4) * g;
    tctx.beginPath(); tctx.moveTo(pad, gy); tctx.lineTo(w - pad, gy); tctx.stroke();
  }
  // area
  const grad = tctx.createLinearGradient(0, pad, 0, h);
  grad.addColorStop(0, 'rgba(124,92,255,0.45)');
  grad.addColorStop(1, 'rgba(124,92,255,0)');
  tctx.beginPath();
  tctx.moveTo(pad, y(values[0]));
  values.forEach((v, i) => tctx.lineTo(pad + i * xStep, y(v)));
  tctx.lineTo(pad + (values.length - 1) * xStep, h - pad);
  tctx.lineTo(pad, h - pad);
  tctx.closePath(); tctx.fillStyle = grad; tctx.fill();
  // line
  tctx.beginPath();
  tctx.moveTo(pad, y(values[0]));
  values.forEach((v, i) => tctx.lineTo(pad + i * xStep, y(v)));
  tctx.strokeStyle = '#00e0c6'; tctx.lineWidth = 2.5; tctx.stroke();
  // points
  values.forEach((v, i) => {
    tctx.beginPath(); tctx.arc(pad + i * xStep, y(v), 3.5, 0, Math.PI * 2);
    tctx.fillStyle = '#fff'; tctx.fill();
  });
}

/* ============================================================
   Exercises — pitch match
   ============================================================ */
function newTarget() {
  const ranges = { easy: { lo: 60, hi: 72 }, medium: { lo: 48, hi: 84 }, hard: { lo: 36, hi: 96 } };
  const { lo, hi } = ranges[state.exercise.difficulty] || ranges.medium;
  const midi = lo + Math.floor(Math.random() * (hi - lo));
  state.exercise.targetMidi = midi;
  state.exercise.locked = false;
  state.exercise.holdStart = null;
  const note = freqToNote(noteToFreq(midi));
  $('#targetNote').textContent = note.name;
  $('#targetFreq').textContent = noteToFreq(midi).toFixed(1) + ' Hz';
  $('#matchFill').style.width = '0%';
  $('#matchStatus').textContent = 'Sing the target note';
}

async function toggleExercise() {
  if (state.exercise.active) {
    state.exercise.active = false;
    $('#exerciseToggle').textContent = 'Start';
    setMicLive(false);
    if (!state.recording) { cancelAnimationFrame(state.rafId); state.rafId = null; }
    return;
  }
  const ok = await ensureMic();
  if (!ok) return;
  state.exercise.active = true;
  $('#exerciseToggle').textContent = 'Stop';
  setMicLive(true);
  if (!state.rafId) analysisLoop();
}

function updateExercise(note) {
  const fill   = $('#matchFill');
  const status = $('#matchStatus');
  if (!note) { fill.style.width = '0%'; fill.style.background = 'var(--bad)'; return; }
  const cents     = Math.abs(note.raw - state.exercise.targetMidi) * 100;
  const closeness = Math.max(0, 100 - cents * 1.2);
  fill.style.width      = closeness + '%';
  const onTarget        = cents <= 18;
  fill.style.background = onTarget ? 'var(--good)' : closeness > 50 ? 'var(--warn)' : 'var(--bad)';
  if (onTarget) {
    if (!state.exercise.holdStart) state.exercise.holdStart = performance.now();
    const held = (performance.now() - state.exercise.holdStart) / 1000;
    status.textContent = `On target — hold… ${held.toFixed(1)}s`;
    if (held >= 3 && !state.exercise.locked) {
      state.exercise.locked = true;
      state.exercise.streak++;
      const el = $('#pitchStreak');
      if (el) el.textContent = state.exercise.streak + ' in a row';
      status.textContent = '🎯 Locked! Next note in 1.5 s…';
      toast('Nailed it! 🎯  Streak: ' + state.exercise.streak);
      setTimeout(() => { if (state.exercise.active) newTarget(); }, 1500);
    }
  } else {
    state.exercise.holdStart = null;
    status.textContent = note.raw > state.exercise.targetMidi ? 'A little high — come down' : 'A little low — reach up';
  }
}

/* ============================================================
   Exercises — sustained hold
   ============================================================ */
const HOLD_GOAL = 10;
const holdEx = { active: false, targetMidi: 60, startTime: null, complete: false, centsSamples: [] };

function newHoldTarget() {
  holdEx.startTime = null; holdEx.complete = false; holdEx.centsSamples = [];
  const midi = 48 + Math.floor(Math.random() * 24);
  holdEx.targetMidi = midi;
  const note = freqToNote(noteToFreq(midi));
  $('#holdTargetNote').textContent = note.name;
  $('#holdTargetFreq').textContent = noteToFreq(midi).toFixed(1) + ' Hz';
  setHoldArc(0);
  $('#holdTimeLabel').textContent = '0s';
  $('#holdStatus').textContent = 'Sing the target note and hold it perfectly steady';
}

async function toggleHoldEx() {
  if (holdEx.active) {
    holdEx.active = false;
    $('#holdToggle').textContent = 'Start';
    setMicLive(false);
    if (!state.recording && !state.exercise.active) { cancelAnimationFrame(state.rafId); state.rafId = null; }
    return;
  }
  const ok = await ensureMic();
  if (!ok) return;
  holdEx.active = true;
  holdEx.startTime = null; holdEx.complete = false; holdEx.centsSamples = [];
  $('#holdToggle').textContent = 'Stop';
  setMicLive(true);
  if (!state.rafId) analysisLoop();
}

function updateHoldEx(note) {
  if (!holdEx.active || holdEx.complete) return;
  const timeLabel = $('#holdTimeLabel');
  const status    = $('#holdStatus');
  if (!note) {
    holdEx.startTime = null; holdEx.centsSamples = [];
    setHoldArc(0);
    if (timeLabel) timeLabel.textContent = '0s';
    if (status) status.textContent = 'No signal — start singing';
    return;
  }
  const onTarget = Math.abs(note.raw - holdEx.targetMidi) * 100 <= 30;
  if (onTarget) {
    if (!holdEx.startTime) holdEx.startTime = performance.now();
    holdEx.centsSamples.push(Math.abs(note.cents));
    const elapsed = (performance.now() - holdEx.startTime) / 1000;
    setHoldArc(elapsed / HOLD_GOAL);
    if (timeLabel) timeLabel.textContent = elapsed.toFixed(1) + 's';
    if (elapsed >= HOLD_GOAL) {
      holdEx.complete = true;
      setHoldArc(1);
      const avg    = Math.round(holdEx.centsSamples.reduce((a, b) => a + b, 0) / holdEx.centsSamples.length);
      const rating = avg < 10 ? 'Excellent stability!' : avg < 20 ? 'Good control.' : 'Keep practicing.';
      if (status) status.textContent = `Complete! Avg deviation ${avg}¢ — ${rating}`;
      toast('10-second hold complete!');
    } else {
      if (status) status.textContent = `Holding… ${elapsed.toFixed(1)}s / ${HOLD_GOAL}s — stay steady!`;
    }
  } else {
    holdEx.startTime = null; holdEx.centsSamples = [];
    setHoldArc(0);
    if (timeLabel) timeLabel.textContent = '0s';
    if (status) status.textContent = note.raw > holdEx.targetMidi ? 'Too high — come down' : 'Too low — reach up';
  }
}

function setHoldArc(pct) {
  const fg = $('#holdArcFg');
  if (!fg) return;
  const circ = 2 * Math.PI * 40;
  fg.style.strokeDasharray  = circ;
  fg.style.strokeDashoffset = circ * (1 - Math.min(1, pct));
  fg.style.stroke = pct >= 1 ? 'var(--good)' : 'var(--accent-2)';
}

/* ============================================================
   Vocal DNA — unique voice fingerprint
   ============================================================ */
function noteNameToMidi(name) {
  const m = (name || '').trim().match(/^([A-G]#?)(-?\d+)$/);
  if (!m) return null;
  const idx = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'].indexOf(m[1]);
  return idx < 0 ? null : (parseInt(m[2]) + 1) * 12 + idx;
}

function computeDNA() {
  const s = state.sessions;
  if (s.length < 3) return null;
  const n = s.length;

  const avgAccuracy  = Math.round(s.reduce((a,b) => a + b.accuracy, 0) / n);
  const avgStability = Math.round(s.reduce((a,b) => a + b.stability, 0) / n);

  const maxSemis  = Math.max(...s.map(x => x.semis || 0));
  const range     = Math.min(100, Math.round(maxSemis / 24 * 100));

  const scores    = s.map(x => x.overall);
  const avgScore  = scores.reduce((a,b)=>a+b,0)/n;
  const stdev     = Math.sqrt(scores.reduce((a,b)=>a+(b-avgScore)**2,0)/n);
  const consistency = Math.max(0, Math.round(100 - stdev * 2.5));

  const avgBias   = s.reduce((a,b)=>a+Math.abs(b.avgCentsSigned||0),0)/n;
  const intonation = Math.max(0, Math.round(100 - avgBias * 1.8));

  const avgCSD    = s.reduce((a,b)=>a+(b.centsStdev||30),0)/n;
  const control   = Math.max(0, Math.round(100 - avgCSD * 2));

  return {
    traits: { Accuracy: avgAccuracy, Stability: avgStability, Range: range, Consistency: consistency, Intonation: intonation, Control: control },
    sessionCount: n,
    firstSession: s[s.length - 1].date,
  };
}

function getVoiceType() {
  if (!state.sessions.length) return 'Unknown';
  const widest = state.sessions.reduce((a,b) => (b.semis||0)>(a.semis||0) ? b : a);
  const parts  = (widest.range || '').split(/\s*[–—\-]\s*/);
  const loMidi = noteNameToMidi(parts[0]);
  const hiMidi = noteNameToMidi(parts[1]);
  if (loMidi === null || hiMidi === null) return 'Unknown';
  if (hiMidi >= 77) return loMidi >= 55 ? 'Soprano'        : 'Mezzo-Soprano';
  if (hiMidi >= 69) return loMidi >= 50 ? 'Alto'           : 'Tenor';
  if (hiMidi >= 62) return loMidi >= 45 ? 'Tenor / Alto'   : 'Baritone';
  return 'Bass';
}

function getDNACode(traits) {
  const v = Object.values(traits);
  const r = Math.round(v[0] * 2.55);
  const g = Math.round(v[1] * 2.55);
  const b = Math.round(v[2] * 2.55);
  return '#' + [r,g,b].map(x => x.toString(16).padStart(2,'0')).join('').toUpperCase();
}

function drawRadarChart(ctx, values, labels, w, h) {
  const cx = w/2, cy = h/2, r = Math.min(cx,cy) - 38;
  const n = values.length, start = -Math.PI/2, step = (2*Math.PI)/n;
  ctx.clearRect(0,0,w,h);

  // grid rings
  for (let g=1; g<=4; g++) {
    ctx.beginPath();
    for (let i=0; i<n; i++) {
      const a = start+i*step, fr = r*g/4;
      i===0 ? ctx.moveTo(cx+fr*Math.cos(a), cy+fr*Math.sin(a))
             : ctx.lineTo(cx+fr*Math.cos(a), cy+fr*Math.sin(a));
    }
    ctx.closePath();
    ctx.strokeStyle='rgba(255,255,255,0.07)'; ctx.lineWidth=1; ctx.stroke();
  }
  // axes
  for (let i=0; i<n; i++) {
    const a=start+i*step;
    ctx.beginPath(); ctx.moveTo(cx,cy); ctx.lineTo(cx+r*Math.cos(a),cy+r*Math.sin(a));
    ctx.strokeStyle='rgba(255,255,255,0.1)'; ctx.lineWidth=1; ctx.stroke();
  }
  // data fill
  ctx.beginPath();
  for (let i=0; i<n; i++) {
    const a=start+i*step, v=Math.min(100,Math.max(0,values[i]))/100;
    i===0 ? ctx.moveTo(cx+r*v*Math.cos(a),cy+r*v*Math.sin(a))
           : ctx.lineTo(cx+r*v*Math.cos(a),cy+r*v*Math.sin(a));
  }
  ctx.closePath();
  const grad=ctx.createRadialGradient(cx,cy,0,cx,cy,r);
  grad.addColorStop(0,'rgba(124,92,255,0.6)'); grad.addColorStop(1,'rgba(0,224,198,0.25)');
  ctx.fillStyle=grad; ctx.fill();
  ctx.strokeStyle='#7c5cff'; ctx.lineWidth=2.5; ctx.stroke();
  // points
  for (let i=0; i<n; i++) {
    const a=start+i*step, v=Math.min(100,Math.max(0,values[i]))/100;
    ctx.beginPath(); ctx.arc(cx+r*v*Math.cos(a),cy+r*v*Math.sin(a),4.5,0,Math.PI*2);
    ctx.fillStyle='#fff'; ctx.fill();
  }
  // labels
  ctx.font='bold 11px Inter,sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
  for (let i=0; i<n; i++) {
    const a=start+i*step, lr=r+26;
    ctx.fillStyle='rgba(255,255,255,0.65)';
    ctx.fillText(labels[i], cx+lr*Math.cos(a), cy+lr*Math.sin(a));
  }
}

function renderDNA() {
  const empty   = $('#dnaEmpty');
  const content = $('#dnaContent');
  if (!empty || !content) return;

  if (state.sessions.length < 3) {
    empty.hidden=false; content.hidden=true; return;
  }
  empty.hidden=true; content.hidden=false;

  const dna   = computeDNA();
  if (!dna) return;
  const { traits, sessionCount, firstSession } = dna;
  const values = Object.values(traits);
  const labels = Object.keys(traits);
  const code   = getDNACode(traits);
  const vtype  = getVoiceType();

  // Radar chart
  const canvas = $('#dnaCanvas');
  if (canvas) {
    const dpr=window.devicePixelRatio||1, sz=260;
    canvas.width=sz*dpr; canvas.height=sz*dpr;
    canvas.style.width=sz+'px'; canvas.style.height=sz+'px';
    const ctx=canvas.getContext('2d'); ctx.scale(dpr,dpr);
    drawRadarChart(ctx,values,labels,sz,sz);
  }

  // Voice type
  const vtEl=$('#dnaVoiceType'); if(vtEl) vtEl.textContent=vtype;

  // Meta
  const metaEl=$('#dnaMeta');
  if (metaEl) {
    const days=Math.max(1,Math.round((Date.now()-new Date(firstSession))/86400000));
    metaEl.innerHTML=`<span><strong style="color:var(--text)">${sessionCount}</strong> sessions</span><span><strong style="color:var(--text)">${days}</strong> days training</span>`;
  }

  // Color swatch + code
  const swatch=$('#dnaColorSwatch'); if(swatch) swatch.style.background=code;
  const codeEl=$('#dnaCode'); if(codeEl) codeEl.textContent=code;

  // Trait bars
  const traitsEl=$('#dnaTraits');
  if (traitsEl) {
    traitsEl.innerHTML=Object.entries(traits).map(([name,val])=>{
      const col=val>=80?'var(--good)':val>=60?'var(--accent-2)':val>=40?'var(--warn)':'var(--bad)';
      return `<div class="dna-trait-row">
        <span class="dna-trait-name">${name}</span>
        <div class="dna-trait-bar"><div class="dna-trait-fill" style="width:${val}%;background:${col}"></div></div>
        <span class="dna-trait-val" style="color:${col}">${val}%</span>
      </div>`;
    }).join('');
  }

  // Insights
  const insightsEl=$('#dnaInsights');
  if (insightsEl) {
    const entries=Object.entries(traits);
    const [sName,sVal]=entries.reduce((a,b)=>b[1]>a[1]?b:a);
    const [wName,wVal]=entries.reduce((a,b)=>b[1]<a[1]?b:a);
    insightsEl.innerHTML=`
      <div class="dna-insight good"><span class="insight-ic">✦</span><span>Strongest: <strong>${sName}</strong> at ${sVal}%</span></div>
      <div class="dna-insight warn"><span class="insight-ic">⚡</span><span>Focus area: <strong>${wName}</strong> at ${wVal}% — most room to grow</span></div>`;
  }
}

/* ============================================================
   Smart exercise recommendation
   ============================================================ */
function renderExerciseRec() {
  const banner  = $('#exerciseRec');
  const recText = $('#recText');
  if (!banner || !recText) return;
  const last = state.sessions[0];
  if (!last) { banner.hidden = true; return; }
  banner.hidden = false;
  if (last.stability < 65) {
    recText.textContent = `Your stability was ${last.stability}% last session — focus on Sustained Hold today.`;
  } else if (last.accuracy < 70) {
    recText.textContent = `Your pitch accuracy was ${last.accuracy}% — Pitch Match on Medium or Hard will sharpen it.`;
  } else if (last.semis < 10) {
    recText.textContent = `Your range was only ${last.semis} semitones — try Hard difficulty on Pitch Match.`;
  } else {
    recText.textContent = `Great session (${last.overall}/100)! Try Hard difficulty to keep pushing your limits.`;
  }
}

/* ============================================================
   Navigation + wiring
   ============================================================ */
const VIEW_META = {
  dashboard: ['Dashboard', 'Your vocal performance at a glance'],
  analyzer:  ['Live Analyzer', 'Record or upload a clip for instant pitch analysis'],
  exercises: ['Exercises', 'Train your ear with guided pitch matching'],
  history:   ['History', 'Review and compare your past sessions'],
  dna:       ['Vocal DNA', 'Your unique voice fingerprint — built from all your sessions'],
};
function switchView(name) {
  $$('.view').forEach((v) => v.classList.remove('active'));
  $('#view-' + name).classList.add('active');
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === name));
  $('#viewTitle').textContent = VIEW_META[name][0];
  $('#viewSubtitle').textContent = VIEW_META[name][1];
  if (name === 'dashboard') renderDashboard();
  if (name === 'history')   renderHistory();
  if (name === 'exercises') renderExerciseRec();
  if (name === 'dna')       renderDNA();
  if (name === 'analyzer' || name === 'exercises') setTimeout(sizeCanvas, 50);
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

/* inject SVG gradient for the score ring */
function injectRingGradient() {
  const svg = $('.score-ring');
  if (!svg || svg.querySelector('#scoreGrad')) return;
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `<linearGradient id="scoreGrad" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="#7c5cff"/><stop offset="100%" stop-color="#00e0c6"/></linearGradient>`;
  svg.prepend(defs);
}

function init() {
  vizCanvas = $('#vizCanvas');
  vizCtx    = vizCanvas ? vizCanvas.getContext('2d') : null;
  trendCanvas = $('#trendChart');
  tctx        = trendCanvas ? trendCanvas.getContext('2d') : null;

  injectRingGradient();
  sizeCanvas();
  clearChart();
  renderDashboard();

  // nav (delegated so any [data-view] element works)
  document.addEventListener('click', (e) => {
    const navEl = e.target.closest('[data-view]');
    if (navEl) { switchView(navEl.dataset.view); }
  });

  $('#recordBtn').addEventListener('click', toggleRecord);
  $('#quickRecord').addEventListener('click', () => { switchView('analyzer'); setTimeout(toggleRecord, 200); });
  $('#uploadBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => { if (e.target.files[0]) analyzeFile(e.target.files[0]); });
  $('#saveSession').addEventListener('click', saveCurrentSession);
  $('#clearHistory').addEventListener('click', () => {
    if (!state.sessions.length) return;
    state.sessions.forEach(s => { if (s.recordingId) AudioDB.delete(s.recordingId).catch(console.warn); });
    state.sessions = []; saveSessions(); renderHistory(); renderDashboard(); toast('History cleared');
  });
  $('#newTarget').addEventListener('click', newTarget);
  $('#exerciseToggle').addEventListener('click', toggleExercise);
  $('#difficultySelect').addEventListener('change', (e) => { state.exercise.difficulty = e.target.value; newTarget(); });
  $('#newHoldTarget').addEventListener('click', newHoldTarget);
  $('#holdToggle').addEventListener('click', toggleHoldEx);

  window.addEventListener('resize', () => { sizeCanvas(); renderDashboard(); });
  newTarget();
  newHoldTarget();
  updateUploadUI();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
