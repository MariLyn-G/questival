// Questival front end. No framework, no build step: plain modules served as
// static files. Three views (landing, quiz, dashboard) share one page and all
// data comes from the JSON API.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const STORE = 'questival:userId';

// ---------- category look (colour, icon, quester class) ----------
const CAT = {
  adventure: { label: 'Adventure', color: '#FFD23F', dark: '#A37A00', klass: 'The Daredevil' },
  creative: { label: 'Creative', color: '#B9A8FF', dark: '#2A1A8C', klass: 'The Maker' },
  food: { label: 'Food', color: '#FF9A52', dark: '#A34A00', klass: 'The Taster' },
  kindness: { label: 'Kindness', color: '#FFB3CF', dark: '#A3124F', klass: 'The Helper' },
  learning: { label: 'Learning', color: '#7DF0B5', dark: '#00744A', klass: 'The Scholar' },
  outdoors: { label: 'Outdoors', color: '#9BE15D', dark: '#3E7A00', klass: 'The Ranger' },
  social: { label: 'Social', color: '#FF4D8D', dark: '#A3124F', klass: 'The Spark' },
  urban: { label: 'Urban', color: '#C6FF3D', dark: '#5E8A00', klass: 'The Wanderer' },
  wellness: { label: 'Wellness', color: '#8BE8FF', dark: '#00668A', klass: 'The Sage' },
};
const COST = ['Free', 'Budget $', 'Budget $$'];
const WHO = { solo: 'Solo', group: 'Group', either: 'Solo or group' };
const TIMES = [{ label: '15 min', v: 15 }, { label: '1 hr', v: 60 }, { label: 'Half day', v: 240 }, { label: 'Full day', v: 720 }];
const BUDGETS = [{ label: 'Free only', v: 0 }, { label: '$', v: 1 }, { label: '$$', v: 2 }];
const BOLDS = [
  { label: 'Keep it cozy', sub: 'Familiar places, low pressure', v: 1 },
  { label: 'Push me a bit', sub: 'New, but not scary', v: 2 },
  { label: 'Throw me in', sub: 'Strangers, stages, the unknown', v: 3 },
];
const ENERGIES = [{ label: 'Low', v: 1 }, { label: 'Some', v: 2 }, { label: 'Lots', v: 3 }];
const DELIVERIES = [
  { label: 'App only', sub: 'Daily drops on your phone', v: 'app' },
  { label: 'App + letters', sub: 'Plus printed quests by mail each month', v: 'app+letters' },
  { label: 'Letters only', sub: 'Unplugged: printed quests each month', v: 'letters' },
];
const PILL_COLORS = { time: '#B9A8FF', budget: '#FFD23F', bold: '#8BE8FF', energy: '#FF9A52', delivery: '#FF4D8D' };

const state = {
  meta: null, plans: [], catalog: [], user: null, today: null, history: [],
  pendingPlan: 'free', editing: false, featuredId: null, filter: 'all', timer: null,
  quiz: { interests: new Set(['urban', 'food']), social: 40, minutes: 60, budget: 1, boldness: 2, energy: 2, delivery: 'app', touched: new Set() },
};

// ---------- utilities ----------
const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } },
};

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || data.message || `Request failed (${res.status}). Try again.`), { status: res.status });
  return data;
}

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'vars') for (const [p, val] of Object.entries(v)) n.style.setProperty(p, val);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
  return n;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(id, cls = 'ico') {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('class', cls);
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVGNS, 'use');
  u.setAttribute('href', `#${id}`);
  s.append(u);
  return s;
}
const fmtMin = (m) => (m < 60 ? `${m} min` : m % 60 ? `${(m / 60).toFixed(1)} hr` : `${m / 60} hr`);
const utcDay = () => new Date().toISOString().slice(0, 10);
const browserTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const cat = (c) => CAT[c] ?? CAT.urban;
const levelOf = (xp) => 1 + Math.floor(xp / 100);

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2800);
}

// ---------- views ----------
function show(view) {
  for (const v of ['home', 'quiz', 'dashboard']) $(`#view-${v}`).hidden = v !== view;
  if (view !== 'dashboard') clearInterval(state.timer);
  window.scrollTo({ top: 0, behavior: 'instant' });
}

// =====================================================================
// LANDING
// =====================================================================
function renderMarquee() {
  const words = state.meta.categories.map((c) => cat(c).label.toUpperCase());
  const run = () => words.flatMap((w) => [el('span', { text: w }), el('span', { class: 'star', text: '✦' })]);
  $('#marquee').replaceChildren(...run(), ...run());
}

function metaRow(q) {
  return [
    el('span', {}, icon('i-clock'), fmtMin(q.minutes)),
    el('span', {}, icon('i-coin'), COST[q.budget]),
    el('span', {}, icon('i-user'), WHO[q.social]),
  ];
}

