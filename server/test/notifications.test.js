import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createTestDb, resetData } from './helpers/db.js';
import { testApp, fixtureEmployee, signIn, TENANT, HANDOVER } from './helpers/app.js';
import { todayInLusaka } from '../src/utils/dates.js';
import { addDays } from '../src/modules/leave/calendar.js';
import { notify } from '../src/modules/notifications/notify.service.js';
import { processOutbox } from '../src/modules/notifications/email-worker.js';
import {
  escalateOverdue,
  remindBackToWork,
  remindDocumentsDue,
  remindLeaveStarting,
  remindUndecidedBeforeStart,
} from '../src/modules/notifications/reminders.js';
import { renderEmail, buildMime } from '../src/modules/notifications/mail-template.js';

let db;
let app;
let entra;

beforeAll(() => {
  db = createTestDb();
  ({ app, entra } = testApp(db, {
    MAIL_TRANSPORT: 'graph',
    MAIL_SENDER_ADDRESS: 'leave@example.test',
    GRAPH_MAIL_CLIENT_ID: 'mail-client',
    GRAPH_MAIL_CLIENT_SECRET: 'mail-secret',
  }));
});
afterAll(() => db.destroy());

const as = (s) => ({
  get: (p) => s.agent.get(p),
  post: (p, body) =>
    s.agent
      .post(p)
      .set('X-CSRF-Token', s.csrf)
      .send(body ?? {}),
  put: (p, body) =>
    s.agent
      .put(p)
      .set('X-CSRF-Token', s.csrf)
      .send(body ?? {}),
});

let ids;
let hr;
let hr2;
let admin;
let boss;
let mgr;
let emp;

async function login(e) {
  return { ...(await signIn(app, entra, { oid: e.oid })), id: e.id };
}

beforeEach(async () => {
  await resetData(db);
  await db('leave_types').whereIn('code', ['ANNUAL', 'SICK']).update({ is_active: true });
  ids = Object.fromEntries(
    (await db('leave_types').whereIn('code', ['ANNUAL', 'SICK']).select('id', 'code')).map((t) => [
      t.code,
      t.id,
    ]),
  );
  const hrE = await fixtureEmployee(db, { roles: ['HR_OFFICER'], first_name: 'Hana' });
  const hr2E = await fixtureEmployee(db, { roles: ['HR_OFFICER'], first_name: 'Hugo' });
  const adminE = await fixtureEmployee(db, { roles: ['HR_ADMIN'], first_name: 'Ada' });
  const bossE = await fixtureEmployee(db, { first_name: 'Bola' });
  const mgrE = await fixtureEmployee(db, { first_name: 'Mona', managerId: bossE.id });
  const empE = await fixtureEmployee(db, { first_name: 'Ezra', managerId: mgrE.id });
  const s = [];
  for (const e of [hrE, hr2E, adminE, bossE, mgrE, empE]) s.push(await login(e));
  [hr, hr2, admin, boss, mgr, emp] = s;
  await db('balance_ledger').insert({
    employee_id: emp.id,
    leave_type_id: ids.ANNUAL,
    leave_year: 2027,
    amount: 10,
    entry_type: 'OPENING',
    source_type: 'OPENING',
    reason: 'Test opening balance',
  });
});

const notes = (recipientId) => db('notifications').where({ recipient_id: recipientId }).orderBy('id');
const mails = (recipientId) => db('email_outbox').where({ recipient_id: recipientId }).orderBy('id');

