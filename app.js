/* CadenceLock (Lite) — keystroke rhythm authenticator. Vanilla JS, no libraries. */
(() => {
  'use strict';

  const PHRASE_MIN = 8, REPS = 3, PASS = 70, MAX_GAP = 2500, HIST_MAX = 5;
  const KEY_P = 'cadencelock.profile.v1', KEY_H = 'cadencelock.history.v1';
  const $ = (id) => document.getElementById(id);

  /* ---------- storage (guarded: private mode / blocked storage must not crash) ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };

  /* ---------- state ---------- */
  let profile = store.get(KEY_P, null);       // { phrase, mean:[gap ms], reps, at }
  let history = store.get(KEY_H, []);
  let mode = 'enroll';
  let enrollPhrase = '', enrollReps = [];     // reps = arrays of gaps (ms)
  let tol = 250, normalized = false;
  let frozen = null;                          // last submitted attempt, kept on screen until typing resumes
  let verdictKind = null;

  const el = {
    chip: $('profileChip'), reset: $('resetBtn'),
    enrollForm: $('enrollForm'), enrollInput: $('enrollInput'), dots: $('dots'), enrollMsg: $('enrollMsg'), enrollRestart: $('enrollRestart'),
    unlockForm: $('unlockForm'), unlockInput: $('unlockInput'), tol: $('tol'), tolOut: $('tolOut'), norm: $('norm'),
    lock: $('lock'), meterFill: $('meterFill'), simOut: $('simOut'), verdict: $('verdict'), verdictText: $('verdictText'), clear: $('unlockClear'),
    chart: $('chart'), chartStats: $('chartStats'), history: $('history'),
    radios: document.querySelectorAll('input[name="mode"]'),
    unlockRadio: document.querySelector('input[name="mode"][value="unlock"]')
  };

  /* ---------- timing math ---------- */
  const sum = (a) => a.reduce((s, x) => s + x, 0);
  const mean = (a) => (a.length ? sum(a) / a.length : 0);

  // Flight time between consecutive keydowns: n timestamps -> n-1 gaps.
  function getIntervals(timestamps) {
    const deltas = [];
    for (let i = 1; i < timestamps.length; i++) deltas.push(timestamps[i] - timestamps[i - 1]);
    return deltas;
  }
  const meanOf = (reps) => reps[0].map((_, i) => mean(reps.map((r) => r[i])));

  /* Per-gap score = max(0, 1 - |actual - expected| / tolerance); similarity = mean of gap scores (0-100).
     Normalized mode first rescales the typed gaps so their total duration equals the profile's total,
     which forgives typing the whole phrase faster or slower but keeps the relative rhythm. */
  function score(expected, actual, tolMs, normalize) {
    const n = Math.min(expected.length, actual.length);
    if (!n) return { sim: 0, per: [], shown: [], k: 1 };
    const exp = expected.slice(0, n), act = actual.slice(0, n);
    const k = normalize ? sum(exp) / (sum(act) || 1) : 1;
    const shown = act.map((x) => x * k);
    const per = shown.map((x, i) => Math.max(0, 1 - Math.abs(x - exp[i]) / tolMs));
    return { sim: mean(per) * 100, per, shown, k };
  }

  /* ---------- keystroke capture ----------
     Invariant: times.length === input.value.length at all times.
     keydown stamps the moment (performance.now); the input event is the source of truth for
     what actually changed, so Backspace, selection-delete and Ctrl+Backspace all pop correctly. */
  function capture(input, hooks) {
    const c = { times: [], prev: '', pending: null };

    c.reset = (clearInput = true) => {
      c.times = []; c.prev = ''; c.pending = null;
      if (clearInput) input.value = '';
    };

    input.addEventListener('keydown', (e) => {
      if (e.repeat) { e.preventDefault(); return; }                 // held-down key: no char, no timestamp
      if (e.key === 'Escape') { c.reset(); hooks.update(); return; }
      // key.length === 1 only for real characters: Shift/Caps/Arrows are "Shift"... so a capital costs one entry.
      if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) c.pending = performance.now();
    });
    input.addEventListener('keyup', () => { c.pending = null; });

    const block = (e) => { e.preventDefault(); hooks.reject('Pasting is blocked. Please type it by hand.'); };
    input.addEventListener('paste', block);
    input.addEventListener('drop', block);
    input.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop') block(e);
    });

    input.addEventListener('input', () => {
      const v = input.value, p = c.prev;
      if (v.length === p.length + 1 && v.startsWith(p)) {
        c.times.push(c.pending != null ? c.pending : performance.now());   // exactly one new char -> one timestamp
      } else if (v.length < p.length && p.startsWith(v)) {
        c.times.length = v.length;                                         // Backspace: pop the vanished entries
      } else if (v !== p) {
        c.reset();                                                         // mid-text edit / multi-char insert
        hooks.reject('Edit in the middle or multi-character input detected. Attempt reset.');
        return;
      }
      c.pending = null; c.prev = v;
      hooks.update();
    });
    return c;
  }

  const ecap = capture(el.enrollInput, { update: onEnrollUpdate, reject: (m) => { notice(m); render(); } });
  const ucap = capture(el.unlockInput, { update: onUnlockUpdate, reject: (m) => { notice(m); render(); } });

  function notice(msg) {
    if (mode === 'enroll') { el.enrollMsg.textContent = msg; el.enrollMsg.className = 'msg warn'; }
    else { setVerdict('warn', msg); }
  }

  /* ---------- enrollment ---------- */
  function enrollMsgDefault() {
    el.enrollMsg.className = 'msg';
    el.enrollMsg.textContent = enrollReps.length === 0
      ? 'Rep 1 of ' + REPS + ': type your passphrase, then press Enter.'
      : 'Rep ' + (enrollReps.length + 1) + ' of ' + REPS + ': type the same passphrase again.';
  }
  function onEnrollUpdate() {
    if (ecap.times.length <= 1) enrollMsgDefault();
    render();
  }

  el.enrollForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const typed = el.enrollInput.value, gaps = getIntervals(ecap.times);
    const fail = (m) => { ecap.reset(); notice(m); render(); };

    if (typed.length < PHRASE_MIN) return fail('Use at least ' + PHRASE_MIN + ' characters.');
    if (typed !== typed.trim()) return fail('No leading or trailing spaces, please.');
    if (enrollReps.length && typed !== enrollPhrase) return fail('That does not match your first entry. This rep was not counted.');
    if (Math.max.apply(null, gaps) > MAX_GAP) return fail('Long pause detected. Type it in one flow and try again.');

    if (!enrollReps.length) enrollPhrase = typed;
    enrollReps.push(gaps);
    ecap.reset();

    if (enrollReps.length === REPS) {
      profile = { phrase: enrollPhrase, mean: meanOf(enrollReps), reps: REPS, at: Date.now() };
      store.set(KEY_P, profile);
      history = []; store.del(KEY_H);
      enrollReps = []; enrollPhrase = '';
      setMode('unlock');
      setVerdict(null, 'Profile saved. Type your passphrase to test it.');
      return;
    }
    refreshStatic(); render();
  });

  el.enrollRestart.addEventListener('click', () => {
    enrollReps = []; enrollPhrase = ''; ecap.reset();
    refreshStatic(); render(); el.enrollInput.focus();
  });

  /* ---------- unlock ---------- */
  function setVerdict(kind, text) {
    verdictKind = kind === 'granted' || kind === 'denied' ? kind : null;
    el.verdict.className = 'verdict' + (kind ? ' ' + kind : '');
    el.verdictText.textContent = text;
    el.lock.setAttribute('class', 'lock ' + (kind === 'granted' ? 'open' : kind === 'denied' ? 'denied' : 'locked'));
  }
  function onUnlockUpdate() {
    if (ucap.times.length) {
      frozen = null;
      if (verdictKind || el.verdict.classList.contains('warn')) setVerdict(null, 'Press Enter to verify.');
    }
    render();
  }

  el.unlockForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!profile) return;
    const typed = el.unlockInput.value;
    if (!typed) { setVerdict('warn', 'Type your passphrase first.'); return; }

    const actual = getIntervals(ucap.times);
    const textOk = typed === profile.phrase;
    const s = score(profile.mean, actual, tol, normalized);
    const sim = textOk ? s.sim : 0;
    const ok = textOk && sim >= PASS;

    frozen = { typed, actual, expected: profile.mean, forceSim: textOk ? null : 0 };
    if (ok) setVerdict('granted', 'ACCESS GRANTED: ' + Math.round(sim) + '% rhythm match.');
    else if (!textOk) setVerdict('denied', 'ACCESS DENIED: the typed text does not match.');
    else setVerdict('denied', 'ACCESS DENIED: ' + Math.round(sim) + '% match, ' + PASS + '% needed.');

    logAttempt(sim, ok, textOk ? '' : 'wrong text');
    ucap.reset();
    render();
  });

  el.clear.addEventListener('click', () => {
    ucap.reset(); frozen = null; setVerdict(null, 'Type your passphrase and press Enter.'); render(); el.unlockInput.focus();
  });

  el.tol.addEventListener('input', () => { tol = +el.tol.value; el.tolOut.textContent = '\u00b1' + tol + ' ms'; settingsChanged(); });
  el.norm.addEventListener('change', () => { normalized = el.norm.checked; settingsChanged(); });
  function settingsChanged() {
    if (verdictKind) setVerdict(null, 'Settings changed. Score recalculated live; press Enter for a new verdict.');
    render();
  }

  /* ---------- history ---------- */
  function logAttempt(sim, ok, note) {
    history.unshift({ t: Date.now(), sim: Math.round(sim), ok, note, tol, norm: normalized });
    history = history.slice(0, HIST_MAX);
    store.set(KEY_H, history);
    renderHistory();
  }
  function renderHistory() {
    el.history.replaceChildren();
    if (!history.length) {
      const li = document.createElement('li'); li.className = 'none'; li.textContent = 'No attempts yet.';
      el.history.append(li); return;
    }
    history.forEach((h) => {
      const li = document.createElement('li'); li.className = h.ok ? 'ok' : 'no';
      const t = document.createElement('span'); t.className = 't'; t.textContent = new Date(h.t).toLocaleTimeString();
      const r = document.createElement('span'); r.className = 'res'; r.textContent = h.ok ? 'GRANTED' : 'DENIED';
      const s = document.createElement('span'); s.textContent = h.sim + '%';
      const m = document.createElement('span'); m.className = 'm';
      m.textContent = (h.note ? h.note + ' \u00b7 ' : '') + '\u00b1' + h.tol + 'ms \u00b7 ' + (h.norm ? 'normalized' : 'strict');
      li.append(t, r, s, m); el.history.append(li);
    });
  }

  /* ---------- rendering ---------- */
  function setMeter(sim) {
    const has = sim !== null;
    el.meterFill.style.width = has ? Math.min(100, sim) + '%' : '0%';
    el.meterFill.className = 'meter-fill' + (!has ? '' : sim >= PASS ? ' ok' : sim >= 40 ? ' mid' : ' bad');
    el.simOut.textContent = has ? Math.round(sim) + '%' : '\u2014';
  }

  function drawChart(expected, actual, typed, sc) {
    const chart = el.chart;
    chart.replaceChildren();
    const cols = Math.max(typed.length, expected ? expected.length + 1 : 0);
    if (!cols) {
      const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'Start typing to see your rhythm.';
      chart.append(p); el.chartStats.textContent = ''; return;
    }
    const shown = sc ? sc.shown : actual;
    const maxMs = Math.max(250, ...(expected || []), ...shown) * 1.08;

    for (let i = 0; i < cols; i++) {
      const col = document.createElement('div'); col.className = 'col';
      const pair = document.createElement('div'); pair.className = 'pair';
      const e = i > 0 && expected ? expected[i - 1] : null;
      const a = i > 0 && i - 1 < shown.length ? shown[i - 1] : null;

      if (e != null) { const b = document.createElement('div'); b.className = 'bar exp'; b.style.height = (e / maxMs * 100) + '%'; pair.append(b); }
      if (a != null) {
        const b = document.createElement('div');
        const q = sc ? sc.per[i - 1] : null;
        b.className = 'bar ' + (q == null ? 'neu' : q >= 0.7 ? 'ok' : q >= 0.4 ? 'mid' : 'bad');
        b.style.height = (a / maxMs * 100) + '%'; pair.append(b);
      }
      const ch = typed[i];
      const lbl = document.createElement('span'); lbl.className = 'lbl' + (ch == null ? ' dim' : '');
      lbl.textContent = ch == null ? '\u2022' : ch === ' ' ? '\u2423' : ch;
      const ne = document.createElement('span'); ne.className = 'n e'; ne.textContent = e != null ? Math.round(e) : '';
      const na = document.createElement('span'); na.className = 'n'; na.textContent = a != null ? Math.round(a) : '';
      const sr = document.createElement('span'); sr.className = 'sr-only';
      sr.textContent = (ch == null ? 'not typed yet' : ch) + (e != null ? ', expected ' + Math.round(e) + ' ms' : '') + (a != null ? ', actual ' + Math.round(a) + ' ms' : '');
      col.title = (e != null ? 'expected ' + Math.round(e) + ' ms' : '') + (a != null ? ' / actual ' + Math.round(a) + ' ms' : '');
      col.append(pair, lbl, ne, na, sr); chart.append(col);
    }

    if (sc && sc.per.length) {
      const within = sc.per.filter((q) => q >= 0.7).length;
      el.chartStats.textContent = within + ' / ' + sc.per.length + ' gaps close to your profile' +
        (normalized ? ' \u00b7 speed scaled \u00d7' + sc.k.toFixed(2) : '') + ' \u00b7 numbers: blue = expected ms, grey = actual ms';
    } else el.chartStats.textContent = 'Blue bars show the expected gap before each character.';
  }

  function render() {
    let typed, actual, expected, forceSim = null;
    if (mode === 'enroll') {
      typed = el.enrollInput.value; actual = getIntervals(ecap.times);
      expected = enrollReps.length ? meanOf(enrollReps) : null;
    } else if (!el.unlockInput.value && frozen) {
      ({ typed, actual, expected, forceSim } = frozen);
    } else {
      typed = el.unlockInput.value; actual = getIntervals(ucap.times); expected = profile ? profile.mean : null;
    }
    const sc = expected && actual.length ? score(expected, actual, tol, normalized) : null;
    drawChart(expected, actual, typed, sc);
    if (mode === 'unlock') setMeter(forceSim != null ? forceSim : sc ? sc.sim : null);
  }

  function refreshStatic() {
    el.chip.textContent = profile ? 'Enrolled \u00b7 ' + profile.phrase.length + ' chars \u00b7 ' + profile.reps + ' reps' : 'No profile enrolled';
    el.chip.className = 'chip' + (profile ? ' on' : '');
    el.reset.hidden = !profile;
    el.unlockRadio.disabled = !profile;
    [...el.dots.children].forEach((d, i) => d.classList.toggle('done', i < enrollReps.length));
    enrollMsgDefault();
    renderHistory();
  }

  function setMode(m) {
    mode = m;
    el.radios.forEach((r) => { r.checked = r.value === m; });
    el.enrollForm.hidden = m !== 'enroll';
    el.unlockForm.hidden = m !== 'unlock';
    ecap.reset(); ucap.reset(); frozen = null;
    if (m === 'unlock') setVerdict(null, 'Type your passphrase and press Enter.');
    refreshStatic(); render();
    (m === 'enroll' ? el.enrollInput : el.unlockInput).focus();
  }

  el.radios.forEach((r) => r.addEventListener('change', () => setMode(r.value)));
  el.reset.addEventListener('click', () => {
    if (!window.confirm('Delete the saved rhythm profile and attempt history?')) return;
    profile = null; history = []; store.del(KEY_P); store.del(KEY_H);
    enrollReps = []; enrollPhrase = '';
    setMode('enroll');
  });

  setMode(profile ? 'unlock' : 'enroll');
})();
