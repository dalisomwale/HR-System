import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.js';
import { formatDate, formatDateTime } from '../../lib/format.js';
import { CHANGE_LABELS, dateRange, days } from '../../lib/leave.js';
import { Badge, EmptyState, LoadError, Loading, PageHeader, Table, Td, Th } from '../../components/ui.jsx';
import { RequestTable, RowLinks } from '../leave/MyLeavePage.jsx';

function Block({ title, children, empty, count }) {
  return (
    <div>
      <h2 className="mb-3 font-head text-base font-semibold text-ink">
        {title} <span className="font-normal text-muted">({count})</span>
      </h2>
      {count === 0 ? (
        <div className="card p-0">
          <EmptyState title={empty} />
        </div>
      ) : (
        children
      )}
    </div>
  );
}

const fullName = (e) => [e.firstName, e.lastName].filter(Boolean).join(' ');

function ChangeTable({ items }) {
  return (
    <>
      <ul className="m-list">
        {items.map((c) => (
          <li key={c.id}>
            <div className="m-top">
              <span className="min-w-0 truncate">{fullName(c.employee)}</span>
              <span className="m-days">{c.daysToReverse == null ? '–' : days(c.daysToReverse)}</span>
            </div>
            <p className="m-sub">
              {c.leaveType} · {formatDate(c.startDate)} – {formatDate(c.endDate)}
            </p>
            <p className="m-sub">{CHANGE_LABELS[c.reasonType] ?? 'Cancellation'}</p>
            <div className="m-links">
              <span className="row-links">
                <Link to={`/leave/requests/${c.leaveRequestId}`} state={{ decide: true }}>
                  Decide
                </Link>
                <Link to={`/leave/requests/${c.leaveRequestId}`}>View</Link>
              </span>
            </div>
          </li>
        ))}
      </ul>
      <div className="m-hide">
        <ChangeGrid items={items} />
      </div>
    </>
  );
}

function ChangeGrid({ items }) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>Reference</Th>
          <Th>First Name</Th>
          <Th>Last Name</Th>
          <Th>Leave</Th>
          <Th>Reason</Th>
          <Th className="text-right">Days Returned</Th>
          <Th>Asked</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((c) => (
          <tr key={c.id}>
            <Td>
              <Link
                to={`/leave/requests/${c.leaveRequestId}`}
                className="font-medium text-brand hover:underline"
              >
                {c.reference}
              </Link>
              <span className="block text-xs text-muted">for {c.leaveReference}</span>
            </Td>
            <Td>{c.employee.firstName}</Td>
            <Td>{c.employee.lastName}</Td>
            <Td>
              {c.leaveType}
              <span className="block text-xs text-muted">
                {formatDate(c.startDate)} – {formatDate(c.endDate)}
              </span>
            </Td>
            <Td>{CHANGE_LABELS[c.reasonType] ?? 'Cancellation'}</Td>
            <Td className="text-right">{c.daysToReverse == null ? '–' : days(c.daysToReverse)}</Td>
            <Td>{formatDateTime(c.createdAt)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

const DECISION = {
  APPROVE: ['Approved', 'ok'],
  REJECT: ['Rejected', 'danger'],
  RETURN: ['Returned For Correction', 'pending'],
};

export function ManagerApprovalsPage() {
  const q = useQuery({
    queryKey: ['approvals', 'manager'],
    queryFn: () => api.get('/api/approvals/manager'),
  });
  return (
    <div className="stack">
      <PageHeader title="Approvals" />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <Block title="Leave Requests" count={q.data.requests.length} empty="Nothing waiting for you">
            <RequestTable items={q.data.requests} showEmployee yourTurn="PENDING_MANAGER_APPROVAL" />
          </Block>
          <Block title="Cancellation Requests" count={q.data.changes.length} empty="No cancellations waiting">
            <ChangeTable items={q.data.changes} />
          </Block>
        </>
      )}
    </div>
  );
}

/** HR decisions of the last 90 days: what was decided, by whom, and when. */
function DecidedTable({ items }) {
  return (
    <>
      <ul className="m-list">
        {items.map((r) => {
          const [label, tone] = DECISION[r.decision.action] ?? [r.decision.action, 'neutral'];
          return (
            <li key={`${r.id}-${r.decision.id}`}>
              <div className="m-top">
                <span className="min-w-0 truncate">{fullName(r.employee)}</span>
                <span className="m-days">{days(r.chargeableDays)}</span>
              </div>
              <p className="m-sub">
                {r.leaveType.name} · {dateRange(r)}
              </p>
              <p className="m-sub">
                <Badge tone={tone}>{label}</Badge>
                {r.decision.by && ` by ${r.decision.by}`} · {formatDateTime(r.decision.at)}
              </p>
              <div className="m-links">
                <RowLinks r={r} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="m-hide">
        <DecidedGrid items={items} />
      </div>
    </>
  );
}

function DecidedGrid({ items }) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>Reference</Th>
          <Th>First Name</Th>
          <Th>Last Name</Th>
          <Th>Leave Type</Th>
          <Th>Dates</Th>
          <Th className="text-right">Days</Th>
          <Th>Decision</Th>
          <Th>Decided</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((r) => {
          const [label, tone] = DECISION[r.decision.action] ?? [r.decision.action, 'neutral'];
          return (
            <tr key={`${r.id}-${r.decision.id}`}>
              <Td>
                <Link to={`/leave/requests/${r.id}`} className="font-medium text-brand hover:underline">
                  {r.reference}
                </Link>
              </Td>
              <Td>
                {r.employee.firstName}
                <span className="block text-xs text-muted">
                  {[r.employee.employeeNumber, r.employee.department].filter(Boolean).join(' · ')}
                </span>
              </Td>
              <Td>{r.employee.lastName}</Td>
              <Td>{r.leaveType.name}</Td>
              <Td>{dateRange(r)}</Td>
              <Td className="text-right">{r.chargeableDays}</Td>
              <Td>
                <Badge tone={tone}>{label}</Badge>
                {r.decision.by && <p className="mt-1 text-xs text-muted">by {r.decision.by}</p>}
                {r.decision.comment && <p className="mt-0.5 text-xs text-muted">{r.decision.comment}</p>}
              </Td>
              <Td>{formatDateTime(r.decision.at)}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

/**
 * HR Approvals (D157): laid out like the manager's Approvals page. What waits for HR comes
 * first, each with its Decide button; then cancellations, requests still with managers, and
 * HR's decisions of the last 90 days.
 */
export function HrApprovalsPage() {
  const q = useQuery({ queryKey: ['approvals', 'hr'], queryFn: () => api.get('/api/approvals/hr') });
  return (
    <div className="stack">
      <PageHeader title="HR Approvals" />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <Block title="Leave Requests" count={q.data.requests.length} empty="Nothing waiting for you">
            <RequestTable items={q.data.requests} showEmployee yourTurn="PENDING_HR_APPROVAL" />
          </Block>
          <Block title="Cancellation Requests" count={q.data.changes.length} empty="No cancellations waiting">
            <ChangeTable items={q.data.changes} />
          </Block>
          <Block title="With Managers" count={q.data.withManagers.length} empty="Nothing is with managers">
            <RequestTable items={q.data.withManagers} showEmployee />
          </Block>
          <Block
            title="Decided In The Last 90 Days"
            count={q.data.decided.length}
            empty="Nothing decided in the last 90 days"
          >
            <DecidedTable items={q.data.decided} />
          </Block>
        </>
      )}
    </div>
  );
}
