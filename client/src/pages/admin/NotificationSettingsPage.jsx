import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { api } from '../../lib/api.js';
import {
  Badge,
  Button,
  Input,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  Section,
  Select,
  Table,
  Tabs,
  Td,
  Th,
} from '../../components/ui.jsx';

/**
 * Admin › Notification Settings, in every application (D113, D159).
 *   Emails  for each kind of notification: whether it is sent (in the system), whether it is
 *           also emailed, who receives it, and who is copied (Cc) on its email. Notifications
 *           that ask someone to act are always sent; only their email can be switched off.
 *   People  emails on or off for each person who uses the application. Off: they still get the
 *           application's notifications in the system, but none of its emails.
 */
export default function NotificationSettingsPage({ app = 'leave' }) {
  const q = useQuery({
    queryKey: ['notification-settings', app],
    queryFn: () => api.get(`/api/notification-settings/${app}`),
  });
  const [tab, setTab] = useState('emails');

  if (q.isError) return <LoadError error={q.error} onRetry={q.refetch} />;
  if (q.isPending) return <Loading />;

  return (
    <div className="max-w-6xl">
      <PageHeader title="Notification Settings" />
      {!q.data.emailEnabled && (
        <div className="mb-4">
          <Notice tone="pending">
            Email is switched off on this server, so only the notifications in the system are sent for now.
            The choices below take effect as soon as email is switched on
            {app === 'leave' ? (
              <>
                {' '}
                (see{' '}
                <Link to="/admin/emails" className="text-brand hover:underline">
                  Emails
                </Link>
                )
              </>
            ) : null}
            .
          </Notice>
        </div>
      )}
      <Tabs
        label="Notification Settings"
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'emails', label: 'Emails' },
          {
            id: 'people',
            label: 'People',
            count: q.data.people.filter((p) => p.member && !p.emailsOn).length || undefined,
          },
        ]}
      />
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'emails' ? <EmailsTab app={app} data={q.data} /> : <PeopleTab app={app} data={q.data} />}
      </div>
    </div>
  );
}

