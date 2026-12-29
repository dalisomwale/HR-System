import { Router } from 'express';
import { z } from 'zod';
import { auditContext, requirePerm } from '../../middleware/auth.js';
import { writeAudit } from '../audit/audit.service.js';
import { asyncHandler, idParam, pagination } from '../../utils/validation.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { APP_PREFIXES, notify, notificationSettings } from './notify.service.js';
import { HR_EVENTS, TEAM_EVENTS, notificationByKey, notificationSettingsFor } from './catalog.js';

const view = (n) => ({
  id: n.id,
  event: n.event_type,
  title: n.title,
  body: n.body,
  link: n.link_path,
  read: Boolean(n.read_at),
  createdAt: n.created_at,
});

/** Whether the person has the Department Manager section in the Leave menu (as in AppShell). */
const hasTeamSection = (u) => Boolean(u.isManager || u.isDelegate || u.roles?.includes('HR_ADMIN'));
/** Whether the person has Human Resource Dept › Notifications (they give final approval on leave). */
const hasHrSection = (u) => Boolean(u.perms?.includes('leave.approve_final'));
const APPS = Object.keys(APP_PREFIXES);
const OTHER_APP_PREFIXES = Object.values(APP_PREFIXES).flat();
// LIKE treats _ as a wildcard: escape it so FLOAT_ matches only FLOAT_.
const like = (prefix) => `${prefix.replace(/_/g, '\\_')}%`;

/**
 * The signed-in person's own notifications, listed where they belong (D147, D154):
 *   own          Leave › My Leaves: their leave notifications, less those listed below
 *   team         Leave › Department Manager: about their team
 *   hr           Leave › Human Resource Dept: requests for HR's final approval, overdue requests
 *   leave        every leave notification (the Leave Management tile on Applications)
 *   inventory, float, recruitment, performance   each application's own Notifications page
 * Someone without the Department Manager or HR section sees those under My Leaves instead, so
 * nothing is out of reach.
 */
export function notificationRoutes({ db }) {
  const router = Router();
  const mine = (req, scope = '') => {
    const q = db('notifications').where({ recipient_id: req.user.id });
    const leaveOnly = () =>
      q.where((w) => {
        for (const p of OTHER_APP_PREFIXES) w.whereRaw('event_type NOT LIKE ?', [like(p)]);
      });
    if (APPS.includes(scope)) {
      q.where((w) => {
        for (const p of APP_PREFIXES[scope]) w.orWhereRaw('event_type LIKE ?', [like(p)]);
      });
    } else if (scope === 'team') q.whereIn('event_type', TEAM_EVENTS);
    else if (scope === 'hr') q.whereIn('event_type', HR_EVENTS);
    else if (scope === 'leave') leaveOnly();
    else if (scope === 'own') {
      leaveOnly();
      if (hasTeamSection(req.user)) q.whereNotIn('event_type', TEAM_EVENTS);
      if (hasHrSection(req.user)) q.whereNotIn('event_type', HR_EVENTS);
    }
    return q;
  };
  const scopeOf = (req) =>
    z
      .enum(['team', 'own', 'hr', 'leave', ...APPS, ''])
      .catch('')
      .parse(req.query.scope ?? '');
  const unreadIn = async (req, scope) =>
    Number((await mine(req, scope).whereNull('read_at').count({ n: '*' }).first()).n);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const { page, pageSize, offset } = pagination(req.query, { defaultSize: 20, maxSize: 50 });
      const unreadOnly = req.query.unread === '1';
      const scope = scopeOf(req);
      const q = mine(req, scope).modify((x) => unreadOnly && x.whereNull('read_at'));
      const total = await q.clone().count({ n: '*' }).first();
      const rows = await q.orderBy('id', 'desc').limit(pageSize).offset(offset);
      res.json({
        items: rows.map(view),
        page,
        pageSize,
        total: Number(total.n),
        unread: await unreadIn(req, scope),
      });
    }),
  );

  router.get(
    '/unread-count',
    asyncHandler(async (req, res) => {
      // All, and split as each Notifications item in the menus shows them (D147, D148, D154).
      const out = {
        unread: await unreadIn(req),
        own: await unreadIn(req, 'own'),
        team: hasTeamSection(req.user) ? await unreadIn(req, 'team') : 0,
        hr: hasHrSection(req.user) ? await unreadIn(req, 'hr') : 0,
        leave: await unreadIn(req, 'leave'),
      };
      for (const app of APPS) out[app] = await unreadIn(req, app);
      res.set('Cache-Control', 'no-store').json(out);
    }),
  );

  router.post(
    '/:id/read',
    asyncHandler(async (req, res) => {
      const n = await mine(req)
        .where({ id: idParam(req) })
        .first('id', 'read_at');
      if (!n) throw notFound('Notification not found.');
      if (!n.read_at) await db('notifications').where({ id: n.id }).update({ read_at: db.fn.now() });
      res.json({ ok: true });
    }),
  );

  router.post(
    '/read-all',
    asyncHandler(async (req, res) => {
      const changed = await mine(req, scopeOf(req)).whereNull('read_at').update({ read_at: db.fn.now() });
      res.json({ marked: changed });
    }),
  );

  return router;
}

