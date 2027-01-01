// Unsubscribe from reminder emails, without signing in. The signed token in the
// link says whose emails to stop.
//
// GET only shows a page with a button, because mail scanners and link previews
// open links. POST does the work: from that button, or from the mail app's own
// unsubscribe button (RFC 8058 one-click).

// Same origin as the site, so its stylesheet applies and the CSP allows it.
const page = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · Questival</title>
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<main class="notice-page">
<h1>${title}</h1>
${body}
</main>
</body>
</html>`;

const CONFIRM = page('Stop reminder emails?', `<p>You won't get the daily quest by email any more. Push reminders and sign-in emails stay as they are.</p>
<form method="post"><button class="btn btn3d btn-lime btn-md" type="submit">Unsubscribe</button></form>`);
const DONE = page('You\'re unsubscribed', `<p>We won't email you daily reminders any more. You can turn them back on in Settings.</p>
<p><a href="/">Go to Questival</a></p>`);
const INVALID = page('This link doesn\'t work', `<p>It may be incomplete or too old. To stop reminder emails, use the link in a newer one, or sign in and turn them off in Settings.</p>
<p><a href="/">Go to Questival</a></p>`);

export default async function unsubscribe(app, { service }) {
  // The button and mail apps send form data, which isn't needed: the token is
  // in the URL. Accept any body type and ignore it. This only affects the
  // routes in this plugin.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (req, body, done) => done(null, null));

  const send = (reply, ok, html) => reply.code(ok ? 200 : 400).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(ok ? html : INVALID);

  app.get('/unsubscribe', async (req, reply) => send(reply, service.checkUnsubscribeToken(req.query.token), CONFIRM));
  app.post('/unsubscribe', async (req, reply) => send(reply, await service.unsubscribeEmail(req.query.token), DONE));
}
