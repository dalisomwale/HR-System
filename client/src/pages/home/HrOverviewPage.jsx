import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.js';
import { can, useMe } from '../../lib/auth.jsx';
import { LoadError, Loading, PageHeader, Section, Select, Table, Td, Th } from '../../components/ui.jsx';
import { RequestList, Stat, Stats, Waiting } from './dashboard-ui.jsx';
import { BarList } from '../../components/charts.jsx';
import { LeaveTypeChart, OutcomesDonut, PeopleOffChart, TypeDonut } from './dashboard-charts.jsx';

export default function HrOverviewPage() {
  const [params, setParams] = useSearchParams();
  const companyId = params.get('companyId') ?? '';
  const q = useQuery({
    queryKey: ['dashboard', 'hr', companyId],
    queryFn: () => api.get(`/api/dashboard/hr${companyId ? `?companyId=${companyId}` : ''}`),
  });
  const companies = q.data?.companies ?? [];
  const { data: me } = useMe();
  return (
    <div className="stack">
      <PageHeader
        title={can(me, 'leave.approve_final') ? 'HR Overview' : 'Group Overview'}
        description={companies.find((c) => String(c.id) === companyId)?.name}
        actions={
          companies.length > 0 && (
            <Select
              aria-label="Company"
              className="w-72"
              value={companyId}
              onChange={(e) =>
                setParams(e.target.value ? { companyId: e.target.value } : {}, { replace: true })
              }
            >
              <option value="">Altus Group</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )
        }
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <Body d={q.data} />
      )}
    </div>
  );
}

function Body({ d }) {
  const { data: me } = useMe();
  // Directors see the same figures but do not approve, so the approval queue is not linked.
  const approvals = can(me, 'leave.approve_final') ? '/hr/approvals' : undefined;
  const ex = d.exceptions;
  return (
    <>
      <Stats cols={3} color>
        <Stat label="Waiting For HR" value={d.awaitingHr.length} to={approvals} />
        <Stat label="Overdue" value={ex.overdue} tone="danger" />
        <Stat label="On Leave Today" value={d.onLeave.length} />
      </Stats>

      {d.companyCards?.length > 0 && (
        <Section title="Companies">
          <CompanyCards items={d.companyCards} />
        </Section>
      )}

      <div className="grid-2">
        <Section title={`Requests For ${d.charts.year}`} description="Where each request stands now">
          <OutcomesDonut outcomes={d.charts.outcomes} />
        </Section>
        <Section title={`Days Taken By Leave Type, ${d.charts.year}`} description="Approved days">
          <TypeDonut
            label={`Approved Days By Leave Type, ${d.charts.year}`}
            empty={`No approved leave yet in ${d.charts.year}.`}
            items={d.charts.byType}
          />
        </Section>
      </div>

      <Section title="Who Is Off In The Next 30 Days">
        <PeopleOffChart daily={d.charts.offDaily} />
      </Section>

      <Section title={`Leave Taken By Month, ${d.charts.year}`} description="Approved days by leave type">
        <LeaveTypeChart byType={d.charts.monthlyByType} year={d.charts.year} />
      </Section>

      <Section title="Waiting For Final Approval">
        <RequestList
          items={d.awaitingHr}
          yourTurn={approvals ? 'PENDING_HR_APPROVAL' : undefined}
          showEmployee
          showCompany={!d.companyId}
          empty="Nothing is waiting for HR."
          extra={(r) => <Waiting r={r} />}
        />
      </Section>

      <Section title="On Leave Today">
        <RequestList
          items={d.onLeave}
          showEmployee
          showCompany={!d.companyId}
          empty="Nobody is on leave today."
        />
      </Section>

      {!d.companyId && d.utilisation.companies.length > 1 && (
        <Section title={`Annual Leave Taken By Company, ${d.utilisation.year}`}>
          <Table>
            <thead>
              <tr>
                <Th>Company</Th>
                <Th className="text-right">Staff</Th>
                <Th className="text-right">Days Approved</Th>
                <Th className="text-right">Per Person</Th>
              </tr>
            </thead>
            <tbody>
              {d.utilisation.companies.map((c) => (
                <tr key={c.company}>
                  <Td>{c.company}</Td>
                  <Td className="text-right">{c.headcount}</Td>
                  <Td className="text-right">{c.annualDaysApproved}</Td>
                  <Td className="text-right">{c.perPerson}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Section>
      )}

      <Section title={`Annual Leave Taken By Department, ${d.utilisation.year}`}>
        {d.utilisation.rows.length === 0 ? (
          <p className="muted-text">No active employees.</p>
        ) : (
          <div className="space-y-5">
            <div className="max-w-2xl">
              <p className="mb-3 text-xs text-muted">Annual leave days approved per person</p>
              <BarList
                format={(n) => `${n} days`}
                items={[...d.utilisation.rows]
                  .sort((a, b) => b.perPerson - a.perPerson)
                  .map((u) => ({
                    key: `${u.company}|${u.department}`,
                    label: u.department,
                    sub: d.companyId ? `${u.headcount} staff` : `${u.company} · ${u.headcount} staff`,
                    value: u.perPerson,
                  }))}
              />
            </div>
            <Table>
              <thead>
                <tr>
                  <Th>Department</Th>
                  <Th className="text-right">Staff</Th>
                  <Th className="text-right">Days Approved</Th>
                  <Th className="text-right">Per Person</Th>
                </tr>
              </thead>
              <tbody>
                {d.utilisation.rows.map((u) => (
                  <tr key={`${u.company}|${u.department}`}>
                    <Td>
                      {u.department}
                      {!d.companyId && <p className="text-xs text-muted">{u.company}</p>}
                    </Td>
                    <Td className="text-right">{u.headcount}</Td>
                    <Td className="text-right">{u.annualDaysApproved}</Td>
                    <Td className="text-right">{u.perPerson}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Section>
    </>
  );
}

/** One card per company on the group overview (D157); each opens that company's overview. */
function CompanyCards({ items }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((c) => (
        <li key={c.id}>
          <Link
            to={`/hr?companyId=${c.id}`}
            className="block h-full rounded-md border border-rule bg-white px-4 py-3 shadow-card hover:border-brand"
          >
            <span className="block font-semibold text-ink">{c.name}</span>
            <span className="block text-xs text-muted">
              {c.staff} {c.staff === 1 ? 'person' : 'people'}
            </span>
            <span className="mt-2.5 grid grid-cols-3 gap-2">
              <Figure value={c.waitingForHr} label="Waiting For HR" strong />
              <Figure value={c.withManagers} label="With Managers" />
              <Figure value={c.onLeaveToday} label="On Leave Today" />
            </span>
            {c.overdue > 0 && (
              <span className="mt-2 block text-xs font-medium text-danger">{c.overdue} overdue</span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Figure({ value, label, strong = false }) {
  return (
    <span className="block">
      <span
        className={`block font-head text-xl font-bold tabular-nums ${strong && value > 0 ? 'text-brand' : 'text-ink'}`}
      >
        {value}
      </span>
      <span className="block text-[0.72rem] leading-tight text-muted">{label}</span>
    </span>
  );
}
