// Questival front end. No framework, no build step: plain modules served as
// static files. Three views (landing, quiz, dashboard) share one page and all
// data comes from the JSON API.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// A group invite opened before signing up waits here until there's an account.
const PENDING_JOIN = 'questival:pendingJoin';
const PENDING_CREW = 'questival:pendingCrew'; // the same for a crew's link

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
const HOBBY_COST = ['Free to start', '$ to start', '$$ to start'];
const WHO = { solo: 'Solo', group: 'Group', either: 'Solo or group' };
const TIMES = [{ label: '15 min', v: 15 }, { label: '1 hr', v: 60 }, { label: 'Half day', v: 240 }, { label: 'Full day', v: 720 }];
const BUDGETS = [{ label: 'Free only', v: 0 }, { label: '$', v: 1 }, { label: '$$', v: 2 }];
const BOLDS = [
  { label: 'Keep it cozy', sub: 'Familiar places, low pressure', v: 1 },
  { label: 'Push me a bit', sub: 'New, but not scary', v: 2 },
  { label: 'Throw me in', sub: 'Strangers, stages, the unknown', v: 3 },
];
const ENERGIES = [{ label: 'Low', v: 1 }, { label: 'Some', v: 2 }, { label: 'Lots', v: 3 }];
const PILL_COLORS = { time: '#B9A8FF', budget: '#FFD23F', bold: '#8BE8FF', energy: '#FF9A52' };

const state = {
  meta: null, plans: [], catalog: [], user: null, today: null, history: [],
  pendingOffer: 'free', editing: false, featuredId: null, filter: 'all', cost: 'all', galleryMax: 6,
  hobbies: [], hobbyCost: 'all', hobbyMax: 6, dashHobbyCost: 'all', dashHobbyPage: 0, timer: null, groups: [], crews: [], reasonsOpen: null,
  quiz: { interests: new Set(['urban', 'food']), social: 40, minutes: 60, budget: 1, boldness: 2, energy: 2, touched: new Set() },
};

// ---------- utilities ----------
const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } },
};

// The session is an HttpOnly cookie, sent automatically on same-origin calls.
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.user && path !== '/auth/me') signedOut('Your session ended. Sign in again to continue.');
  if (!res.ok) throw Object.assign(new Error(data.error || data.message || `Request failed (${res.status}). Try again.`), { status: res.status });
  return data;
}
const me = (path = '') => `/users/${state.user.id}${path}`;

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

// Free or paid here is what the activity costs to do, not which plan you need.
const COST_FILTERS = [['all', 'Any cost'], ['free', 'Free'], ['paid', 'Paid']];
const costFits = (x, f) => f === 'all' || (f === 'free') === (x.budget === 0);
function costFilters(box, current, onPick, allLabel = 'Any cost') {
  // Re-rendering replaces the buttons, so hand focus back to the picked one.
  const refocus = box.contains(document.activeElement);
  box.replaceChildren(...COST_FILTERS.map(([id, label]) => el('button', {
    type: 'button', class: 'filter', 'aria-pressed': String(current === id), text: id === 'all' ? allLabel : label,
    onclick: () => onPick(id),
  })));
  if (refocus) box.querySelector('[aria-pressed="true"]').focus();
}

function renderGallery() {
  costFilters($('#gallery-cost'), state.cost, (id) => { state.cost = id; state.galleryMax = 6; renderGallery(); });
  const filters = ['all', ...state.meta.categories];
  $('#gallery-filters').replaceChildren(...filters.map((f) => el('button', {
    type: 'button', class: 'filter', 'aria-pressed': String(state.filter === f),
    text: f === 'all' ? 'All' : cat(f).label,
    onclick: () => { state.filter = f; state.galleryMax = 6; renderGallery(); },
  })));

  const pool = state.catalog.filter((q) => costFits(q, state.cost));
  let list;
  if (state.filter === 'all') {
    // One quest per category, rotating daily so the page changes.
    const seed = Number(utcDay().replaceAll('-', '')) % 7;
    list = state.meta.categories.map((c) => {
      const inCat = pool.filter((q) => q.category === c);
      return inCat[seed % inCat.length];
    }).filter(Boolean);
  } else {
    list = pool.filter((q) => q.category === state.filter);
  }
  $('#gallery-more').hidden = list.length <= state.galleryMax;
  list = list.slice(0, state.galleryMax);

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

function hobbyCard(h) {
  return el('article', { class: 'hobby-card', vars: { '--cat': cat(h.category).color } },
    el('div', { class: 'hobby-top' }, el('span', { class: 'cat-pill', text: cat(h.category).label }),
      el('span', { class: `chip${h.budget === 0 ? ' free' : ''}`, text: HOBBY_COST[h.budget] })),
    el('h3', { text: h.title }),
    el('p', { text: h.why }),
    el('div', { class: 'hobby-step' }, el('strong', { text: 'First step' }), h.firstStep),
    el('div', { class: 'chips' }, el('span', { class: 'chip', text: `About ${h.hours} hr a week` })));
}

// One from each category in turn, so the first screen isn't all adventure.
function mixCategories(list) {
  const seen = new Map();
  return list.map((h) => { const n = seen.get(h.category) ?? 0; seen.set(h.category, n + 1); return [n, h]; })
    .sort((a, b) => a[0] - b[0]).map(([, h]) => h);
}

function renderHobbies() {
  $('#hobbies').hidden = state.hobbies.length === 0;
  costFilters($('#hobby-cost'), state.hobbyCost, (id) => { state.hobbyCost = id; state.hobbyMax = 6; renderHobbies(); });
  const list = mixCategories(state.hobbies.filter((h) => costFits(h, state.hobbyCost)));
  $('#hobby-grid').replaceChildren(...list.slice(0, state.hobbyMax).map(hobbyCard));
  $('#hobby-more').hidden = list.length <= state.hobbyMax;
}

// Three at a time, the user's interests first. "For me" stays within the
// budget from the quiz; Free and Paid show everything of that kind.
const DASH_HOBBIES = 3;
function renderDashHobbies() {
  $('#dash-hobbies').hidden = state.hobbies.length === 0;
  if (!state.hobbies.length) return;
  const { interests, budget } = state.user.preferences;
  const cost = state.dashHobbyCost;
  costFilters($('#dash-hobby-cost'), cost, (id) => { state.dashHobbyCost = id; state.dashHobbyPage = 0; renderDashHobbies(); }, 'For me');
  const fits = mixCategories(state.hobbies.filter((h) => (cost === 'all' ? h.budget <= budget : costFits(h, cost))));
  const list = [...fits.filter((h) => interests.includes(h.category)), ...fits.filter((h) => !interests.includes(h.category))];
  const start = (state.dashHobbyPage * DASH_HOBBIES) % list.length;
  // Wraps around, so the last page is full too.
  $('#dash-hobby-grid').replaceChildren(...[0, 1, 2].map((i) => hobbyCard(list[(start + i) % list.length])));
}

function planFeatures(p) {
  return [
    p.questsPerDay === 1 ? '1 quest a day' : `${p.questsPerDay} quests a day`,
    p.rerollsPerDay ? `${p.rerollsPerDay} rerolls a day` : 'Quester profile and quest log',
    p.streakProtection ? 'One missed day a week keeps your streak' : 'XP, levels and badges',
    'Invite friends to any group quest',
    ...(p.together ? ['A crew for you and your friends: shared streak, photo album and history'] : []),
    ...(p.earlySeasonal ? ['Seasonal quests a week early'] : []),
  ];
}
const PLAN_CTA = { free: ['Start free', 'btn-white'], explorer: ['Go Explorer', 'btn-lime'] };

const money = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const yearlySaving = (p) => Math.floor((1 - p.priceYearly / (p.priceMonthly * 12)) * 100);

// What people choose from: free, and the paid plan by month or by year. In
// demo mode nobody pays, so the paid plan is listed once.
function offers() {
  return state.plans.flatMap((p) => {
    if (!p.priceMonthly) return [{ key: p.id, plan: p, interval: null, name: p.name, price: 'Free' }];
    const month = { key: `${p.id}-month`, plan: p, interval: 'month', name: p.name, price: `${money(p.priceMonthly)}/mo` };
    if (!state.meta.payments) return [month];
    return [{ ...month, name: `${p.name}, monthly` }, { key: `${p.id}-year`, plan: p, interval: 'year', name: `${p.name}, yearly`, price: `${money(p.priceYearly)}/yr`, saving: yearlySaving(p) }];
  });
}

function offerText(o, cap) {
  const features = planFeatures(o.plan).slice(0, 2).join(' · ');
  return el('div', {}, el('strong', { text: o.name }), el('small', { text: o.saving > 0 ? `Save ${o.saving}% · ${features}` : features }), planWarning(o.plan, cap));
}

function renderPricing() {
  $('#pricing-cards').replaceChildren(...state.plans.map((p) => {
    const featured = p.id === 'explorer';
    const [cta, cls] = PLAN_CTA[p.id] ?? ['Choose', 'btn-white'];
    return el('div', { class: `price-card${featured ? ' featured' : ''}` },
      featured ? el('span', { class: 'ribbon', text: 'RECOMMENDED' }) : null,
      el('div', { class: 'price-name', text: p.name }),
      el('div', { class: 'price' }, el('strong', { text: p.priceMonthly ? money(p.priceMonthly) : 'Free' }), p.priceMonthly ? el('span', { text: '/ month' }) : null),
      p.priceYearly ? el('div', { class: 'price-year', text: `or ${money(p.priceYearly)} a year, ${yearlySaving(p)}% less` }) : null,
      el('ul', { class: 'price-list' }, ...planFeatures(p).map((f) => el('li', {}, icon('i-check'), f))),
      el('button', { type: 'button', class: `btn ${cls} btn3d`, text: cta, onclick: () => (state.user ? openPlans() : goQuiz({ plan: p.id })) }));
  }));
}

// =====================================================================
// QUIZ
// =====================================================================
function goQuiz({ plan, interest, editing = false } = {}) {
  state.editing = editing;
  if (plan) state.pendingOffer = offers().find((o) => o.plan.id === plan).key;
  const q = state.quiz;
  if (editing && state.user) loadPrefsIntoQuiz(state.user.preferences);
  if (interest) { q.interests.add(interest); q.touched.add('interests'); }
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
  q.budget = p.budget; q.boldness = p.boldness; q.energy = p.energy;
  q.touched = new Set(['interests', 'social', 'time', 'budget', 'bold', 'energy']);
}

function quizPrefs() {
  const q = state.quiz;
  const social = q.social < 35 ? 'solo' : q.social > 65 ? 'group' : 'either';
  return {
    interests: [...q.interests],
    traits: social === 'solo' ? ['introvert'] : social === 'group' ? ['extrovert'] : [],
    social, minutes: q.minutes, budget: q.budget, boldness: q.boldness, energy: q.energy,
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
    ...[...q.interests].slice(0, 3).map((c) => cat(c).label)];
  $('#qc-tags').replaceChildren(...tags.map((t) => el('span', { text: t })));

  const pct = Math.round((q.touched.size / 6) * 100);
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
      state.user = await api(me('/preferences'), { method: 'PUT', body: quizPrefs() });
      toast(state.today?.quests.every((q) => q.completed) ? 'Profile saved. Tomorrow\'s quests will use it.' : 'Profile saved. Today\'s open quests are re-picked.');
      openDashboard();
    } catch (e) { toast(e.message); }
    return;
  }
  try {
    state.capacity = (await api('/recommendations', { method: 'POST', body: { preferences: quizPrefs(), count: 1 } })).capacity;
  } catch { state.capacity = null; }
  renderPlanPick($('#signup-plans'), state.pendingOffer, (key) => { state.pendingOffer = key; signupCopy(); });
  signupCopy();
  $('#signup-error').textContent = '';
  $('#signup').showModal();
  $('#signup-name').focus();
}