async function renderHero() {
  try {
    const { quests } = await api('/recommendations', { method: 'POST', body: { preferences: { interests: ['food', 'social', 'wellness'], budget: 2, minutes: 120, boldness: 2 }, count: 3 } });
    const [a, b, c] = quests;
    if (a) {
      $('#hero-cat').textContent = cat(a.category).label;
      $('#hero-cat').style.setProperty('background', cat(a.category).color);
      $('#hero-code').textContent = `Quest ${(a.template ?? a.id).toUpperCase()}`;
      $('#hero-title').textContent = a.title;
      $('#hero-meta').replaceChildren(...metaRow(a));
      $('#hero-xp').textContent = `+${a.xp} XP`;
    }
    if (b) { $('#back1-cat').textContent = cat(b.category).label.toUpperCase(); $('#back1-title').textContent = b.title; }
    if (c) { $('#back2-cat').textContent = cat(c.category).label.toUpperCase(); $('#back2-title').textContent = c.title; }
  } catch { /* the static example stays */ }
}

function renderGallery() {
  const filters = ['all', ...state.meta.categories];
  $('#gallery-filters').replaceChildren(...filters.map((f) => el('button', {
    type: 'button', class: 'filter', 'aria-pressed': String(state.filter === f),
    text: f === 'all' ? 'All' : cat(f).label,
    onclick: () => { state.filter = f; renderGallery(); },
  })));

  let list;
  if (state.filter === 'all') {
    // One quest per category, rotating daily so the page changes.
    const seed = Number(utcDay().replaceAll('-', '')) % 7;
    list = state.meta.categories.map((c) => {
      const inCat = state.catalog.filter((q) => q.category === c);
      return inCat[seed % inCat.length];
    }).slice(0, 6);
  } else {
    list = state.catalog.filter((q) => q.category === state.filter).slice(0, 6);
  }

  $('#gallery').replaceChildren(...list.map((q) => el('article', { class: 'q-tile tilt' },
    el('div', { class: 'q-tile-art', vars: { '--cat': cat(q.category).color } },
      el('span', { class: 'cat-pill white', text: cat(q.category).label }),
      el('div', { class: 'cat-icon' }, icon(`c-${q.category}`))),
    el('div', { class: 'q-tile-body' },
      el('h3', { text: q.title }),
      el('div', { class: 'chips' }, el('span', { class: 'chip', text: fmtMin(q.minutes) }), el('span', { class: 'chip', text: COST[q.budget] }), el('span', { class: 'chip', text: WHO[q.social] })),
      el('div', { class: 'q-tile-foot' },
        el('span', { class: 'xp-text', text: `+${q.xp} XP` }),
        el('button', { type: 'button', class: 'go-btn', 'aria-label': `Get quests like "${q.title}"`, onclick: () => goQuiz({ interest: q.category }) }, icon('i-arrow')))))));
}

function planFeatures(p) {
  return [
    p.questsPerDay === 1 ? '1 quest a day' : `${p.questsPerDay} quests a day`,
    p.rerollsPerDay ? `${p.rerollsPerDay} rerolls a day` : 'Quester profile and quest log',
    p.streakProtection ? 'One missed day a week keeps your streak' : 'XP, levels and badges',
    ...(p.groupQuests ? ['Group quests with friends'] : []),
    ...(p.earlySeasonal ? ['Seasonal quests a week early'] : []),
  ];
}
const PLAN_CTA = { free: ['Start free', 'btn-white'], explorer: ['Start my streak', 'btn-lime'], legend: ['Go Legend', 'btn-pink'] };

function renderPricing() {
  $('#pricing-cards').replaceChildren(...state.plans.map((p) => {
    const featured = p.id === 'explorer';
    const [cta, cls] = PLAN_CTA[p.id] ?? ['Choose', 'btn-white'];
    return el('div', { class: `price-card${featured ? ' featured' : ''}` },
      featured ? el('span', { class: 'ribbon', text: 'RECOMMENDED' }) : null,
      el('div', { class: 'price-name', text: p.name }),
      el('div', { class: 'price' }, el('strong', { text: p.priceMonthly ? `$${p.priceMonthly}` : 'Free' }), p.priceMonthly ? el('span', { text: '/ month' }) : null),
      el('ul', { class: 'price-list' }, ...planFeatures(p).map((f) => el('li', {}, icon('i-check'), f))),
      el('button', { type: 'button', class: `btn ${cls} btn3d`, text: cta, onclick: () => (state.user ? openPlans() : goQuiz({ plan: p.id })) }));
  }));
  const post = state.meta.addons?.find((a) => a.id === 'questPost');
  if (post) {
    $('#addon-price').textContent = `+$${post.priceMonthly}`;
    for (const n of $$('.js-cards')) n.textContent = String(post.cardsPerMonth);
  }
}