/** System Administrators: the email outbox, honest statuses, resend and a test message. */
export function adminEmailRoutes({ db, config }) {
  const router = Router();
  router.use(requirePerm('leave.emails'));

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const { page, pageSize, offset } = pagination(req.query, { defaultSize: 25, maxSize: 100 });
      const status = z
        .enum(['QUEUED', 'SENDING', 'ACCEPTED', 'FAILED', 'DEAD', 'PROBLEMS', ''])
        .catch('')
        .parse(req.query.status ?? '');
      const q = db('email_outbox').modify((x) => {
        if (status === 'PROBLEMS') x.whereIn('status', ['FAILED', 'DEAD']);
        else if (status) x.where({ status });
      });
      const total = await q.clone().count({ n: '*' }).first();
      const counts = await db('email_outbox').select('status').count({ n: '*' }).groupBy('status');
      const rows = await q
        .orderBy('id', 'desc')
        .limit(pageSize)
        .offset(offset)
        .select(
          'id',
          'to_address',
          'cc_addresses',
          'subject',
          'event_type',
          'status',
          'attempts',
          'next_attempt_at',
          'last_error',
          'accepted_at',
          'created_at',
        );
      res.json({
        transport: config.mail.transport,
        sender: config.mail.sender ?? null,
        counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
        items: rows.map((r) => ({
          id: r.id,
          to: r.to_address,
          cc: r.cc_addresses ?? null,
          subject: r.subject,
          event: r.event_type,
          status: r.status,
          attempts: r.attempts,
          nextAttemptAt: r.next_attempt_at,
          lastError: r.last_error,
          acceptedAt: r.accepted_at,
          createdAt: r.created_at,
        })),
        page,
        pageSize,
        total: Number(total.n),
      });
    }),
  );

  router.post(
    '/:id/resend',
    asyncHandler(async (req, res) => {
      const id = idParam(req);
      await db.transaction(async (trx) => {
        const m = await trx('email_outbox').where({ id }).forUpdate().first('id', 'status', 'to_address');
        if (!m) throw notFound('Email not found.');
        if (!['FAILED', 'DEAD'].includes(m.status)) throw conflict('Only failed emails can be resent.');
        await trx('email_outbox')
          .where({ id })
          .update({ status: 'QUEUED', attempts: 0, next_attempt_at: trx.fn.now(), last_error: null });
        await writeAudit(trx, {
          ...auditContext(req),
          action: 'EMAIL_RESEND',
          entityType: 'email',
          entityId: id,
          before: { status: m.status },
        });
      });
      res.json({ ok: true });
    }),
  );

  // Queue a test message to the administrator's own address, to check the mail setup.
  router.post(
    '/test',
    asyncHandler(async (req, res) => {
      if (!notificationSettings().emailEnabled) {
        throw badRequest('Email is switched off on this server (MAIL_TRANSPORT=disabled).');
      }
      const me = await db('employees').where({ id: req.user.id }).first('email');
      if (!me?.email) throw badRequest('Your employee record has no work email address.');
      await db.transaction(async (trx) => {
        await notify(trx, {
          recipients: [req.user.id],
          event: 'EMAIL_TEST',
          title: 'Test email queued',
          body: `A test message was queued to ${me.email}.`,
          link: '/admin/emails',
          email: {
            subject: 'Test message',
            heading: 'Email is working',
            intro: 'This test message confirms the leave system can send email through Microsoft 365.',
          },
        });
        await writeAudit(trx, { ...auditContext(req), action: 'EMAIL_TEST_QUEUED', entityType: 'email' });
      });
      res.status(201).json({ to: me.email });
    }),
  );

  return router;
}

