import { Link, useLocation, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { can, useMe } from '../lib/auth.jsx';

/*
 * Where you are in Leave Management (D68), the same way as in Employee Management:
 * Leave management › Leave types › Annual leave. Worked out from the address; names come from
 * the queries the pages already use.
 */

const ROOT = { label: 'Leave Management', to: '/home' };
const PAGES = {
  '/home': 'Home',
  '/leave/apply': 'Apply For Leave',
  '/leave/policy': 'Leave Policy',
  '/leave/balances': 'My Leave Balances',
  '/notifications': 'Notifications',
  '/team': 'Departmental Overview',
  '/team/members': 'Members',
  '/team/notifications': 'Department Notifications',
  '/hr/notifications': 'HR Notifications',
  '/hr/members': 'Members',
  '/approvals': 'Approvals',
  '/delegation': 'Delegation',
  '/hr/approvals': 'HR Approvals',
  '/admin/leave-types': 'Leave Types',
  '/admin/delegations': 'Delegations',
  '/admin/holidays': 'Public Holidays',
  '/admin/schedules': 'Working Schedules',
  '/reports': 'Leave Reports',
  '/admin/roles': 'Roles',
  '/admin/settings': 'Workflow Settings',
  '/admin/notifications': 'Notifications',
  '/admin/emails': 'Emails',
  '/admin/audit': 'Audit Trail',
  '/admin/users': 'Users',
};

/** The page's name for the phone top bar (D158). */
export function pageTitle(pathname) {
  if (PAGES[pathname]) return PAGES[pathname];
  if (pathname === '/hr') return 'Overview';
  if (/^\/leave\/requests\/\d+/.test(pathname)) return 'Leave Request';
  if (/^\/hr\/members\/\d+/.test(pathname)) return 'Member';
  if (/^\/admin\/leave-types\/\d+/.test(pathname)) return 'Leave Type';
  return ROOT.label;
}

export default function LeaveTrail() {
  const { pathname } = useLocation();
  const [search] = useSearchParams();
  const { data: me } = useMe();
  const requestId = pathname.match(/^\/leave\/requests\/(\d+)/)?.[1];
  const leaveTypeId = pathname.match(/^\/admin\/leave-types\/(\d+)/)?.[1];
  const memberId = pathname.match(/^\/hr\/members\/(\d+)/)?.[1];
  const request = useQuery({
    queryKey: ['leave-request', requestId],
    queryFn: () => api.get(`/api/leave/requests/${requestId}`),
    enabled: !!requestId,
  });
  const leaveType = useQuery({
    queryKey: ['admin-leave-type', leaveTypeId],
    queryFn: () => api.get(`/api/admin/leave-types/${leaveTypeId}`),
    enabled: !!leaveTypeId,
  });
  // The member's page has already loaded this year's view; the name comes from it.
  const member = useQuery({
    queryKey: ['hr-member', memberId, new Date().getFullYear()],
    queryFn: () => api.get(`/api/dashboard/hr/members/${memberId}`),
    enabled: !!memberId,
  });
  const reports = useQuery({
    queryKey: ['reports', '/api/reports'],
    queryFn: () => api.get('/api/reports'),
    enabled: pathname === '/reports',
  });

  const trail = [ROOT];
  if (pathname === '/hr') {
    trail.push({ label: can(me, 'leave.approve_final') ? 'HR Overview' : 'Group Overview' });
  } else if (memberId) {
    trail.push({ label: 'Members', to: '/hr/members' }, { label: member.data?.employee.name ?? '…' });
  } else if (requestId) {
    // A request sits under the place it is usually reached from: your own leave, or the
    // approvals of whoever is looking at it.
    const r = request.data;
    const own = r && r.employee?.id === me?.id;
    const parent = own
      ? { label: 'My Leave Balances', to: '/leave/balances' }
      : can(me, 'leave.approve_final')
        ? { label: 'HR Approvals', to: '/hr/approvals' }
        : me?.isManager || me?.isDelegate
          ? { label: 'Approvals', to: '/approvals' }
          : { label: 'Group Overview', to: '/hr' };
    trail.push(parent, { label: r ? (r.reference ?? 'Draft Request') : '…' });
  } else if (leaveTypeId) {
    trail.push({ label: 'Leave Types', to: '/admin/leave-types' }, { label: leaveType.data?.name ?? '…' });
  } else if (pathname === '/reports') {
    const items = reports.data?.items ?? [];
    const chosen = items.find((x) => x.id === search.get('report')) ?? items[0];
    trail.push(chosen ? { label: 'Leave Reports', to: '/reports' } : { label: 'Leave Reports' });
    if (chosen) trail.push({ label: chosen.title });
  } else if (PAGES[pathname]) {
    trail.push({ label: PAGES[pathname] });
  } else {
    return null;
  }

  return <Trail items={trail} />;
}

/** The path shown at the top of a page: links to each step, the last one plain. */
export function Trail({ items }) {
  return (
    <nav aria-label="You are here" className="mb-3.5">
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.88rem] text-muted">
        {items.map((t, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${t.label}-${i}`} className={`flex items-center gap-1.5 ${last ? 'min-w-0' : ''}`}>
              {i > 0 && (
                <span className="text-[#b3b9c6]" aria-hidden>
                  &rsaquo;
                </span>
              )}
              {last || !t.to ? (
                <span aria-current="page" className="font-semibold text-ink-2">
                  {t.label}
                </span>
              ) : (
                <Link to={t.to} className="font-medium text-brand hover:underline">
                  {t.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
