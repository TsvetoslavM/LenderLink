import Boom from '@hapi/boom';
import Hapi from '@hapi/hapi';
import Joi from 'joi';
import { randomUUID } from 'node:crypto';
import { subscriptionMatchesEvent } from './match.mjs';
import { eventFromRow, notificationFromRow, subscriptionFromRow } from './map-row.mjs';

const subscriptionPayload = Joi.object({
  tenantId: Joi.string().min(1).required(),
  channel: Joi.string().valid('EMAIL', 'WEBHOOK').required(),
  destination: Joi.when('channel', {
    is: 'EMAIL',
    then: Joi.string().email().required(),
    otherwise: Joi.string().uri({ scheme: ['https'] }).required(),
  }),
  filters: Joi.object({
    dealStage: Joi.string().allow(''),
    minAmount: Joi.number(),
  })
    .unknown(true)
    .default({}),
});

const eventPayload = Joi.object({
  tenantId: Joi.string().min(1).required(),
  dealId: Joi.string().min(1).required(),
  dealStage: Joi.string().min(1).required(),
  amount: Joi.number().required(),
  occurredAt: Joi.date().iso().required(),
});

const tenantQuery = Joi.object({
  tenantId: Joi.string().min(1).required(),
});

const notificationsQuery = Joi.object({
  tenantId: Joi.string().min(1).required(),
  limit: Joi.number().integer().min(1).max(200).default(50),
});

function failAction() {
  return (request, h, err) => {
    if (err.isJoi) {
      throw Boom.badRequest(err.message);
    }
    throw err;
  };
}

