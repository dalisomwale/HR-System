import { conflict } from '../../utils/errors.js';
import { notify } from '../notifications/notify.service.js';

/*
 * The requisition workflow, as in the inventory system (D105):
 *
 *   Department raises it
 *     -> IT-related: IT attaches quotations          (QUOTES_IT)
 *        otherwise:  the department attaches them    (QUOTES_DEPT)
 *   -> Director approves (picks a quotation) or rejects back to the department (DIRECTOR / RETURNED)
 *   -> Accounts -> Accounts Manager -> CFO              (a rejection goes back one step)
 *   -> Accounts attaches the proof of payment          (PAY -> PAID)
 *   -> Stores receive it into stock                    (RECEIVED)
 */

export const STAGES = {
  QUOTES_IT: { label: 'Waiting For IT Quotations', who: 'IT' },
  QUOTES_DEPT: { label: 'Waiting For Quotations', who: 'Department' },
  RETURNED: { label: 'Returned To Department', who: 'Department' },
  DIRECTOR: { label: 'Waiting For Director Approval', who: 'Director' },
  ACCOUNTS: { label: 'With Accounts', who: 'Accounts' },
  ACCOUNTS_MANAGER: { label: 'With Accounts Manager', who: 'Accounts Manager' },
  CFO: { label: 'With CFO For Final Approval', who: 'CFO' },
  PAY: { label: 'Approved, Waiting For Payment', who: 'Accounts' },
  PAID: { label: 'Paid, Waiting For Delivery', who: 'Stores' },
  RECEIVED: { label: 'Received', who: '' },
  CANCELLED: { label: 'Cancelled', who: '' },
};
export const OPEN = [
  'QUOTES_IT',
  'QUOTES_DEPT',
  'RETURNED',
  'DIRECTOR',
  'ACCOUNTS',
  'ACCOUNTS_MANAGER',
  'CFO',
  'PAY',
  'PAID',
];
export const ORDER = [...OPEN, 'RECEIVED', 'CANCELLED'];

export const ACTIONS = {
  RAISED: 'Raised The Requisition',
  DOCS_ADDED: 'Attached Supporting Documents',
  QUOTE_ADDED: 'Attached A Quotation',
  QUOTE_REMOVED: 'Removed A Quotation',
  TO_DIRECTOR: 'Sent To The Director',
  RESUBMITTED: 'Resubmitted To The Director',
  BACK_TO_IT: 'Asked IT For New Quotations',
  APPROVED: 'Approved',
  REJECTED: 'Rejected And Returned To The Department',
  TO_AM: 'Sent To The Accounts Manager',
  AM_APPROVED: 'Approved And Sent To The CFO',
  AM_REJECTED: 'Sent Back To Accounts',
  CFO_APPROVED: 'Gave Final Approval',
  CFO_REJECTED: 'Sent Back To The Accounts Manager',
  POP_SENT: 'Attached The Proof Of Payment',
  RECEIVED: 'Received Into Stock',
  CANCELLED: 'Cancelled',
};

export const ref = (id) => `REQ-${String(id).padStart(4, '0')}`;

export async function logEvent(trx, { requisitionId, actorId, action, from = null, to = null, note = null }) {
  await trx('requisition_events').insert({
    requisition_id: requisitionId,
    actor_id: actorId,
    action,
    from_status: from,
    to_status: to,
    note: note || null,
  });
}

/**
 * Move a requisition on, only if it is still where the caller saw it, and record who did it.
 * Throws a conflict when someone else has already moved it.
 */
export async function move(trx, r, { to, action, actorId, note = null, set = {} }) {
  const n = await trx('requisitions')
    .where({ id: r.id, status: r.status })
    .update({ status: to, stage_at: trx.fn.now(), last_note: note || null, ...set });
  if (n !== 1) throw conflict(`Someone else has just moved ${ref(r.id)} on. Refresh to see where it is now.`);
  await logEvent(trx, { requisitionId: r.id, actorId, action, from: r.status, to, note });
}

