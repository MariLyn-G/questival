import { timingSafeEqual } from 'node:crypto';
import { CATALOGUE, CATEGORIES, QUESTS, TEMPLATE_COUNT } from '../data/quests.js';
import { HOBBIES } from '../data/hobbies.js';
import { DELIVERY, FEEDBACK_REASONS, TRAITS } from '../engine/recommend.js';
import multipart from '@fastify/multipart';
import { EmailTakenError } from '../store/db.js';
import { MAX_UPLOAD_BYTES, PhotoError } from '../store/photos.js';
import unsubscribe from './unsubscribe.js';

// JSON schemas: Fastify compiles these into fast validators and serialisers.
const preferences = {
  type: 'object',
  additionalProperties: false,
  properties: {
    interests: { type: 'array', maxItems: 9, items: { type: 'string', enum: CATEGORIES } },
    traits: { type: 'array', maxItems: 10, items: { type: 'string', enum: Object.keys(TRAITS) } },
    energy: { type: 'integer', minimum: 1, maximum: 3 },
    budget: { type: 'integer', minimum: 0, maximum: 2 },
    minutes: { type: 'integer', minimum: 5, maximum: 1440 },
    social: { type: 'string', enum: ['solo', 'group', 'either'] },
    setting: { type: 'string', enum: ['indoor', 'outdoor', 'either'] },
    boldness: { type: 'integer', minimum: 1, maximum: 3 },
    delivery: { type: 'string', enum: DELIVERY },
  },
};

const userIdParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
};

// 'legend' means explorer now; pages loaded before the change still send it.
const planId = { type: 'string', enum: ['free', 'explorer', 'legend'] };
const questParams = {
  type: 'object',
  required: ['id', 'questId'],
  properties: { id: { type: 'string', format: 'uuid' }, questId: { type: 'string', maxLength: 48 } },
};
const groupParams = { type: 'object', required: ['code'], properties: { code: { type: 'string', pattern: '^[A-Za-z0-9_-]{6,16}$' } } };
const noteBody = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: { note: { type: 'string', maxLength: 500 } },
};

// ---------- sessions ----------
// An HttpOnly cookie holds a random session token; the database stores only
// its hash. SameSite=Lax keeps other sites from sending it with POSTs.
export const SESSION_COOKIE = 'qv_session';

