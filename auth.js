/* ============================================================
   Vocalyze AI — client-side authentication (dynamic)
   ------------------------------------------------------------
   NOTE: This is browser-only auth for a static demo. Accounts
   live in localStorage and passwords are hashed (not plaintext),
   but client-side auth is NOT secure for real production use —
   anyone with the device can read storage. For a real product,
   move auth to a server with proper password hashing (bcrypt).
   ============================================================ */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);

  const USERS_KEY = 'vocalyze_users';
  const SESSION_KEY = 'vocalyze_session';

  /* ---------- storage ---------- */
  function getUsers() {
    try { return JSON.parse(localStorage.getItem(USERS_KEY) || '[]'); }
    catch { return []; }
  }
  function saveUsers(u) {
    try { localStorage.setItem(USERS_KEY, JSON.stringify(u)); } catch {}
  }
  function findUser(email) {
    email = email.trim().toLowerCase();
    return getUsers().find((u) => u.email === email);
  }

  /* ---------- password hashing (demo-grade, salted FNV-1a) ---------- */
  function hashPassword(pw, salt) {
    const str = salt + '::' + pw;
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    // mix a second pass for a longer digest
    let h2 = 0x12345678 ^ h;
    for (let i = str.length - 1; i >= 0; i--) {
      h2 ^= str.charCodeAt(i);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return (h >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  /* ---------- validation ---------- */
  function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim()); }

  function passwordStrength(pw) {
    let score = 0;
    if (pw.length >= 6) score++;
    if (pw.length >= 10) score++;
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    score = Math.min(score, 4);
    const map = [
      { label: 'Too weak', pct: 12, color: 'var(--bad)' },
      { label: 'Weak', pct: 35, color: 'var(--bad)' },
      { label: 'Fair', pct: 55, color: 'var(--warn)' },
      { label: 'Good', pct: 80, color: 'var(--accent-2)' },
      { label: 'Strong', pct: 100, color: 'var(--good)' },
    ];
    return Object.assign({ score }, map[score]);
  }

  /* ---------- session ---------- */
  function setSession(email, remember) {
    const store = remember ? localStorage : sessionStorage;
    const other = remember ? sessionStorage : localStorage;
    try { store.setItem(SESSION_KEY, email); other.removeItem(SESSION_KEY); } catch {}
  }
  function getSession() {
    return localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
  }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch {}
  }

  /* ---------- UI gating ---------- */
  function showApp(user) {
    $('#authScreen').classList.add('hidden');
    $('#appRoot').classList.remove('gated');
    const initials = (user.name || user.email).trim().slice(0, 1).toUpperCase();
    $('#userAvatar').textContent = initials;
    $('#userName').textContent = user.name || user.email;
    $('#ddName').textContent = user.name || '—';
    $('#ddEmail').textContent = user.email;
    // app canvases sized to 0 while hidden — re-measure now
    window.dispatchEvent(new Event('resize'));
  }
  function showAuthScreen() {
    $('#authScreen').classList.remove('hidden');
    $('#appRoot').classList.add('gated');
  }

  function msg(el, text, type) {
    el.textContent = text;
    el.className = 'auth-msg' + (type ? ' ' + type : '');
  }
  function setFieldErr(input, errEl, text) {
    errEl.textContent = text || '';
    input.classList.toggle('invalid', !!text);
    input.classList.toggle('valid', !text && input.value.trim() !== '');
  }

  /* ---------- tab switching ---------- */
  function switchTab(tab) {
    $$('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    $('#loginForm').classList.toggle('active', tab === 'login');
    $('#signupForm').classList.toggle('active', tab === 'signup');
    $('#authTagline').textContent = tab === 'login'
      ? 'Welcome back — sign in to analyze your voice.'
      : 'Create your account to start tracking your voice.';
  }

  /* ---------- handlers ---------- */
  function handleSignup(e) {
    e.preventDefault();
    const name = $('#signupName').value.trim();
    const email = $('#signupEmail').value.trim().toLowerCase();
    const pw = $('#signupPassword').value;
    const confirm = $('#signupConfirm').value;
    let ok = true;

    if (name.length < 2) { setFieldErr($('#signupName'), $('#signupNameErr'), 'Enter your name'); ok = false; }
    else setFieldErr($('#signupName'), $('#signupNameErr'), '');

    if (!validEmail(email)) { setFieldErr($('#signupEmail'), $('#signupEmailErr'), 'Enter a valid email'); ok = false; }
    else if (findUser(email)) { setFieldErr($('#signupEmail'), $('#signupEmailErr'), 'An account with this email already exists'); ok = false; }
    else setFieldErr($('#signupEmail'), $('#signupEmailErr'), '');

    if (pw.length < 6) { msg($('#signupMsg'), 'Password must be at least 6 characters.', 'error'); ok = false; }
    else if (pw !== confirm) { setFieldErr($('#signupConfirm'), $('#signupConfirmErr'), 'Passwords do not match'); ok = false; }
    else setFieldErr($('#signupConfirm'), $('#signupConfirmErr'), '');

    if (!ok) return;

    const salt = Math.random().toString(36).slice(2, 12);
    const user = { name, email, salt, hash: hashPassword(pw, salt), created: Date.now() };
    const users = getUsers();
    users.push(user);
    saveUsers(users);
    msg($('#signupMsg'), 'Account created! Signing you in…', 'success');
    setSession(email, true);
    setTimeout(() => showApp(user), 600);
  }

  function handleLogin(e) {
    e.preventDefault();
    const email = $('#loginEmail').value.trim().toLowerCase();
    const pw = $('#loginPassword').value;
    let ok = true;

    if (!validEmail(email)) { setFieldErr($('#loginEmail'), $('#loginEmailErr'), 'Enter a valid email'); ok = false; }
    else setFieldErr($('#loginEmail'), $('#loginEmailErr'), '');
    if (!pw) { setFieldErr($('#loginPassword'), $('#loginPasswordErr'), 'Enter your password'); ok = false; }
    else setFieldErr($('#loginPassword'), $('#loginPasswordErr'), '');
    if (!ok) return;

    const user = findUser(email);
    if (!user) { msg($('#loginMsg'), 'No account found for that email.', 'error'); return; }
    if (hashPassword(pw, user.salt) !== user.hash) { msg($('#loginMsg'), 'Incorrect password. Try again.', 'error'); return; }

    msg($('#loginMsg'), 'Welcome back, ' + (user.name || 'singer') + '!', 'success');
    setSession(email, $('#rememberMe').checked);
    setTimeout(() => showApp(user), 450);
  }

  function handleLogout() {
    clearSession();
    $('#userDropdown').hidden = true;
    // reset forms
    $('#loginForm').reset(); $('#signupForm').reset();
    msg($('#loginMsg'), '', '');
    showAuthScreen();
    switchTab('login');
  }

  /* ---------- live validation wiring ---------- */
  function wireLiveValidation() {
    $('#signupEmail').addEventListener('input', (e) => {
      const v = e.target.value.trim();
      if (!v) return setFieldErr(e.target, $('#signupEmailErr'), '');
      if (!validEmail(v)) setFieldErr(e.target, $('#signupEmailErr'), 'Invalid email format');
      else if (findUser(v)) setFieldErr(e.target, $('#signupEmailErr'), 'Email already registered');
      else setFieldErr(e.target, $('#signupEmailErr'), '');
    });
    $('#signupName').addEventListener('input', (e) => {
      if (e.target.value.trim().length >= 2) setFieldErr(e.target, $('#signupNameErr'), '');
    });
    $('#signupPassword').addEventListener('input', (e) => {
      const s = passwordStrength(e.target.value);
      const bar = $('#pwStrengthBar');
      bar.style.width = e.target.value ? s.pct + '%' : '0%';
      bar.style.background = s.color;
      $('#pwStrengthLabel').textContent = e.target.value ? 'Strength: ' + s.label : 'Password strength';
    });
    $('#signupConfirm').addEventListener('input', (e) => {
      const match = e.target.value === $('#signupPassword').value;
      setFieldErr(e.target, $('#signupConfirmErr'), e.target.value && !match ? 'Passwords do not match' : '');
    });
    $('#loginEmail').addEventListener('input', (e) => {
      if (validEmail(e.target.value.trim())) setFieldErr(e.target, $('#loginEmailErr'), '');
    });
  }

  /* ---------- init ---------- */
  function init() {
    // tabs
    $$('.auth-tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    // show/hide password
    $$('.pw-toggle').forEach((b) => b.addEventListener('click', () => {
      const inp = document.getElementById(b.dataset.target);
      const showing = inp.type === 'text';
      inp.type = showing ? 'password' : 'text';
      b.textContent = showing ? 'show' : 'hide';
    }));
    // forms
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#signupForm').addEventListener('submit', handleSignup);
    $('#forgotLink').addEventListener('click', (e) => {
      e.preventDefault();
      msg($('#loginMsg'), 'Demo app: password reset is not available. Create a new account if needed.', 'error');
    });
    // user menu
    $('#userChip').addEventListener('click', (ev) => {
      ev.stopPropagation();
      const dd = $('#userDropdown');
      dd.hidden = !dd.hidden;
    });
    document.addEventListener('click', () => { $('#userDropdown').hidden = true; });
    $('#userDropdown').addEventListener('click', (ev) => ev.stopPropagation());
    $('#logoutBtn').addEventListener('click', handleLogout);

    wireLiveValidation();

    // restore session
    const sessionEmail = getSession();
    const user = sessionEmail ? findUser(sessionEmail) : null;
    if (user) showApp(user);
    else showAuthScreen();
  }

  // expose a couple helpers for testing / app integration
  window.VocalyzeAuth = { hashPassword, passwordStrength, validEmail, getSession, getCurrentUser: () => { const e = getSession(); return e ? findUser(e) : null; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
