import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import session from 'express-session';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { csrfProtection, loadCurrentUser, requireAuth } from './middleware/auth.js';
import { KnexSessionStore } from './modules/auth/session-store.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { adminRoutes } from './modules/admin/index.js';
import { profileRoutes } from './modules/profile/profile.routes.js';
import { leaveRoutes, approvalRoutes, hrRoutes } from './modules/leave/leave.routes.js';
import { delegationRoutes } from './modules/delegations/delegations.routes.js';
import { documentRoutes } from './modules/documents/documents.routes.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import { peopleRoutes } from './modules/people/people.routes.js';
import {
  appNotificationSettingsRoutes,
  notificationRoutes,
} from './modules/notifications/notifications.routes.js';
import { configureNotifications } from './modules/notifications/notify.service.js';
import { reportRoutes } from './modules/reports/reports.routes.js';
import { loadRequisitionContext, need } from './modules/requisitions/access.js';
import { requisitionRoutes } from './modules/requisitions/requisitions.routes.js';
import { stockRoutes } from './modules/requisitions/stock.routes.js';
import { inventoryAdminRoutes } from './modules/requisitions/inventory-admin.routes.js';
import { accessRoutes } from './modules/access/access.routes.js';
import { recruitmentRoutes } from './modules/recruitment/recruitment.routes.js';
import { performanceRoutes } from './modules/performance/performance.routes.js';
import { floatGate, floatRoutes } from './modules/float/float.routes.js';
import { idempotency } from './middleware/idempotency.js';
import { AppError } from './utils/errors.js';
import { REPO_ROOT } from './config/env.js';

/**
 * Build the Express application. Dependencies are passed in so tests can use the test
 * database, a silent logger and a stand-in for Microsoft's servers.
 */
export function createApp({ config, db, logger, entra = null, sessionStore }) {
  const app = express();
  app.disable('x-powered-by');
  // Links in emails open the client: the API's own address in production, Vite in development.
  configureNotifications({
    emailEnabled: config.mail.transport !== 'disabled',
    appUrl: config.isProduction ? config.appBaseUrl : config.clientOrigin,
  });
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming)
            ? incoming
            : crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      // One short line per request: no headers, cookies or query values in the logs.
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, path: (req.originalUrl ?? req.url)?.split('?')[0] }),
        res: (res) => ({ status: res.statusCode }),
      },
      customSuccessMessage: (req, res, ms) =>
        `${req.method} ${(req.originalUrl ?? req.url)?.split('?')[0]} ${res.statusCode} ${Math.round(ms)}ms`,
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'"],
          'img-src': ["'self'", 'data:'],
          'connect-src': ["'self'"],
          'frame-ancestors': ["'none'"],
          'form-action': ["'self'", 'https://login.microsoftonline.com'],
          'upgrade-insecure-requests': config.isProduction ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      hsts: config.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
    }),
  );

  // Liveness and database reachability. Reports nothing about configuration or data.
  app.get('/api/health', async (req, res) => {
    try {
      await db.raw('SELECT 1');
      res.set('Cache-Control', 'no-store').json({ status: 'ok', database: 'reachable' });
    } catch (err) {
      req.log.error({ err }, 'Health check: database unreachable');
      res.status(503).set('Cache-Control', 'no-store').json({ status: 'degraded', database: 'unreachable' });
    }
  });

  // Small JSON bodies everywhere except the employee import, which parses its own (2 MB).
  const smallJson = express.json({ limit: '100kb' });
  // A leave request carries its Excel handover sheet (D99), so it may be larger.
  const requestJson = express.json({ limit: '8mb' });
  const carriesSheet = (p) =>
    p === '/api/leave/requests' || /^\/api\/leave\/requests\/\d+\/resubmit$/.test(p);
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/admin/employees/import/')) return next();
    return (carriesSheet(req.path) ? requestJson : smallJson)(req, res, next);
  });

  app.use(
    session({
      name: config.session.cookieName,
      secret: config.session.secret,
      store: sessionStore ?? new KnexSessionStore(db),
      resave: false,
      saveUninitialized: false,
      rolling: true, // each request extends the idle timeout
      cookie: {
        httpOnly: true,
        secure: config.session.cookieSecure,
        sameSite: 'lax',
        path: '/',
        maxAge: config.session.idleMinutes * 60 * 1000,
      },
    }),
  );
  app.use(loadCurrentUser({ db, config }));

  // API_RATE_LIMIT (1,000) calls per 15 minutes for each signed-in person; anyone not signed in is counted
  // by address. Everyone in one office shares one public address, so counting by address alone
  // ran out for the whole office at once (D156).
  app.use(
    '/api',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: config.apiRateLimit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => (req.user ? `user-${req.user.id}` : ipKeyGenerator(req.ip)),
      handler: (req, res, next) =>
        next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Wait a few minutes and try again.')),
    }),
  );

  const deps = { db, config, logger, entra };
  app.use('/api/auth', authRoutes(deps));

  // Everything below needs a signed-in user and a CSRF token for changes.
  app.use('/api', requireAuth, csrfProtection, idempotency({ db }));
  app.use('/api/me/profile', profileRoutes(deps));
  app.use('/api/admin', adminRoutes(deps));
  // Users, Roles and Audit trail of every module (D108).
  app.use('/api/access', accessRoutes(deps));
  app.use('/api/leave', leaveRoutes(deps));
  app.use('/api/approvals', approvalRoutes(deps));
  app.use('/api/hr', hrRoutes(deps));
  app.use('/api/delegations', delegationRoutes(deps));
  app.use('/api/documents', documentRoutes(deps));
  // Requisitions and stock (D105), brought in from the Altus inventory system.
  app.use('/api/requisitions', loadRequisitionContext(deps), requisitionRoutes(deps));
  app.use(
    '/api/stock',
    loadRequisitionContext(deps),
    need((c) => c.canOpen, 'You do not have access to Requisitions.'),
    stockRoutes(deps),
  );
  // The Float system (D117, D126): AMS cash and float, its own module.
  app.use('/api/float', floatGate, floatRoutes(deps));
  // The inventory's Users, Roles and Suppliers (D107).
  app.use(
    '/api/inventory',
    loadRequisitionContext(deps),
    need((c) => c.canOpen, 'You do not have access to the inventory system.'),
    inventoryAdminRoutes(deps),
  );
  app.use('/api/dashboard', dashboardRoutes(deps));
  app.use('/api/people', peopleRoutes(deps));
  app.use('/api/notifications', notificationRoutes(deps));
  // Each application's Notification Settings (D159).
  app.use('/api/notification-settings', appNotificationSettingsRoutes(deps));
  app.use('/api/reports', reportRoutes(deps));
  // Recruitment management (D114).
  app.use('/api/recruitment', recruitmentRoutes(deps));
  // Performance management (D115).
  app.use('/api/performance', performanceRoutes(deps));

  app.use('/api', notFoundHandler);

  // In production the built client is served by the API so both share one origin.
  const clientDist = path.join(REPO_ROOT, 'client', 'dist');
  if (config.isProduction && fs.existsSync(path.join(clientDist, 'index.html'))) {
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
    // Page addresses get the app; anything that looks like a file (/.env, /wp-login.php,
    // a missing asset) gets a plain 404, so scanners on the internet get nothing back (D82).
    app.get('*', (req, res) => {
      const last = req.path.split('/').pop();
      if (req.path.split('/').some((seg) => seg.startsWith('.')) || last.includes('.')) {
        return res.status(404).type('text/plain').send('Not found');
      }
      return res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
