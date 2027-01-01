// Outgoing messages: email (sign-in links, daily nudges) and web push.
// Both are pluggable so tests and local development need no accounts.

import webpush from 'web-push';

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Email through Resend's HTTP API when RESEND_API_KEY is set. Otherwise, in
 * development, the message is printed to the console so sign-in links work
 * locally; in production it is dropped with a warning.
 */
export function createMailer(env = process.env, log = console) {
  const key = env.RESEND_API_KEY;
  const from = env.MAIL_FROM || 'Questival <onboarding@resend.dev>';
  if (!key) {
    const dev = env.NODE_ENV !== 'production';
    return {
      configured: false,
      async send({ to, subject, text }) {
        if (dev) log.info?.(`[mail] to=${to} subject=${subject}\n${text}`);
        else log.warn?.('mail: RESEND_API_KEY is not set, email not sent');
        return dev;
      },
    };
  }
  return {
    configured: true,
    /**
     * `headers` are extra email headers. Resend drops a second request with the
     * same `idempotencyKey` for 24 hours, which covers a send that timed out
     * here but went through there.
     */
    async send({ to, subject, text, html, headers, idempotencyKey }) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
        body: JSON.stringify({ from, to: [to], subject, text, html: html ?? `<p>${escape(text).replace(/\n/g, '<br>')}</p>`, ...(headers ? { headers } : {}) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`mail: Resend answered ${res.status}`);
      return true;
    },
  };
}

/** A tiny HTML email with one button. `footerLink` is { text, url }. */
export function buttonEmail({ heading, body, button, url, footer, footerLink }) {
  return `<!doctype html><html><body style="margin:0;background:#F6F2FF;font-family:Helvetica,Arial,sans-serif;color:#16112B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:480px;background:#fff;border:3px solid #16112B;border-radius:24px" cellpadding="0" cellspacing="0"><tr><td style="padding:28px">
<p style="margin:0 0 6px;font-weight:800;letter-spacing:.08em;font-size:12px;color:#6B4BFF">QUESTIVAL</p>
<h1 style="margin:0 0 12px;font-size:24px">${escape(heading)}</h1>
<p style="margin:0 0 22px;font-size:16px;line-height:1.5">${escape(body)}</p>
<a href="${escape(url)}" style="display:inline-block;background:#C6FF3D;color:#16112B;border:3px solid #16112B;border-radius:14px;padding:12px 20px;font-weight:800;text-decoration:none">${escape(button)}</a>
${footer ? `<p style="margin:22px 0 0;font-size:13px;color:#6E6787">${escape(footer)}${footerLink ? ` <a href="${escape(footerLink.url)}" style="color:#6E6787">${escape(footerLink.text)}</a>` : ''}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

/**
 * Web push with VAPID keys (generate once with `npx web-push generate-vapid-keys`).
 * Without keys, push is reported as unavailable and the UI hides it.
 */
export function createPusher(env = process.env) {
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return { publicKey: null, async send() { return 'unconfigured'; } };
  const subject = env.VAPID_SUBJECT || 'mailto:hello@example.com';
  return {
    publicKey,
    /** Returns 'sent', or 'gone' when the browser dropped the subscription. */
    async send(subscription, payload) {
      try {
        await webpush.sendNotification(subscription, JSON.stringify(payload), {
          TTL: 12 * 3600,
          vapidDetails: { subject, publicKey, privateKey },
          timeout: 10_000,
        });
        return 'sent';
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) return 'gone';
        throw e;
      }
    },
  };
}