// =====================================================================
// QUIZ
// =====================================================================
function goQuiz({ plan, interest, delivery, editing = false } = {}) {
  state.editing = editing;
  if (plan) state.pendingPlan = plan;
  const q = state.quiz;
  if (editing && state.user) loadPrefsIntoQuiz(state.user.preferences);
  if (interest) { q.interests.add(interest); q.touched.add('interests'); }
  if (delivery) { q.delivery = delivery; q.touched.add('delivery'); }
  $('#quiz-kicker').textContent = editing ? 'YOUR PROFILE' : '2-MINUTE VIBE QUIZ';
  $('#quiz-title').textContent = editing ? 'Tune your quester profile' : 'Build your quester profile';
  $('#quiz-submit').replaceChildren(editing ? 'Save my profile' : 'Reveal my quests', icon('i-arrow'));
  renderQuiz();
  show('quiz');
}

function loadPrefsIntoQuiz(p) {
  const q = state.quiz;
  q.interests = new Set(p.interests);
  q.social = p.social === 'solo' ? 15 : p.social === 'group' ? 85 : 50;
  q.minutes = TIMES.reduce((best, t) => (Math.abs(t.v - p.minutes) < Math.abs(best.v - p.minutes) ? t : best)).v;
  q.budget = p.budget; q.boldness = p.boldness; q.energy = p.energy; q.delivery = p.delivery ?? 'app';
  q.touched = new Set(['interests', 'social', 'time', 'budget', 'bold', 'energy', 'delivery']);
}

function quizPrefs() {
  const q = state.quiz;
  const social = q.social < 35 ? 'solo' : q.social > 65 ? 'group' : 'either';
  return {
    interests: [...q.interests],
    traits: social === 'solo' ? ['introvert'] : social === 'group' ? ['extrovert'] : [],
    social, minutes: q.minutes, budget: q.budget, boldness: q.boldness, energy: q.energy, delivery: q.delivery,
  };
}

function pill({ label, sub, pressed, color, onclick, withCheck = false }) {
  return el('button', { type: 'button', class: 'pill', 'aria-pressed': String(pressed), vars: { '--on': color }, onclick },
    withCheck ? icon('i-check') : null,
    sub ? [el('strong', { text: label }), el('span', { text: sub })] : label);
}

function renderQuiz() {
  const q = state.quiz;
  const touch = (k) => q.touched.add(k);

  $('#q-interests').replaceChildren(...state.meta.categories.map((c) => pill({
    label: cat(c).label, pressed: q.interests.has(c), color: cat(c).color, withCheck: true,
    onclick: () => { q.interests.has(c) ? q.interests.delete(c) : q.interests.add(c); touch('interests'); renderQuiz(); },
  })));
  const one = (id, opts, key, prop) => $(id).replaceChildren(...opts.map((o) => pill({
    label: o.label, sub: o.sub, pressed: q[prop] === o.v, color: PILL_COLORS[key],
    onclick: () => { q[prop] = o.v; touch(key); renderQuiz(); },
  })));
  one('#q-time', TIMES, 'time', 'minutes');
  one('#q-budget', BUDGETS, 'budget', 'budget');
  one('#q-bold', BOLDS, 'bold', 'boldness');
  one('#q-energy', ENERGIES, 'energy', 'energy');
  one('#q-delivery', DELIVERIES, 'delivery', 'delivery');
  const letters = q.delivery !== 'app';
  $('#letter-note').hidden = !letters;

  $('#q-social').value = String(q.social);
  const socialLabel = q.social < 35 ? 'Solo-first' : q.social > 65 ? 'Crowd-powered' : 'Flexible';
  $('#q-social-label').textContent = socialLabel;

  // quester card
  const first = [...q.interests][0];
  const look = first ? cat(first) : { klass: 'The Rookie', color: '#B9A8FF', dark: '#2A1A8C' };
  $('#qc-class').textContent = look.klass;
  $('#qc-orb').style.setProperty('--orb', look.color);
  $('#qc-orb').style.setProperty('--orb-dark', look.dark);
  $('#qc-style').textContent = `${socialLabel} · ${BOLDS.find((b) => b.v === q.boldness).label}`;
  $('#qc-level').textContent = state.user ? `LVL ${levelOf(state.user.xp)}` : 'LVL 1';
  const traits = [
    ['Curiosity', Math.min(98, 44 + q.interests.size * 9), 'fill-lime'],
    ['Social battery', q.social, 'fill-pink'],
    ['Spontaneity', { 1: 30, 2: 62, 3: 92 }[q.boldness], 'fill-lilac'],
  ];
  $('#qc-traits').replaceChildren(...traits.map(([label, val, fill]) => el('div', { class: 'trait' },
    el('div', { class: 'trait-row' }, el('span', { text: label }), el('span', { text: String(val) })),
    el('div', { class: 'trait-bar' }, el('span', { class: fill, vars: { '--w': `${val}%` } })))));
  const tags = [TIMES.find((t) => t.v === q.minutes)?.label ?? fmtMin(q.minutes), q.budget === 0 ? 'Free' : `Budget ${'$'.repeat(q.budget)}`,
    ...[...q.interests].slice(0, 3).map((c) => cat(c).label), ...(letters ? ['Quest Post'] : [])];
  $('#qc-tags').replaceChildren(...tags.map((t) => el('span', { text: t })));

  const pct = Math.round((q.touched.size / 7) * 100);
  $('#qp-pct').textContent = `${pct}%`;
  $('#qp-fill').style.setProperty('width', `${pct}%`);
  $('#qc-sample-note').textContent = state.editing ? 'Saving re-picks today\'s unfinished quests' : 'Unlocks when you finish the quiz';
  refreshSample();
}

