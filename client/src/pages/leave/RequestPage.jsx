import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, newActionKey } from '../../lib/api.js';
import { formatDate, formatDateTime } from '../../lib/format.js';
import {
  ACTION_LABELS,
  CHANGE_LABELS,
  STAGE_LABELS,
  STATUS_LABELS,
  STATUS_TONES,
  dateRange,
  days,
} from '../../lib/leave.js';
import {
  Badge,
  Button,
  Details,
  Field,
  Input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  Section,
  Select,
  Tabs,
  Textarea,
} from '../../components/ui.jsx';
import { LeaveForm } from '../../components/LeaveForm.jsx';
import DocumentsPanel from '../../components/DocumentsPanel.jsx';

export default function RequestPage() {
  const { id } = useParams();
  const location = useLocation();
  const q = useQuery({
    queryKey: ['leave-request', id],
    queryFn: () => api.get(`/api/leave/requests/${id}`),
  });
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState('request');
  const decideRef = useRef(null);
  // Opened from Decide, Approve or Reject in a list: bring the decision box into view. Approve
  // and Reject (D158) also put the cursor on the Approve button or in the comment box.
  const wantsDecide = Boolean(location.state?.decide);
  const intent = ['APPROVE', 'REJECT'].includes(location.state?.decide) ? location.state.decide : null;
  const loaded = Boolean(q.data);
  useEffect(() => {
    if (wantsDecide && loaded && decideRef.current) {
      decideRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (!intent) decideRef.current.focus({ preventScroll: true });
    }
  }, [wantsDecide, intent, loaded]);

  if (q.isPending) return <Loading />;
  if (q.isError) return <LoadError error={q.error} onRetry={() => q.refetch()} />;
  const r = q.data;
  const can = r.can;
  const openChange = r.changes.find((c) => c.status.startsWith('PENDING'));
  // Decisions and answers the viewer owes are shown on the Request view itself, next to the
  // details, so they are seen straight away. Withdrawing and cancelling stay in their own tab.
  const decides =
    can.managerDecide ||
    can.hrDecide ||
    (openChange && (can.changeManagerDecide || can.changeHrDecide)) ||
    can.resubmit ||
    can.accept;
  const actionLabel = can.withdraw && !can.accept ? 'Withdraw' : can.cancel ? 'Cancel leave' : null;
  const handoverSheet = r.documents.find((d) => d.kind === 'HANDOVER');
  const tabs = [
    { id: 'request', label: 'Request' },
    { id: 'documents', label: 'Documents', count: r.documents.length },
    { id: 'history', label: 'History' },
    ...(actionLabel ? [{ id: 'action', label: actionLabel }] : []),
  ];

  return (
    <div className="max-w-6xl">
      <PageHeader
        title={`${r.leaveType.name} · ${r.reference}`}
        description={`${r.employee.name} · ${dateRange(r)}`}
        actions={
          <Badge tone={STATUS_TONES[r.status]}>
            {can.managerDecide || can.hrDecide
              ? 'Awaiting Your Approval'
              : can.accept
                ? 'Awaiting Your Acceptance'
                : STATUS_LABELS[r.status]}
          </Badge>
        }
      />
      {location.state?.submitted && (
        <div className="mb-6">
          <Notice tone="ok" title="Request submitted.">
            {r.status === 'PENDING_HR_APPROVAL' && r.sensitive
              ? 'You marked it sensitive, so it has gone straight to HR.'
              : r.status === 'PENDING_HR_APPROVAL'
                ? 'No active manager is recorded for you, so it has gone straight to HR.'
                : 'Your manager has been asked to review it.'}
            {location.state.uploaded > 0 &&
              ` ${location.state.uploaded} ${location.state.uploaded === 1 ? 'document was' : 'documents were'} attached.`}
          </Notice>
          {location.state.uploadFailed?.length > 0 && (
            <div className="mt-3">
              <Notice tone="danger" title="Some Documents Could Not Be Attached">
                <ul className="list-disc pl-4">
                  {location.state.uploadFailed.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                <p className="mt-1">Your request was still submitted. Upload them again under Documents.</p>
              </Notice>
            </div>
          )}
        </div>
      )}

      {editing ? (
        <ResubmitForm request={r} onDone={() => setEditing(false)} />
      ) : (
        <>
          <Tabs
            label="Request Sections"
            active={tabs.some((t) => t.id === tab) ? tab : 'request'}
            onChange={setTab}
            tabs={tabs}
          />
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === 'request' && (
              <div
                className={
                  decides
                    ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]'
                    : 'grid gap-4'
                }
              >
                {decides && (
                  <div
                    ref={decideRef}
                    tabIndex={-1}
                    className="grid scroll-mt-4 gap-4 outline-none lg:sticky lg:top-4 lg:order-last"
                  >
                    {can.managerDecide && <DecisionPanel request={r} stage="manager" intent={intent} />}
                    {can.hrDecide && <DecisionPanel request={r} stage="hr" intent={intent} />}
                    {openChange && can.changeManagerDecide && (
                      <ChangeDecisionPanel request={r} change={openChange} stage="manager" />
                    )}
                    {openChange && can.changeHrDecide && (
                      <ChangeDecisionPanel request={r} change={openChange} stage="hr" />
                    )}
                    {can.resubmit && (
                      <Section title="Returned For Correction">
                        <p className="mb-3 text-sm">Correct it and send it again.</p>
                        <Button onClick={() => setEditing(true)}>Correct And Resubmit</Button>
                      </Section>
                    )}
                    {can.accept && <OfferPanel request={r} />}
                  </div>
                )}
                <div className="grid min-w-0 gap-4">
                  {r.offer && (
                    <Notice
                      tone="pending"
                      title={can.accept ? 'Your Manager Offered Different Dates' : 'Different Dates Offered'}
                    >
                      <OfferSummary request={r} />
                      {can.accept && (
                        <p className="mt-1">
                          <button
                            type="button"
                            className="font-medium underline"
                            onClick={() => setTab('action')}
                          >
                            Accept Or Withdraw
                          </button>
                        </p>
                      )}
                    </Notice>
                  )}
                  {openChange && !can.changeManagerDecide && !can.changeHrDecide && (
                    <Notice tone="pending" title="Cancellation In Progress">
                      {CHANGE_LABELS[openChange.reasonType]} –{' '}
                      {STATUS_LABELS[openChange.status].toLowerCase()}.
                    </Notice>
                  )}
                  <Approval request={r} />
                  <Section title="Request">
                    <Details
                      items={[
                        ['Employee', `${r.employee.name} (${r.employee.employeeNumber})`],
                        ['Department', r.employee.department],
                        ['Leave Type', r.leaveType.name],
                        ['Dates', dateRange(r)],
                        ['Days Charged', days(r.chargeableDays)],
                        ...(r.eventDate ? [['Date Of Birth', formatDate(r.eventDate)]] : []),
                        ...(r.multipleBirth ? [['Multiple birth', 'Yes']] : []),
                        [
                          'Reason',
                          r.reasonHidden ? (
                            <span className="font-normal text-muted">Visible to HR only</span>
                          ) : (
                            r.reason
                          ),
                        ],
                        ...(r.noticeShortfallReason
                          ? [['Short Notice Reason', r.noticeShortfallReason]]
                          : []),
                        ['Covering', r.handoverContact],
                        // Requests made before the handover sheet (D99) kept written notes.
                        ...(r.handoverNotes ? [['Handover Notes', r.handoverNotes]] : []),
                        [
                          'Handover Sheet',
                          handoverSheet ? (
                            handoverSheet.restricted ? (
                              <span className="font-normal text-muted">Visible to HR only</span>
                            ) : (
                              <a
                                href={`/api/documents/${handoverSheet.id}/download`}
                                className="text-brand hover:underline"
                              >
                                {handoverSheet.name}
                              </a>
                            )
                          ) : (
                            <span className="font-normal text-muted">None attached</span>
                          ),
                        ],
                        [
                          'Manager',
                          r.sensitive
                            ? 'Marked sensitive – sent straight to HR'
                            : r.routedWithoutManager
                              ? 'None recorded – sent straight to HR'
                              : r.assignedManager,
                        ],
                        ['Submitted', formatDateTime(r.submittedAt)],
                      ]}
                    />
                  </Section>
                  <DayBreakdown items={r.days} />
                </div>
              </div>
            )}
            {tab === 'documents' && <DocumentsPanel request={r} />}
            {tab === 'history' && (
              <div className="grid gap-4">
                <History items={r.history} />
                {r.changes.length > 0 && <Changes items={r.changes} />}
              </div>
            )}
            {tab === 'action' && (
              <div className="grid max-w-xl gap-4">
                {can.withdraw && !can.accept && <WithdrawPanel request={r} />}
                {can.cancel && <CancelPanel request={r} />}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function useRefresh(id) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['leave-request', String(id)] });
    qc.invalidateQueries({ queryKey: ['my-requests'] });
    qc.invalidateQueries({ queryKey: ['balances'] });
    qc.invalidateQueries({ queryKey: ['approvals'] });
  };
}

/** Runs one action with its own idempotency key; a failed attempt gets a fresh key. */
function useAction(id) {
  const refresh = useRefresh(id);
  const key = useRef(newActionKey());
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const run = async (name, path, body) => {
    setBusy(name);
    setError(null);
    try {
      const out = await api.post(path, body, { idempotencyKey: key.current });
      key.current = newActionKey();
      refresh();
      return out;
    } catch (err) {
      key.current = newActionKey();
      const detail = err.fields?.length ? err.fields.map((f) => f.message).join(' ') : err.message;
      setError(err.status === 409 ? `${err.message} The page has been refreshed.` : detail);
      if (err.status === 409) refresh();
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { run, busy, error };
}

function DecisionPanel({ request: r, stage, intent }) {
  const { run, busy, error } = useAction(r.id);
  const [transferring, setTransferring] = useState(false);
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(null);
  const isHr = stage === 'hr';
  const decide = (action) => {
    if (action !== 'APPROVE' && !comment.trim()) {
      setMissing(action === 'REJECT' ? 'Give a reason for rejecting.' : 'Say what needs correcting.');
      return;
    }
    setMissing(null);
    run(action, `/api/approvals/requests/${r.id}/${stage}`, {
      action,
      comment: comment.trim() || null,
      version: r.version,
    });
  };
  return (
    <Section title={isHr ? 'HR Decision' : 'Your Decision'} className="border-brand ring-1 ring-brand">
      <div className="space-y-3">
        {isHr && r.documentRequirement && !r.documentRequirement.provided && (
          <Notice tone="pending">
            The policy asks for {r.documentRequirement.description ?? 'a supporting document'}, and none has
            been uploaded. Check before approving, or return the request.
          </Notice>
        )}
        <Field
          id={`comment-${stage}`}
          label="Comment"
          error={missing}
          hint={isHr ? 'Required to reject or return.' : 'Required to reject.'}
        >
          <Textarea
            id={`comment-${stage}`}
            rows={3}
            value={comment}
            invalid={!!missing}
            autoFocus={intent === 'REJECT'}
            placeholder={intent === 'REJECT' ? 'Why is this request rejected?' : undefined}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button
            busy={busy === 'APPROVE'}
            disabled={!!busy}
            autoFocus={intent === 'APPROVE'}
            onClick={() => decide('APPROVE')}
          >
            Approve
          </Button>
          {isHr && (
            <Button
              variant="secondary"
              busy={busy === 'RETURN'}
              disabled={!!busy}
              onClick={() => decide('RETURN')}
            >
              Return For Correction
            </Button>
          )}
          {!isHr && (
            <Button variant="secondary" disabled={!!busy} onClick={() => setTransferring((v) => !v)}>
              Transfer
            </Button>
          )}
          <Button
            variant="danger"
            busy={busy === 'REJECT'}
            disabled={!!busy}
            onClick={() => decide('REJECT')}
          >
            Reject
          </Button>
        </div>
        {transferring && <TransferForm request={r} onCancel={() => setTransferring(false)} />}
      </div>
    </Section>
  );
}

/** The manager offers different dates; the employee then accepts or withdraws (D50). */
function TransferForm({ request: r, onCancel }) {
  const { run, busy, error } = useAction(r.id);
  const [v, setV] = useState({
    startDate: r.startDate,
    endDate: r.endDate,
    startPortion: 'FULL',
    endPortion: 'FULL',
    comment: '',
  });
  const [missing, setMissing] = useState(null);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const send = () => {
    if (!v.comment.trim()) return setMissing('Say why you are offering these dates.');
    setMissing(null);
    run('TRANSFER', `/api/approvals/requests/${r.id}/transfer`, {
      ...v,
      comment: v.comment.trim(),
      version: r.version,
    });
  };
  return (
    <div className="mt-2 grid gap-3 border-t border-rule pt-4 sm:grid-cols-2">
      <p className="text-sm sm:col-span-2">
        Asked for: <span className="font-medium">{dateRange(r)}</span> ({days(r.chargeableDays)})
      </p>
      <Field id="tStart" label="First Day">
        <Input id="tStart" type="date" value={v.startDate} onChange={set('startDate')} />
      </Field>
      <Field id="tEnd" label="Last Day">
        <Input id="tEnd" type="date" value={v.endDate} onChange={set('endDate')} />
      </Field>
      <Field id="tComment" label="Reason" error={missing} className="sm:col-span-2">
        <Textarea id="tComment" rows={2} value={v.comment} invalid={!!missing} onChange={set('comment')} />
      </Field>
      {error && (
        <div className="sm:col-span-2">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <Button busy={busy === 'TRANSFER'} disabled={!!busy} onClick={send}>
          Send To Employee
        </Button>
        <Button variant="secondary" disabled={!!busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function OfferSummary({ request: r }) {
  return (
    <div className="space-y-0.5">
      <p>
        Asked for: {dateRange(r)} ({days(r.chargeableDays)})
      </p>
      <p className="font-medium">
        Offered: {dateRange(r.offer)} ({days(r.offer.chargeableDays)})
      </p>
      {r.offer.comment && (
        <p>
          {r.offer.by ? `${r.offer.by}: ` : ''}
          {r.offer.comment}
        </p>
      )}
    </div>
  );
}

/** The employee accepts the offered dates, or withdraws the request with a reason. */
function OfferPanel({ request: r }) {
  const { run, busy, error } = useAction(r.id);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(null);
  const withdraw = () => {
    if (!reason.trim()) return setMissing('Give a reason for withdrawing.');
    setMissing(null);
    run('WITHDRAW', `/api/leave/requests/${r.id}/withdraw`, { comment: reason.trim(), version: r.version });
  };
  return (
    <Section title="Offered Dates">
      <div className="space-y-4 text-sm">
        <OfferSummary request={r} />
        <div>
          <Button
            busy={busy === 'ACCEPT'}
            disabled={!!busy}
            onClick={() => run('ACCEPT', `/api/leave/requests/${r.id}/accept`, { version: r.version })}
          >
            Accept These Dates
          </Button>
        </div>
        <div className="border-t border-rule pt-4">
          <Field id="withdrawReason" label="Reason For Withdrawing" error={missing}>
            <Textarea
              id="withdrawReason"
              rows={2}
              value={reason}
              invalid={!!missing}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Button
            variant="danger"
            className="mt-3"
            busy={busy === 'WITHDRAW'}
            disabled={!!busy}
            onClick={withdraw}
          >
            Withdraw Request
          </Button>
        </div>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Section>
  );
}

function ChangeDecisionPanel({ request: r, change, stage }) {
  const { run, busy, error } = useAction(r.id);
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(null);
  const decide = (action) => {
    if (action === 'REJECT' && !comment.trim()) return setMissing('Give a reason for rejecting.');
    setMissing(null);
    run(action, `/api/approvals/changes/${change.id}/${stage}`, {
      action,
      comment: comment.trim() || null,
      version: change.version,
    });
  };
  return (
    <Section
      title={stage === 'hr' ? 'HR Decision: Cancellation' : 'Your Decision: Cancellation'}
      description={`${change.reference} · ${CHANGE_LABELS[change.reasonType]}`}
      className="border-brand ring-1 ring-brand"
    >
      <div className="space-y-3 text-sm">
        {change.reason && <p>{change.reason}</p>}
        <p className="text-muted">
          {change.daysToReverse > 0
            ? `${days(change.daysToReverse)} will be returned if approved.`
            : 'No days are returned for this cancellation.'}
        </p>
        <Field id={`change-comment-${stage}`} label="Comment" error={missing}>
          <Textarea
            id={`change-comment-${stage}`}
            rows={2}
            value={comment}
            invalid={!!missing}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="flex gap-2">
          <Button busy={busy === 'APPROVE'} disabled={!!busy} onClick={() => decide('APPROVE')}>
            Approve Cancellation
          </Button>
          <Button
            variant="danger"
            busy={busy === 'REJECT'}
            disabled={!!busy}
            onClick={() => decide('REJECT')}
          >
            Reject
          </Button>
        </div>
      </div>
    </Section>
  );
}

function WithdrawPanel({ request: r }) {
  const { run, busy, error } = useAction(r.id);
  const [confirming, setConfirming] = useState(false);
  return (
    <Section title="Withdraw">
      {error && (
        <div className="mb-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {confirming ? (
        <div className="flex gap-2">
          <Button
            variant="danger"
            busy={!!busy}
            onClick={() => run('WITHDRAW', `/api/leave/requests/${r.id}/withdraw`, { version: r.version })}
          >
            Yes, Withdraw It
          </Button>
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            Keep It
          </Button>
        </div>
      ) : (
        <Button variant="secondary" onClick={() => setConfirming(true)}>
          Withdraw Request
        </Button>
      )}
    </Section>
  );
}

function CancelPanel({ request: r }) {
  const { run, busy, error } = useAction(r.id);
  const options = r.started ? ['RECALLED_BY_MANAGEMENT', 'EARLY_RETURN_BY_CHOICE'] : ['PLANS_CHANGED'];
  const [open, setOpen] = useState(false);
  const [reasonType, setReasonType] = useState(options[0]);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(null);
  const submit = async () => {
    if (!reason.trim()) return setMissing('Explain why.');
    setMissing(null);
    const out = await run('CANCEL', `/api/leave/requests/${r.id}/cancel`, {
      reasonType,
      reason: reason.trim(),
    });
    if (out) setOpen(false);
  };
  return (
    <Section title={r.started ? 'Return Early' : 'Cancel Approved Leave'}>
      <p className="mb-3 text-sm text-muted">
        {r.started
          ? 'Your leave has started. Days are returned only if management recalled you.'
          : 'Cancelling needs your manager’s and HR’s approval. The days are returned once approved.'}
      </p>
      {error && (
        <div className="mb-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {open ? (
        <div className="space-y-3">
          {options.length > 1 && (
            <Field id="reasonType" label="What happened?">
              <Select id="reasonType" value={reasonType} onChange={(e) => setReasonType(e.target.value)}>
                {options.map((o) => (
                  <option key={o} value={o}>
                    {CHANGE_LABELS[o]}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field id="cancelReason" label="Reason" error={missing}>
            <Textarea
              id="cancelReason"
              rows={3}
              value={reason}
              invalid={!!missing}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button busy={!!busy} onClick={submit}>
              Send For Approval
            </Button>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {r.started ? 'Request Early Return' : 'Request Cancellation'}
        </Button>
      )}
    </Section>
  );
}

function ResubmitForm({ request: r, onDone }) {
  const refresh = useRefresh(r.id);
  const [initial] = useState(() => ({
    leaveTypeId: String(r.leaveType.id),
    startDate: r.startDate,
    endDate: r.endDate,
    startPortion: r.startPortion,
    endPortion: r.endPortion,
    eventDate: r.eventDate ?? '',
    multipleBirth: r.multipleBirth,
    reason: r.reason ?? '',
    handoverContactId: r.handoverContactId ? String(r.handoverContactId) : '',
    noticeShortfallReason: r.noticeShortfallReason ?? '',
    sensitive: r.sensitive,
  }));
  const hasSheet = r.documents.some((d) => d.kind === 'HANDOVER');
  const submit = async (payload, idempotencyKey, files = []) => {
    await api.post(
      `/api/leave/requests/${r.id}/resubmit`,
      { ...payload, version: r.version },
      { idempotencyKey },
    );
    // Files that fail here can be uploaded again from the Documents tab.
    for (const file of files) {
      await api.upload(`/api/documents/requests/${r.id}`, file).catch(() => {});
    }
    refresh();
    onDone();
  };
  return (
    <LeaveForm
      initial={initial}
      lockType
      hasHandoverSheet={hasSheet}
      submitLabel="Resubmit Request"
      onSubmit={submit}
      onCancel={onDone}
    />
  );
}

const DECISIONS = ['APPROVE', 'REJECT', 'RETURN', 'TRANSFER'];
const DECISION_TONES = { APPROVE: 'ok', REJECT: 'danger', RETURN: 'pending', TRANSFER: 'pending' };

/**
 * Where the request stands at each stage: the manager's and HR's decisions, who made them, when,
 * and their comment, or who it is waiting for. Read from the history since the latest
 * submission, so a corrected and resubmitted request starts again.
 */
function Approval({ request: r }) {
  const since = r.history.reduce(
    (at, a, i) => (['SUBMIT', 'RESUBMIT', 'ACCEPT'].includes(a.action) ? i : at),
    -1,
  );
  const recent = r.history.slice(since + 1);
  const last = (stage) => recent.filter((a) => a.stage === stage && DECISIONS.includes(a.action)).at(-1);
  const viaManager = !r.sensitive && !r.routedWithoutManager;
  const finished = ['WITHDRAWN', 'CANCELLED', 'REJECTED_BY_MANAGER', 'REJECTED_BY_HR'].includes(r.status);
  const stages = [
    ...(viaManager
      ? [
          {
            key: 'MANAGER',
            title: 'Manager',
            who: r.assignedManager,
            decision: last('MANAGER'),
            waiting: r.status === 'PENDING_MANAGER_APPROVAL',
          },
        ]
      : []),
    {
      key: 'HR',
      title: 'HR',
      who: 'HR',
      decision: last('HR'),
      waiting: r.status === 'PENDING_HR_APPROVAL',
    },
  ];
  return (
    <Section title="Approval">
      <ol className="hairgrid grid grid-cols-2">
        {stages.map((s) => {
          const d = s.decision;
          return (
            <li key={s.key} className="p-3 text-sm first:pl-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{s.title}</span>
                {d ? (
                  <Badge tone={DECISION_TONES[d.action]}>{ACTION_LABELS[d.action]}</Badge>
                ) : s.waiting ? (
                  <Badge tone="pending">Waiting For A Decision</Badge>
                ) : (
                  <Badge tone="neutral">{finished ? 'Not Needed' : 'Not Yet'}</Badge>
                )}
              </div>
              {d ? (
                <>
                  <p className="mt-1 text-muted">
                    {d.actor}
                    {d.onBehalfOf ? ` on behalf of ${d.onBehalfOf}` : ''} · {formatDateTime(d.at)}
                  </p>
                  {d.comment && <p className="mt-2 whitespace-pre-line">“{d.comment}”</p>}
                </>
              ) : (
                <p className="mt-1 text-muted">
                  {s.waiting
                    ? s.key === 'HR'
                      ? 'With HR for the final decision.'
                      : `With ${s.who ?? 'the manager'} for review.`
                    : s.key === 'HR' && !finished
                      ? 'HR gives the final decision after the manager.'
                      : '—'}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function History({ items }) {
  return (
    <Section title="History">
      {items.length === 0 ? (
        <p className="muted-text">No actions yet.</p>
      ) : (
        <ol className="space-y-3 text-sm">
          {items.map((a, i) => (
            <li key={i} className="border-l-2 border-rule pl-3">
              <p>
                <span className="font-medium">{ACTION_LABELS[a.action] ?? a.action}</span> by {a.actor}
                {a.onBehalfOf && <span className="text-muted"> on behalf of {a.onBehalfOf}</span>}
                <span className="text-muted"> · {STAGE_LABELS[a.stage]}</span>
              </p>
              <p className="text-xs text-muted">{formatDateTime(a.at)}</p>
              {a.comment && <p className="mt-1 whitespace-pre-line">{a.comment}</p>}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

function Changes({ items }) {
  return (
    <Section title="Cancellation Requests">
      <ul className="space-y-4 text-sm">
        {items.map((c) => (
          <li key={c.id}>
            <p>
              <span className="font-medium">{c.reference}</span> ·{' '}
              {CHANGE_LABELS[c.reasonType] ?? CHANGE_LABELS[c.type]}{' '}
              <Badge tone={STATUS_TONES[c.status]}>{STATUS_LABELS[c.status] ?? c.status}</Badge>
            </p>
            {c.reason && <p className="mt-1 text-muted">{c.reason}</p>}
            <ul className="mt-2 space-y-1 border-l-2 border-rule pl-3">
              {c.history.map((a, i) => (
                <li key={i}>
                  {ACTION_LABELS[a.action] ?? a.action} by {a.actor}{' '}
                  <span className="text-xs text-muted">{formatDateTime(a.at)}</span>
                  {a.comment && <span className="block text-muted">{a.comment}</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function DayBreakdown({ items }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <Section
      title="Day By Day"
      actions={
        <Button variant="ghost" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide' : 'Show'}
        </Button>
      }
    >
      {open ? (
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          {items.map((d) => (
            <li key={d.date} className="flex justify-between gap-3">
              <span>{formatDate(d.date)}</span>
              <span className="text-muted">
                {d.charged > 0
                  ? days(d.charged)
                  : d.exclusion === 'PUBLIC_HOLIDAY'
                    ? (d.holiday ?? 'Public holiday')
                    : 'Not a working day'}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted-text">
          {items.length} calendar {items.length === 1 ? 'day' : 'days'},{' '}
          {days(Math.round(items.reduce((s, d) => s + d.charged, 0) * 100) / 100)} charged.
        </p>
      )}
    </Section>
  );
}