async function ingestEvent(pool, body, idempotencyKey, log) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (idempotencyKey) {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',
        [body.tenantId, idempotencyKey],
      );
      const existing = await client.query(
        'SELECT event_id FROM idempotency_keys WHERE tenant_id = $1 AND key = $2',
        [body.tenantId, idempotencyKey],
      );
      if (existing.rows.length > 0) {
        const eventId = existing.rows[0].event_id;
        const ev = await client.query('SELECT * FROM events WHERE id = $1', [eventId]);
        const n = await client.query(
          'SELECT * FROM notifications WHERE event_id = $1 ORDER BY created_at ASC',
          [eventId],
        );
        await client.query('COMMIT');
        return { replay: true, event: ev.rows[0], notifications: n.rows };
      }
    }

    const insEv = await client.query(
      `INSERT INTO events (tenant_id, deal_id, deal_stage, amount, occurred_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [body.tenantId, body.dealId, body.dealStage, body.amount, body.occurredAt],
    );
    const event = insEv.rows[0];

    if (idempotencyKey) {
      await client.query(
        'INSERT INTO idempotency_keys (tenant_id, key, event_id) VALUES ($1, $2, $3)',
        [body.tenantId, idempotencyKey, event.id],
      );
    }

    const subs = await client.query('SELECT * FROM subscriptions WHERE tenant_id = $1', [
      body.tenantId,
    ]);
    const matched = subs.rows.filter((s) =>
      subscriptionMatchesEvent({ ...s, filters: typeof s.filters === 'object' ? s.filters : {} }, body),
    );

    const notifRows = [];
    for (const s of matched) {
      const payloadSummary = {
        dealId: body.dealId,
        dealStage: body.dealStage,
        amount: body.amount,
        occurredAt: body.occurredAt,
      };
      const ni = await client.query(
        `INSERT INTO notifications (tenant_id, event_id, subscription_id, channel, destination, payload_summary, status)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'QUEUED') RETURNING *`,
        [body.tenantId, event.id, s.id, s.channel, s.destination, JSON.stringify(payloadSummary)],
      );
      notifRows.push(ni.rows[0]);
    }

    await client.query('COMMIT');

    for (const row of notifRows) {
      log.info({
        msg: 'notification_queued',
        eventId: event.id,
        subscriptionId: row.subscription_id,
        channel: row.channel,
        destinationLength: String(row.destination).length,
      });
    }

    return { replay: false, event: insEv.rows[0], notifications: notifRows };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    log.error({ msg: 'ingest_event_failed', err: e.message, stack: e.stack });
    throw e;
  } finally {
    client.release();
  }
}

export async function createServer({ config, pool, log }) {
  const server = Hapi.server({
    port: config.port,
    host: '0.0.0.0',
    routes: {
      validate: {
        options: { abortEarly: false },
        failAction: failAction(),
      },
      response: {
        failAction: 'log',
      },
    },
  });

  server.app.config = config;
  server.app.pool = pool;
  server.app.log = log;

  server.auth.scheme('api-key', () => ({
    authenticate(request, h) {
      const key = request.headers['x-api-key'];
      if (!key || key !== config.apiKey) {
        return h.unauthenticated(Boom.unauthorized('Invalid or missing x-api-key'));
      }
      return h.authenticated({ credentials: {} });
    },
  }));
  server.auth.strategy('api-key', 'api-key');

  server.ext('onRequest', (request, h) => {
    const rid = request.headers['x-request-id'] || randomUUID();
    request.app.requestId = rid;
    return h.continue;
  });

  server.events.on('response', (request) => {
    const res = request.response;
    const statusCode = res && 'statusCode' in res ? res.statusCode : undefined;
    log.info({
      msg: 'http_request',
      requestId: request.app.requestId,
      method: request.method,
      path: request.path,
      statusCode,
    });
  });

  server.route({
    method: 'GET',
    path: '/health',
    handler: () => ({ status: 'ok' }),
  });

  server.route({
    method: 'POST',
    path: '/v1/subscriptions',
    options: {
      auth: { strategy: 'api-key' },
      validate: {
        payload: subscriptionPayload,
      },
    },
    handler: async (request, h) => {
      const { tenantId, channel, destination, filters } = request.payload;
      const r = await pool.query(
        `INSERT INTO subscriptions (tenant_id, channel, destination, filters)
         VALUES ($1, $2, $3, $4::jsonb) RETURNING *`,
        [tenantId, channel, destination, JSON.stringify(filters)],
      );
      return h.response(subscriptionFromRow(r.rows[0])).code(201);
    },
  });

  server.route({
    method: 'GET',
    path: '/v1/subscriptions',
    options: {
      validate: {
        query: tenantQuery,
      },
    },
    handler: async (request) => {
      const { tenantId } = request.query;
      const r = await pool.query(
        'SELECT * FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at ASC',
        [tenantId],
      );
      return { items: r.rows.map(subscriptionFromRow) };
    },
  });

  server.route({
    method: 'POST',
    path: '/v1/events',
    options: {
      auth: { strategy: 'api-key' },
      validate: {
        payload: eventPayload,
      },
    },
    handler: async (request, h) => {
      const rawKey = request.headers['idempotency-key'];
      const idempotencyKey =
        rawKey != null && String(rawKey).trim() !== '' ? String(rawKey).trim() : null;
      const body = {
        ...request.payload,
        occurredAt: request.payload.occurredAt.toISOString(),
      };
      const result = await ingestEvent(pool, body, idempotencyKey, log);
      const event = eventFromRow(result.event);
      const notifications = result.notifications.map(notificationFromRow);
      const payload = { event, notifications, idempotentReplay: result.replay };
      return h.response(payload).code(200);
    },
  });

  server.route({
    method: 'GET',
    path: '/v1/notifications',
    options: {
      validate: {
        query: notificationsQuery,
      },
    },
    handler: async (request) => {
      const { tenantId, limit } = request.query;
      const r = await pool.query(
        `SELECT * FROM notifications WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantId, limit],
      );
      return { items: r.rows.map(notificationFromRow) };
    },
  });

  server.ext('onPreResponse', (request, h) => {
    const response = request.response;
    if (response && response.header) {
      response.header('x-request-id', request.app.requestId);
    }
    if (response && response.isBoom && response.output && response.output.payload) {
      const p = response.output.payload;
      if (p.error && response.data) {
        p.details = response.data;
      }
      delete p.validation;
      if (config.nodeEnv !== 'development' && p.stack) {
        delete p.stack;
      }
    }
    return h.continue;
  });

  return server;
}