let sampleTimer;
function refreshSample() {
  clearTimeout(sampleTimer);
  sampleTimer = setTimeout(async () => {
    if (!state.quiz.interests.size) { $('#qc-sample').textContent = 'Pick a vibe to see a sample quest'; return; }
    try {
      const { quests } = await api('/recommendations', { method: 'POST', body: { preferences: quizPrefs(), count: 1 } });
      $('#qc-sample').textContent = quests[0]?.title ?? 'Nothing fits yet. Try more time or a bigger budget.';
    } catch { /* keep last sample */ }
  }, 180);
}

async function submitQuiz() {
  if (state.editing && state.user) {
    try {
      state.user = await api(`/users/${state.user.id}/preferences`, { method: 'PUT', body: quizPrefs() });
      toast(state.today?.quests.every((q) => q.completed) ? 'Profile saved. Tomorrow\'s quests will use it.' : 'Profile saved. Today\'s open quests are re-picked.');
      openDashboard();
    } catch (e) { toast(e.message); }
    return;
  }
  try {
    state.capacity = (await api('/recommendations', { method: 'POST', body: { preferences: quizPrefs(), count: 1 } })).capacity;
  } catch { state.capacity = null; }
  renderPlanPick($('#signup-plans'), state.pendingPlan, (id) => { state.pendingPlan = id; });
  $('#signup-error').textContent = '';
  $('#signup').showModal();
  $('#signup-name').focus();
}

// Warn before someone picks a plan that promises more quests a day than
// their answers can supply. `cap` comes from the API (capacity.perDay).
function planWarning(p, cap) {
  if (!cap || p.questsPerDay <= cap.perDay) return null;
  const fit = cap.perDay < 1 ? 'Fewer than 1 quest a day fits' : `Only about ${Math.floor(cap.perDay)} a day fit`;
  return el('small', { class: 'po-warn', text: `${fit} your answers. More time or budget gives more.` });
}

function renderPlanPick(container, selected, onPick) {
  const legend = container.querySelector('legend');
  container.replaceChildren(...(legend ? [legend] : []), ...state.plans.map((p) => el('button', {
    type: 'button', class: 'plan-opt', 'aria-pressed': String(p.id === selected),
    onclick: () => { onPick(p.id); renderPlanPick(container, p.id, onPick); },
  }, el('div', {}, el('strong', { text: p.name }), el('small', { text: planFeatures(p).slice(0, 2).join(' · ') }), planWarning(p, state.capacity)),
    el('span', { class: 'po-price', text: p.priceMonthly ? `$${p.priceMonthly}/mo` : 'Free' }))));
}

async function submitSignup(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const btn = $('#signup-submit');
  btn.disabled = true;
  try {
    const body = { name: f.elements.name.value.trim(), plan: state.pendingPlan, preferences: quizPrefs(), timeZone: browserTimeZone() };
    const email = f.elements.email.value.trim();
    if (email) body.email = email;
    state.user = await api('/subscriptions', { method: 'POST', body });
    storage.set(STORE, state.user.id);
    $('#signup').close();
    f.reset();
    openDashboard();
  } catch (err) {
    $('#signup-error').textContent = err.status === 409 ? 'That email already has a pass. Use another one or leave it blank.' : err.message;
  } finally {
    btn.disabled = false;
  }
}

// =====================================================================
// DASHBOARD
// =====================================================================
// The server decides what "today" is, in the user's time zone.
const dayKey = (k) => `questival:${k}:${state.user.id}:${state.today?.day ?? utcDay()}`;
const accepted = () => new Set(JSON.parse(storage.get(dayKey('accepted')) || '[]'));
function setAccepted(ids) { storage.set(dayKey('accepted'), JSON.stringify([...ids])); }

async function openDashboard() {
  show('dashboard');
  await refreshDashboard();
  clearInterval(state.timer);
  tick();
  state.timer = setInterval(tick, 1000);
}

async function refreshDashboard() {
  const id = state.user.id;
  const [user, today, history] = await Promise.all([api(`/users/${id}`), api(`/users/${id}/quests/today`), api(`/users/${id}/history`).catch(() => [])]);
  Object.assign(state, { user, today, history });
  syncTimeZone();
  if (!today.quests.some((q) => q.id === state.featuredId && !q.completed)) {
    state.featuredId = (today.quests.find((q) => !q.completed) ?? today.quests[0])?.id ?? null;
  }
  renderDashboard();
}

