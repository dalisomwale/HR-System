/*
 * HR's copies of "undecided leave about to start" now have their own type, so they are listed
 * under Human Resource Dept › Notifications rather than with a manager's (D157). Ones already
 * sent to HR (their text says the request is waiting for HR) move to the new type.
 */
const HR_TEXT = '%is still waiting for HR.';

export async function up(knex) {
  await knex('notifications')
    .where({ event_type: 'LEAVE_UNDECIDED_SOON' })
    .andWhere('body', 'like', HR_TEXT)
    .update({ event_type: 'LEAVE_UNDECIDED_SOON_HR' });
}

export async function down(knex) {
  await knex('notifications')
    .where({ event_type: 'LEAVE_UNDECIDED_SOON_HR' })
    .update({ event_type: 'LEAVE_UNDECIDED_SOON' });
}