/** Employees in the departments with function `code` that serve company `companyId`. */
async function functionStaff(trx, code, companyId, { managersOnly = false } = {}) {
  const depts = await trx('requisition_departments as rd')
    .join('departments as d', 'd.id', 'rd.department_id')
    .where({ 'rd.function_code': code, 'd.is_active': true })
    .select('d.id', 'd.company_id');
  const own = depts.filter((d) => d.company_id === companyId);
  const serving = (own.length ? own : depts).map((d) => d.id);
  if (!serving.length) return [];
  const q = trx('employees as e').where('e.status', 'ACTIVE').whereIn('e.department_id', serving);
  if (managersOnly) {
    q.where((w) =>
      w
        .whereExists(
          trx('employee_roles as er')
            .join('roles as ro', 'ro.id', 'er.role_id')
            .whereRaw('er.employee_id = e.id')
            .where('ro.code', 'DEPARTMENT_MANAGER'),
        )
        .orWhereExists(
          trx('employees as x').whereRaw('x.line_manager_id = e.id').where('x.status', 'ACTIVE'),
        ),
    );
  }
  return q.pluck('e.id');
}

async function roleHolders(trx, codes) {
  return trx('employee_roles as er')
    .join('roles as ro', 'ro.id', 'er.role_id')
    .join('employees as e', 'e.id', 'er.employee_id')
    .whereIn('ro.code', codes)
    .where('e.status', 'ACTIVE')
    .distinct()
    .pluck('e.id');
}

// Who acts at each stage with an inventory role (D107): the right needed, and whether it is for
// the role-holder's own company only (as access.js's roleContext).
const STAGE_RIGHTS = {
  QUOTES_IT: ['requisitions.it_quotes', true],
  DIRECTOR: ['requisitions.approve', false],
  ACCOUNTS: ['requisitions.accounts', true],
  PAY: ['requisitions.accounts', true],
  ACCOUNTS_MANAGER: ['requisitions.accounts_review', true],
  CFO: ['requisitions.cfo', false],
  PAID: ['stock.receive', true],
};

/**
 * The people whose turn it is at `status`, all active employees in Employee Management. Someone
 * with an inventory role acts by that role alone; everyone else by their HR roles and
 * departments (D105), as in access.js.
 */
export async function actorsFor(trx, status, r) {
  const byHr = await actorsByHrRole(trx, status, r);
  const rights = STAGE_RIGHTS[status];
  if (!rights) return byHr;
  const [right, ownCompany] = rights;
  const roleUsers = await trx('access_users as u')
    .join('employees as e', 'e.id', 'u.employee_id')
    .where({ 'u.module': 'inventory', 'u.is_active': true, 'e.status': 'ACTIVE' })
    .select('e.id', 'e.company_id', 'u.role_id');
  const withRole = new Set(roleUsers.map((x) => x.id));
  const sys = await trx('access_roles').where({ module: 'inventory', is_system: true }).pluck('id');
  const granted = new Set(await trx('access_role_permissions').where({ permission: right }).pluck('role_id'));
  const byRole = roleUsers
    .filter((x) => granted.has(x.role_id) || sys.includes(x.role_id))
    .filter((x) => !ownCompany || !x.company_id || !r.company_id || x.company_id === r.company_id)
    .map((x) => x.id);
  return [...new Set([...byHr.filter((id) => !withRole.has(id)), ...byRole])];
}

async function actorsByHrRole(trx, status, r) {
  switch (status) {
    case 'QUOTES_IT':
      return functionStaff(trx, 'IT', r.company_id);
    case 'QUOTES_DEPT':
    case 'RETURNED':
      return r.requested_by ? [r.requested_by] : [];
    case 'DIRECTOR':
      return roleHolders(trx, ['EXECUTIVE_DIRECTOR', 'MANAGING_DIRECTOR']);
    case 'ACCOUNTS':
    case 'PAY':
      return functionStaff(trx, 'ACCOUNTS', r.company_id);
    case 'ACCOUNTS_MANAGER':
      return functionStaff(trx, 'ACCOUNTS', r.company_id, { managersOnly: true });
    case 'CFO':
      return roleHolders(trx, ['ACCOUNTS_DIRECTOR']);
    case 'PAID':
      return functionStaff(trx, 'STORES', r.company_id);
    default:
      return [];
  }
}

const NEXT_TITLES = {
  QUOTES_IT: 'needs IT quotations',
  QUOTES_DEPT: 'needs quotations',
  RETURNED: 'was returned to your department',
  DIRECTOR: 'is waiting for your approval',
  ACCOUNTS: 'is with Accounts',
  ACCOUNTS_MANAGER: 'is waiting for the Accounts Manager',
  CFO: 'is waiting for final approval',
  PAY: 'is approved for payment',
  PAID: 'is paid and waiting to be received into stock',
};