async function submitAnnual() {
  const res = await as(emp).post('/api/leave/requests', {
    leaveTypeId: ids.ANNUAL,
    startDate: '2027-03-01',
    endDate: '2027-03-05',
    handoverSheet: HANDOVER,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

describe('workflow notifications', () => {
  it('tells the manager to review, and confirms to the employee in the system and by email', async () => {
    const r = await submitAnnual();
    const [m] = await notes(mgr.id);
    expect(m).toMatchObject({ event_type: 'LEAVE_AWAITING_MANAGER', link_path: `/leave/requests/${r.id}` });
    const [mail] = await mails(mgr.id);
    expect(mail).toMatchObject({ status: 'QUEUED', subject: expect.stringContaining(r.reference) });
    expect(mail.body_text).toContain('Annual leave');
    expect(mail.body_text).toContain('http://localhost:5173/leave/requests/');
    expect(await notes(emp.id)).toHaveLength(1);
    const [confirm] = await mails(emp.id);
    expect(confirm).toMatchObject({ event_type: 'LEAVE_SUBMITTED' });
    expect(confirm.body_text).toContain('Your manager will review it and we will update you shortly.');
  });

  it('never names a confidential leave type or includes the reason in an email', async () => {
    await as(emp).post('/api/leave/requests', {
      leaveTypeId: ids.SICK,
      handoverSheet: HANDOVER,
      startDate: '2027-03-01',
      endDate: '2027-03-02',
      reason: 'Private medical detail',
    });
    const [mail] = await mails(mgr.id);
    expect(mail.body_text).toContain('Leave (details in the system)');
    expect(mail.body_text + mail.body_html).not.toMatch(/Sick|Private medical detail/);
  });

  it('moves through the stages: HR is told after the manager, the employee after each decision', async () => {
    const r = await submitAnnual();
    await as(mgr).post(`/api/approvals/requests/${r.id}/manager`, { action: 'APPROVE' });
    expect((await mails(emp.id)).map((m) => m.event_type)).toEqual([
      'LEAVE_SUBMITTED',
      'LEAVE_MANAGER_APPROVED',
    ]);
    for (const h of [hr, hr2]) {
      expect((await notes(h.id)).map((n) => n.event_type)).toEqual(['LEAVE_AWAITING_HR']);
    }
    // The manager does not hear about their own approval.
    expect((await notes(mgr.id)).map((n) => n.event_type)).toEqual(['LEAVE_AWAITING_MANAGER']);

    await as(hr).post(`/api/approvals/requests/${r.id}/hr`, { action: 'APPROVE' });
    expect((await mails(emp.id)).map((m) => m.event_type)).toEqual([
      'LEAVE_SUBMITTED',
      'LEAVE_MANAGER_APPROVED',
      'LEAVE_HR_APPROVED',
    ]);
    expect((await notes(mgr.id)).at(-1).event_type).toBe('LEAVE_HR_APPROVED_FYI');
    expect(await notes(hr.id)).toHaveLength(1); // nothing for their own decision
  });

  it('writes nothing when the change is rolled back', async () => {
    await expect(
      db.transaction(async (trx) => {
        await notify(trx, {
          recipients: [mgr.id],
          event: 'X',
          title: 'Should vanish',
          email: { intro: 'x' },
        });
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await notes(mgr.id)).toHaveLength(0);
    expect(await mails(mgr.id)).toHaveLength(0);

    const bad = await as(emp).post('/api/leave/requests', {
      leaveTypeId: ids.ANNUAL,
      startDate: '2027-03-01',
      endDate: '2027-03-31',
      handoverSheet: HANDOVER,
    });
    expect(bad.status).toBe(400);
    expect(await db('notifications').count({ n: '*' }).first()).toEqual({ n: 0 });
  });

  it('sends no request to System Administrators when a sign-in has no employee record', async () => {
    for (let i = 0; i < 2; i += 1) {
      await signIn(app, entra, {
        oid: '99999999-0000-0000-0000-000000000001',
        name: 'New Person',
        tid: TENANT,
      });
    }
    expect(await notes(admin.id)).toHaveLength(0);
  });
});

describe('notification list', () => {
  it('lists, counts and marks as read only the user’s own notifications', async () => {
    await submitAnnual();
    let res = await as(mgr).get('/api/notifications');
    expect(res.body).toMatchObject({ unread: 1, total: 1 });
    const id = res.body.items[0].id;
    expect((await as(emp).post(`/api/notifications/${id}/read`)).status).toBe(404);
    expect((await as(mgr).post(`/api/notifications/${id}/read`)).status).toBe(200);
    res = await as(mgr).get('/api/notifications/unread-count');
    expect(res.body.unread).toBe(0);
    expect((await as(emp).post('/api/notifications/read-all')).body.marked).toBe(1);
  });
});

describe('team notifications apart from their own (D147)', () => {
  it('lists a manager’s team notifications under team and their own leave under own', async () => {
    await submitAnnual();
    await notify(db, { recipients: [mgr.id], event: 'BALANCE_ADJUSTED', title: 'Your balance changed' });
    const team = (await as(mgr).get('/api/notifications?scope=team')).body;
    expect(team.items.map((n) => n.event)).toEqual(['LEAVE_AWAITING_MANAGER']);
    expect(team.unread).toBe(1);
    const own = (await as(mgr).get('/api/notifications?scope=own')).body;
    expect(own.items.map((n) => n.event)).toEqual(['BALANCE_ADJUSTED']);
    expect((await as(mgr).get('/api/notifications/unread-count')).body).toMatchObject({
      unread: 2,
      own: 1,
      team: 1,
      leave: 2,
    });

    // Mark all as read on one page leaves the other alone.
    expect((await as(mgr).post('/api/notifications/read-all?scope=team')).body.marked).toBe(1);
    expect((await as(mgr).get('/api/notifications/unread-count')).body).toMatchObject({
      unread: 1,
      own: 1,
      team: 0,
      leave: 1,
    });
  });

  it('keeps everything under own for someone without the Department Manager section', async () => {
    await notify(db, { recipients: [emp.id], event: 'TEAM_LEAVE_STARTS', title: 'Old team notice' });
    expect((await as(emp).get('/api/notifications?scope=own')).body.total).toBe(1);
    expect((await as(emp).get('/api/notifications/unread-count')).body).toMatchObject({
      unread: 1,
      own: 1,
      team: 0,
      leave: 1,
    });
  });

  it('counts only leave notifications for the Leave Management tile (D148)', async () => {
    await submitAnnual();
    await notify(db, {
      recipients: [mgr.id],
      event: 'REQUISITION_DIRECTOR',
      title: 'A requisition to approve',
    });
    expect((await as(mgr).get('/api/notifications/unread-count')).body).toMatchObject({
      unread: 2,
      leave: 1,
    });
  });

  it('lists HR’s approvals under HR and each application’s notifications on its own page (D154)', async () => {
    await submitAnnual();
    await as(mgr).post(`/api/approvals/requests/${(await db('leave_requests').first('id')).id}/manager`, {
      action: 'APPROVE',
    });
    for (const event of [
      'REQUISITION_DIRECTOR',
      'FLOAT_LOW',
      'HIRING_REQUEST_TO_APPROVE',
      'APPRAISAL_TO_SIGN_OFF',
    ]) {
      await notify(db, { recipients: [hr.id], event, title: event });
    }
    const counts = (await as(hr).get('/api/notifications/unread-count')).body;
    expect(counts).toMatchObject({
      unread: 5,
      hr: 1,
      own: 0,
      leave: 1,
      inventory: 1,
      float: 1,
      recruitment: 1,
      performance: 1,
    });
    const list = async (scope) =>
      (await as(hr).get(`/api/notifications?scope=${scope}`)).body.items.map((n) => n.event);
    expect(await list('hr')).toEqual(['LEAVE_AWAITING_HR']);
    expect(await list('float')).toEqual(['FLOAT_LOW']);
    expect(await list('own')).toEqual([]);
    // Marking one application's notifications as read leaves the others alone.
    await as(hr).post('/api/notifications/read-all?scope=inventory');
    expect((await as(hr).get('/api/notifications/unread-count')).body).toMatchObject({
      inventory: 0,
      float: 1,
      hr: 1,
    });
  });

  it('lists HR’s own undecided and withdrawn alerts under HR, not with a manager’s (D157)', async () => {
    const r = await submitAnnual();
    await as(mgr).post(`/api/approvals/requests/${r.id}/manager`, { action: 'APPROVE' });
    // At HR: the day before it starts HR is chased, and the withdrawal is told to HR.
    expect(await remindUndecidedBeforeStart(db, '2027-02-26')).toBe(1);
    expect(await remindUndecidedBeforeStart(db, '2027-02-27')).toBe(0); // only once
    expect((await as(emp).post(`/api/leave/requests/${r.id}/withdraw`)).body.status).toBe('WITHDRAWN');
    const list = async (scope) =>
      (await as(hr).get(`/api/notifications?scope=${scope}`)).body.items.map((n) => n.event);
    expect(await list('hr')).toEqual(['LEAVE_WITHDRAWN_HR', 'LEAVE_UNDECIDED_SOON_HR', 'LEAVE_AWAITING_HR']);
    expect(await list('own')).toEqual([]);
    expect((await as(hr).get('/api/notifications/unread-count')).body).toMatchObject({ hr: 3, own: 0 });
    // The manager, no longer involved, is not told.
    expect((await notes(mgr.id)).map((n) => n.event_type)).not.toContain('LEAVE_UNDECIDED_SOON');
  });

  it('tells the department’s managers as well as the line manager', async () => {
    const [deptId] = await db('departments').insert({ code: 'OPS', name: 'Operations' });
    await db('employees').where({ id: emp.id }).update({ department_id: deptId });
    const role = await db('access_roles').insert({ module: 'leave', name: 'In-Line Manager' });
    await db('access_role_permissions').insert({ role_id: role[0], permission: 'leave.approve_department' });
    const lineE = await fixtureEmployee(db, { first_name: 'Lena', department_id: deptId });
    await db('access_users').insert({ module: 'leave', employee_id: lineE.id, role_id: role[0] });
    const dmE = await fixtureEmployee(db, {
      first_name: 'Dee',
      department_id: deptId,
      roles: ['DEPARTMENT_MANAGER'],
    });
    const elsewhere = await fixtureEmployee(db, { first_name: 'Otto', roles: ['DEPARTMENT_MANAGER'] });

    await submitAnnual();
    for (const who of [mgr.id, lineE.id, dmE.id]) {
      expect((await notes(who)).map((n) => n.event_type)).toEqual(['LEAVE_AWAITING_MANAGER']);
    }
    expect(await notes(elsewhere.id)).toHaveLength(0);
    const lena = await login(lineE);
    expect((await as(lena).get('/api/notifications/unread-count')).body).toMatchObject({ team: 1, own: 0 });
  });
});

describe('email outbox', () => {
  const fake = (fail = false) => {
    const sent = [];
    return {
      sent,
      async send(m) {
        await new Promise((r) => setTimeout(r, 20));
        if (fail) throw new Error('Microsoft Graph did not accept the message (403) ErrorAccessDenied');
        sent.push(m);
        return { messageId: `msg-${sent.length}` };
      },
    };
  };

  it('marks accepted messages honestly and sends each once, even with two workers', async () => {
    await submitAnnual();
    await as(mgr).post(`/api/approvals/requests/${(await db('leave_requests').first('id')).id}/manager`, {
      action: 'APPROVE',
    });
    const queued = await db('email_outbox').count({ n: '*' }).first();
    const t = fake();
    const [a, b] = await Promise.all([processOutbox(db, t), processOutbox(db, t)]);
    expect(a.accepted + b.accepted).toBe(queued.n);
    expect(t.sent).toHaveLength(queued.n);
    const rows = await db('email_outbox');
    expect(rows.every((r) => r.status === 'ACCEPTED' && r.provider_message_id && r.accepted_at)).toBe(true);
  });

  it('retries with a delay, gives up after the limit, and System Administrators can resend', async () => {
    // Only the manager's email, for a single message to follow.
    await db('notification_settings').insert({
      notification_key: 'leave_submitted',
      in_app: true,
      email: false,
    });
    await submitAnnual();
    await db('system_settings').where({ setting_key: 'email_max_attempts' }).update({ value: '2' });
    const failing = fake(true);
    expect((await processOutbox(db, failing)).failed).toBe(1);
    let [m] = await mails(mgr.id);
    expect(m).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(m.last_error).toMatch(/ErrorAccessDenied/);
    expect(new Date(m.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 30_000);
    expect((await processOutbox(db, failing)).failed).toBe(0); // not due yet

    await db('email_outbox').update({ next_attempt_at: db.raw('NOW()') });
    expect((await processOutbox(db, failing)).dead).toBe(1);
    [m] = await mails(mgr.id);
    expect(m.status).toBe('DEAD');

    expect((await as(emp).post(`/api/admin/emails/${m.id}/resend`)).status).toBe(403);
    const list = await as(admin).get('/api/admin/emails?status=PROBLEMS');
    expect(list.body.items.map((i) => i.id)).toEqual([m.id]);
    expect((await as(admin).post(`/api/admin/emails/${m.id}/resend`)).status).toBe(200);
    expect((await mails(mgr.id))[0]).toMatchObject({ status: 'QUEUED', attempts: 0 });
    const ok = fake();
    await processOutbox(db, ok);
    expect((await mails(mgr.id))[0].status).toBe('ACCEPTED');
  });

  it('emails every notification, repeating it when no email of its own is given (D149)', async () => {
    await notify(db, {
      recipients: [mgr.id],
      event: 'FLOAT_CLOSE_REMINDER',
      title: 'Sign out at Kabwe',
      body: 'Kabwe closes at 17:00.',
      link: '/float/branch',
    });
    const [m] = await mails(mgr.id);
    expect(m).toMatchObject({
      event_type: 'FLOAT_CLOSE_REMINDER',
      subject: 'Altus Portal - Sign out at Kabwe',
    });
    expect(m.body_text).toContain('Kabwe closes at 17:00.');
    expect(m.body_html).toContain('Float');
  });

  it('queues a test message to the administrator', async () => {
    await db('employees').where({ id: admin.id }).update({ email: 'ada@example.test' });
    const res = await as(admin).post('/api/admin/emails/test');
    expect(res.status).toBe(201);
    expect((await mails(admin.id))[0]).toMatchObject({
      to_address: 'ada@example.test',
      event_type: 'EMAIL_TEST',
    });
  });
});

describe('every stage of their leave (D113)', () => {
  it('confirms a withdrawal to the employee, and tells the manager it no longer needs a decision', async () => {
    const r = await submitAnnual();
    expect((await as(emp).post(`/api/leave/requests/${r.id}/withdraw`)).body.status).toBe('WITHDRAWN');
    expect((await mails(emp.id)).map((m) => m.event_type)).toEqual([
      'LEAVE_SUBMITTED',
      'LEAVE_WITHDRAWN_CONFIRMED',
    ]);
    expect((await mails(mgr.id)).map((m) => m.event_type)).toEqual([
      'LEAVE_AWAITING_MANAGER',
      'LEAVE_WITHDRAWN',
    ]);
  });

  it('tells the employee when HR adjusts their balance, with the reason', async () => {
    const body = {
      employeeId: emp.id,
      leaveTypeId: ids.ANNUAL,
      year: 2027,
      amount: 2,
      reason: 'Worked on two public holidays',
      kind: 'ADJUSTMENT',
    };
    expect((await as(hr).post('/api/hr/balances', body)).status).toBe(201);
    const [n] = await notes(emp.id);
    expect(n).toMatchObject({ event_type: 'BALANCE_ADJUSTED', link_path: '/leave/balances' });
    expect(n.body).toBe('Added: 2 days. Reason: Worked on two public holidays');
    expect((await mails(emp.id)).map((m) => m.event_type)).toEqual(['BALANCE_ADJUSTED']);
  });

  it('tells a delegate they are covering, and when the cover is revoked', async () => {
    const res = await as(mgr).post('/api/delegations', {
      delegateId: boss.id,
      startDate: todayInLusaka(),
      endDate: addDays(todayInLusaka(), 5),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await as(mgr).post(`/api/delegations/${res.body.id}/revoke`)).status).toBe(200);
    expect((await mails(boss.id)).map((m) => m.event_type)).toEqual([
      'DELEGATION_ASSIGNED',
      'DELEGATION_REVOKED',
    ]);
    expect((await notes(boss.id))[0].title).toMatch(/^You are covering Mona \S+'s leave approvals$/);
  });

  it('reminds before leave starts and before the return, and chases undecided leave, each once', async () => {
    // Leave from Monday 1 to Friday 5 March 2027; the reminders run on the working day before.
    const r = await submitAnnual();
    expect(await remindUndecidedBeforeStart(db, '2027-02-24')).toBe(0); // too early
    expect(await remindUndecidedBeforeStart(db, '2027-02-26')).toBe(1);
    expect(await remindUndecidedBeforeStart(db, '2027-02-27')).toBe(0); // already told
    expect((await notes(mgr.id)).at(-1)).toMatchObject({
      event_type: 'LEAVE_UNDECIDED_SOON',
      title: expect.stringMatching(/^Not yet decided, starts on 1 Mar 2027: Ezra /),
    });

    await as(mgr).post(`/api/approvals/requests/${r.id}/manager`, { action: 'APPROVE' });
    await as(hr).post(`/api/approvals/requests/${r.id}/hr`, { action: 'APPROVE' });
    expect(await remindLeaveStarting(db, '2027-02-25')).toBe(0);
    expect(await remindLeaveStarting(db, '2027-02-26')).toBe(2); // the employee and their manager
    expect(await remindLeaveStarting(db, '2027-02-27')).toBe(0);
    const starts = (await notes(emp.id)).find((n) => n.event_type === 'LEAVE_STARTS_SOON');
    expect(starts.title).toBe('Your leave starts 1 Mar 2027');
    expect(starts.body).toContain('You are due back on 8 Mar 2027');
    // The manager is told in the system only, unless the System Admin turns the email on.
    expect((await notes(mgr.id)).some((n) => n.event_type === 'TEAM_LEAVE_STARTS')).toBe(true);
    expect((await mails(mgr.id)).some((m) => m.event_type === 'TEAM_LEAVE_STARTS')).toBe(true);

    expect(await remindBackToWork(db, '2027-03-04')).toBe(0);
    expect(await remindBackToWork(db, '2027-03-05')).toBe(1);
    expect(await remindBackToWork(db, '2027-03-06')).toBe(0);
    expect((await mails(emp.id)).at(-1)).toMatchObject({
      event_type: 'LEAVE_BACK_TO_WORK',
      subject: 'Altus Portal - You are due back at work on 8 Mar 2027',
    });
  });
});

describe('choosing which notifications are sent (D113)', () => {
  it('lets the System Admin switch notifications and their emails off, but never one that asks someone to act', async () => {
    expect((await as(emp).get('/api/admin/notifications')).status).toBe(403);
    const got = (await as(admin).get('/api/admin/notifications')).body;
    expect(got.groups.map((g) => g.title)).toEqual(['Their own leave', 'Managers and delegates', 'HR']);
    const item = (key) => got.groups.flatMap((g) => g.items).find((i) => i.key === key);
    expect(item('leave_submitted')).toMatchObject({ inApp: true, email: true, required: false });
    expect(item('team_final')).toMatchObject({ inApp: true, email: true });

    const put = await as(admin).put('/api/admin/notifications', {
      items: [
        { key: 'leave_submitted', inApp: false, email: true }, // off entirely: no email either
        { key: 'leave_manager_decision', inApp: true, email: false },
        { key: 'awaiting_manager', inApp: false, email: false }, // asks the manager to act
      ],
    });
    expect(put.status).toBe(200);
    const saved = put.body.groups.flatMap((g) => g.items);
    expect(saved.find((i) => i.key === 'leave_submitted')).toMatchObject({ inApp: false, email: false });
    expect(saved.find((i) => i.key === 'awaiting_manager')).toMatchObject({ inApp: true, email: false });
    expect(await db('audit_log').where({ action: 'NOTIFICATION_SETTINGS_UPDATED' }).first('id')).toBeTruthy();

    const r = await submitAnnual();
    expect(await notes(emp.id)).toHaveLength(0);
    expect((await notes(mgr.id)).map((n) => n.event_type)).toEqual(['LEAVE_AWAITING_MANAGER']);
    expect(await mails(mgr.id)).toHaveLength(0);
    await as(mgr).post(`/api/approvals/requests/${r.id}/manager`, { action: 'APPROVE' });
    expect((await notes(emp.id)).map((n) => n.event_type)).toEqual(['LEAVE_MANAGER_APPROVED']);
    expect(await mails(emp.id)).toHaveLength(0);
  });
});

describe('who gets each application’s emails (D159)', () => {
  it('copies chosen people on a kind of email, once each, and sends the copy with it', async () => {
    const boss2 = await db('employees').where({ id: boss.id }).first('email');
    const put = await as(admin).put('/api/notification-settings/leave', {
      items: [{ key: 'awaiting_manager', inApp: true, email: true, copies: [boss.id, hr.id] }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const item = put.body.groups.flatMap((g) => g.items).find((i) => i.key === 'awaiting_manager');
    expect(item.copies.map((c) => c.id).sort()).toEqual([boss.id, hr.id].sort());

    await submitAnnual();
    const [mail] = await mails(mgr.id);
    expect(mail.cc_addresses.split(', ').sort()).toEqual(
      [boss2.email, (await db('employees').where({ id: hr.id }).first('email')).email].sort(),
    );
    // A copy, not a notification of their own: nothing else is queued for them.
    expect(await mails(boss.id)).toHaveLength(0);
    expect((await notes(boss.id)).filter((n) => n.event_type === 'LEAVE_AWAITING_MANAGER')).toHaveLength(0);

    const sent = [];
    await processOutbox(db, { send: async (m) => (sent.push(m), { messageId: 'x' }) });
    expect(sent.find((m) => m.to === mail.to_address).cc.sort()).toEqual(
      mail.cc_addresses.split(', ').sort(),
    );
  });

  it('switches one person’s emails off in one application only; they still get the notification', async () => {
    expect(
      (await as(emp).put(`/api/notification-settings/leave/people/${mgr.id}`, { emailsOn: false })).status,
    ).toBe(403);
    const off = await as(admin).put(`/api/notification-settings/leave/people/${mgr.id}`, { emailsOn: false });
    expect(off.body).toEqual({ id: mgr.id, emailsOn: false });
    const list = (await as(admin).get('/api/notification-settings/leave')).body.people;
    expect(list.find((p) => p.id === mgr.id)).toMatchObject({ member: true, emailsOn: false });
    expect(await db('audit_log').where({ action: 'EMAILS_SWITCHED_OFF' }).first('id')).toBeTruthy();

    await submitAnnual();
    expect((await notes(mgr.id)).map((n) => n.event_type)).toEqual(['LEAVE_AWAITING_MANAGER']);
    expect(await mails(mgr.id)).toHaveLength(0);
    expect(await mails(emp.id)).toHaveLength(1);

    // Off in Leave Management does not touch the other applications.
    await notify(db, { recipients: [mgr.id], event: 'VACANCY_OPENED', title: 'Vacancy open' });
    expect((await mails(mgr.id)).map((m) => m.event_type)).toEqual(['VACANCY_OPENED']);

    await as(admin).put(`/api/notification-settings/leave/people/${mgr.id}`, { emailsOn: true });
    await notify(db, { recipients: [mgr.id], event: 'LEAVE_AWAITING_MANAGER', title: 'Again' });
    expect(await mails(mgr.id)).toHaveLength(2);
  });

  it('gives every application its own settings, behind its own right', async () => {
    for (const app of ['inventory', 'float', 'recruitment', 'performance']) {
      expect((await as(emp).get(`/api/notification-settings/${app}`)).status).toBe(403);
      const got = await as(admin).get(`/api/notification-settings/${app}`);
      expect(got.status).toBe(200);
      expect(got.body.groups.length).toBeGreaterThan(0);
    }
    // A key from another application is refused.
    const wrong = await as(admin).put('/api/notification-settings/float', {
      items: [{ key: 'leave_submitted', inApp: true, email: false }],
    });
    expect(wrong.status).toBe(400);
    // Only people who use the Float System are listed as getting its emails.
    const people = (await as(admin).get('/api/notification-settings/float')).body.people;
    expect(people.find((p) => p.id === emp.id).member).toBe(false);
    expect(people.find((p) => p.id === admin.id).member).toBe(true);
    expect(
      (await as(admin).put(`/api/notification-settings/float/people/${emp.id}`, { emailsOn: false })).status,
    ).toBe(400);

    // Switching an application's email off stops it; the notification is still sent.
    await as(admin).put('/api/notification-settings/recruitment', {
      items: [{ key: 'rc_vacancy_opened', inApp: true, email: false }],
    });
    await notify(db, { recipients: [mgr.id], event: 'VACANCY_OPENED', title: 'Vacancy open' });
    expect((await notes(mgr.id)).map((n) => n.event_type)).toEqual(['VACANCY_OPENED']);
    expect(await mails(mgr.id)).toHaveLength(0);
  });

  it('sends to the first person copied when no one else gets it', async () => {
    await as(admin).put('/api/notification-settings/recruitment', {
      items: [{ key: 'rc_vacancy_opened', inApp: true, email: true, copies: [boss.id, hr.id] }],
    });
    await as(admin).put(`/api/notification-settings/recruitment/people/${mgr.id}`, { emailsOn: false });
    await notify(db, { recipients: [mgr.id], event: 'VACANCY_OPENED', title: 'Vacancy open' });
    const rows = await db('email_outbox').where({ event_type: 'VACANCY_OPENED' });
    expect(rows).toHaveLength(1);
    expect(rows[0].cc_addresses).toBeTruthy();
    expect([boss.id, hr.id]).toContain(rows[0].recipient_id);
  });
});

describe('reminders and escalation', () => {
  it('escalates an undecided request once, to the manager, their manager and HR, without approving it', async () => {
    const r = await submitAnnual();
    await db('leave_requests')
      .where({ id: r.id })
      .update({ submitted_at: db.raw('NOW() - INTERVAL 10 DAY') });
    expect(await escalateOverdue(db)).toBe(1);
    expect(await escalateOverdue(db)).toBe(0);
    const row = await db('leave_requests').where({ id: r.id }).first();
    expect(row).toMatchObject({ is_overdue: 1, status: 'PENDING_MANAGER_APPROVAL' });
    const action = await db('approval_actions').where({ leave_request_id: r.id, action: 'ESCALATE' }).first();
    expect(action.comment).toMatch(/not approved automatically/);
    for (const p of [mgr, boss, hr, hr2]) {
      expect((await notes(p.id)).some((n) => n.event_type === 'LEAVE_OVERDUE')).toBe(true);
    }
    expect((await notes(emp.id)).some((n) => n.event_type === 'LEAVE_OVERDUE')).toBe(false);

    // Moving to HR clears the flag, so the HR stage can escalate on its own.
    await as(mgr).post(`/api/approvals/requests/${r.id}/manager`, { action: 'APPROVE' });
    expect((await db('leave_requests').where({ id: r.id }).first()).is_overdue).toBe(0);
  });

  it('reminds the employee once when leave starts without a required document', async () => {
    const start = todayInLusaka();
    const res = await as(emp).post('/api/leave/requests', {
      leaveTypeId: ids.SICK,
      handoverSheet: HANDOVER,
      startDate: start,
      endDate: addDays(start, 1),
      reason: 'Unwell',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await remindDocumentsDue(db)).toBe(1);
    expect(await remindDocumentsDue(db)).toBe(0);
    expect((await mails(emp.id)).map((m) => m.event_type)).toEqual(['LEAVE_SUBMITTED', 'DOCUMENT_DUE']);
  });
});

describe('email content', () => {
  it('escapes text and keeps headers clean', () => {
    const { html, text } = renderEmail({
      greetingName: '<b>Ann</b>',
      heading: 'Hello',
      intro: 'A & B',
      rows: [['Reference', '<script>x</script>']],
      url: 'https://leave.example/leave/requests/1',
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;b&gt;Ann&lt;/b&gt;');
    expect(text).toContain('Reference: <script>x</script>');
    const mime = buildMime({
      from: 'leave@example.test',
      to: 'ann@example.test\r\nBcc: evil@example.test',
      subject: 'Hi\r\nBcc: evil@example.test',
      html,
      text,
    });
    expect(mime).not.toMatch(/^Bcc:/m);
    const copied = buildMime({
      from: 'a@x.test',
      to: 'b@x.test',
      cc: ['c@x.test', 'd@x.test\r\nBcc: e@x.test'],
      subject: 'S',
      html,
      text,
    });
    expect(copied).toContain('Cc: c@x.test, d@x.testBcc: e@x.test');
    expect(copied).not.toMatch(/^Bcc:/m);
    expect(mime).toContain('From: "Altus Portal" <leave@example.test>');
    expect(mime).toContain('multipart/alternative');
    expect(mime).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(mime).toContain('Content-Type: text/html; charset=UTF-8');
  });
});