// With payments on, a paid plan continues to payment after the account is made.
const pendingOffer = () => offers().find((o) => o.key === state.pendingOffer) ?? offers()[0];
const paysAtSignup = () => Boolean(state.meta.payments && pendingOffer().interval);
function signupCopy() {
  if (state.meta.payments) $('#signup-pay-note').textContent = paysAtSignup() ? 'You pay in Paddle\'s form next. Tax may be added, depending on your country. Cancel any time.' : 'The free pass needs no card.';
  $('#signup-submit').textContent = paysAtSignup() ? 'Continue to payment' : 'Reveal my quests';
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
  container.replaceChildren(...(legend ? [legend] : []), ...offers().map((o) => el('button', {
    type: 'button', class: 'plan-opt', 'aria-pressed': String(o.key === selected),
    onclick: () => { onPick(o.key); renderPlanPick(container, o.key, onPick); },
  }, offerText(o, state.capacity), el('span', { class: 'po-price', text: o.price }))));
}

async function submitSignup(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const btn = $('#signup-submit');
  btn.disabled = true;
  try {
    const body = { name: f.elements.name.value.trim(), plan: pendingOffer().plan.id, preferences: quizPrefs(), timeZone: browserTimeZone(), email: f.elements.email.value.trim() };
    const invite = storage.get(PENDING_JOIN) ?? storage.get(PENDING_CREW);
    if (invite) body.invite = invite;
    state.user = await api('/subscriptions', { method: 'POST', body });
    setSignedIn(true);
    if (paysAtSignup()) {
      try {
        // A pending group invite stays stored and opens after the payment.
        await goToBilling('/billing/checkout', { interval: pendingOffer().interval });
        return;
      } catch (err) { toast(`Your free pass is ready, but checkout didn't open. ${err.message}`); }
    }
    $('#signup').close();
    f.reset();
    await openDashboard();
    resumePendingJoin();
  } catch (err) {
    const taken = err.status === 409;
    $('#signup-error').textContent = taken ? 'That email already has a pass.' : err.message;
    $('#signup-to-signin').hidden = !taken;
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
  const [user, today, history, groups, crews] = await Promise.all([
    api(me()), api(me('/quests/today')), api(me('/history')).catch(() => []), api(me('/groups')).catch(() => []), api(me('/crews')).catch(() => []),
  ]);
  Object.assign(state, { user, today, history, groups, crews });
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
    state.user = await api(me('/timezone'), { method: 'PUT', body: { timeZone: tz } });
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
  const week = user.week ?? { goal: 3, days: [] };
  $('#dash-week-text').textContent = `${Math.min(week.days.length, week.goal)}/${week.goal} days this week`;
  $('#dash-week').classList.toggle('goal-met', week.days.length >= week.goal);
  const freezes = user.streakFreezes ?? 0;
  $('#dash-freezes').hidden = freezes === 0;
  $('#dash-freezes-text').textContent = freezes === 1 ? '1 freeze' : `${freezes} freezes`;
  $('#dash-xp').textContent = `${user.xp.toLocaleString('en-US')} XP`;

  // level ring
  const lvl = levelOf(user.xp);
  $('#level-num').textContent = String(lvl);
  $('#level-ring').style.setProperty('--deg', `${Math.round(((user.xp % 100) / 100) * 360)}deg`);
  $('#level-next').textContent = `${100 - (user.xp % 100)} XP to level ${lvl + 1}`;
  const xps = state.catalog.map((q) => q.xp);
  $('#level-sub').textContent = xps.length ? `Each quest earns ${Math.min(...xps)} to ${Math.max(...xps)} XP.` : '';

  // plan + promo
  $('#plan-name').textContent = plan.name;
  $('#plan-desc').textContent = `${planFeatures(plan)[0]} · ${plan.rerollsPerDay ? `${plan.rerollsPerDay} rerolls` : 'no rerolls'}`;
  const billing = billingNote(user.billing);
  if (billing) $('#plan-desc').textContent = billing;
  const next = { free: 'explorer' }[plan.id];
  $('#side-promo').hidden = !next;
  if (next) {
    const np = state.plans.find((p) => p.id === next);
    $('#promo-kicker').textContent = `${np.name.toUpperCase()} PASS`;
    $('#promo-title').textContent = `${np.questsPerDay} quests a day, and a crew with a shared album`;
  }

  const wx = state.today.context?.weather;
  $('#drop-weather').hidden = !wx;
  if (wx) $('#drop-weather').textContent = wx.label;

  renderDrop(plan);
  renderDeck(plan);
  renderBadges();
  renderDashHobbies();
  renderGroups();
  renderCrews();
  renderLog();
}

function renderDrop(plan) {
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
      el('button', { type: 'button', class: 'btn btn-white btn3d', disabled: left === 0, onclick: reroll, title: left === 0 ? 'The Explorer pass includes rerolls' : null },
        icon('i-reroll'), 'Reroll', el('span', { class: 'count-tag', text: String(left) })),
      inviteButtons(q));
  } else if (status === 'active') {
    const note = el('textarea', { class: 'qc-note', id: 'qc-note', rows: '2', maxlength: '500', placeholder: 'How did it go? (optional, shows in your quest log)', 'aria-label': 'Note about this quest' });
    const picker = photoPicker();
    actions = el('div', { class: 'qc-actions qc-actions-col' }, note, picker.node,
      el('button', { type: 'button', class: 'btn btn-ink btn3d', onclick: (e) => complete(q, e.currentTarget, note.value, picker.file()) }, icon('i-check'), 'I did it, mark complete'),
      inviteButtons(q));
  } else {
    const entry = state.history.find((h) => h.questId === q.id && h.day === state.today.day);
    actions = el('div', { class: 'qc-actions-col' },
      el('div', { class: 'done-banner' },
        el('span', { class: 'orb orb-gold orb-56' }, icon('i-check')),
        el('div', {}, el('strong', { text: `+${q.xp} XP earned` }), el('span', { text: allDone ? 'All done for today. See you at the next drop.' : 'Nice. Pick your next quest from the deck below.' }))),
      entry?.photo
        ? el('a', { class: 'done-photo', href: entry.photo.full, target: '_blank', rel: 'noopener' }, el('img', { src: entry.photo.thumb, alt: `Your photo for ${q.title}` }))
        : addPhotoLater(q),
      el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d qc-group-btn', onclick: () => openShareCard(q, entry) }, icon('i-share'), 'Share my quest card'));
  }

  const card = el('article', { class: 'quest-card pop' },
    el('div', { class: 'qc-art', vars: { '--cat': c.color } },
      dieArt(), el('span', { class: 'orb orb-pink orb-46' }), el('span', { class: 'cat-pill white', text: c.label })),
    el('div', { class: 'qc-body' },
      el('h2', { text: q.title }),
      el('p', { text: q.description }),
      el('div', { class: 'chips' }, el('span', { class: 'chip', text: fmtMin(q.minutes) }), el('span', { class: 'chip', text: COST[q.budget] }), el('span', { class: 'chip', text: WHO[q.social] }), el('span', { class: 'chip xp', text: `+${q.xp} XP` })),
      q.reasons?.length && !q.completed ? el('div', { class: 'qc-why' }, ...q.reasons.map((r) => el('span', { text: r }))) : null,
      feedbackRow(q),
      actions));

  const front = el('button', { type: 'button', class: 'flip-front', 'aria-label': 'Reveal today\'s quest', onclick: () => { storage.set(revealedKey, '1'); flip.classList.add('revealed'); flip.querySelector('.flip-back')?.removeAttribute('inert'); } },
    el('span', { class: 'orb orb-pink orb-46 orb-a' }), el('span', { class: 'orb orb-lime orb-46 orb-b' }),
    dieArt(), el('strong', {}, 'A quest picked', el('br'), 'just for you'), el('span', { class: 'tap-pill', text: 'Tap to reveal' }));
  const back = el('div', { class: 'flip-face flip-back', inert: !revealed }, card);
  const flip = el('div', { class: `flip${revealed ? ' revealed' : ''}` }, front, back);
  stage.replaceChildren(flip);
}

