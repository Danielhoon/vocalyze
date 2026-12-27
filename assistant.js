/* ============================================================
   Vocalyze AI — Simulated Vocal Coach Assistant
   ============================================================ */
(function () {
  'use strict';

  const fab     = document.getElementById('aiFab');
  const panel   = document.getElementById('aiPanel');
  const closeBtn = document.getElementById('aiClose');
  const msgList  = document.getElementById('aiMessages');
  const input    = document.getElementById('aiInput');
  const sendBtn  = document.getElementById('aiSend');
  const appRoot  = document.getElementById('appRoot');

  let isOpen   = false;
  let greeted  = false;

  /* ============================================================
     Auth-aware visibility — show FAB only when logged in
     ============================================================ */
  function syncFabVisibility() {
    const loggedIn = appRoot && !appRoot.classList.contains('gated');
    fab.hidden = !loggedIn;
    if (!loggedIn && isOpen) closePanel();
  }

  const observer = new MutationObserver(syncFabVisibility);
  if (appRoot) observer.observe(appRoot, { attributes: true, attributeFilter: ['class'] });
  syncFabVisibility();

  /* ============================================================
     Open / Close
     ============================================================ */
  const ICON_CHAT = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
  const ICON_CLOSE = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 6L6 18M6 6l12 12"/></svg>`;

  function openPanel() {
    isOpen = true;
    panel.hidden = false;
    fab.classList.add('open');
    fab.innerHTML = ICON_CLOSE;
    if (!greeted) { greeted = true; setTimeout(sendGreeting, 350); }
    setTimeout(() => input.focus(), 420);
  }

  function closePanel() {
    isOpen = false;
    panel.hidden = true;
    fab.classList.remove('open');
    fab.innerHTML = ICON_CHAT;
  }

  fab.addEventListener('click', () => isOpen ? closePanel() : openPanel());
  closeBtn.addEventListener('click', closePanel);
  document.addEventListener('click', (e) => {
    if (isOpen && !panel.contains(e.target) && e.target !== fab && !fab.contains(e.target)) closePanel();
  });

  /* ============================================================
     Session data helpers
     ============================================================ */
  function getSessions() {
    try { return JSON.parse(localStorage.getItem('vocalyze_sessions') || '[]'); }
    catch { return []; }
  }
  function getLastSession() { const s = getSessions(); return s.length ? s[0] : null; }
  function getStats() {
    const s = getSessions();
    if (!s.length) return null;
    return {
      count:       s.length,
      avgAccuracy: Math.round(s.reduce((a, b) => a + b.accuracy, 0) / s.length),
      avgStability:Math.round(s.reduce((a, b) => a + b.stability, 0) / s.length),
      avgOverall:  Math.round(s.reduce((a, b) => a + b.overall,  0) / s.length),
      best:        Math.max(...s.map(x => x.overall)),
    };
  }

  /* ============================================================
     DOM helpers
     ============================================================ */
  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function addUserMsg(text) {
    const d = document.createElement('div');
    d.className = 'ai-msg user';
    d.innerHTML = `<div class="ai-bubble">${esc(text)}</div>`;
    msgList.appendChild(d);
    scrollBottom();
  }

  function addBotMsg(html, chips = []) {
    const d = document.createElement('div');
    d.className = 'ai-msg bot';
    const chipsHtml = chips.length
      ? `<div class="ai-chips">${chips.map(c => `<button class="ai-chip">${esc(c)}</button>`).join('')}</div>`
      : '';
    d.innerHTML = `<div class="ai-bubble">${html}${chipsHtml}</div>`;
    d.querySelectorAll('.ai-chip').forEach(chip =>
      chip.addEventListener('click', () => handle(chip.textContent.trim()))
    );
    msgList.appendChild(d);
    scrollBottom();
    return d;
  }

  function showTyping() {
    const d = document.createElement('div');
    d.className = 'ai-msg bot ai-typing'; d.id = 'aiTyping';
    d.innerHTML = `<div class="ai-bubble"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div>`;
    msgList.appendChild(d); scrollBottom();
  }
  function hideTyping() { const t = document.getElementById('aiTyping'); if (t) t.remove(); }

  function scrollBottom() { msgList.scrollTop = msgList.scrollHeight; }

  /* ============================================================
     Greeting
     ============================================================ */
  function sendGreeting() {
    const user = window.VocalyzeAuth ? window.VocalyzeAuth.getCurrentUser() : null;
    const first = user && user.name ? user.name.split(' ')[0] : null;
    const stats = getStats();

    let html, chips;
    if (!stats) {
      html = `Hey${first ? ' <strong>' + esc(first) + '</strong>' : ''}! 👋 I'm your <strong>Vocal Coach AI</strong>.<br><br>
You haven't recorded any sessions yet. Head to the <strong>Live Analyzer</strong>, sing for 10–30 seconds, and I'll give you personalized feedback based on your results!`;
      chips = ['How do I use the analyzer?', 'Vocal warmup routine', 'Breathing tips'];
    } else {
      html = `Hey${first ? ' <strong>' + esc(first) + '</strong>' : ''}! 👋 I'm your <strong>Vocal Coach AI</strong>.<br><br>
You have <strong>${stats.count} session${stats.count > 1 ? 's' : ''}</strong> logged — average score <strong>${stats.avgOverall}/100</strong>, best ever <strong>${stats.best}</strong>. What would you like to work on?`;
      chips = ['Analyze my performance', 'Suggest exercises', 'How to improve my score?', 'Warmup routine'];
    }
    addBotMsg(html, chips);
  }

  /* ============================================================
     Knowledge base
     ============================================================ */
  const KB = {

    greeting: {
      kw: ['hi','hello','hey','good morning','good evening','good afternoon','what can you do','who are you','what do you do','what are you'],
      respond() {
        const stats = getStats();
        if (!stats) return { html: `Hi! I'm your <strong>Vocal Coach AI</strong>. I can help with singing technique, suggest exercises, explain your results, and guide your practice. What would you like to know?`, chips: ['Breathing tips','Warmup routine','How to use the analyzer?'] };
        return { html: `Hi! You've done <strong>${stats.count} session${stats.count > 1 ? 's' : ''}</strong> — avg score <strong>${stats.avgOverall}/100</strong>. How can I help you today?`, chips: ['Analyze my performance','Suggest exercises','Pitch tips'] };
      }
    },

    howto: {
      kw: ['how do i use','how to use','how does','what is the analyzer','how does it work','explain','help me understand','getting started','start'],
      respond() {
        return { html: `<strong>How to use Vocalyze AI:</strong><br><br>
🎤 <strong>Live Analyzer</strong> — Hit Record, sing for 10–30 s, stop. You get pitch accuracy, stability, vocal range, and an overall score plus personalized feedback. Click <em>Save to History</em> after each take.<br><br>
🎵 <strong>Exercises</strong> — Pitch Match: a random note appears. Sing it and hold for 3 seconds to lock in. Great ear training.<br><br>
📊 <strong>Dashboard</strong> — Tracks your average accuracy, stability, range, and a progress chart over time.<br><br>
📋 <strong>History</strong> — All your saved sessions with scores and details.`, chips: ['Suggest exercises','Breathing tips','Analyze my performance'] };
      }
    },

    session: {
      kw: ['my score','my result','how did i do','last session','recent session','my performance','analyze my','my stats','my data','my sessions','session history'],
      respond() {
        const last = getLastSession();
        const stats = getStats();
        if (!last) return { html: `You haven't saved any sessions yet. Record a take in the <strong>Live Analyzer</strong> and click <strong>Save to History</strong> — then I can give you detailed personalized feedback!`, chips: ['How to use the analyzer?','Warmup routine'] };

        const icon = last.overall >= 80 ? '🟢' : last.overall >= 60 ? '🟡' : '🔴';
        let html = `<strong>Your latest session:</strong><br><br>
${icon} Overall score: <strong>${last.overall}/100</strong><br>
🎯 Pitch accuracy: <strong>${last.accuracy}%</strong><br>
🎵 Stability: <strong>${last.stability}%</strong><br>
📏 Range: <strong>${last.range}</strong> (${last.semis} semitones)<br>
⏱ Duration: <strong>${last.duration}s</strong><br><br>`;

        if (last.accuracy < last.stability && last.accuracy < 75) {
          html += `Your biggest opportunity is <strong>pitch accuracy</strong>. Try drone training: play one note, sing it back, hold for 5 s.`;
        } else if (last.stability < 70) {
          html += `Your <strong>pitch stability</strong> needs attention. Focus on sustained-note drills with controlled breathing.`;
        } else if (last.overall >= 80) {
          html += `Excellent session! Keep challenging your range and consistency.`;
        } else {
          html += `Solid effort. Consistent daily practice will push your score above 80.`;
        }

        if (stats && stats.count > 1) {
          html += `<br><br>📊 Across <strong>${stats.count} sessions</strong>: avg <strong>${stats.avgOverall}</strong>, best <strong>${stats.best}</strong>.`;
        }
        return { html, chips: ['Suggest exercises','How to improve pitch?','Breathing tips'] };
      }
    },

    exercises: {
      kw: ['exercise','exercises','practice','drill','train','training','routine','suggest','recommend','what should i do','improve','workout','practice plan'],
      respond() {
        const last = getLastSession();
        if (!last) {
          return { html: `<strong>Beginner practice plan (daily 30 min):</strong><br><br>
1. 🌅 <strong>Warmup (5 min):</strong> Lip trills → humming → sirens<br>
2. 🎯 <strong>Pitch Match (10 min):</strong> Use the Exercises tab — match 10 different notes<br>
3. 🎵 <strong>Scale drill (10 min):</strong> "do-re-mi-fa-sol" up and down, move a semitone each round<br>
4. 🔍 <strong>Record & analyze (5 min):</strong> Track your progress in the Live Analyzer`, chips: ['Warmup routine','Breathing tips','How to improve pitch?'] };
        }

        let html = `<strong>Personalized plan based on your data:</strong><br><br>`;
        html += `🌅 <strong>Always start:</strong> 5-min warmup (lip trills + humming + sirens)<br><br>`;

        if (last.accuracy < 70) {
          html += `🎯 <strong>Pitch priority:</strong> Drone training — play a note, match it, hold 5 s. 15 notes per session.<br>`;
        } else if (last.accuracy < 85) {
          html += `🎯 <strong>Pitch refinement:</strong> Pitch Match exercise here — aim for ±10 cents. 10 min daily.<br>`;
        }
        if (last.stability < 70) {
          html += `🎵 <strong>Stability drill:</strong> Hold each note for 8–10 s, keeping the cents needle centered.<br>`;
        }
        if (last.semis < 10) {
          html += `📏 <strong>Range work:</strong> Sirens from bottom to top — stop before strain. 5 min daily.<br>`;
        }
        if (last.avgCentsSigned >= 12) {
          html += `⬇️ <strong>Sharp bias fix:</strong> Consciously aim slightly lower; reduce breath pressure.<br>`;
        } else if (last.avgCentsSigned <= -12) {
          html += `⬆️ <strong>Flat bias fix:</strong> Engage diaphragm more; add a tiny lift to each note.<br>`;
        }
        html += `<br>Use the <strong>Pitch Match</strong> tab to make drills interactive!`;
        return { html, chips: ['Warmup routine','Breathing tips','Range building'] };
      }
    },

    breathing: {
      kw: ['breath','breathing','breathe','diaphragm','air','support','lung','exhale','inhale','belly breathing'],
      respond() {
        return { html: `<strong>Breath support — the foundation of singing:</strong><br><br>
• <strong>Belly breathing:</strong> Hand on your belly — it should push out when you inhale, not your chest.<br>
• <strong>Diaphragm control:</strong> Use your core to slow the release of air. Think of a slow, steady hiss.<br>
• <strong>Breath renewal:</strong> Quick, silent inhale through nose/mouth between phrases.<br><br>
<strong>Hiss drill:</strong> Inhale, then hiss steadily — aim for 10 s, then 20 s, then 30 s. Do this before every practice session. It builds the control that stabilizes your pitch and tone.`, chips: ['Warmup routine','Stability exercises','Pitch tips'] };
      }
    },

    warmup: {
      kw: ['warmup','warm up','warm-up','prepare','before singing','vocal stretch','loosen up'],
      respond() {
        return { html: `<strong>Vocal warmup routine (5–10 min):</strong><br><br>
1. 🫧 <strong>Lip trills / bubbles (2 min):</strong> Blow air through closed lips while sliding up and down scales. Gentle on the cords.<br>
2. 🎵 <strong>Humming (2 min):</strong> "Mmm" on comfortable notes — feel the buzz in your lips and forehead.<br>
3. 〰️ <strong>Sirens (2 min):</strong> Slide from lowest → highest → lowest on "wee" — smooth, no breaks.<br>
4. 🎼 <strong>5-note scales (2 min):</strong> "do-re-mi-fa-sol-fa-mi-re-do", moving up a semitone each round.<br><br>
<em>Always stop if you feel any strain or scratchiness.</em>`, chips: ['Breathing tips','Pitch exercises','Practice schedule'] };
      }
    },

    pitch: {
      kw: ['pitch','accurate','accuracy','intonation','flat','sharp','off key','off-key','tune','tuning','note','land on','hit the note','pitch problem'],
      respond() {
        const last = getLastSession();
        let html = `<strong>Improving pitch accuracy:</strong><br><br>`;
        if (last && last.accuracy < 70) html += `Your last session was <strong>${last.accuracy}%</strong> — there's good room to grow!<br><br>`;
        html += `• <strong>Audiation first:</strong> Before singing a note, hear it in your head. This "pre-hearing" is the #1 skill for accurate pitch.<br>
• <strong>Drone training:</strong> Play one note (piano/app), sing and hold it for 5+ s, watch the cents meter here.<br>
• <strong>Slow down:</strong> Practice scales at half tempo — your ear needs time to hear and correct each note.<br>
• <strong>Record yourself:</strong> The Live Analyzer shows you exactly how far off you are in real-time.<br>`;
        if (last) {
          if (last.avgCentsSigned >= 12) html += `<br>⚠️ You tend to sing <strong>sharp (+${last.avgCentsSigned}¢)</strong>. Relax throat tension and slightly soften each note.`;
          else if (last.avgCentsSigned <= -12) html += `<br>⚠️ You tend to sing <strong>flat (${last.avgCentsSigned}¢)</strong>. Engage your diaphragm — more breath support lifts flat notes.`;
        }
        return { html, chips: ['Breathing tips','Stability tips','Try the Pitch Match exercise'] };
      }
    },

    stability: {
      kw: ['stability','stable','wobble','steady','hold','sustain','waver','shaky','inconsistent','control'],
      respond() {
        const last = getLastSession();
        let html = `<strong>Building pitch stability:</strong><br><br>`;
        if (last && last.stability < 70) html += `Your last session showed <strong>${last.stability}%</strong> stability — daily sustained-note work will fix this.<br><br>`;
        html += `• <strong>Sustained note drill:</strong> Pick a comfortable note. Hold it 8–10 seconds — keep the cents needle dead center in the analyzer.<br>
• <strong>Breath evenness:</strong> Wobble often comes from uneven airflow. Practice the hiss drill to build smooth breath control.<br>
• <strong>Relax everything:</strong> Drop shoulders, loosen jaw, unclench your throat. Tension = wobble.<br>
• <strong>Goal:</strong> Aim for 80%+ stability score consistently before pushing range.<br><br>
<em>Do 10 sustained notes per session — it's the fastest path to steady, controlled singing.</em>`;
        return { html, chips: ['Breathing tips','Pitch tips','Warmup routine'] };
      }
    },

    range: {
      kw: ['range','high note','high notes','low note','low notes','octave','extend','expand','chest voice','head voice','falsetto','mixed voice','break','passaggio','register'],
      respond() {
        return { html: `<strong>Expanding your vocal range:</strong><br><br>
• <strong>Chest voice:</strong> Your natural speaking range — rich and powerful. Build strength here first.<br>
• <strong>Head voice:</strong> The lighter upper register. Imagine the sound coming from the top of your head.<br>
• <strong>Mixed voice:</strong> The blend between them — this is where powerful high notes live. Practice gradual sirens to smooth the transition.<br><br>
<strong>Range-building drill:</strong><br>
Sing "mah-may-mee-moh-moo" up one semitone per round — stop the moment you feel strain. Descend the same way. Do this every day for 2 weeks and you'll notice an audible difference.`, chips: ['Warmup routine','Breathing tips','Vibrato tips'] };
      }
    },

    vibrato: {
      kw: ['vibrato','trill','wobbly in a good way','add expression','expressive'],
      respond() {
        return { html: `<strong>Developing natural vibrato:</strong><br><br>
Vibrato is a slight oscillation in pitch (~5–7 Hz) that adds warmth. It should be a natural <em>result</em> of good technique, not forced.<br><br>
• Sing a sustained note with full breath support<br>
• Relax your jaw, throat, and neck completely<br>
• Let the airflow fluctuate naturally from gentle diaphragm pulses<br><br>
⚠️ <strong>Avoid jaw vibrato</strong> (wobbling jaw) or <strong>throat vibrato</strong> (squeezed throat) — both sound strained and unnatural.<br><br>
Vibrato usually emerges on its own after 6–12 months of consistent, relaxed, well-supported singing. Stability training is the best foundation for it.`, chips: ['Stability tips','Breathing tips','Practice schedule'] };
      }
    },

    confidence: {
      kw: ['nervous','confident','confidence','stage fright','scared','anxiety','shy','fear','performing','perform','audience'],
      respond() {
        return { html: `<strong>Building performing confidence:</strong><br><br>
Stage fright is universal — even pros get it. Here's what actually works:<br><br>
• <strong>Preparation:</strong> Confidence comes from knowing your material cold. Over-prepare so it's automatic.<br>
• <strong>Breathe first:</strong> Before performing, 3 slow belly breaths activate your calm-down response.<br>
• <strong>Reframe adrenaline:</strong> That nervous energy is fuel — it makes you more alert and present. Use it.<br>
• <strong>Desensitize:</strong> Recording yourself here regularly removes the "being heard" panic over time.<br>
• <strong>Start small:</strong> Sing for one trusted person → a small group → a crowd. Each step gets easier.`, chips: ['Warmup routine','Breathing tips','Practice schedule'] };
      }
    },

    health: {
      kw: ['sick','throat','sore','hoarse','health','hydrate','hydration','water','rest','tired','strain','vocal rest','raspy','scratchy','hurts'],
      respond() {
        return { html: `<strong>Vocal health essentials:</strong><br><br>
🚨 <strong>If your throat is sore or your voice is hoarse — rest it.</strong> Singing through pain risks injury.<br><br>
💧 <strong>Hydration:</strong> Drink water constantly throughout the day. The vocal cords need to be lubricated from the inside — clearing your throat irritates them, so hum gently instead.<br><br>
😴 <strong>Sleep:</strong> Your voice recovers overnight. 7–8 hours is not optional for singers.<br><br>
🌬️ <strong>Humidify:</strong> Dry air dries out your cords. A humidifier in your room (especially winter/AC) makes a real difference.<br><br>
☕ <strong>Avoid before singing:</strong> Dairy (creates mucus), caffeine (drying), alcohol, and whispering (surprisingly strains the cords more than speaking).`, chips: ['Warmup routine','Breathing tips','Practice schedule'] };
      }
    },

    schedule: {
      kw: ['schedule','how often','how many times','daily','weekly','plan','how long','practice schedule','when to practice','days a week'],
      respond() {
        return { html: `<strong>Recommended practice schedule:</strong><br><br>
<strong>Daily (30 min ideal):</strong><br>
• 5 min — Warmup (lip trills, humming, sirens)<br>
• 10 min — Pitch + stability drills (or Pitch Match here)<br>
• 10 min — Song practice (slow down problem sections)<br>
• 5 min — Live Analyzer take to track your score<br><br>
<strong>Weekly:</strong><br>
• Rest 1–2 days — your voice is a muscle and needs recovery<br>
• Review your History scores to spot trends<br><br>
<em>Consistency beats intensity.</em> 30 min daily beats 3 hours once a week, every time.`, chips: ['Warmup routine','Suggest exercises','Breathing tips'] };
      }
    },

    score_tips: {
      kw: ['improve my score','raise my score','higher score','better score','score tips','how to score','increase score'],
      respond() {
        const stats = getStats();
        const last = getLastSession();
        let html = `<strong>How to improve your score:</strong><br><br>`;
        html += `Your score is weighted: <strong>50% accuracy + 30% stability + 20% range</strong>.<br><br>`;
        if (!last) {
          html += `Record your first session to get a personalized breakdown!`;
        } else if (last.accuracy < 70) {
          html += `🎯 <strong>Biggest gain: pitch accuracy (${last.accuracy}%)</strong><br>Fix this first — it's half your score. Drone training and Pitch Match exercises daily.`;
        } else if (last.stability < 70) {
          html += `🎵 <strong>Biggest gain: stability (${last.stability}%)</strong><br>10 sustained notes per session, focusing on keeping the cents needle still.`;
        } else if (last.semis < 12) {
          html += `📏 <strong>Boost range coverage</strong><br>A wider range in your recording adds up to 20 pts. Explore both ends of your range during takes.`;
        } else {
          html += `You're doing well across the board! Consistency and longer recordings will keep the score climbing.`;
        }
        if (stats) html += `<br><br>Current avg: <strong>${stats.avgOverall}/100</strong>. Best: <strong>${stats.best}</strong>.`;
        return { html, chips: ['Suggest exercises','Pitch tips','Breathing tips'] };
      }
    },
  };

  /* ============================================================
     Intent matching
     ============================================================ */
  function findIntent(text) {
    const lower = text.toLowerCase();
    let bestKey = null, bestScore = 0;

    for (const [key, data] of Object.entries(KB)) {
      let score = 0;
      for (const kw of data.kw) {
        if (lower.includes(kw)) score += kw.split(' ').length;
      }
      if (score > bestScore) { bestScore = score; bestKey = key; }
    }
    return bestScore > 0 ? bestKey : null;
  }

  const FALLBACKS = [
    `I'm specialized in vocal coaching! Ask me about <strong>breathing, pitch accuracy, stability, vocal range, warmups, exercises, practice schedules</strong>, or to <strong>analyze your recent session</strong>.`,
    `That's a bit outside my expertise — I focus on vocal coaching. Try asking: <em>"How do I improve my pitch?"</em> or <em>"Suggest exercises"</em> or <em>"Analyze my performance."</em>`,
    `I'm your vocal coach, so I know a lot about singing! Ask me about <strong>technique, exercises, warmups</strong>, or <strong>your session results</strong>.`,
  ];
  let fallbackIdx = 0;

  function generateResponse(text) {
    const intent = findIntent(text);
    if (!intent) {
      const html = FALLBACKS[fallbackIdx % FALLBACKS.length];
      fallbackIdx++;
      return { html, chips: ['Analyze my performance','Suggest exercises','Breathing tips','Warmup routine'] };
    }
    return KB[intent].respond();
  }

  /* ============================================================
     Message flow
     ============================================================ */
  function handle(text) {
    text = text.trim();
    if (!text) return;
    addUserMsg(text);
    input.value = '';
    showTyping();
    const delay = 620 + Math.random() * 520;
    setTimeout(() => {
      hideTyping();
      const { html, chips } = generateResponse(text);
      addBotMsg(html, chips);
    }, delay);
  }

  sendBtn.addEventListener('click', () => handle(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') handle(input.value); });

})();