const kwacha = (n) =>
  `K${Number(n).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const person = (p) => (p?.first_name ? `${p.first_name} ${p.last_name}` : null);
// Actions that send a requisition back, whose note is the reason.
const SENT_BACK = new Set(['REJECTED', 'AM_REJECTED', 'CFO_REJECTED', 'BACK_TO_IT', 'CANCELLED']);

/** Everything an email needs to explain a requisition without a phone call (D153). */
async function details(trx, id) {
  const r = await trx('requisitions as r')
    .leftJoin('employees as e', 'e.id', 'r.requested_by')
    .leftJoin('departments as d', 'd.id', 'r.department_id')
    .leftJoin('companies as c', 'c.id', 'r.company_id')
    .leftJoin('stock_branches as b', 'b.id', 'r.branch_id')
    .leftJoin('requisition_files as q', 'q.id', 'r.quote_id')
    .where('r.id', id)
    .first(
      'r.*',
      'e.first_name',
      'e.last_name',
      'd.name as hr_department_name',
      'c.name as company_name',
      'b.name as branch_name',
      'q.supplier as quote_supplier',
      'q.amount as quote_amount',
    );
  const last = await trx('requisition_events as v')
    .leftJoin('employees as e', 'e.id', 'v.actor_id')
    .where('v.requisition_id', id)
    .orderBy('v.id', 'desc')
    .first('v.action', 'v.note', 'e.first_name', 'e.last_name');
  const quotes = await trx('requisition_files')
    .where({ requisition_id: id, kind: 'QUOTE' })
    .count({ n: '*' })
    .first();
  // Imported requisitions keep a department name with no HR department behind it.
  r.department_name = r.hr_department_name ?? r.department_name ?? null;
  return { r, last, quotes: Number(quotes?.n ?? 0) };
}

/** What happened, said plainly for the people whose turn it now is. */
function stageText(status, { r, last, quotes }) {
  const raiser = person(r) ?? 'Someone';
  const from = r.department_name ? `${raiser} (${r.department_name})` : raiser;
  const by = person(last) ?? 'Someone';
  const back = last && SENT_BACK.has(last.action);
  const quote = r.quote_supplier
    ? `the quotation from ${r.quote_supplier} for ${kwacha(r.quote_amount)}`
    : 'the chosen quotation';
  switch (status) {
    case 'QUOTES_IT':
      return back
        ? [
            `${by} has asked IT for new quotations for this requisition.`,
            'Please get new quotations from suppliers, attach them, and send the requisition to the director again.',
          ]
        : [
            `${from} has raised a requisition for an IT item. Before a director can approve it, IT needs to get quotations from suppliers.`,
            'Please attach at least one quotation (supplier and amount), then send it to the director for approval.',
          ];
    case 'QUOTES_DEPT':
      return [
        `Your requisition has been raised. Before a director can approve it, it needs quotations from suppliers.`,
        'Please attach at least one quotation (supplier and amount), then send it to the director for approval.',
      ];
    case 'RETURNED':
      return [
        `${by} did not approve this requisition and returned it to your department.`,
        'Please read the reason below, make the changes needed (for example, new quotations), and resubmit it to the director, or cancel it if it is no longer needed.',
      ];
    case 'DIRECTOR':
      return [
        `${from} needs ${r.quantity} × ${r.item_name}, and ${quotes === 1 ? '1 quotation is' : `${quotes} quotations are`} attached.`,
        'Please compare the quotations, choose one and approve the requisition, or return it to the department with a reason.',
      ];
    case 'ACCOUNTS':
      return back
        ? [
            `The Accounts Manager sent this requisition back to Accounts.`,
            'Please read the reason below, deal with it, and send the requisition to the Accounts Manager again.',
          ]
        : [
            `${by} approved this requisition with ${quote}.`,
            'Please check the requisition and the quotation, then send it to the Accounts Manager.',
          ];
    case 'ACCOUNTS_MANAGER':
      return back
        ? [
            `The CFO sent this requisition back to the Accounts Manager.`,
            'Please read the reason below, deal with it, and send the requisition to the CFO again, or send it back to Accounts.',
          ]
        : [
            `Accounts has checked this requisition, approved by the director with ${quote}.`,
            'Please approve it and send it to the CFO, or send it back to Accounts with a reason.',
          ];
    case 'CFO':
      return [
        `The Accounts Manager has approved this requisition, with ${quote}. It needs your final approval before it is paid.`,
        'Please give final approval, or send it back to the Accounts Manager with a reason.',
      ];
    case 'PAY':
      return [
        `The CFO has given final approval for this requisition, with ${quote}.`,
        `Please pay ${r.quote_supplier ?? 'the supplier'} and attach the proof of payment to the requisition.`,
      ];
    case 'PAID':
      return [
        `Accounts has paid ${r.quote_supplier ?? 'the supplier'} for this requisition. The item is on its way.`,
        'When it is delivered, please receive it into stock against this requisition, so the department knows it has arrived.',
      ];
    default:
      return [`${r.quantity} × ${r.item_name}`, 'Please open the requisition in the inventory system.'];
  }
}

function detailRows(status, { r, last }) {
  const back = last && SENT_BACK.has(last.action);
  return [
    ['Reference', ref(r.id)],
    ['Item', r.item_name],
    ['Quantity', String(r.quantity)],
    ['Requested By', person(r) ?? '—'],
    ...(r.department_name ? [['Department', r.department_name]] : []),
    ...(r.company_name ? [['Company', r.company_name]] : []),
    ...(r.branch_name ? [['Branch', r.branch_name]] : []),
    ['Why It Is Needed', r.reason || '—'],
    ...(r.quote_supplier ? [['Approved Quotation', `${r.quote_supplier}, ${kwacha(r.quote_amount)}`]] : []),
    ...(back && last.note
      ? [[last.action === 'CANCELLED' ? 'Reason For Cancelling' : 'Reason Sent Back', last.note]]
      : []),
    ...(last && person(last)
      ? [['Last Action', `${ACTIONS[last.action] ?? last.action} by ${person(last)}`]]
      : []),
    ['Stage Now', STAGES[status].label],
  ];
}

// What the raiser is told when it is not their turn (D153).
const RAISER = {
  PAID: (r) => ({
    title: `${ref(r.id)} · ${r.item_name}: paid`,
    heading: 'Your requisition has been paid',
    intro: `Accounts has paid ${r.quote_supplier ?? 'the supplier'} for your requisition. Stores will receive the item into stock when it is delivered, and you will be told when it arrives.`,
  }),
  RECEIVED: (r) => ({
    title: `${ref(r.id)} · ${r.item_name}: received`,
    heading: 'Your item has arrived',
    intro: `Stores have received ${r.quantity} × ${r.item_name} into stock for your requisition. Please contact Stores to have it issued to you.`,
  }),
  CANCELLED: (r, by) => ({
    title: `${ref(r.id)} · ${r.item_name}: cancelled`,
    heading: 'Your requisition was cancelled',
    intro: `${by ?? 'Someone'} cancelled your requisition. It will not go any further. Raise a new one if the item is still needed.`,
  }),
};

/** Tell the people whose turn it now is, and the raiser when it is paid, received or cancelled. */
export async function notifyStage(trx, row, status, actorId) {
  const link = `/inventory/requests/${row.id}`;
  const info = await details(trx, row.id);
  const { r } = info;
  const label = `${ref(r.id)} · ${r.item_name}`;
  const next = (await actorsFor(trx, status, r)).filter((id) => id !== actorId);
  if (NEXT_TITLES[status] && next.length) {
    const [intro, action] = stageText(status, info);
    await notify(trx, {
      recipients: next,
      event: `REQUISITION_${status}`,
      title: `${label} ${NEXT_TITLES[status]}`,
      body: intro,
      link,
      entityType: 'requisition',
      entityId: r.id,
      email: {
        subject: `${ref(r.id)} ${NEXT_TITLES[status]}: ${r.quantity} × ${r.item_name}`,
        heading: `${ref(r.id)} ${NEXT_TITLES[status]}`,
        intro,
        rows: detailRows(status, info),
        action,
        app: 'inventory',
      },
    });
  }
  // The raiser hears about payment, delivery and cancelling even when it is not their turn.
  if (RAISER[status] && r.requested_by && r.requested_by !== actorId) {
    const t = RAISER[status](r, person(info.last));
    await notify(trx, {
      recipients: [r.requested_by],
      event: `REQUISITION_${status}`,
      title: t.title,
      body: t.intro,
      link,
      entityType: 'requisition',
      entityId: r.id,
      email: {
        subject: t.title,
        heading: t.heading,
        intro: t.intro,
        rows: detailRows(status, info),
        action: 'You can follow the requisition in the inventory system.',
        app: 'inventory',
      },
    });
  }
}