function EmailsTab({ app, data }) {
  const qc = useQueryClient();
  const [v, setV] = useState(null); // key -> { inApp, email, copies: [id] }
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => {
    setV(
      Object.fromEntries(
        data.groups
          .flatMap((g) => g.items)
          .map((i) => [i.key, { inApp: i.inApp, email: i.email, copies: i.copies.map((c) => c.id) }]),
      ),
    );
  }, [data]);
  if (!v) return <Loading />;

  const items = data.groups.flatMap((g) => g.items);
  const names = new Map(data.people.map((p) => [p.id, p]));
  for (const i of items) for (const c of i.copies) if (!names.has(c.id)) names.set(c.id, c);
  const sameCopies = (i) =>
    JSON.stringify([...v[i.key].copies].sort()) === JSON.stringify(i.copies.map((c) => c.id).sort());
  const changed = items.some(
    (i) => v[i.key].inApp !== i.inApp || v[i.key].email !== i.email || !sameCopies(i),
  );
  const set = (key, patch) =>
    setV((x) => {
      const next = { ...x[key], ...patch };
      if (!next.inApp) next.email = false; // no email without the notification
      return { ...x, [key]: next };
    });
  const reset = () =>
    setV(Object.fromEntries(items.map((i) => [i.key, { inApp: true, email: i.emailByDefault, copies: [] }])));
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.put(`/api/notification-settings/${app}`, {
        items: items.map((i) => ({ key: i.key, ...v[i.key] })),
      });
      qc.setQueryData(['notification-settings', app], r);
      setMsg({ tone: 'ok', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy(false);
    }
  };
  // Anyone active with an email address can be copied.
  const choosable = data.people.filter((p) => p.hasEmail);

  return (
    <div className="stack">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="muted-text max-w-2xl">
          Choose which notifications are sent and emailed, and who is copied on each email. Those copied get
          the email as a copy (Cc), once, even when it goes to several people.
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={reset}>
            Restore Defaults
          </Button>
          <Button onClick={save} busy={busy} disabled={!changed}>
            Save Changes
          </Button>
        </div>
      </div>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {data.groups.map((g) => (
        <Section key={g.title} title={g.title} description={g.hint}>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Notification</th>
                  <th className="w-20 text-center">Sent</th>
                  <th className="w-20 text-center">Email</th>
                  <th className="min-w-64">Copy To</th>
                </tr>
              </thead>
              <tbody>
                {g.items.map((i) => {
                  const cur = v[i.key];
                  return (
                    <tr key={i.key} className={cur.inApp ? '' : 'text-muted'}>
                      <td className="align-top">
                        <div className="font-semibold">
                          {i.label}
                          {i.required && (
                            <span className="ml-2 align-middle">
                              <Badge tone="brand">Always Sent</Badge>
                            </span>
                          )}
                        </div>
                        <div className="muted-text text-sm">{i.description}</div>
                        {i.to && <div className="mt-0.5 text-xs text-ink-2">To: {i.to}</div>}
                      </td>
                      <td className="text-center align-top">
                        <input
                          type="checkbox"
                          className="mt-1 size-4 accent-brand"
                          checked={cur.inApp}
                          disabled={i.required}
                          title={i.required ? 'Asks someone to act, so it is always sent.' : undefined}
                          onChange={(e) => set(i.key, { inApp: e.target.checked })}
                          aria-label={`Send “${i.label}”`}
                        />
                      </td>
                      <td className="text-center align-top">
                        <input
                          type="checkbox"
                          className="mt-1 size-4 accent-brand"
                          checked={cur.email}
                          disabled={!cur.inApp}
                          onChange={(e) => set(i.key, { email: e.target.checked })}
                          aria-label={`Email “${i.label}”`}
                        />
                      </td>
                      <td className="align-top">
                        <Copies
                          label={i.label}
                          ids={cur.copies}
                          names={names}
                          choosable={choosable}
                          disabled={!cur.email}
                          onChange={(copies) => set(i.key, { copies })}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Section>
      ))}
    </div>
  );
}

/** The people copied on one kind of email, each removable, and a list to add another. */
function Copies({ label, ids, names, choosable, disabled, onChange }) {
  const options = choosable.filter((p) => !ids.includes(p.id));
  return (
    <div className={disabled ? 'opacity-60' : ''}>
      {ids.length > 0 && (
        <ul className="mb-1.5 flex flex-wrap gap-1.5">
          {ids.map((id) => (
            <li
              key={id}
              className="inline-flex items-center gap-1 rounded-sm border border-rule bg-white py-0.5 pr-1 pl-2 text-xs"
            >
              {names.get(id)?.name ?? `Employee ${id}`}
              <button
                type="button"
                className="rounded-sm p-0.5 text-muted hover:bg-hover hover:text-danger"
                aria-label={`Stop copying ${names.get(id)?.name ?? 'this person'} on “${label}”`}
                onClick={() => onChange(ids.filter((x) => x !== id))}
              >
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Select
        aria-label={`Copy someone on “${label}”`}
        value=""
        disabled={disabled}
        onChange={(e) => e.target.value && onChange([...ids, Number(e.target.value)])}
      >
        <option value="">{disabled ? 'Email is off' : 'Add someone…'}</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.jobTitle ? ` – ${p.jobTitle}` : ''}
          </option>
        ))}
      </Select>
    </div>
  );
}

function PeopleTab({ app, data }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState('all');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const members = data.people.filter((p) => p.member);
  const term = search.trim().toLowerCase();
  const rows = members.filter(
    (p) =>
      (only === 'all' || (only === 'off' ? !p.emailsOn : p.emailsOn)) &&
      (!term || [p.name, p.jobTitle, p.department].some((x) => x && x.toLowerCase().includes(term))),
  );
  const toggle = async (p) => {
    setBusy(p.id);
    setError(null);
    try {
      const r = await api.put(`/api/notification-settings/${app}/people/${p.id}`, { emailsOn: !p.emailsOn });
      qc.setQueryData(['notification-settings', app], (d) => ({
        ...d,
        people: d.people.map((x) => (x.id === p.id ? { ...x, emailsOn: r.emailsOn } : x)),
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const off = members.filter((p) => !p.emailsOn).length;

  return (
    <div className="stack">
      <p className="muted-text max-w-2xl">
        Everyone who uses this application gets its emails unless they are switched off here. Switched off,
        they still see its notifications in the system. {off > 0 && `${off} switched off.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search people"
          placeholder="Search by name, job title or department"
          className="max-w-sm"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select aria-label="Show" className="w-44" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="all">Everyone</option>
          <option value="on">Emails on</option>
          <option value="off">Emails off</option>
        </Select>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      {rows.length === 0 ? (
        <p className="muted-text">
          {members.length ? 'Nobody matches.' : 'Nobody uses this application yet.'}
        </p>
      ) : (
        <Table tools={false}>
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Job Title</Th>
              <Th>Department</Th>
              <Th>Emails</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <Td>
                  <span className="font-medium">{p.name}</span>
                  {!p.hasEmail && <span className="block text-xs text-muted">No email address</span>}
                </Td>
                <Td>{p.jobTitle ?? '—'}</Td>
                <Td>{p.department ?? '—'}</Td>
                <Td>
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand"
                      checked={p.emailsOn}
                      disabled={busy === p.id}
                      onChange={() => toggle(p)}
                      aria-label={`Emails for ${p.name}`}
                    />
                    <span className={p.emailsOn ? 'text-ok' : 'text-muted'}>{p.emailsOn ? 'On' : 'Off'}</span>
                  </label>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