function readCookie(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export default async function api(app, { service, secureCookies = false, cronSecret = null }) {
  const cookie = (value, maxAge) => [
    `${SESSION_COOKIE}=${value}`, 'Path=/api', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`, ...(secureCookies ? ['Secure'] : []),
  ].join('; ');
  const setSession = (reply, session) => reply.header('set-cookie', cookie(session.token, session.maxAge));

  app.decorateRequest('userId', null);
  async function authenticate(req) {
    req.userId = await service.sessionUser(readCookie(req, SESSION_COOKIE));
    return req.userId;
  }
  // Every /users/:id route: only the signed-in user may touch their own data.
  async function self(req, reply) {
    if (!(await authenticate(req))) return reply.code(401).send({ error: 'Sign in to continue' });
    if (req.userId !== req.params.id) return reply.code(403).send({ error: 'Forbidden' });
  }
  async function signedIn(req, reply) {
    if (!(await authenticate(req))) return reply.code(401).send({ error: 'Sign in to continue' });
  }

  app.get('/meta', async () => ({
    categories: CATEGORIES,
    traits: Object.keys(TRAITS),
    questCount: QUESTS.length,
    templateCount: TEMPLATE_COUNT,
    ...service.capabilities(),
  }));

  app.get('/plans', async () => service.plans());

  app.get('/quests', async (req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    // One per base quest or template, for browsing. Variants are not listed.
    return CATALOGUE;
  });

  app.get('/hobbies', async (req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return HOBBIES;
  });

  app.post('/recommendations', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { preferences, count: { type: 'integer', minimum: 1, maximum: 5 } },
      },
    },
  }, async (req) => ({
    quests: service.previewQuests(req.body.preferences ?? {}, req.body.count ?? 3),
    // How many quests a day these answers can sustain; the plan picker warns
    // when a plan promises more.
    capacity: service.previewCapacity(req.body.preferences ?? {}),
  }));

  app.post('/subscriptions', {
    schema: {
      body: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          email: { type: 'string', format: 'email', maxLength: 200 },
          plan: planId,
          preferences,
          timeZone: { type: 'string', minLength: 1, maxLength: 64 },
          invite: { type: 'string', maxLength: 64 }, // code of the group invite that brought them here
        },
      },
    },
  }, async (req, reply) => {
    try {
      const { user, session } = await service.subscribe(req.body);
      setSession(reply, session);
      reply.code(201);
      return user;
    } catch (e) {
      if (e instanceof EmailTakenError) return reply.code(409).send({ error: 'Email already subscribed' });
      throw e;
    }
  });

  // ---------- sign-in ----------
  app.post('/auth/link', {
    schema: { body: { type: 'object', required: ['email'], additionalProperties: false, properties: { email: { type: 'string', format: 'email', maxLength: 200 } } } },
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (req) => {
    await service.requestLoginLink(req.body.email);
    // Same answer whether or not the email has an account.
    return { ok: true };
  });

  app.post('/auth/verify', {
    schema: { body: { type: 'object', required: ['token'], additionalProperties: false, properties: { token: { type: 'string', minLength: 20, maxLength: 100 } } } },
    config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
  }, async (req, reply) => {
    const { user, session } = await service.verifyLoginLink(req.body.token);
    setSession(reply, session);
    return user;
  });

  app.post('/auth/email', {
    schema: { body: { type: 'object', required: ['token'], additionalProperties: false, properties: { token: { type: 'string', minLength: 20, maxLength: 100 } } } },
    config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
  }, async (req) => service.confirmEmailChange(req.body.token));

  // 204 when signed out, so a visitor's first page load isn't an error.
  app.get('/auth/me', async (req, reply) => {
    if (!(await authenticate(req))) return reply.code(204).send();
    return service.getUser(req.userId);
  });

  app.post('/auth/logout', async (req, reply) => {
    await service.logout(readCookie(req, SESSION_COOKIE));
    reply.header('set-cookie', cookie('', 0));
    return { ok: true };
  });

  // ---------- the signed-in user ----------
  app.get('/users/:id', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.getUser(req.params.id));

  // Deletes the account and everything in it. There is no undo.
  app.delete('/users/:id', { schema: { params: userIdParams }, preHandler: self }, async (req, reply) => {
    await service.deleteAccount(req.params.id);
    reply.header('set-cookie', cookie('', 0));
    return { ok: true };
  });

  // Add or change the email. Nothing changes until the emailed link is opened.
  app.post('/users/:id/email', {
    preHandler: self,
    schema: {
      params: userIdParams,
      body: { type: 'object', required: ['email'], additionalProperties: false, properties: { email: { type: 'string', format: 'email', maxLength: 200 } } },
    },
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (req) => {
    await service.requestEmailChange(req.params.id, req.body.email);
    // Same answer whether or not the address already has an account.
    return { ok: true };
  });

  app.put('/users/:id/preferences', { schema: { params: userIdParams, body: preferences }, preHandler: self },
    async (req) => service.updatePreferences(req.params.id, req.body));

  app.put('/users/:id/settings', {
    preHandler: self,
    schema: {
      params: userIdParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          weeklyGoal: { type: 'integer', minimum: 1, maximum: 7 },
          nudge: {
            type: 'object',
            additionalProperties: false,
            properties: { email: { type: 'boolean' }, push: { type: 'boolean' }, hour: { type: 'integer', minimum: 0, maximum: 23 } },
          },
          location: {
            type: ['object', 'null'],
            required: ['lat', 'lon'],
            additionalProperties: false,
            properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lon: { type: 'number', minimum: -180, maximum: 180 } },
          },
        },
      },
    },
  }, async (req) => service.updateSettings(req.params.id, req.body));

  app.put('/users/:id/plan', {
    preHandler: self,
    schema: { params: userIdParams, body: { type: 'object', required: ['plan'], properties: { plan: planId } } },
  }, async (req) => service.changePlan(req.params.id, req.body.plan));

  // ---------- payments ----------
  // Each call makes several requests to Paddle.
  const billingLimit = { rateLimit: { max: 20, timeWindow: '15 minutes' } };
  const billingAction = (path, run, withInterval = false) => app.post(`/users/:id/billing/${path}`, {
    preHandler: self,
    schema: {
      params: userIdParams,
      ...(withInterval ? { body: { type: 'object', required: ['interval'], additionalProperties: false, properties: { interval: { type: 'string', enum: ['month', 'year'] } } } } : {}),
    },
    config: billingLimit,
  }, async (req) => run(req.params.id, req.body?.interval));
  billingAction('checkout', service.checkout, true);
  billingAction('switch/preview', service.previewSwitch, true);
  billingAction('switch', service.switchInterval, true);
  billingAction('card', service.changeCard);
  billingAction('cancel', service.cancelPlan);
  billingAction('keep', service.keepPlan);

  app.get('/users/:id/billing', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.freshUser(req.params.id));

  // Paddle signs the exact bytes it sends, so this route, and only this one,
  // gets the body unparsed. Events can be larger than the usual 16 KB.
  await app.register(async (hook) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser('*', { parseAs: 'buffer' }, (req, body, done) => done(null, body));
    hook.post('/billing/webhook', { bodyLimit: 512 * 1024 }, async (req) => service.billingEvent(req.body ?? '', String(req.headers['paddle-signature'] ?? '')));
  });

  app.put('/users/:id/timezone', {
    preHandler: self,
    schema: {
      params: userIdParams,
      body: { type: 'object', required: ['timeZone'], additionalProperties: false, properties: { timeZone: { type: 'string', minLength: 1, maxLength: 64 } } },
    },
  }, async (req) => service.changeTimeZone(req.params.id, req.body.timeZone));

  app.get('/users/:id/quests/today', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.todaysQuests(req.params.id));

  app.post('/users/:id/quests/reroll', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.reroll(req.params.id));

  app.post('/users/:id/quests/:questId/complete', {
    preHandler: self,
    // Optional: a short note about how it went, shown in the quest log.
    schema: { params: questParams, body: noteBody },
  }, async (req) => service.complete(req.params.id, req.params.questId, req.body?.note ?? null));

  // Thumbs up (1), down (-1) or cleared (0). Reasons only go with a thumbs down.
  app.put('/users/:id/quests/:questId/feedback', {
    preHandler: self,
    schema: {
      params: questParams,
      body: {
        type: 'object',
        required: ['vote'],
        additionalProperties: false,
        properties: {
          vote: { type: 'integer', enum: [-1, 0, 1] },
          reasons: { type: 'array', maxItems: 5, uniqueItems: true, items: { type: 'string', enum: Object.keys(FEEDBACK_REASONS) } },
        },
      },
    },
  }, async (req) => service.setFeedback(req.params.id, req.params.questId, req.body.vote, req.body.reasons ?? []));

  // ---------- group quests ----------
  app.post('/users/:id/quests/:questId/group', { schema: { params: questParams }, preHandler: self },
    async (req) => service.createGroup(req.params.id, req.params.questId));

  app.get('/users/:id/groups', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.listGroups(req.params.id));

  // Anyone with the link sees the quest and who invited them; members also
  // see who else is in.
  app.get('/groups/:code', { schema: { params: groupParams } }, async (req) => {
    await authenticate(req);
    return service.getGroup(req.params.code, req.userId);
  });

  app.post('/groups/:code/join', { schema: { params: groupParams }, preHandler: signedIn },
    async (req) => service.joinGroup(req.params.code, req.userId));

  app.post('/groups/:code/complete', { schema: { params: groupParams, body: noteBody }, preHandler: signedIn },
    async (req) => service.completeGroup(req.params.code, req.userId, req.body?.note ?? null));

  // ---------- crews ----------
  const crewRoute = (extra = {}) => ({ params: { type: 'object', required: ['crewId', ...Object.keys(extra)], properties: { crewId: { type: 'string', format: 'uuid' }, ...extra } } });
  const groupCode = groupParams.properties.code;

  app.get('/users/:id/crews', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.listCrews(req.params.id));

  app.post('/users/:id/crews', {
    preHandler: self,
    schema: {
      params: userIdParams,
      body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 40 } } },
    },
  }, async (req) => service.createCrew(req.params.id, req.body.name));

  // Anyone with the link sees the crew's name and size, nothing about its members.
  app.get('/crews/join/:code', { schema: { params: groupParams } }, async (req) => {
    await authenticate(req);
    return service.previewCrew(req.params.code, req.userId);
  });

  app.post('/crews/join/:code', { schema: { params: groupParams }, preHandler: signedIn },
    async (req) => service.joinCrew(req.params.code, req.userId));

  app.get('/crews/:crewId', { schema: crewRoute(), preHandler: signedIn }, async (req) => service.getCrew(req.params.crewId, req.userId));

  app.post('/crews/:crewId/link', { schema: crewRoute(), preHandler: signedIn }, async (req) => service.resetCrewLink(req.params.crewId, req.userId));

  app.delete('/crews/:crewId/members/me', { schema: crewRoute(), preHandler: signedIn },
    async (req) => service.leaveCrew(req.params.crewId, req.userId, req.userId));

  app.delete('/crews/:crewId/members/:memberId', { schema: crewRoute({ memberId: { type: 'string', format: 'uuid' } }), preHandler: signedIn },
    async (req) => service.leaveCrew(req.params.crewId, req.userId, req.params.memberId));

  app.post('/crews/:crewId/quests/:questId', { schema: crewRoute({ questId: questParams.properties.questId }), preHandler: signedIn },
    async (req) => service.startCrewQuest(req.params.crewId, req.userId, req.params.questId));

  // Share or take back your own photo of a crew quest.
  app.put('/crews/:crewId/album/:code', { schema: crewRoute({ code: groupCode }), preHandler: signedIn },
    async (req) => service.shareCrewPhoto(req.params.crewId, req.params.code, req.userId));
  app.delete('/crews/:crewId/album/:code', { schema: crewRoute({ code: groupCode }), preHandler: signedIn },
    async (req) => service.unshareCrewPhoto(req.params.crewId, req.params.code, req.userId));

  // ---------- statistics ----------
  app.get('/stats/retention', { preHandler: signedIn }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return service.retention(readCookie(req, SESSION_COOKIE), req.userId);
  });

  // ---------- reminders ----------
  app.post('/users/:id/push', {
    preHandler: self,
    schema: {
      params: userIdParams,
      body: {
        type: 'object',
        required: ['endpoint', 'keys'],
        properties: {
          endpoint: { type: 'string', format: 'uri', pattern: '^https://', maxLength: 1000 },
          keys: {
            type: 'object',
            required: ['p256dh', 'auth'],
            properties: { p256dh: { type: 'string', maxLength: 200 }, auth: { type: 'string', maxLength: 100 } },
          },
        },
      },
    },
  }, async (req) => service.savePushSubscription(req.params.id, { endpoint: req.body.endpoint, keys: { p256dh: req.body.keys.p256dh, auth: req.body.keys.auth } }));

  app.delete('/users/:id/push', {
    preHandler: self,
    schema: { params: userIdParams, body: { type: 'object', required: ['endpoint'], properties: { endpoint: { type: 'string', maxLength: 1000 } } } },
  }, async (req) => service.deletePushSubscription(req.params.id, req.body.endpoint));

  // Called hourly by the Worker's cron trigger. Needs its own secret: the
  // edge secret alone would let any visitor through the Worker call it.
  app.post('/cron/nudge', async (req, reply) => {
    const given = Buffer.from(String(req.headers['x-cron-secret'] ?? ''));
    const expected = Buffer.from(cronSecret ?? '');
    if (!cronSecret || given.length !== expected.length || !timingSafeEqual(given, expected)) return reply.code(404).send({ error: 'Not found' });
    return service.runNudges();
  });

  await app.register(unsubscribe, { service });

  // ---------- photos ----------
  // One file per request, nothing else in the form.
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 1 } });

  app.post('/users/:id/quests/:questId/photo', {
    preHandler: self,
    schema: { params: questParams },
    // Decoding images costs CPU; a person doesn't need more than this.
    config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    if (!req.isMultipart()) return reply.code(415).send({ error: 'Send the photo as multipart/form-data' });
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'No photo in the upload' });
    let buffer;
    try {
      buffer = await file.toBuffer();
    } catch (e) {
      if (e.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send({ error: `Photos can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` });
      throw e;
    }
    try {
      return await service.addPhoto(req.params.id, req.params.questId, buffer);
    } catch (e) {
      if (e instanceof PhotoError) return reply.code(e.statusCode).send({ error: e.message });
      throw e;
    }
  });

  app.get('/users/:id/photos/:photoId', {
    preHandler: self,
    schema: {
      params: { type: 'object', required: ['id', 'photoId'], properties: { id: { type: 'string', format: 'uuid' }, photoId: { type: 'string', format: 'uuid' } } },
      querystring: { type: 'object', additionalProperties: false, properties: { size: { type: 'string', enum: ['full', 'thumb'] } } },
    },
  }, async (req, reply) => {
    try {
      const image = await service.getPhoto(req.params.id, req.params.photoId, req.query.size ?? 'full');
      // A photo id never changes content, so browsers can keep it. "private"
      // keeps shared caches (CDNs, proxies) from storing it.
      return reply.type('image/webp').header('cache-control', 'private, max-age=31536000, immutable').send(image);
    } catch (e) {
      if (e instanceof PhotoError) return reply.code(e.statusCode).send({ error: e.message });
      throw e;
    }
  });

  app.get('/crews/:crewId/photos/:photoId', {
    preHandler: signedIn,
    schema: {
      ...crewRoute({ photoId: { type: 'string', format: 'uuid' } }),
      querystring: { type: 'object', additionalProperties: false, properties: { size: { type: 'string', enum: ['full', 'thumb'] } } },
    },
  }, async (req, reply) => {
    const image = await service.getCrewPhoto(req.params.crewId, req.params.photoId, req.userId, req.query.size ?? 'full');
    // Short, unlike your own photos: the member can take it back.
    return reply.type('image/webp').header('cache-control', 'private, max-age=300').send(image);
  });

  app.get('/users/:id/history', { schema: { params: userIdParams }, preHandler: self }, async (req) => service.history(req.params.id));
}