/** The right that opens each application's Notification Settings (D113, D159). */
export const SETTINGS_PERMS = {
  leave: 'leave.notifications',
  inventory: 'admin.notifications',
  float: 'float.notifications',
  recruitment: 'recruitment.notifications',
  performance: 'performance.notifications',
};
const OPEN_TO_EVERYONE = new Set(['leave', 'recruitment', 'performance']);
const DIRECTORS = ['EXECUTIVE_DIRECTOR', 'MANAGING_DIRECTOR', 'ACCOUNTS_DIRECTOR'];

/**
 * Who has access to an application, for its list of people who get its emails (D159). Leave,
 * Recruitment and Performance are open to everyone; the Float System to those with a role in it;
 * the Inventory System to those with a role in it and, as in D105, managers, directors and the
 * IT, Accounts and Stores departments. The System Administrator has every application.
 */
export async function applicationMembers(db, app) {
  const active = db('employees').where({ status: 'ACTIVE' });
  if (OPEN_TO_EVERYONE.has(app)) return active.clone().pluck('id');
  const ids = new Set();
  const add = (list) => list.forEach((id) => ids.add(id));
  add(
    await db('access_users as u')
      .join('employees as e', 'e.id', 'u.employee_id')
      .where({ 'u.module': app, 'u.is_active': true, 'e.status': 'ACTIVE' })
      .pluck('e.id'),
  );
  const positions = app === 'inventory' ? ['HR_ADMIN', ...DIRECTORS, 'DEPARTMENT_MANAGER'] : ['HR_ADMIN'];
  add(
    await db('employee_roles as er')
      .join('roles as r', 'r.id', 'er.role_id')
      .join('employees as e', 'e.id', 'er.employee_id')
      .whereIn('r.code', positions)
      .where('e.status', 'ACTIVE')
      .pluck('e.id'),
  );
  if (app === 'inventory') {
    add(
      await active
        .clone()
        .whereIn(
          'id',
          db('employees')
            .where({ status: 'ACTIVE' })
            .whereNotNull('line_manager_id')
            .select('line_manager_id'),
        )
        .pluck('id'),
    );
    add(
      await active
        .clone()
        .whereIn('department_id', db('requisition_departments').select('department_id'))
        .pluck('id'),
    );
  }
  return [...ids];
}

/** Everyone active, for choosing who is copied; with whether they use the application and get its emails. */
async function peopleFor(db, app) {
  const members = new Set(await applicationMembers(db, app));
  const off = new Set(await db('email_optouts').where({ module: app }).pluck('employee_id'));
  const rows = await db('employees as e')
    .leftJoin('departments as d', 'd.id', 'e.department_id')
    .where('e.status', 'ACTIVE')
    .orderBy(['e.first_name', 'e.last_name'])
    .select('e.id', 'e.first_name', 'e.last_name', 'e.job_title', 'e.email', 'd.name as department');
  return rows.map((r) => ({
    id: r.id,
    name: `${r.first_name} ${r.last_name}`,
    jobTitle: r.job_title ?? null,
    department: r.department ?? null,
    hasEmail: Boolean(r.email),
    member: members.has(r.id),
    emailsOn: !off.has(r.id),
  }));
}

/**
 * An application's Notification Settings (D113, D159): which notifications are sent and emailed,
 * who is copied on each email, and which of the application's users get its emails.
 */
