import { checkUser } from '@server/middleware/auth';
import { setupTestDb } from '@server/test/db';
import cookieParser from 'cookie-parser';
import express from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import session from 'express-session';
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import request from 'supertest';
import { createNoahRuntimeRouter, isNoahRuntimePath } from './noahRuntime';

setupTestDb();

test('only the two custom runtime namespaces bypass upstream schema validation', () => {
  for (const url of [
    '/api/v1/parties',
    '/api/v1/parties/id/chat',
    '/api/v1/device-pairing/start',
  ]) {
    assert.equal(isNoahRuntimePath(url), true);
  }
  for (const url of [
    '/api/v1/parties-other',
    '/api/v1/device-pairing-extra',
    '/api/v1/auth/local',
    '/api/v1/admin-tools/authorize',
  ]) {
    assert.equal(isNoahRuntimePath(url), false);
  }
});

test('runtime routers can pair a device and protect party routes with real session and schema middleware', async (t) => {
  const origin = 'https://fixture.example';
  const before = process.env.NOAH_PAIRING_ORIGIN;
  process.env.NOAH_PAIRING_ORIGIN = origin;
  t.after(() => {
    if (before === undefined) delete process.env.NOAH_PAIRING_ORIGIN;
    else process.env.NOAH_PAIRING_ORIGIN = before;
  });
  const app = express();
  app.use(
    express.json(),
    cookieParser(),
    session({
      secret: 'fixture-secret',
      resave: false,
      saveUninitialized: false,
    })
  );
  app.post('/fixture-login', (req, res) => {
    req.session.userId = 1;
    res.sendStatus(204);
  });
  app.use(checkUser);
  app.get('/fixture-user', (req, res) => res.json({ id: req.user?.id }));
  app.use(
    OpenApiValidator.middleware({
      apiSpec: path.resolve('seerr-api.yml'),
      validateRequests: true,
      ignorePaths: isNoahRuntimePath,
    })
  );
  app.use(
    '/api/v1',
    createNoahRuntimeRouter({ sessionSecret: 'fixture-pairing-secret' })
  );

  const prefix = '/api/v1/device-pairing';
  const host = request.agent(app);
  const device = request.agent(app);
  const pairing = await device
    .post(prefix + '/start')
    .send({ deviceName: 'Fixture TV' });
  assert.equal(pairing.status, 201);
  assert.equal(new URL(pairing.body.approvalUrl).origin, origin);
  assert.equal(
    (await device.get(prefix + '/qr').query({ code: pairing.body.code }))
      .status,
    200
  );
  assert.equal(
    (await device.post(prefix + '/inspect').send({ code: pairing.body.code }))
      .status,
    401
  );
  await host.post('/fixture-login').expect(204);
  await host
    .post(prefix + '/inspect')
    .send({ code: pairing.body.code })
    .expect(200);
  await host
    .post(prefix + '/approve')
    .set('Origin', origin)
    .send({ code: pairing.body.code })
    .expect(200);
  await device
    .post(prefix + '/poll')
    .send({ deviceSecret: pairing.body.deviceSecret })
    .expect(200, { status: 'authenticated' });
  await device.get('/fixture-user').expect(200, { id: 1 });
  await request(app).get('/api/v1/parties').expect(401);
  await host.get('/api/v1/parties').expect(200, { results: [] });
  await host
    .post('/api/v1/parties')
    .send({ itemId: 'a'.repeat(32) })
    .expect(409);
});

test('pairing preserves the production origin when the override is absent', async (t) => {
  const before = process.env.NOAH_PAIRING_ORIGIN;
  delete process.env.NOAH_PAIRING_ORIGIN;
  t.after(() => {
    if (before !== undefined) process.env.NOAH_PAIRING_ORIGIN = before;
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1',
    createNoahRuntimeRouter({ sessionSecret: 'fixture-secret' })
  );
  const response = await request(app)
    .post('/api/v1/device-pairing/start')
    .send({ deviceName: 'Fixture browser' });
  assert.equal(response.status, 201);
  assert.equal(
    new URL(response.body.approvalUrl).origin,
    'https://stream.noah-work.com'
  );
});
