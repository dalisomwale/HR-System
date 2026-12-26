/*
 * Department Managers (D88). Someone with the DEPARTMENT_MANAGER role manages everyone active in
 * their own department, as if they all reported to them: they approve those people's leave at
 * the manager stage and see them on the team pages and in reports. Who reports to whom still
 * applies as well; a request goes to the line manager when there is one, and to the
 * Department Manager when there is not.
 *
 * A Leave role with Manager Approvals set to "Whole department" does the same in Leave
 * management (D146). Other modules ask with { positionOnly: true } and count only the position.
 */
import { DEPARTMENT_APPROVAL } from '../access/modules.js';

const ROLE = 'DEPARTMENT_MANAGER';

/** Ids of people who approve leave for their department: the position, or the Leave role right. */
function approverIds(db, { positionOnly = false } = {}) {
  const byPosition = db('employee_roles as er')
    .join('roles as r', 'r.id', 'er.role_id')
    .where('r.code', ROLE)
    .select('er.employee_id');
  if (positionOnly) return byPosition;
  return byPosition.union(
    db('access_users as u')
      .join('access_role_permissions as p', 'p.role_id', 'u.role_id')
      .where({ 'u.module': 'leave', 'u.is_active': true, 'p.permission': DEPARTMENT_APPROVAL })
      .select('u.employee_id'),
  );
}

/** Active people in the departments this person manages (never themselves). */
export async function managedMembers(db, managerId, options) {
  const me = await db('employees')
    .where({ id: managerId, status: 'ACTIVE' })
    .whereIn('id', approverIds(db, options))
    .first('department_id');
  if (!me?.department_id) return [];
  return db('employees')
    .where({ department_id: me.department_id, status: 'ACTIVE' })
    .whereNot({ id: managerId })
    .pluck('id');
}

/**
 * Active managers of an employee's department, other than the employee: Department Managers
 * first, then people whose Leave role approves for the whole department.
 */
export async function departmentManagersOf(db, employee) {
  if (!employee?.department_id) return [];
  const people = await db('employees as e')
    .where({ 'e.department_id': employee.department_id, 'e.status': 'ACTIVE' })
    .whereIn('e.id', approverIds(db))
    .whereNot('e.id', employee.id)
    .orderBy('e.id')
    .pluck('e.id');
  if (people.length < 2) return people;
  const positions = new Set(
    await approverIds(db, { positionOnly: true })
      .whereIn('er.employee_id', people)
      .then((rows) => rows.map((r) => r.employee_id)),
  );
  return [...people.filter((id) => positions.has(id)), ...people.filter((id) => !positions.has(id))];
}

/** True when the person manages the department of this employee. */
export async function managesEmployee(db, managerId, employeeId) {
  const employee = await db('employees').where({ id: employeeId }).first('id', 'department_id');
  return (await departmentManagersOf(db, employee)).includes(managerId);
}