export function notificationSettingsRoutes({ db, app = 'leave' }) {
  const router = Router();
  const page = async (x = db) => ({
    app,
    emailEnabled: notificationSettings().emailEnabled,
    groups: await notificationSettingsFor(x, app),
    people: await peopleFor(x, app),
  });
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json(await page());
    }),
  );

  const settingsSchema = z.object({
    items: z
      .array(
        z.object({
          key: z.string().max(60),
          inApp: z.boolean(),
          email: z.boolean(),
          copies: z.array(z.number().int().positive()).max(50).optional(),
        }),
      )
      .max(100),
  });
  router.put(
    '/',
    asyncHandler(async (req, res) => {
      const { items } = settingsSchema.parse(req.body);
      for (const i of items) {
        if (notificationByKey(i.key)?.app !== app) {
          throw badRequest('One of the notifications no longer exists.');
        }
      }
      const wanted = [...new Set(items.flatMap((i) => i.copies ?? []))];
      if (wanted.length) {
        const found = await db('employees').whereIn('id', wanted).where({ status: 'ACTIVE' }).pluck('id');
        if (found.length !== wanted.length)
          throw badRequest('Someone chosen to be copied is not an active employee.');
      }
      await db.transaction(async (trx) => {
        const before = await notificationSettingsFor(trx, app);
        const was = new Map(before.flatMap((g) => g.items).map((i) => [i.key, i]));
        const changed = [];
        for (const i of items) {
          const n = notificationByKey(i.key);
          const inApp = Boolean(n.required) || i.inApp;
          const email = inApp && i.email;
          const old = was.get(i.key);
          const oldCopies = old.copies.map((c) => c.id).sort((a, b) => a - b);
          const copies = i.copies ? [...new Set(i.copies)].sort((a, b) => a - b) : oldCopies;
          const copiesChanged = JSON.stringify(copies) !== JSON.stringify(oldCopies);
          if (old.inApp === inApp && old.email === email && !copiesChanged) continue;
          changed.push({
            notification: n.label,
            before: { sent: old.inApp, emailed: old.email, copied: old.copies.map((c) => c.name) },
            after: { sent: inApp, emailed: email, copied: copies },
          });
          await trx('notification_settings')
            .insert({
              notification_key: i.key,
              in_app: inApp,
              email,
              updated_by: req.user.id,
              updated_at: trx.fn.now(),
            })
            .onConflict('notification_key')
            .merge();
          if (copiesChanged) {
            await trx('notification_copies').where({ notification_key: i.key }).del();
            if (copies.length) {
              await trx('notification_copies').insert(
                copies.map((employeeId) => ({
                  notification_key: i.key,
                  employee_id: employeeId,
                  created_by: req.user.id,
                })),
              );
            }
          }
        }
        if (changed.length) {
          // Names of those copied, for the audit trail.
          const ids = [...new Set(changed.flatMap((c) => c.after.copied))];
          const names = new Map(
            (await trx('employees').whereIn('id', ids).select('id', 'first_name', 'last_name')).map((e) => [
              e.id,
              `${e.first_name} ${e.last_name}`,
            ]),
          );
          for (const c of changed) c.after.copied = c.after.copied.map((id) => names.get(id) ?? String(id));
          await writeAudit(trx, {
            ...auditContext(req),
            action: 'NOTIFICATION_SETTINGS_UPDATED',
            entityType: 'system_setting',
            entityId: `${app}_notifications`,
            before: Object.fromEntries(changed.map((c) => [c.notification, c.before])),
            after: Object.fromEntries(changed.map((c) => [c.notification, c.after])),
          });
        }
      });
      res.json(await page());
    }),
  );

  // Emails on or off for one person in this application (D159). Off: they still get the
  // application's notifications in the system, but no emails from it.
  const personSchema = z.object({ emailsOn: z.boolean() });
  router.put(
    '/people/:id',
    asyncHandler(async (req, res) => {
      const id = idParam(req);
      const { emailsOn } = personSchema.parse(req.body);
      const e = await db('employees').where({ id, status: 'ACTIVE' }).first('id', 'first_name', 'last_name');
      if (!e) throw notFound('Employee not found.');
      if (!(await applicationMembers(db, app)).includes(id)) {
        throw badRequest('This person does not use this application.');
      }
      await db.transaction(async (trx) => {
        const was = !(await trx('email_optouts').where({ module: app, employee_id: id }).first());
        if (was === emailsOn) return;
        if (emailsOn) await trx('email_optouts').where({ module: app, employee_id: id }).del();
        else await trx('email_optouts').insert({ module: app, employee_id: id, created_by: req.user.id });
        await writeAudit(trx, {
          ...auditContext(req),
          action: emailsOn ? 'EMAILS_SWITCHED_ON' : 'EMAILS_SWITCHED_OFF',
          entityType: 'employee',
          entityId: id,
          before: { application: app, emails: was ? 'on' : 'off' },
          after: {
            application: app,
            emails: emailsOn ? 'on' : 'off',
            name: `${e.first_name} ${e.last_name}`,
          },
        });
      });
      res.json({ id, emailsOn });
    }),
  );

  return router;
}

/** Every application's Notification Settings, each behind its own right (D159). */
export function appNotificationSettingsRoutes(deps) {
  const router = Router();
  for (const [app, perm] of Object.entries(SETTINGS_PERMS)) {
    router.use(`/${app}`, requirePerm(perm), notificationSettingsRoutes({ ...deps, app }));
  }
  return router;
}