// ---------- feedback ----------
function feedbackRow(q) {
  const fb = q.feedback;
  const reasons = state.meta.feedbackReasons ?? {};
  const open = fb?.vote === -1 && state.reasonsOpen === q.id;
  const vote = (v) => sendFeedback(q, fb?.vote === v ? 0 : v, v === -1 ? fb?.reasons ?? [] : []);
  const row = el('div', { class: 'qc-feedback' },
    el('span', { text: fb?.vote === 1 ? 'Glad you like it. More like this.' : fb?.vote === -1 ? 'Got it. Fewer like this.' : 'Into this one?' }),
    el('button', { type: 'button', class: 'vote up', 'aria-pressed': String(fb?.vote === 1), 'aria-label': 'More quests like this', onclick: () => vote(1) }, icon('i-up')),
    el('button', { type: 'button', class: 'vote down', 'aria-pressed': String(fb?.vote === -1), 'aria-label': 'Fewer quests like this', onclick: () => { state.reasonsOpen = q.id; vote(-1); } }, icon('i-down')));
  if (open) {
    // "Too pricey" makes no sense for a free quest.
    const shown = Object.entries(reasons).filter(([id]) => id !== 'too-pricey' || q.budget > 0);
    row.append(el('div', { class: 'reason-row', role: 'group', 'aria-label': 'Why not?' }, ...shown.map(([id, label]) => {
      const on = fb.reasons.includes(id);
      return el('button', {
        type: 'button', class: 'reason', 'aria-pressed': String(on), text: label,
        onclick: () => sendFeedback(q, -1, on ? fb.reasons.filter((r) => r !== id) : [...fb.reasons, id]),
      });
    })));
  }
  return row;
}

async function sendFeedback(q, vote, reasons) {
  try {
    const r = await api(me(`/quests/${encodeURIComponent(q.id)}/feedback`), { method: 'PUT', body: vote === -1 ? { vote, reasons } : { vote } });
    for (const x of state.today.quests) if (x.id === q.id) x.feedback = r.feedback;
    if (vote !== -1) state.reasonsOpen = null;
    renderDrop(state.plans.find((p) => p.id === state.user.plan) ?? state.plans[0]);
  } catch (e) { toast(e.message); }
}

