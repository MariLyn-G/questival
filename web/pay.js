// Opens Paddle's form for a transaction the API made, then returns to the app.
// The plan itself changes when Paddle's webhook reaches the API.
const params = new URLSearchParams(location.search);
const transactionId = params.get('_ptxn');
const isCard = params.get('for') === 'card';
const say = (text) => { document.querySelector('#status').textContent = text; };
const back = (result) => `${location.origin}/?billing=${result}`;

// Paddle allows this script only from its own address.
const loadPaddle = () => new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
  s.onload = () => (window.Paddle ? resolve(window.Paddle) : reject(new Error('Paddle is missing')));
  s.onerror = () => reject(new Error('Paddle did not load'));
  document.head.append(s);
});

async function open() {
  if (!/^txn_\w+$/.test(transactionId ?? '')) return say('This payment link is incomplete. Go back and pick your pass again.');
  const res = await fetch('/api/meta');
  if (!res.ok) throw new Error(`meta ${res.status}`);
  const { paddle } = await res.json();
  if (!paddle) return say('Payments are not turned on. Nothing was charged.');
  const Paddle = await loadPaddle();
  if (paddle.sandbox) Paddle.Environment.set('sandbox');
  let done = false;
  Paddle.Initialize({
    token: paddle.token,
    checkout: { settings: { displayMode: 'overlay', allowLogout: false, successUrl: back(isCard ? 'card' : 'success') } },
    eventCallback: ({ name }) => {
      if (name === 'checkout.loaded') say('Fill in the payment form to finish.');
      if (name === 'checkout.completed') { done = true; say('Done. Taking you back…'); }
      if (name === 'checkout.closed' && !done) location.assign(back(isCard ? 'card-closed' : 'cancelled'));
      if (name === 'checkout.error') say('The payment form didn\'t open. Nothing was charged. Go back and try again.');
    },
  });
  Paddle.Checkout.open({ transactionId });
}

open().catch((e) => {
  console.error(e);
  say('The payment form didn\'t load. Nothing was charged. Check your connection or ad blocker, then reload.');
});