// Travelling: move the account to the browser's time zone. The server allows
// one change a week, so a refusal is expected and ignored.
let tzSynced = false;
async function syncTimeZone() {
  const tz = browserTimeZone();
  if (tzSynced || !state.user || state.user.timeZone === tz) return;
  tzSynced = true;
  try {
    state.user = await api(`/users/${state.user.id}/timezone`, { method: 'PUT', body: { timeZone: tz } });
    toast(`Quests now follow your local time (${tz.replaceAll('_', ' ')})`);
    await refreshDashboard();
  } catch { /* changed recently or unknown zone: keep the old one */ }
}

function renderDashboard() {
  const { user, today } = state;
  const plan = state.plans.find((p) => p.id === user.plan) ?? state.plans[0];
  const hour = new Date().getHours();
  const dayNum = Math.max(1, Math.floor((Date.now() - Date.parse(user.createdAt)) / 86_400_000) + 1);
  $('#dash-date').textContent = `${new Date().toLocaleDateString('en-GB', { weekday: 'long' })} · Quest day ${dayNum}`;
  $('#dash-greeting').textContent = `${hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening'}, ${user.name}.`;
  $('#dash-streak').textContent = `${user.streak}-day streak`;
  $('#dash-xp').textContent = `${user.xp.toLocaleString('en-US')} XP`;

  // level ring
  const lvl = levelOf(user.xp);
  $('#level-num').textContent = String(lvl);
  $('#level-ring').style.setProperty('--deg', `${Math.round(((user.xp % 100) / 100) * 360)}deg`);
  $('#level-next').textContent = `${100 - (user.xp % 100)} XP to level ${lvl + 1}`;
  const xps = state.catalog.map((q) => q.xp);
  $('#level-sub').textContent = xps.length ? `Each quest earns ${Math.min(...xps)} to ${Math.max(...xps)} XP.` : '';

  // plan + promo
  const letters = (user.preferences.delivery ?? 'app') !== 'app';
  $('#plan-name').textContent = plan.name;
  $('#plan-desc').textContent = `${planFeatures(plan)[0]} · ${plan.rerollsPerDay ? `${plan.rerollsPerDay} rerolls` : 'no rerolls'}${letters ? ' · Quest Post on' : ''}`;
  const next = { free: 'explorer', explorer: 'legend' }[plan.id];
  $('#side-promo').hidden = !next;
  if (next) {
    const np = state.plans.find((p) => p.id === next);
    $('#promo-kicker').textContent = `${np.name.toUpperCase()} PASS`;
    $('#promo-title').textContent = next === 'explorer' ? '3 quests a day and rerolls' : 'Group quests and seasonal packs';
  }

  renderDrop();
  renderDeck(plan);
  renderBadges();
  renderLog();
}

function renderDrop() {
  const stage = $('#drop-stage');
  const q = state.today.quests.find((x) => x.id === state.featuredId);
  const allDone = state.today.quests.length > 0 && state.today.quests.every((x) => x.completed);
  if (!q) {
    $('#drop-status').textContent = 'EMPTY';
    stage.replaceChildren(el('div', { class: 'drop-empty' }, el('h2', { text: 'No quest fits your profile yet' }),
      el('p', { text: 'Allow a bit more time or budget in your profile and we\'ll find one.' }),
      el('button', { type: 'button', class: 'btn btn-lime btn-md btn3d', text: 'Edit my profile', onclick: () => goQuiz({ editing: true }) })));
    return;
  }
  const status = q.completed ? 'done' : accepted().has(q.id) ? 'active' : 'open';
  $('#drop-status').textContent = allDone ? 'ALL DONE' : { open: 'NEW', active: 'IN PROGRESS', done: 'COMPLETED' }[status];

  const revealedKey = dayKey('revealed');
  const revealed = storage.get(revealedKey) === '1' || q.completed;
  const c = cat(q.category);

  let actions;
  if (status === 'open') {
    const left = state.today.rerollsLeft;
    actions = el('div', { class: 'qc-actions' },
      el('button', { type: 'button', class: 'btn btn-lime btn3d', text: 'Accept quest', onclick: () => { const a = accepted(); a.add(q.id); setAccepted(a); renderDashboard(); } }),
      el('button', { type: 'button', class: 'btn btn-white btn3d', disabled: left === 0, onclick: reroll, title: left === 0 ? 'Explorer and Legend passes include rerolls' : null },
        icon('i-reroll'), 'Reroll', el('span', { class: 'count-tag', text: String(left) })));
  } else if (status === 'active') {
    const note = el('textarea', { class: 'qc-note', id: 'qc-note', rows: '2', maxlength: '500', placeholder: 'How did it go? (optional, shows in your quest log)', 'aria-label': 'Note about this quest' });
    const picker = photoPicker();
    actions = el('div', { class: 'qc-actions qc-actions-col' }, note, picker.node,
      el('button', { type: 'button', class: 'btn btn-ink btn3d', onclick: (e) => complete(q, e.currentTarget, note.value, picker.file()) }, icon('i-check'), 'I did it, mark complete'));
  } else {
    const entry = state.history.find((h) => h.questId === q.id && h.day === state.today.day);
    actions = el('div', { class: 'qc-actions-col' },
      el('div', { class: 'done-banner' },
        el('span', { class: 'orb orb-gold orb-56' }, icon('i-check')),
        el('div', {}, el('strong', { text: `+${q.xp} XP earned` }), el('span', { text: allDone ? 'All done for today. See you at the next drop.' : 'Nice. Pick your next quest from the deck below.' }))),
      entry?.photo
        ? el('a', { class: 'done-photo', href: entry.photo.full, target: '_blank', rel: 'noopener' }, el('img', { src: entry.photo.thumb, alt: `Your photo for ${q.title}` }))
        : addPhotoLater(q));
  }

  const card = el('article', { class: 'quest-card pop' },
    el('div', { class: 'qc-art', vars: { '--cat': c.color } },
      dieArt(), el('span', { class: 'orb orb-pink orb-46' }), el('span', { class: 'cat-pill white', text: c.label })),
    el('div', { class: 'qc-body' },
      el('h2', { text: q.title }),
      el('p', { text: q.description }),
      el('div', { class: 'chips' }, el('span', { class: 'chip', text: fmtMin(q.minutes) }), el('span', { class: 'chip', text: COST[q.budget] }), el('span', { class: 'chip', text: WHO[q.social] }), el('span', { class: 'chip xp', text: `+${q.xp} XP` })),
      q.reasons?.length && !q.completed ? el('div', { class: 'qc-why' }, ...q.reasons.map((r) => el('span', { text: r }))) : null,
      actions));

  const front = el('button', { type: 'button', class: 'flip-front', 'aria-label': 'Reveal today\'s quest', onclick: () => { storage.set(revealedKey, '1'); flip.classList.add('revealed'); flip.querySelector('.flip-back')?.removeAttribute('inert'); } },
    el('span', { class: 'orb orb-pink orb-46 orb-a' }), el('span', { class: 'orb orb-lime orb-46 orb-b' }),
    dieArt(), el('strong', {}, 'A quest picked', el('br'), 'just for you'), el('span', { class: 'tap-pill', text: 'Tap to reveal' }));
  const back = el('div', { class: 'flip-face flip-back', inert: !revealed }, card);
  const flip = el('div', { class: `flip${revealed ? ' revealed' : ''}` }, front, back);
  stage.replaceChildren(flip);
}

