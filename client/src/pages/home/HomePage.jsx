import { useQuery } from '@tanstack/react-query';
import { CalendarPlus } from 'lucide-react';
import { api } from '../../lib/api.js';
import { can, hasRole, seesWholeGroup, useMe } from '../../lib/auth.jsx';
import { formatDate } from '../../lib/format.js';
import { days } from '../../lib/leave.js';
import { ButtonLink, LoadError, Loading, PageHeader } from '../../components/ui.jsx';
import { Attention, Block, BlockLink, Figure, Figures } from '../../components/flat.jsx';
import { RequestList } from './dashboard-ui.jsx';
import { MonthlyLeaveChart } from './dashboard-charts.jsx';

/*
 * Leave Management › Home, in the flat style (D148): what you have, what needs you, and what is
 * coming. Approvers see their queues as figures.
 */
export default function HomePage() {
  const { data: me } = useMe();
  const q = useQuery({
    queryKey: ['dashboard', 'employee'],
    queryFn: () => api.get('/api/dashboard/employee'),
  });

  return (
    <div className="flat-page">
      <PageHeader
        title={me?.firstName ? `Hello, ${me.firstName}` : 'Home'}
        actions={
          <ButtonLink to="/leave/apply" variant="primary">
            <CalendarPlus aria-hidden /> Apply For Leave
          </ButtonLink>
        }
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <Body d={q.data} me={me} />
      )}
    </div>
  );
}

function Body({ d, me }) {
  const i = d.insights;
  const approver = me.isManager || me.isDelegate || hasRole(me, 'HR_ADMIN');
  return (
    <>
      <Figures>
        <Figure
          label={i.main ? `${i.main.leaveType} Left` : 'Days Left'}
          value={i.main ? i.main.available : '—'}
          unit={i.main ? 'days' : undefined}
          tone="brand"
          to="/leave/balances"
        />
        <Figure label={`Taken In ${d.year}`} value={i.takenThisYear} unit="days" to="/leave/balances" />
        <Figure
          label="Pending"
          value={i.awaitingDecision}
          tone={i.awaitingDecision > 0 ? 'warn' : undefined}
          to="/leave/balances"
        />
        {i.onLeaveNow ? (
          <Figure
            label="On Leave Until"
            value={formatDate(i.onLeaveNow.endDate)}
            to={`/leave/requests/${i.onLeaveNow.id}`}
          />
        ) : (
          <Figure
            label="Next Leave"
            value={i.nextLeave ? formatDate(i.nextLeave.startDate) : 'None'}
            note={i.nextLeave ? days(i.nextLeave.chargeableDays) : undefined}
            to={i.nextLeave ? `/leave/requests/${i.nextLeave.id}` : '/leave/apply'}
          />
        )}
        {approver && (
          <Figure
            label="To Approve"
            value={i.teamApprovals ?? 0}
            tone={i.teamApprovals > 0 ? 'warn' : undefined}
            to="/approvals"
          />
        )}
        {can(me, 'leave.approve_final') && (
          <Figure
            label="HR Approvals"
            value={i.hrApprovals ?? 0}
            tone={i.hrApprovals > 0 ? 'warn' : undefined}
            to="/hr/approvals"
          />
        )}
        {seesWholeGroup(me) && !can(me, 'leave.approve_final') && (
          <Figure label="Group Overview" value="View" to="/hr" />
        )}
      </Figures>

      <Attention
        items={d.actions.map((a) => ({
          key: `${a.kind}-${a.requestId}`,
          to: `/leave/requests/${a.requestId}`,
          text: a.text,
        }))}
      />

      <div className="flat-columns">
        <Block title="Waiting For A Decision">
          <RequestList items={d.pending} empty="Nothing waiting." />
        </Block>
        <Block title="Upcoming Leave" action={<BlockLink to="/leave/balances">All Leave</BlockLink>}>
          <RequestList items={d.upcoming} empty="No leave booked." />
        </Block>
      </div>

      <Block title={`Your Leave In ${d.year}`}>
        <div className="pt-4">
          <MonthlyLeaveChart months={d.charts.monthly} year={d.year} />
        </div>
      </Block>
    </>
  );
}
