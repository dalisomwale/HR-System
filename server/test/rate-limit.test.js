import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestDb, resetData } from './helpers/db.js';
import { testApp, fixtureEmployee, signIn } from './helpers/app.js';

let db;
let app;
let entra;
beforeAll(async () => {
  db = createTestDb();
  ({ app, entra } = testApp(db));
  await resetData(db);
});
afterAll(() => db.destroy());

describe('API rate limit (D156)', () => {
  it('counts each signed-in person on their own, so one office address is not shared', async () => {
    const a = await signIn(app, entra, { oid: (await fixtureEmployee(db)).oid });
    const b = await signIn(app, entra, { oid: (await fixtureEmployee(db)).oid });
    // Both come from the same address. A uses up their allowance (signing in used one)...
    let last;
    for (let i = 0; i < 999; i += 1) last = await a.agent.get('/api/auth/me');
    expect(last.status).toBe(200);
    expect((await a.agent.get('/api/auth/me')).status).toBe(429);
    // ...and B, at the same address, carries on.
    expect((await b.agent.get('/api/auth/me')).status).toBe(200);
    // Anyone not signed in is still counted by address.
    expect((await request(app).get('/api/auth/status')).status).toBe(200);
  }, 120_000);
});
