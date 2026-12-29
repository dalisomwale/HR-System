import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, qs } from '../../lib/api.js';
import { EmptyState, LoadError, Loading, PageHeader, Section, Select } from '../../components/ui.jsx';
import { MembersBody } from './MembersPage.jsx';
import { BalanceTiles } from '../leave/BalanceTiles.jsx';
import { RequestTable, YearSelect } from '../leave/MyLeavePage.jsx';

/*
 * HR › Members (D157): like the manager's Members page, for everyone in the group, chosen by
 * company and department. Each person's leave opens on its own page.
 */
export default function HrMembersPage() {
  const [params, setParams] = useSearchParams();
  const companyId = params.get('companyId') ?? '';
  const departmentId = params.get('departmentId') ?? '';
  const q = useQuery({
    queryKey: ['hr-members', companyId, departmentId],
    queryFn: () => api.get(`/api/dashboard/hr/members${qs({ companyId, departmentId })}`),
    placeholderData: (prev) => prev,
  });
  const set = (next) =>
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  const departments = (q.data?.departments ?? []).filter(
    (d) => !companyId || String(d.companyId) === companyId,
  );
  return (
    <div className="stack">
      <PageHeader
        title="Members"
        actions={
          q.data && (
            <>
              <Select
                aria-label="Company"
                className="w-64"
                value={companyId}
                onChange={(e) => set({ companyId: e.target.value })}
              >
                <option value="">All Companies</option>
                {q.data.companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Department"
                className="w-56"
                value={departmentId}
                onChange={(e) => set({ companyId, departmentId: e.target.value })}
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </>
          )
        }
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <MembersBody d={q.data} wide leaveLink={(m) => `/hr/members/${m.id}`} />
      )}
    </div>
  );
}

/** One person's leave for a year: their balances and every request, as they see them. */
export function HrMemberLeavePage() {
  const { id } = useParams();
  const [year, setYear] = useState(new Date().getFullYear());
  const q = useQuery({
    queryKey: ['hr-member', id, year],
    queryFn: () => api.get(`/api/dashboard/hr/members/${id}${qs({ year })}`),
    placeholderData: (prev) => prev,
  });
  const e = q.data?.employee;
  return (
    <div className="stack">
      <PageHeader
        title={e ? e.name : 'Member'}
        description={
          e ? [e.jobTitle, e.department, e.company, e.employeeNumber].filter(Boolean).join(' · ') : undefined
        }
        actions={<YearSelect year={year} setYear={setYear} />}
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <Section title={`Leave Balances, ${q.data.year}`}>
            <BalanceTiles items={q.data.balances} />
          </Section>
          <Section title={`Leave Requests, ${q.data.year}`}>
            {q.data.requests.length === 0 ? (
              <EmptyState title={`No leave requests in ${q.data.year}.`} />
            ) : (
              <RequestTable items={q.data.requests} />
            )}
          </Section>
        </>
      )}
    </div>
  );
}
