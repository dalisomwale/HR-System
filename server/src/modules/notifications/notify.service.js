import { renderEmail, SENDER_NAME } from './mail-template.js';
import { ruleFor } from './catalog.js';

/*
 * In-system notifications and queued emails, always written in the caller's transaction:
 * if the workflow change rolls back, so do its notifications and emails.
 */

let settings = { emailEnabled: false, appUrl: '' };

/** Called once at start-up with the mail transport state and the address people open. */
export function configureNotifications({ emailEnabled, appUrl }) {
  settings = { emailEnabled: Boolean(emailEnabled), appUrl: String(appUrl ?? '').replace(/\/$/, '') };
}
export const notificationSettings = () => ({ ...settings });

/**
 * @param trx  knex transaction
 * @param {object} n
 * @param {number[]} n.recipients  employee IDs; inactive people and duplicates are skipped
 * @param {string} n.event   e.g. LEAVE_SUBMITTED
 * @param {string} n.title   in-app title
 * @param {string} [n.body]  in-app text
 * @param {string} [n.link]  in-app path, e.g. /leave/requests/42
 * @param {string} [n.entityType] @param {number} [n.entityId]
 * @param {object} [n.email] { subject, heading, intro, rows, action, app }; when omitted the email
 *   repeats the title and text, in the layout of the event's application
 */
// Which application an event belongs to, by its prefix: the email layout it uses, and the
// application whose Notifications page lists it (D154). Anything else is the leave system's.
export const APP_PREFIXES = {
  float: ['FLOAT_'],
  inventory: ['REQUISITION_', 'STOCK_'],
  recruitment: ['HIRING_REQUEST_', 'VACANCY_', 'APPLICATION_', 'CANDIDATE_', 'INTERVIEW_'],
  performance: ['CYCLE_', 'APPRAISAL_', 'PROBATION_', 'GOAL_'],
};
const APP_BY_PREFIX = Object.entries(APP_PREFIXES).flatMap(([app, ps]) => ps.map((p) => [p, app]));
export const appOfEvent = (event) => APP_BY_PREFIX.find(([p]) => event.startsWith(p))?.[1] ?? 'leave';

export async function notify(
  trx,
  { recipients, event, title, body, link, entityType, entityId, email: given },
) {
  // Every notification is also emailed (D149); without an email of its own it repeats the notification.
  const email = given ?? { app: appOfEvent(event), intro: body ?? '' };
  const ids = [...new Set(recipients.filter((x) => Number.isInteger(x)))];
  if (!ids.length) return { notified: 0, emailed: 0 };
  // Leave notifications the System Admin switched off are not sent (D113).
  const rule = await ruleFor(trx, event);
  if (!rule.inApp) return { notified: 0, emailed: 0 };
  const people = await trx('employees')
    .whereIn('id', ids)
    .where({ status: 'ACTIVE' })
    .select('id', 'first_name', 'email');
  if (!people.length) return { notified: 0, emailed: 0 };

  await trx('notifications').insert(
    people.map((p) => ({
      recipient_id: p.id,
      event_type: event,
      title: title.slice(0, 200),
      body: body ? body.slice(0, 1000) : null,
      link_path: link ?? null,
      entity_type: entityType ?? null,
      entity_id: entityId ?? null,
    })),
  );

  let emailed = 0;
  if (email && rule.email && settings.emailEnabled) {
    const url = link && settings.appUrl ? `${settings.appUrl}${link}` : undefined;
    const rows = people
      .filter((p) => p.email)
      .map((p) => {
        const { html, text } = renderEmail({
          greetingName: p.first_name,
          heading: email.heading ?? title,
          intro: email.intro,
          rows: email.rows,
          action: email.action,
          url,
          app: email.app,
        });
        return {
          recipient_id: p.id,
          to_address: p.email,
          subject: `${SENDER_NAME} - ${email.subject ?? title}`.slice(0, 255),
          body_html: html,
          body_text: text,
          event_type: event,
          entity_type: entityType ?? null,
          entity_id: entityId ?? null,
        };
      });
    if (rows.length) await trx('email_outbox').insert(rows);
    emailed = rows.length;
  }
  return { notified: people.length, emailed };
}

/**
 * Active people who give final approval on leave (D108): a Leave management role with that right,
 * or that module's System Admin role. Optionally leaving some people out (the actor, the employee).
 */
export async function hrOfficers(trx, exclude = []) {
  return trx('access_users as u')
    .join('access_roles as r', 'r.id', 'u.role_id')
    .join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'u.module': 'leave', 'u.is_active': true, 'e.status': 'ACTIVE' })
    .where((w) =>
      w
        .where('r.is_system', true)
        .orWhereExists(
          trx('access_role_permissions as p')
            .whereRaw('p.role_id = r.id')
            .where('p.permission', 'leave.approve_final'),
        ),
    )
    .whereNotIn('e.id', exclude.filter(Boolean))
    .distinct()
    .pluck('e.id');
}

export async function hrAdministrators(trx) {
  return trx('employee_roles as er')
    .join('roles as r', 'r.id', 'er.role_id')
    .join('employees as e', 'e.id', 'er.employee_id')
    .where({ 'r.code': 'HR_ADMIN', 'e.status': 'ACTIVE' })
    .pluck('e.id');
}
