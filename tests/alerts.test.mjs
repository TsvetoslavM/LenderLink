import 'dotenv/config';
import { expect } from 'chai';
import supertest from 'supertest';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db.mjs';
import { createLogger } from '../src/logger.mjs';
import { createServer } from '../src/server.mjs';

const databaseUrl = process.env.DATABASE_URL;
const apiKey = process.env.API_KEY || 'test-api-key';

describe('Alerts service', function () {
  if (!databaseUrl) {
    it.skip('requires DATABASE_URL', () => {});
    return;
  }

  let pool;
  let server;
  let request;

  before(async function () {
    pool = createPool(databaseUrl);
    const config = {
      port: 0,
      databaseUrl,
      apiKey,
      logLevel: 'error',
      nodeEnv: 'test',
    };
    const log = createLogger('error');
    server = await createServer({ config, pool, log });
    await server.initialize();
    request = supertest(server.listener);
  });

  after(async function () {
    if (server) await server.stop();
    if (pool) await pool.end();
  });

  it('GET /health returns ok', async function () {
    const res = await request.get('/health').expect(200);
    expect(res.body).to.deep.equal({ status: 'ok' });
  });

  it('rejects mutating routes without api key', async function () {
    await request.post('/v1/subscriptions').send({}).expect(401);
  });

  it('creates subscription and lists by tenant', async function () {
    const tenantId = `t-${randomUUID()}`;
    const create = await request
      .post('/v1/subscriptions')
      .set('x-api-key', apiKey)
      .send({
        tenantId,
        channel: 'EMAIL',
        destination: 'ops@example.com',
        filters: { dealStage: 'WON', minAmount: 1000, productLine: 'CREDIT' },
      })
      .expect(201);
    expect(create.body.subscriptionId).to.be.a('string');
    expect(create.body.tenantId).to.equal(tenantId);
    expect(create.body.filters.productLine).to.equal('CREDIT');

    const list = await request.get('/v1/subscriptions').query({ tenantId }).expect(200);
    expect(list.body.items).to.have.length(1);
    expect(list.body.items[0].channel).to.equal('EMAIL');
  });

  it('ingests event, matches subscription, idempotency replay', async function () {
    const tenantId = `t-${randomUUID()}`;
    await request
      .post('/v1/subscriptions')
      .set('x-api-key', apiKey)
      .send({
        tenantId,
        channel: 'EMAIL',
        destination: 'match@example.com',
        filters: { dealStage: 'NEGOTIATION', minAmount: 500 },
      })
      .expect(201);

    const occurredAt = new Date().toISOString();
    const idem = `idem-${randomUUID()}`;
    const payload = {
      tenantId,
      dealId: 'd-1',
      dealStage: 'NEGOTIATION',
      amount: 600,
      occurredAt,
    };

    const first = await request
      .post('/v1/events')
      .set('x-api-key', apiKey)
      .set('Idempotency-Key', idem)
      .send(payload)
      .expect(200);
    expect(first.body.idempotentReplay).to.equal(false);
    expect(first.body.notifications).to.have.length(1);

    const second = await request
      .post('/v1/events')
      .set('x-api-key', apiKey)
      .set('Idempotency-Key', idem)
      .send({ ...payload, amount: 9999 })
      .expect(200);
    expect(second.body.idempotentReplay).to.equal(true);
    expect(second.body.notifications).to.have.length(1);
    expect(Number(second.body.event.amount)).to.equal(600);

    const notif = await request.get('/v1/notifications').query({ tenantId, limit: 10 }).expect(200);
    expect(notif.body.items.length).to.be.at.least(1);
    expect(notif.body.items[0].status).to.equal('QUEUED');
  });
});