// ---------- group quests ----------
function inviteButtons(q) {
  if (q.social === 'solo' || q.completed) return null;
  // A crew does one quest a day, so a crew that has one isn't offered again.
  const free = state.crews.filter((c) => c.active && !c.quests.some((x) => x.day === state.today.day));
  return el('div', { class: 'qc-together' },
    el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', onclick: () => startGroup(q) }, icon('i-people'), 'Invite friends'),
    ...free.map((c) => el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d btn-wrap', onclick: (e) => startCrewQuest(c, q, e.currentTarget) }, icon('i-flame'), `Do it with ${c.name}`)));
}

async function startGroup(q) {
  try {
    const g = await api(me(`/quests/${encodeURIComponent(q.id)}/group`), { method: 'POST' });
    showInvite(g);
    state.groups = await api(me('/groups')).catch(() => state.groups);
    renderGroups();
  } catch (e) { toast(e.message); }
}

function showInvite(g) {
  $('#invite-note').textContent = `Send this link to up to ${g.max - 1} friends. They join "${g.quest.title}" with you, even on a free pass, and get +${g.bonusXp} bonus XP for doing it. The link works until ${fmtDay(g.openUntil)}.`;
  $('#invite-link').value = g.inviteUrl;
  $('#invite-share').onclick = () => shareLink(g.inviteUrl, `Quest with me: ${g.quest.title}`);
  $('#invite').showModal();
  $('#invite-link').select();
}

async function shareLink(url, text) {
  if (navigator.share) {
    try { await navigator.share({ title: 'Questival', text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch { toast('Copy the link from the box'); }
}

const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });

function renderGroups() {
  const groups = state.groups ?? [];
  $('#groups').hidden = groups.length === 0;
  $('#groups-note').textContent = groups.length ? `${groups.length} active` : '';
  $('#group-list').replaceChildren(...groups.map((g) => {
    const mine = g.members?.find((m) => m.you);
    const canFinish = g.open && mine && !mine.done;
    return el('li', { class: 'group-item' },
      el('span', { class: 'log-icon', vars: { '--cat': cat(g.quest?.category).color } }, icon(`c-${g.quest?.category ?? 'social'}`)),
      el('span', { class: 'g-title' },
        el('span', { text: g.quest?.title ?? 'Group quest' }),
        el('span', { class: 'g-sub', text: `${g.isOwner ? 'You host' : `Hosted by ${g.ownerName}`} · ${g.open ? `open until ${fmtDay(g.openUntil)}` : 'ended'}` }),
        el('span', { class: 'g-members' }, ...(g.members ?? []).map((m) => el('span', { class: `g-member${m.done ? ' done' : ''}`, text: `${m.you ? 'You' : m.name}${m.done ? ' ✓' : ''}` })))),
      el('span', { class: 'g-actions' },
        canFinish ? el('button', { type: 'button', class: 'btn btn-ink btn-sm btn3d', text: 'Mark complete', onclick: (e) => completeGroup(g, e.currentTarget) }) : null,
        g.open ? el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', text: 'Invite', onclick: () => showInvite(g) }) : null));
  }));
}

async function completeGroup(g, btn) {
  btn.disabled = true;
  try {
    const r = await api(`/groups/${encodeURIComponent(g.code)}/complete`, { method: 'POST', body: {} });
    toast(r.xpEarned ? `Group quest complete. +${r.xpEarned} XP` : 'Already completed');
    rewardToasts(r);
    await refreshDashboard();
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}

// Opened from an invite link (?join=CODE).
async function openJoin(code) {
  let g;
  try { g = await api(`/groups/${encodeURIComponent(code)}`); } catch (e) { toast(e.message); return; }
  const q = g.quest;
  $('#join-kicker').textContent = `${g.ownerName.toUpperCase()} INVITED YOU`;
  $('#join-title').textContent = q?.title ?? 'A group quest';
  $('#join-desc').textContent = q?.description ?? '';
  $('#join-chips').replaceChildren(...(q ? [fmtMin(q.minutes), COST[q.budget], `+${q.xp + g.bonusXp} XP together`].map((t) => el('span', { class: 'chip', text: t })) : []));
  $('#join-who').textContent = g.members
    ? `In this quest: ${g.members.map((m) => (m.you ? 'you' : m.name)).join(', ')}.`
    : `${g.size} of ${g.max} places taken. Open until ${fmtDay(g.openUntil)}.`;
  $('#join-error').textContent = '';
  const go = $('#join-go');
  const cancel = $('#join-cancel');
  go.disabled = false;
  cancel.textContent = 'Not now';
  cancel.onclick = () => { storage.set(PENDING_JOIN, null); $('#join').close(); };
  if (!g.open) {
    go.textContent = 'This quest has ended';
    go.disabled = true;
    go.onclick = null;
  } else if (g.isMember) {
    go.textContent = 'Open my quests';
    go.onclick = () => { $('#join').close(); openDashboard(); };
  } else if (!state.user) {
    storage.set(PENDING_JOIN, code);
    go.textContent = 'Get a free pass to join';
    go.onclick = () => { $('#join').close(); goQuiz(); };
    cancel.textContent = 'I have a pass: sign in';
    cancel.onclick = () => { $('#join').close(); openSignin(); };
  } else {
    go.textContent = 'Join the quest';
    go.onclick = async () => {
      go.disabled = true;
      try {
        await api(`/groups/${encodeURIComponent(code)}/join`, { method: 'POST' });
        storage.set(PENDING_JOIN, null);
        $('#join').close();
        toast(`You're in. Do it, then mark it complete under Group quests.`);
        await openDashboard();
        $('#groups').scrollIntoView({ behavior: 'smooth' });
      } catch (e) {
        go.disabled = false;
        $('#join-error').textContent = e.message;
      }
    };
  }
  $('#join').showModal();
}

function resumePendingJoin() {
  const code = storage.get(PENDING_JOIN);
  const crew = storage.get(PENDING_CREW);
  if (!state.user) return;
  if (code) openJoin(code);
  else if (crew) openCrewJoin(crew);
}

function rewardToasts(r) {
  const extra = [];
  if (r.usedFreezes) extra.push(`A streak freeze saved your ${r.user.streak - 1}-day streak`);
  if (r.goalReached) extra.push('Weekly goal hit: you banked a streak freeze');
  if (extra.length) setTimeout(() => toast(extra.join('. ')), 2900);
}

// ---------- crews: groups that keep going ----------
const crewPath = (c, path = '') => `/crews/${c.id}${path}`;
const weeks = (n) => `${n}-week streak`;

function setCrew(c) {
  // The detail view carries the whole history; the dashboard shows open quests.
  const summary = { ...c, quests: c.quests.filter((q) => q.open) };
  const i = state.crews.findIndex((x) => x.id === c.id);
  if (i < 0) state.crews.push(summary);
  else state.crews[i] = summary;
}

function renderCrews() {
  const canStart = Boolean(state.plans.find((p) => p.id === state.user.plan)?.together);
  const { crews } = state;
  const start = $('#crew-start');
  start.textContent = canStart ? 'Start a crew' : 'Unlock crews';
  start.onclick = canStart ? openCrewNew : openPlans;
  start.hidden = !canStart && crews.length > 0;
  $('#crew-intro').hidden = crews.length > 0;
  $('#crew-intro').textContent = `Keep questing with the same people: one shared quest a day, a weekly streak and a private photo album.${canStart ? ' Your plan covers everyone you invite.' : ' One paid plan covers the whole crew.'}`;
  $('#crew-list').replaceChildren(...crews.map((c) => el('li', { class: 'crew-card' },
    el('div', { class: 'crew-head' },
      el('strong', { class: 'crew-name', text: c.name }),
      el('span', { class: 'pill-stat' }, icon('i-flame', 'ico flame'), weeks(c.streak))),
    el('span', { class: 'g-members' }, ...c.members.map((m) => el('span', { class: 'g-member', text: m.you ? 'You' : m.name }))),
    el('span', { class: 'crew-note', text: crewNote(c) }),
    ...c.quests.map((q) => crewQuestRow(c, q)),
    el('div', { class: 'g-actions' },
      el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', text: 'Album and history', onclick: () => openCrew(c) }),
      c.active && c.members.length < c.max ? el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', text: 'Invite', onclick: () => showCrewInvite(c) }) : null,
      c.active ? null : el('button', { type: 'button', class: 'btn btn-lime btn-sm btn3d', text: 'Wake it up', onclick: openPlans })))));
}

function crewNote(c) {
  if (!c.active) return 'Paused: nobody in this crew is on a paid plan. Nothing is deleted, and it picks up where it was once someone is.';
  if (c.members.length < 2) return 'Invite someone to get started. Everyone joins free.';
  if (c.weekDone) return 'This week is in. Two of you finished a quest together.';
  return c.streak ? 'Finish a quest together by Sunday to keep the streak.' : 'Finish a quest together to start the streak. Two of you is enough.';
}

function crewQuestRow(c, q) {
  const canFinish = q.open && q.mine && !q.mine.done;
  return el('div', { class: 'group-item' },
    el('span', { class: 'log-icon', vars: { '--cat': cat(q.quest?.category).color } }, icon(`c-${q.quest?.category ?? 'social'}`)),
    el('span', { class: 'g-title' },
      el('span', { text: q.quest?.title ?? 'Retired quest' }),
      el('span', { class: 'g-sub', text: [q.startedBy && `Picked by ${q.startedBy}`, q.open ? `open until ${fmtDay(q.openUntil)}` : fmtDay(q.day)].filter(Boolean).join(' · ') }),
      el('span', { class: 'g-members' }, ...q.members.map((m) => el('span', { class: `g-member${m.done ? ' done' : ''}`, text: `${m.you ? 'You' : m.name}${m.done ? ' ✓' : ''}` })))),
    el('span', { class: 'g-actions' },
      canFinish ? el('button', { type: 'button', class: 'btn btn-ink btn-sm btn3d', text: 'Mark complete', onclick: (e) => completeGroup(q, e.currentTarget) }) : null,
      crewPhotoControl(c, q)));
}

// Photos are private until their owner taps one of these.
function crewPhotoControl(c, q) {
  if (!q.mine?.done) return null;
  const album = crewPath(c, `/album/${encodeURIComponent(q.code)}`);
  const update = async (method, message) => {
    try {
      const next = await api(album, { method });
      setCrew(next);
      renderCrews();
      if ($('#crew').open) renderCrewDialog(next);
      toast(message);
    } catch (e) { toast(e.message); }
  };
  if (q.mine.photo === 'shared') return el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', text: 'Remove my photo from album', onclick: () => update('DELETE', 'Taken out of the album. It is still in your quest log.') });
  if (!c.active) return null;
  if (q.mine.photo === 'private') return el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', text: 'Share my photo with the crew', onclick: () => update('PUT', `Shared with ${c.name}`) });
  if (!q.mine.canAddPhoto) return null;
  const input = el('input', { type: 'file', accept: PHOTO_TYPES, class: 'sr-only', onchange: async () => {
    const f = input.files?.[0];
    if (!f) return;
    if (f.size > MAX_PHOTO_BYTES) { toast('That photo is over 8 MB. Pick a smaller one.'); return; }
    try {
      toast('Uploading photo...');
      await uploadPhoto(q.quest.id, f);
    } catch (e) { toast(e.message); return; }
    await update('PUT', `Shared with ${c.name}`);
    refreshDashboard().catch(() => {});
  } });
  return el('label', { class: 'qc-photo-btn' }, icon('i-spark'), 'Add a photo to the album', input);
}

async function startCrewQuest(c, q, btn) {
  btn.disabled = true;
  try {
    setCrew(await api(crewPath(c, `/quests/${encodeURIComponent(q.id)}`), { method: 'POST' }));
    toast(`"${q.title}" is ${c.name}'s quest now`);
    renderDashboard();
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}

function openCrewNew() {
  $('#crew-new-form').reset();
  $('#crew-new-error').textContent = '';
  $('#crew-new').showModal();
}

async function submitCrewNew(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const btn = $('#crew-new-submit');
  btn.disabled = true;
  try {
    const c = await api(me('/crews'), { method: 'POST', body: { name: f.elements.name.value.trim() } });
    setCrew(c);
    $('#crew-new').close();
    renderDashboard();
    showCrewInvite(c);
  } catch (err) {
    $('#crew-new-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function showCrewInvite(c) {
  $('#invite-note').textContent = `Send this link to the people you want in ${c.name}, up to ${c.max} in all. Joining is free. Anyone with the link can join and see the album, so don't post it in public.`;
  $('#invite-link').value = c.inviteUrl;
  $('#invite-share').onclick = () => shareLink(c.inviteUrl, `Join my crew on Questival: ${c.name}`);
  $('#invite').showModal();
  $('#invite-link').select();
}

async function openCrew(c) {
  try {
    renderCrewDialog(await api(crewPath(c)));
    $('#crew').showModal();
  } catch (e) { toast(e.message); }
}

// Buttons that can't be undone ask once more on the button itself.
function sureButton(text, sure, onclick) {
  return el('button', { type: 'button', class: 'btn btn-white btn-sm btn3d', text, onclick: (e) => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = sure; return; }
    b.disabled = true;
    onclick();
  } });
}

function renderCrewDialog(c) {
  $('#crew-title').textContent = c.name;
  $('#crew-sub').textContent = c.active ? `${weeks(c.streak)} · ${c.members.length} of ${c.max} members` : crewNote(c);
  const photos = c.quests.flatMap((q) => q.photos.map((p) => ({ ...p, title: q.quest?.title ?? 'Retired quest' })));
  $('#crew-album').replaceChildren(...(photos.length ? photos.map((p) => el('a', { class: 'album-photo', href: p.full, target: '_blank', rel: 'noopener' },
    el('img', { src: p.thumb, alt: `${p.you ? 'Your' : `${p.by}'s`} photo of ${p.title}`, loading: 'lazy' }),
    el('span', { text: p.you ? 'You' : p.by })))
    : [el('p', { class: 'dialog-note', text: c.active ? 'No photos yet. Finish a crew quest, then add one.' : 'The album opens again when the crew is active.' })]));
  $('#crew-history').replaceChildren(...(c.quests.length ? c.quests.map((q) => crewQuestRow(c, q))
    : [el('p', { class: 'dialog-note', text: 'No crew quests yet. Open today\'s quest and pick "Do it with".' })]));

  const act = (path, method, after) => async () => {
    try { await after(await api(crewPath(c, path), { method })); } catch (e) { toast(e.message); renderCrewDialog(c); }
  };
  const reload = async (message) => {
    const next = await api(crewPath(c));
    setCrew(next);
    renderCrews();
    renderCrewDialog(next);
    toast(message);
  };
  $('#crew-members').replaceChildren(...c.members.map((m) => el('li', { class: 'crew-member' },
    el('span', { text: `${m.you ? 'You' : m.name}${m.manager ? ' · crew manager' : ''}` }),
    c.isManager && !m.you ? sureButton('Remove', `Really remove ${m.name}?`, act(`/members/${m.id}`, 'DELETE', () => reload(`${m.name} is out, and the old invite link no longer works`))) : null)));
  $('#crew-actions').replaceChildren(...[
    c.isManager ? sureButton('New invite link', 'Old link stops working. Sure?', act('/link', 'POST', () => reload('New invite link made'))) : null,
    sureButton('Leave crew', 'Leave, and take my photos out?', act('/members/me', 'DELETE', async () => {
      $('#crew').close();
      toast(`You left ${c.name}`);
      await refreshDashboard();
    })),
  ].filter(Boolean));
}

// Opened from a crew's invite link (?crew=CODE).
async function openCrewJoin(code) {
  let c;
  try { c = await api(`/crews/join/${encodeURIComponent(code)}`); } catch (e) { storage.set(PENDING_CREW, null); toast(e.message); return; }
  $('#join-kicker').textContent = 'JOIN A CREW';
  $('#join-title').textContent = c.name;
  $('#join-desc').textContent = 'A crew does quests together, keeps a weekly streak and shares a photo album. Joining is free.';
  $('#join-chips').replaceChildren();
  $('#join-who').textContent = `${c.size} of ${c.max} places taken. Your own photos stay private unless you share them.`;
  $('#join-error').textContent = '';
  const go = $('#join-go');
  const cancel = $('#join-cancel');
  const full = !c.isMember && c.size >= c.max;
  go.disabled = full;
  cancel.textContent = 'Not now';
  cancel.onclick = () => { storage.set(PENDING_CREW, null); $('#join').close(); };
  if (full) {
    go.textContent = 'This crew is full';
    go.onclick = null;
  } else if (c.isMember) {
    storage.set(PENDING_CREW, null);
    go.textContent = 'Open my crew';
    go.onclick = () => { $('#join').close(); $('#crews').scrollIntoView({ behavior: 'smooth' }); };
  } else if (!state.user) {
    storage.set(PENDING_CREW, code);
    go.textContent = 'Get a free pass to join';
    go.onclick = () => { $('#join').close(); goQuiz(); };
    cancel.textContent = 'I have a pass: sign in';
    cancel.onclick = () => { $('#join').close(); openSignin(); };
  } else {
    go.textContent = 'Join the crew';
    go.onclick = async () => {
      go.disabled = true;
      try {
        await api(`/crews/join/${encodeURIComponent(code)}`, { method: 'POST' });
        storage.set(PENDING_CREW, null);
        $('#join').close();
        toast(`You're in ${c.name}`);
        await openDashboard();
        $('#crews').scrollIntoView({ behavior: 'smooth' });
      } catch (e) {
        go.disabled = false;
        $('#join-error').textContent = e.message;
      }
    };
  }
  $('#join').showModal();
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
    el('span', { class: 'log-title' }, el('span', { text: r.quest?.title ?? 'Retired quest' }), r.group ? el('span', { class: 'log-note', text: 'Group quest' }) : null, r.note ? el('span', { class: 'log-note', text: r.note }) : null),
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
    state.today = await api(me('/quests/reroll'), { method: 'POST' });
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
  const res = await fetch(`/api${me(`/quests/${encodeURIComponent(questId)}/photo`)}`, { method: 'POST', body: form });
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
    const r = await api(me(`/quests/${q.id}/complete`), { method: 'POST', body: note.trim() ? { note: note.trim() } : {} });
    const a = accepted(); a.delete(q.id); setAccepted(a);
    toast(r.xpEarned ? `Quest complete. +${r.xpEarned} XP` : 'Already completed');
    rewardToasts(r);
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

// ---------- shareable quest card ----------
// Drawn on a canvas in the browser: nothing is uploaded or made public.
async function drawCard(q, entry) {
  const W = 1080;
  const H = 1350;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const look = cat(q.category);
  const display = '"Bricolage Grotesque", system-ui, sans-serif';
  await Promise.all([document.fonts.load(`800 80px ${display}`), document.fonts.load('600 36px Inter')]).catch(() => {});

  const round = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
  g.fillStyle = '#16112B';
  g.fillRect(0, 0, W, H);
  // dotted ground
  g.fillStyle = 'rgba(255,255,255,.08)';
  for (let y = 12; y < H; y += 36) for (let x = 12; x < W; x += 36) { g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill(); }

  // card
  const cx = 70; const cy = 150; const cw = W - 140; const ch = H - 330;
  g.fillStyle = look.color;
  round(cx + 18, cy + 22, cw, ch, 48); g.fill();
  g.fillStyle = '#FFFFFF';
  g.strokeStyle = '#16112B';
  g.lineWidth = 8;
  round(cx, cy, cw, ch, 48); g.fill(); g.stroke();

  // photo or colour block
  const px = cx + 36; const py = cy + 36; const pw = cw - 72; const ph = 520;
  g.save();
  round(px, py, pw, ph, 32); g.clip();
  g.fillStyle = look.color;
  g.fillRect(px, py, pw, ph);
  if (entry?.photo) {
    try {
      const img = new Image();
      img.src = entry.photo.full;
      await img.decode();
      const s = Math.max(pw / img.naturalWidth, ph / img.naturalHeight);
      const w = img.naturalWidth * s; const h = img.naturalHeight * s;
      g.drawImage(img, px + (pw - w) / 2, py + (ph - h) / 2, w, h);
    } catch { /* keep the colour block */ }
  } else {
    g.fillStyle = 'rgba(22,17,43,.14)';
    for (let y = py + 14; y < py + ph; y += 30) for (let x = px + 14; x < px + pw; x += 30) { g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#16112B';
    g.font = `800 120px ${display}`;
    g.textAlign = 'center';
    g.fillText('✦', px + pw / 2, py + ph / 2 + 40);
    g.textAlign = 'left';
  }
  g.restore();
  g.lineWidth = 6;
  round(px, py, pw, ph, 32); g.stroke();

  // category pill
  g.font = `800 30px ${display}`;
  const label = look.label.toUpperCase();
  const lw = g.measureText(label).width + 48;
  g.fillStyle = '#FFFFFF';
  round(px + 24, py + 24, lw, 56, 28); g.fill(); g.lineWidth = 5; g.stroke();
  g.fillStyle = '#16112B';
  g.fillText(label, px + 48, py + 63);

  // title, wrapped to three lines
  g.font = `800 64px ${display}`;
  const words = q.title.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (g.measureText(test).width > pw && line) { lines.push(line); line = w; } else line = test;
  }
  lines.push(line);
  if (lines.length > 3) { lines.length = 3; lines[2] = `${lines[2].replace(/\s+\S*$/, '')}…`; }
  lines.forEach((l, i) => g.fillText(l, px, py + ph + 96 + i * 72));

  // stats
  const sy = cy + ch - 110;
  const chip = (x, text, bg) => {
    g.font = `800 40px ${display}`;
    const w = g.measureText(text).width + 56;
    g.fillStyle = bg;
    round(x, sy, w, 76, 38); g.fill(); g.lineWidth = 5; g.stroke();
    g.fillStyle = '#16112B';
    g.fillText(text, x + 28, sy + 52);
    return x + w + 18;
  };
  let x = chip(px, `+${q.xp} XP`, '#C6FF3D');
  x = chip(x, `${state.user.streak}-day streak`, '#FFB3CF');
  chip(x, `LVL ${levelOf(state.user.xp)}`, '#8BE8FF');

  // header and footer
  g.fillStyle = '#C6FF3D';
  g.font = `800 52px ${display}`;
  g.fillText('Questival', 70, 100);
  g.fillStyle = '#CFC8EA';
  g.font = '600 32px Inter, system-ui, sans-serif';
  g.textAlign = 'right';
  g.fillText(new Date(`${entry?.day ?? state.today.day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }), W - 70, 98);
  g.textAlign = 'left';
  g.fillStyle = '#FFFFFF';
  g.font = `800 44px ${display}`;
  g.fillText(`${state.user.name} did a side quest.`, 70, H - 82);
  return c;
}

async function openShareCard(q, entry) {
  let canvas;
  try { canvas = await drawCard(q, entry); } catch { return toast('Could not draw the card'); }
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const url = URL.createObjectURL(blob);
  const file = new File([blob], 'questival-card.png', { type: 'image/png' });
  $('#share-img').src = url;
  $('#share-download').href = url;
  const canShare = navigator.canShare?.({ files: [file] });
  $('#share-go').hidden = !canShare;
  $('#share-go').onclick = async () => {
    try { await navigator.share({ files: [file], title: q.title, text: `I did a side quest: ${q.title}` }); } catch { /* cancelled */ }
  };
  $('#share-close').onclick = () => { $('#share').close(); URL.revokeObjectURL(url); };
  $('#share').showModal();
}

// ---------- settings: weekly goal, reminders, weather ----------
const pushSupported = () => Boolean(state.meta?.push) && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function openSettings() {
  renderSettings();
  $('#set-email-form').reset();
  $('#set-email-error').textContent = '';
  $('#set-email-sent').textContent = '';
  $('#settings').showModal();
}

function renderSettings() {
  const u = state.user;
  const goal = u.weeklyGoal ?? 3;
  $('#set-goal').replaceChildren(...[1, 2, 3, 4, 5, 6, 7].map((n) => el('button', {
    type: 'button', 'aria-pressed': String(n === goal), text: String(n), 'aria-label': `${n} day${n > 1 ? 's' : ''} a week`,
    onclick: () => saveSettings({ weeklyGoal: n }),
  })));
  const nudge = u.nudge ?? {};
  const emailBox = $('#set-nudge-email');
  emailBox.checked = Boolean(nudge.email);
  emailBox.disabled = !u.email;
  $('#set-nudge-push-row').hidden = !pushSupported();
  $('#set-nudge-push').checked = Boolean(nudge.push);
  const hour = $('#set-nudge-hour');
  if (!hour.options.length) {
    for (let h = 5; h <= 22; h++) hour.append(el('option', { value: String(h), text: new Date(Date.UTC(2000, 0, 1, h)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) }));
  }
  hour.value = String(nudge.hour ?? 8);
  $('#set-nudge-note').textContent = !u.email ? 'Email reminders need an email address on your pass.'
    : state.meta.email === false ? 'Email isn\'t set up on this server yet, so email reminders may not arrive.' : '';
  $('#set-wx').textContent = u.location ? 'Stop using my location' : 'Use my location';
  $('#set-wx-note').textContent = u.location
    ? 'Using the weather near you to pick quests. Only a rough location (about 10 km) is stored.'
    : 'Share a rough location (about 10 km) and rainy days get indoor quests. Your exact position is never stored.';
  $('#set-email-note').textContent = u.email
    ? `You sign in with ${u.email}. A new address takes over once you open the link we send to it.`
    : 'Your pass has no email, so you can\'t sign back in if you sign out or switch devices. Add one and open the link we send to it.';
}

async function submitEmail(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const btn = $('#set-email-submit');
  const email = f.elements.email.value.trim();
  $('#set-email-error').textContent = '';
  $('#set-email-sent').textContent = '';
  btn.disabled = true;
  try {
    await api(me('/email'), { method: 'POST', body: { email } });
    f.reset();
    $('#set-email-sent').textContent = `Check the inbox of ${email}. The link works once and expires in an hour.`;
  } catch (err) {
    $('#set-email-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

function openDelete() {
  $('#delete-form').reset();
  $('#delete-error').textContent = '';
  $('#delete-submit').disabled = true;
  $('#delete-billing').hidden = !state.user.billing;
  $('#settings').close();
  $('#delete-account').showModal();
}

async function submitDelete(e) {
  e.preventDefault();
  const btn = $('#delete-submit');
  const { id } = state.user;
  btn.disabled = true;
  $('#delete-error').textContent = '';
  try {
    await api(me(), { method: 'DELETE' });
  } catch (err) {
    $('#delete-error').textContent = err.message;
    btn.disabled = false;
    return;
  }
  // What this browser kept: today's progress marks and the push subscription.
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('questival:') && k.includes(id)) localStorage.removeItem(k); } catch { /* private mode */ }
  navigator.serviceWorker?.getRegistration().then((r) => r?.pushManager?.getSubscription()).then((s) => s?.unsubscribe()).catch(() => {});
  $('#delete-account').close();
  signedOut('Your account and everything in it is deleted');
}

async function saveSettings(body, { refresh = false } = {}) {
  try {
    state.user = await api(me('/settings'), { method: 'PUT', body });
    renderSettings();
    if (refresh) await refreshDashboard();
    else renderDashboard();
  } catch (e) {
    toast(e.message);
    renderSettings();
  }
}

function toggleWeather() {
  if (state.user.location) return saveSettings({ location: null }, { refresh: true });
  if (!navigator.geolocation) return toast('This browser can\'t share a location');
  const btn = $('#set-wx');
  btn.disabled = true;
  navigator.geolocation.getCurrentPosition(async (pos) => {
    // Rounded here too, so the precise position never leaves the device.
    const r = (v) => Math.round(v * 10) / 10;
    await saveSettings({ location: { lat: r(pos.coords.latitude), lon: r(pos.coords.longitude) } }, { refresh: true });
    btn.disabled = false;
    toast(state.today.context?.weather ? `Weather on: ${state.today.context.weather.label}` : 'Location saved');
  }, () => {
    btn.disabled = false;
    toast('Location not shared');
  }, { enableHighAccuracy: false, maximumAge: 3_600_000, timeout: 15_000 });
}

function vapidKey(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

async function togglePush(on) {
  const box = $('#set-nudge-push');
  box.disabled = true;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    if (on) {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site in your browser settings');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKey(state.meta.push) });
      await api(me('/push'), { method: 'POST', body: sub.toJSON() });
      await saveSettings({ nudge: { push: true } });
    } else {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api(me('/push'), { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
        await sub.unsubscribe();
      }
      await saveSettings({ nudge: { push: false } });
    }
  } catch (e) {
    toast(e.message);
    box.checked = !on;
  } finally {
    box.disabled = false;
  }
}

// ---------- payments (only when the server has Paddle set up) ----------
/** Ask the API for a payment page and go there. */
async function goToBilling(path, body) {
  const { url } = await api(me(path), { method: 'POST', body });
  location.assign(url);
}

const isPaid = (u) => ['active', 'trialing'].includes(u.billing?.status);
const fmtDate = (d) => new Date(d).toLocaleDateString([], { day: 'numeric', month: 'long' });

function billingNote(billing) {
  if (!billing) return '';
  if (billing.cancelsAt) return `Your paid pass ends on ${fmtDate(billing.cancelsAt)}.`;
  return ['active', 'trialing'].includes(billing.status) ? '' : 'Your last payment didn\'t go through. Change your card under Change plan to get it back.';
}

// Back from the payment page. The plan changes when Paddle's webhook reaches the API,
// usually within seconds, so check for a short while.
async function afterBilling(result) {
  if (!state.user) return;
  if (result === 'cancelled') return toast('Checkout closed. Nothing was charged.');
  if (result === 'card-closed') return toast('Your card is unchanged.');
  // A new card only changes the pass if a renewal had failed.
  if (result === 'card' && isPaid(state.user)) return toast('Your card is updated');
  const key = (u) => JSON.stringify([u.plan, u.billing]);
  const before = key(state.user);
  const bought = result === 'success';
  if (bought && !isPaid(state.user)) toast('Payment received. Setting up your pass…');
  for (let i = 0; i < (bought ? 20 : 6); i++) {
    let user;
    try { user = await api(me('/billing')); } catch { user = null; }
    if (!state.user) return; // signed out meanwhile
    if (user && (key(user) !== before || (bought && isPaid(user)))) {
      state.user = user;
      await refreshDashboard();
      const name = state.plans.find((p) => p.id === user.plan)?.name;
      return toast(bought ? `You're on ${name} now` : 'Your pass is up to date');
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (bought) toast('Your payment is still being confirmed. Reload in a minute.');
}

/** An amount in the currency's smallest unit, as Paddle gives it. */
function paddleSum(amount, currency) {
  const f = new Intl.NumberFormat([], { style: 'currency', currency });
  return f.format(Number(amount) / 10 ** f.resolvedOptions().maximumFractionDigits);
}

/** Ask inside the plans dialog. Resolves to true only for the confirm button. */
function confirmPlan(text, yes, no = 'Back') {
  const box = $('#plans-confirm');
  const main = $('#plans-main');
  return new Promise((resolve) => {
    const finish = (answer) => {
      box.hidden = true;
      main.hidden = false;
      $('#plans-dialog').removeEventListener('close', closed);
      resolve(answer);
    };
    const closed = () => finish(false);
    $('#plans-dialog').addEventListener('close', closed);
    $('#plans-confirm-text').textContent = text;
    Object.assign($('#plans-confirm-yes'), { textContent: yes, onclick: () => finish(true) });
    Object.assign($('#plans-confirm-no'), { textContent: no, onclick: () => finish(false) });
    main.hidden = true;
    box.hidden = false;
    $('#plans-confirm-no').focus();
  });
}

async function cancelPass() {
  const text = isPaid(state.user)
    ? 'Cancel your paid pass? You keep it until the end of the time you paid for, then move to the free pass. You won\'t be charged again.'
    : 'Cancel your paid pass? It ends now and the failed payment won\'t be tried again.';
  if (!await confirmPlan(text, 'Cancel my pass', 'Don\'t cancel')) return;
  state.user = await api(me('/billing/cancel'), { method: 'POST' });
  const { billing } = state.user;
  toast(billing?.cancelsAt ? `Cancelled. Your pass ends on ${fmtDate(billing.cancelsAt)}.` : 'Cancelled. You\'re on the free pass now.');
}

async function keepPass() {
  state.user = await api(me('/billing/keep'), { method: 'POST' });
  toast('Your pass stays on');
}

async function switchPass(o) {
  const p = await api(me('/billing/switch/preview'), { method: 'POST', body: { interval: o.interval } });
  const sum = paddleSum(p.amount, p.currency);
  const cost = p.action === 'credit' ? `You pay nothing now. ${sum} you already paid counts toward your next payments.` : `You pay ${sum} now, with the unused part of your current pass taken off.`;
  if (!await confirmPlan(`Switch to ${o.price}? ${cost}`, p.action === 'credit' ? 'Switch' : `Pay ${sum}`)) return;
  state.user = await api(me('/billing/switch'), { method: 'POST', body: { interval: o.interval } });
  toast(`You now pay ${o.interval === 'year' ? 'yearly' : 'monthly'}`);
}

function openPlans() {
  const box = $('#plans-dialog-list');
  const isCurrent = (o) => {
    const { plan, billing } = state.user;
    if (o.plan.id !== plan) return false;
    // With payments on, a pass kept from demo mode matches neither price.
    return !o.interval || !state.meta.payments || billing?.interval === o.interval;
  };
  let busy = false;
  /** Run one change; a second click waits for the first. */
  const act = async (fn) => {
    if (busy) return;
    busy = true;
    try {
      const before = state.user;
      await fn();
      if (state.user !== before) {
        render();
        await refreshDashboard();
      }
    } catch (e) { toast(e.message); }
    busy = false;
  };
  const pick = async (o) => {
    if (isCurrent(o)) return;
    const { billing } = state.user;
    if (!state.meta.payments || (!o.interval && !billing)) {
      state.user = await api(me('/plan'), { method: 'PUT', body: { plan: o.plan.id } });
      toast(`You're on ${o.plan.name} now`);
    } else if (!o.interval) {
      await (billing.cancelsAt ? toast(billingNote(billing)) : cancelPass());
    } else if (isPaid(state.user)) await switchPass(o);
    else await goToBilling('/billing/checkout', { interval: o.interval });
  };
  const render = () => {
    const { billing } = state.user;
    const note = billingNote(billing);
    $('#plans-dialog-note').textContent = note;
    $('#plans-dialog-note').hidden = !note;
    $('#plans-card').hidden = !billing || billing.status === 'paused';
    $('#plans-cancel').hidden = !billing;
    $('#plans-cancel').textContent = billing?.cancelsAt ? 'Keep my pass' : 'Cancel pass';
    box.replaceChildren(...offers().map((o) => el('button', {
      type: 'button', class: `plan-opt${isCurrent(o) ? ' current' : ''}`, 'aria-pressed': String(isCurrent(o)), onclick: () => act(() => pick(o)),
    }, offerText(o, state.today?.capacity), el('span', { class: 'po-price', text: isCurrent(o) ? 'Current' : o.price }))));
  };
  $('#plans-card').onclick = () => act(() => goToBilling('/billing/card'));
  $('#plans-cancel').onclick = () => act(() => (state.user.billing.cancelsAt ? keepPass() : cancelPass()));
  render();
  $('#plans-dialog').showModal();
}

// =====================================================================
// SIGN-IN
// =====================================================================
function setSignedIn(on) {
  $('#nav-login').hidden = !on;
  $('#nav-signin').hidden = on;
}

function signedOut(message) {
  state.user = null;
  setSignedIn(false);
  show('home');
  if (message) toast(message);
}

async function signOut() {
  try { await api('/auth/logout', { method: 'POST' }); } catch { /* the cookie expires anyway */ }
  signedOut('Signed out');
}

function openSignin(email = '') {
  $('#signin-form').reset();
  $('#signin-email').value = email;
  $('#signin-ask').hidden = false;
  $('#signin-sent').hidden = true;
  $('#signin-submit').hidden = false;
  $('#signin-error').textContent = '';
  $('#signin').showModal();
  $('#signin-email').focus();
}

async function submitSignin(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const btn = $('#signin-submit');
  btn.disabled = true;
  try {
    await api('/auth/link', { method: 'POST', body: { email: f.elements.email.value.trim() } });
    $('#signin-ask').hidden = true;
    $('#signin-sent').hidden = false;
    btn.hidden = true;
  } catch (err) {
    $('#signin-error').textContent = err.status === 429 ? 'Too many tries. Wait a few minutes and try again.' : err.message;
  } finally {
    btn.disabled = false;
  }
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
  $('#nav-signin').addEventListener('click', () => openSignin());
  $('#signin-form').addEventListener('submit', submitSignin);
  $('#signin-cancel').addEventListener('click', () => $('#signin').close());
  $('#signup-to-signin').addEventListener('click', () => { const email = $('#signup-email').value.trim(); $('#signup').close(); openSignin(email); });
  for (const b of ['#side-settings', '#tab-settings', '#dash-week']) $(b).addEventListener('click', openSettings);
  $('#settings-close').addEventListener('click', () => $('#settings').close());
  $('#set-nudge-email').addEventListener('change', (e) => saveSettings({ nudge: { email: e.target.checked } }));
  $('#set-nudge-push').addEventListener('change', (e) => togglePush(e.target.checked));
  $('#set-nudge-hour').addEventListener('change', (e) => saveSettings({ nudge: { hour: Number(e.target.value) } }));
  $('#set-wx').addEventListener('click', toggleWeather);
  $('#set-email-form').addEventListener('submit', submitEmail);
  $('#set-delete').addEventListener('click', openDelete);
  $('#delete-form').addEventListener('submit', submitDelete);
  $('#delete-confirm').addEventListener('input', (e) => { $('#delete-submit').disabled = e.target.value.trim().toUpperCase() !== 'DELETE'; });
  $('#delete-cancel').addEventListener('click', () => $('#delete-account').close());
  $('#crew-new-form').addEventListener('submit', submitCrewNew);
  $('#crew-new-cancel').addEventListener('click', () => $('#crew-new').close());
  $('#crew-close').addEventListener('click', () => $('#crew').close());
  $('#invite-close').addEventListener('click', () => $('#invite').close());
  $('#quiz-exit').addEventListener('click', () => (state.user ? openDashboard() : show('home')));
  $('#quiz-submit').addEventListener('click', submitQuiz);
  $('#q-social').addEventListener('input', (e) => { state.quiz.social = Number(e.target.value); state.quiz.touched.add('social'); renderQuiz(); });
  $('#signup-form').addEventListener('submit', submitSignup);
  $('#signup-cancel').addEventListener('click', () => $('#signup').close());
  $('#signup').addEventListener('close', () => { $('#signup-to-signin').hidden = true; });
  $('#plans-dialog-close').addEventListener('click', () => $('#plans-dialog').close());
  for (const b of ['#side-profile', '#tab-profile']) $(b).addEventListener('click', () => goQuiz({ editing: true }));
  $('#side-signout').addEventListener('click', signOut);
  $('#gallery-more').addEventListener('click', () => { state.galleryMax += 12; renderGallery(); });
  $('#hobby-more').addEventListener('click', () => { state.hobbyMax += 12; renderHobbies(); });
  $('#dash-hobby-more').addEventListener('click', () => { state.dashHobbyPage += 1; renderDashHobbies(); });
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
  [state.meta, state.plans, state.catalog, state.hobbies] = await Promise.all([
    api('/meta'), api('/plans'), api('/quests'),
    api('/hobbies').catch(() => []), // an extra: the page works without it
  ]);
  renderMarquee();
  renderGallery();
  renderHobbies();
  renderPricing();
  renderHero();

  // Links from emails and invites, and returns from a payment: ?login=TOKEN,
  // ?confirm=TOKEN (a new email), ?join=CODE, ?crew=CODE, ?billing=success. Strip them from
  // the address bar right away so they don't end up in history or shares.
  const params = new URLSearchParams(location.search);
  const login = params.get('login');
  const confirm = params.get('confirm');
  const join = params.get('join');
  const crew = params.get('crew');
  const billing = params.get('billing');
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);

  if (login) {
    try {
      state.user = await api('/auth/verify', { method: 'POST', body: { token: login } });
      toast(`Signed in. Welcome back, ${state.user.name}.`);
    } catch (e) { toast(e.message); }
  }
  let confirmed = null;
  if (confirm) {
    // Before loading the user, so Settings shows the new address.
    try { confirmed = `${(await api('/auth/email', { method: 'POST', body: { token: confirm } })).email} is confirmed. Sign in with it from now on.`; } catch (e) { confirmed = e.message; }
  }
  if (!state.user) {
    try { const u = await api('/auth/me'); if (u?.id) state.user = u; } catch { /* offline */ }
  }
  setSignedIn(Boolean(state.user));
  if (state.user) await openDashboard();
  else show('home');
  if (confirmed) toast(confirmed);
  if (join) openJoin(join);
  else if (crew) openCrewJoin(crew);
  else resumePendingJoin();
  if (billing) await afterBilling(billing);
}

init().catch(() => toast('Could not reach the server. Check your connection and reload.'));