function dieArt() {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('class', 'die-art die-light');
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVGNS, 'use');
  u.setAttribute('href', '#die');
  s.append(u);
  return s;
}

function renderDeck(plan) {
  const others = state.today.quests.filter((q) => q.id !== state.featuredId);
  const cards = others.map((q) => el('button', {
    type: 'button', class: 'deck-card', vars: { '--cat': cat(q.category).color },
    'aria-label': q.completed ? `${q.title}, completed` : `Make "${q.title}" today's featured quest`,
    onclick: () => { state.featuredId = q.id; renderDashboard(); $('#today').scrollIntoView({ behavior: 'smooth' }); },
  }, el('div', { class: 'deck-top' }, el('span', { class: 'cat-pill', text: cat(q.category).label }), icon(q.completed ? 'i-check' : 'i-arrow')),
    el('div', { class: 'deck-title', text: q.title }),
    el('div', { class: 'deck-when', text: q.completed ? `Done · +${q.xp} XP` : `${fmtMin(q.minutes)} · +${q.xp} XP` })));

  // Fill the row with locked cards that say how to get more.
  const locked = [];
  const days = ['Tomorrow', new Date(Date.now() + 2 * 864e5).toLocaleDateString('en-GB', { weekday: 'short' }), new Date(Date.now() + 3 * 864e5).toLocaleDateString('en-GB', { weekday: 'short' })];
  for (let i = cards.length; i < 3; i++) {
    const upsell = plan.id === 'free' && i < 2;
    locked.push(el('div', { class: 'deck-card locked', vars: { '--cat': ['#B9A8FF', '#7DF0B5', '#FF9A52'][i] } },
      el('div', { class: 'deck-top' }, el('span', { class: 'cat-pill', text: upsell ? 'EXPLORER' : 'MYSTERY' }), icon('i-lock')),
      el('div', { class: 'deck-title', text: upsell ? 'Another quest today' : 'A fresh quest' }),
      el('div', { class: 'deck-when', text: upsell ? 'Unlocks with Explorer' : `Unlocks ${days[i - cards.length] ?? 'soon'}` })));
  }
  $('#deck').replaceChildren(...cards, ...locked);
  const open = state.today.quests.filter((q) => !q.completed).length;
  $('#deck-note').textContent = `${state.today.quests.length - open} of ${state.today.quests.length} done today`;
}

