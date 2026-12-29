import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pino from 'pino';
import request from 'supertest';
import express from 'express';
import { errorHandler } from '../src/middleware/error-handler.js';
import { createApp } from '../src/app.js';
import { getConfig } from '../src/config/env.js';
import { createTestDb } from './helpers/db.js';

let db;
let app;
beforeAll(() => {
  db = createTestDb();
  app = createApp({ config: getConfig(), db, logger: pino({ level: 'silent' }) });
});
afterAll(() => db.destroy());

describe('API foundation', () => {
  it('reports health without exposing configuration', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', database: 'reachable' });
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('does not reveal which API routes exist to anonymous callers', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('answers an address that cannot be decoded with 400, not a server error (D156)', async () => {
    // In production the page route ('*') decodes the address; scanners send ones like /%c0.
    const pages = express();
    pages.get('*', (req, res) => res.send(req.params[0]));
    pages.use(errorHandler);
    const res = await request(pages).get('/%c0');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('returns 503 when the database is unreachable', async () => {
    const brokenDb = { raw: () => Promise.reject(new Error('down')) };
    const brokenApp = createApp({ config: getConfig(), db: brokenDb, logger: pino({ level: 'silent' }) });
    const res = await request(brokenApp).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body.database).toBe('unreachable');
  });
});
