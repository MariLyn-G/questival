// Weekly retention for the owner. The page itself holds no numbers: they come
// from the API, which answers only the owner's session.
const $ = (sel) => document.querySelector(sel);

function el(tag, { text, class: cls, ...attrs } = {}, ...kids) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}
const pct = (n, of) => Math.round((n / of) * 100);
const fmtDay = (day, year = true) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });

function cell(week, people) {
  const share = pct(week.active, people);
  const shade = week.active === 0 ? 0 : Math.min(4, 1 + Math.floor(share / 25));
  return el('td', { class: `s${shade}${week.complete ? '' : ' running'}` },
    el('strong', { text: `${share}%` }),
    el('span', { text: `${week.active} of ${people}${week.complete ? '' : ' so far'}` }));
}

function render(r) {
  const { test } = r;
  $('#t-test-label').textContent = `Completed a quest in week ${test.week}`;
  $('#t-test').textContent = test.finished ? `${pct(test.active, test.finished)}%` : 'Not yet';
  $('#t-test-note').textContent = test.finished
    ? `${test.active} of the ${test.finished} ${test.finished === 1 ? 'person' : 'people'} whose week ${test.week} is over`
    : `Nobody has finished week ${test.week} yet`;
  $('#t-people').textContent = String(r.people);
  $('#t-people-note').textContent = `Since ${fmtDay(r.since)}`;
  $('#t-invited').textContent = String(r.invited);
  $('#t-invited-note').textContent = r.people ? `${pct(r.invited, r.people)}% of sign-ups` : 'No sign-ups yet';

  const columns = Math.max(test.week, ...r.cohorts.map((c) => c.weeks.length));
  const head = ['Sign-up week', 'People', 'Invited', ...Array.from({ length: columns }, (_, i) => `Week ${i + 1}`)];
  $('#table').replaceChildren(
    el('thead', {}, el('tr', {}, ...head.map((text) => el('th', { text, scope: 'col' })))),
    el('tbody', {}, ...(r.cohorts.length
      ? r.cohorts.map((c) => el('tr', {},
        el('th', { text: fmtDay(c.week, false), scope: 'row' }),
        el('td', { text: String(c.people) }),
        el('td', { text: String(c.invited) }),
        ...Array.from({ length: columns }, (_, i) => (c.weeks[i] ? cell(c.weeks[i], c.people) : el('td')))))
      : [el('tr', {}, el('td', { text: 'Nobody but you has signed up yet.', colspan: String(head.length) }))])),
  );
  $('#status').textContent = '';
  $('#report').hidden = false;
}

async function load() {
  const res = await fetch('/api/stats/retention');
  const body = await res.json().catch(() => ({}));
  if (res.ok) return render(body);
  $('#status').textContent = res.status === 401 ? 'Sign in with the owner\'s email to see this.' : body.error || `Request failed (${res.status}). Try again.`;
  $('#signin').hidden = ![401, 403].includes(res.status);
}

$('#signin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = e.target.querySelector('button');
  button.disabled = true;
  try {
    const res = await fetch('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: $('#email').value.trim() }) });
    $('#status').textContent = res.ok ? 'If that email has an account, a sign-in link is on its way.' : 'The link could not be sent. Wait a few minutes and try again.';
  } catch {
    $('#status').textContent = 'Could not reach the server. Try again.';
  } finally {
    button.disabled = false;
  }
});

load().catch(() => { $('#status').textContent = 'Could not reach the server. Reload to try again.'; });