function renderBadges() {
  const { user, history } = state;
  const cats = new Set(history.map((h) => h.quest?.category).filter(Boolean));
  const bold = history.some((h) => h.quest?.boldness === 3);
  const coin = (c, d) => ({ '--coin': c, '--coin-dark': d });
  const list = [
    ['First quest', history.length >= 1, 'c-adventure', coin('#C6FF3D', '#5E8A00')],
    ['3-day streak', user.streak >= 3, 'i-flame', coin('#FF4D8D', '#A3124F')],
    ['Explorer I', cats.size >= 3, 'c-urban', coin('#8BE8FF', '#00668A')],
    ['Brave soul', bold, 'i-spark', coin('#FFD23F', '#A37A00')],
    ['10 quests', history.length >= 10, 'i-trophy', coin('#B9A8FF', '#2A1A8C')],
    ['7-day streak', user.streak >= 7, 'i-flame', coin('#FF9A52', '#A34A00')],
  ];
  $('#badge-grid').replaceChildren(...list.map(([label, got, ic, vars]) => el('div', { class: `badge${got ? '' : ' locked'}` },
    el('div', { class: 'coin', vars: got ? vars : {} }, icon(got ? ic : 'i-lock')),
    el('span', { text: label }), el('span', { class: 'sr-only', text: got ? 'earned' : 'not earned yet' }))));
}

