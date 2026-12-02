import { CATALOGUE, CATEGORIES, QUESTS, TEMPLATE_COUNT } from '../data/quests.js';
import { ADDONS, DELIVERY, TRAITS } from '../engine/recommend.js';
import { EmailTakenError } from '../store/db.js';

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

const planId = { type: 'string', enum: ['free', 'explorer', 'legend'] };

export default async function api(app, { service }) {
  app.get('/meta', async () => ({
    categories: CATEGORIES,
    traits: Object.keys(TRAITS),
    questCount: QUESTS.length,
    templateCount: TEMPLATE_COUNT,
    delivery: DELIVERY,
    addons: Object.values(ADDONS),
  }));

  app.get('/plans', async () => service.plans());

  app.get('/quests', async (req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    // One per base quest or template, for browsing. Variants are not listed.
    return CATALOGUE;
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
        },
      },
    },
  }, async (req, reply) => {
    try {
      const user = await service.subscribe(req.body);
      reply.code(201);
      return user;
    } catch (e) {
      if (e instanceof EmailTakenError) return reply.code(409).send({ error: 'Email already subscribed' });
      throw e;
    }
  });

  app.get('/users/:id', { schema: { params: userIdParams } }, async (req) => service.getUser(req.params.id));

  app.put('/users/:id/preferences', { schema: { params: userIdParams, body: preferences } },
    async (req) => service.updatePreferences(req.params.id, req.body));

  app.put('/users/:id/plan', {
    schema: { params: userIdParams, body: { type: 'object', required: ['plan'], properties: { plan: planId } } },
  }, async (req) => service.changePlan(req.params.id, req.body.plan));

  app.put('/users/:id/timezone', {
    schema: {
      params: userIdParams,
      body: { type: 'object', required: ['timeZone'], additionalProperties: false, properties: { timeZone: { type: 'string', minLength: 1, maxLength: 64 } } },
    },
  }, async (req) => service.changeTimeZone(req.params.id, req.body.timeZone));

  app.get('/users/:id/quests/today', { schema: { params: userIdParams } }, async (req) => service.todaysQuests(req.params.id));

  app.post('/users/:id/quests/reroll', { schema: { params: userIdParams } }, async (req) => service.reroll(req.params.id));

  app.post('/users/:id/quests/:questId/complete', {
    schema: {
      params: {
        type: 'object',
        required: ['id', 'questId'],
        properties: { id: { type: 'string', format: 'uuid' }, questId: { type: 'string', maxLength: 48 } },
      },
      // Optional: a short note about how it went, shown in the quest log.
      body: {
        type: ['object', 'null'],
        additionalProperties: false,
        properties: { note: { type: 'string', maxLength: 500 } },
      },
    },
  }, async (req) => service.complete(req.params.id, req.params.questId, req.body?.note ?? null));

  app.get('/users/:id/history', { schema: { params: userIdParams } }, async (req) => service.history(req.params.id));
}