function renderLog() {
  const rows = state.history;
  $('#log-note').textContent = rows.length ? `${rows.length} completed` : '';
  $('#log-list').replaceChildren(...(rows.length ? rows.map((r) => el('li', { class: 'log-item' },
    el('span', { class: 'log-icon', vars: { '--cat': cat(r.quest?.category).color } }, icon(`c-${r.quest?.category ?? 'urban'}`)),
    el('span', { class: 'log-title' }, el('span', { text: r.quest?.title ?? 'Retired quest' }), r.note ? el('span', { class: 'log-note', text: r.note }) : null),
    r.photo ? el('a', { class: 'log-photo', href: r.photo.full, target: '_blank', rel: 'noopener', 'aria-label': 'Open photo' }, el('img', { src: r.photo.thumb, alt: '', loading: 'lazy' })) : null,
    el('span', { class: 'log-date', text: new Date(`${r.day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }),
    el('span', { class: 'log-xp', text: r.quest ? `+${r.quest.xp}` : '' })))
    : [el('li', { class: 'log-empty', text: 'Nothing here yet. Finish today\'s quest and it shows up in your log.' })]));
}

function tick() {
  const now = new Date();
  const next = state.today?.nextDayAt ? Date.parse(state.today.nextDayAt) : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  let left = Math.max(0, Math.ceil((next - now.getTime()) / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  $('#cd-h').textContent = pad(Math.floor(left / 3600)); left %= 3600;
  $('#cd-m').textContent = pad(Math.floor(left / 60));
  $('#cd-s').textContent = pad(left % 60);
  $('#cd-note').textContent = `New quests land at ${new Date(next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} every day.`;
  // Once per drop, even if this device's clock runs ahead of the server's.
  if (left === 0 && state.today && state.refreshedFor !== state.today.nextDayAt) {
    state.refreshedFor = state.today.nextDayAt;
    refreshDashboard().catch(() => {});
  }
}

async function reroll() {
  try {
    state.today = await api(`/users/${state.user.id}/quests/reroll`, { method: 'POST' });
    state.featuredId = state.today.quests.find((q) => !q.completed)?.id ?? null;
    renderDashboard();
    toast('Rolled a fresh quest');
  } catch (e) { toast(e.message); }
}

// ---------- photos ----------
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
// No image/heic here on purpose: iOS then converts iPhone photos to JPEG.
const PHOTO_TYPES = 'image/jpeg,image/png,image/webp';

function photoPicker() {
  let chosen = null;
  let previewUrl = null;
  const input = el('input', { type: 'file', accept: PHOTO_TYPES, class: 'sr-only', id: 'qc-photo' });
  const preview = el('img', { class: 'qc-photo-preview', alt: 'Selected photo', hidden: true });
  const label = el('span', { text: 'Add a photo (optional)' });
  const clear = el('button', { type: 'button', class: 'qc-photo-clear', hidden: true, 'aria-label': 'Remove photo', text: 'Remove' });
  const reset = () => {
    chosen = null;
    input.value = '';
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.hidden = true;
    clear.hidden = true;
    label.textContent = 'Add a photo (optional)';
  };
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (!f) return reset();
    if (f.size > MAX_PHOTO_BYTES) { reset(); return toast('That photo is over 8 MB. Pick a smaller one.'); }
    chosen = f;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(f);
    preview.src = previewUrl;
    preview.hidden = false;
    clear.hidden = false;
    label.textContent = 'Change photo';
  });
  clear.addEventListener('click', reset);
  const node = el('div', { class: 'qc-photo' },
    el('label', { for: 'qc-photo', class: 'qc-photo-btn' }, icon('i-spark'), label), input, preview, clear);
  return { node, file: () => chosen };
}

async function uploadPhoto(questId, file) {
  const form = new FormData();
  form.append('photo', file, file.name || 'photo.jpg');
  const res = await fetch(`/api/users/${state.user.id}/quests/${encodeURIComponent(questId)}/photo`, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Photo upload failed (${res.status})`);
  return data;
}

function addPhotoLater(q) {
  const input = el('input', { type: 'file', accept: PHOTO_TYPES, class: 'sr-only', id: 'qc-photo-later' });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    if (f.size > MAX_PHOTO_BYTES) return toast('That photo is over 8 MB. Pick a smaller one.');
    try {
      toast('Uploading photo...');
      await uploadPhoto(q.id, f);
      toast('Photo added to your quest log');
      await refreshDashboard();
    } catch (e) { toast(e.message); }
  });
  return el('div', { class: 'qc-photo' }, el('label', { for: 'qc-photo-later', class: 'qc-photo-btn' }, icon('i-spark'), 'Add a photo'), input);
}

async function complete(q, btn, note = '', photo = null) {
  btn.disabled = true;
  try {
    const r = await api(`/users/${state.user.id}/quests/${q.id}/complete`, { method: 'POST', body: note.trim() ? { note: note.trim() } : {} });
    const a = accepted(); a.delete(q.id); setAccepted(a);
    toast(r.xpEarned ? `Quest complete. +${r.xpEarned} XP` : 'Already completed');
    // The quest counts even if the photo fails; it can be added again after.
    if (photo) {
      try { await uploadPhoto(q.id, photo); } catch (e) { toast(`Quest saved, but the photo failed: ${e.message}`); }
    }
    await refreshDashboard();
    // Keep the finished quest on stage so the reward banner shows.
    state.featuredId = q.id;
    renderDashboard();
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}

function openPlans() {
  const box = $('#plans-dialog-list');
  const render = () => box.replaceChildren(...state.plans.map((p) => el('button', {
    type: 'button', class: `plan-opt${p.id === state.user.plan ? ' current' : ''}`, 'aria-pressed': String(p.id === state.user.plan),
    onclick: async () => {
      if (p.id === state.user.plan) return;
      try {
        state.user = await api(`/users/${state.user.id}/plan`, { method: 'PUT', body: { plan: p.id } });
        toast(`You're on ${p.name} now`);
        render();
        await refreshDashboard();
      } catch (e) { toast(e.message); }
    },
  }, el('div', {}, el('strong', { text: p.name }), el('small', { text: planFeatures(p).slice(0, 2).join(' · ') }), planWarning(p, state.today?.capacity)),
    el('span', { class: 'po-price', text: p.id === state.user.plan ? 'Current' : p.priceMonthly ? `$${p.priceMonthly}/mo` : 'Free' }))));
  render();
  $('#plans-dialog').showModal();
}

function signOut() {
  storage.set(STORE, null);
  state.user = null;
  $('#nav-login').hidden = true;
  show('home');
}

// =====================================================================
// WIRING
// =====================================================================
function wire() {
  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (!go) return;
    e.preventDefault();
    const where = go.dataset.go;
    if (where === 'quiz') state.user ? openDashboard() : goQuiz();
    else if (where === 'home') show('home');
  });
  $('#nav-login').addEventListener('click', openDashboard);
  $('#quiz-exit').addEventListener('click', () => (state.user ? openDashboard() : show('home')));
  $('#quiz-submit').addEventListener('click', submitQuiz);
  $('#q-social').addEventListener('input', (e) => { state.quiz.social = Number(e.target.value); state.quiz.touched.add('social'); renderQuiz(); });
  $('#signup-form').addEventListener('submit', submitSignup);
  $('#signup-cancel').addEventListener('click', () => $('#signup').close());
  $('#plans-dialog-close').addEventListener('click', () => $('#plans-dialog').close());
  $('#addon-cta').addEventListener('click', () => (state.user ? goQuiz({ editing: true, delivery: 'app+letters' }) : goQuiz({ delivery: 'app+letters' })));
  for (const b of ['#side-profile', '#tab-profile']) $(b).addEventListener('click', () => goQuiz({ editing: true }));
  $('#side-signout').addEventListener('click', signOut);
  $('#plan-change').addEventListener('click', openPlans);
  $('#promo-btn').addEventListener('click', openPlans);
  for (const link of $$('.side-link[href], .tab[href]')) {
    link.addEventListener('click', () => {
      for (const l of $$('.side-link[href], .tab[href]')) { l.classList.toggle('active', l.getAttribute('href') === link.getAttribute('href')); l.removeAttribute('aria-current'); }
      link.setAttribute('aria-current', 'page');
    });
  }
}

async function init() {
  wire();
  [state.meta, state.plans, state.catalog] = await Promise.all([api('/meta'), api('/plans'), api('/quests')]);
  renderMarquee();
  renderGallery();
  renderPricing();
  renderHero();

  const id = storage.get(STORE);
  if (id) {
    try {
      state.user = await api(`/users/${id}`);
      $('#nav-login').hidden = false;
      return openDashboard();
    } catch { storage.set(STORE, null); }
  }
  show('home');
}

init().catch(() => toast('Could not reach the server. Check your connection and reload.'));
