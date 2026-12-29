/**
 * Project owner, 29 Dec 2026 (D159): in every application the System Admin manages who gets its
 * emails.
 *   notification_copies  people copied (Cc) on a kind of email, as listed on the application's
 *                        Notification Settings page (catalog.js)
 *   email_optouts        people who get no emails from an application (they still get its
 *                        notifications in the system)
 *   email_outbox.cc_addresses  the copies on a queued email
 */
export async function up(knex) {
  await knex.schema.createTable('notification_copies', (t) => {
    t.increments('id').primary();
    t.string('notification_key', 60).notNullable();
    t.integer('employee_id').unsigned().notNullable().references('id').inTable('employees');
    t.integer('created_by').unsigned().nullable().references('id').inTable('employees');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['notification_key', 'employee_id']);
  });
  await knex.schema.createTable('email_optouts', (t) => {
    t.increments('id').primary();
    t.string('module', 20).notNullable();
    t.integer('employee_id').unsigned().notNullable().references('id').inTable('employees');
    t.integer('created_by').unsigned().nullable().references('id').inTable('employees');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['module', 'employee_id']);
  });
  await knex.schema.alterTable('email_outbox', (t) => {
    t.text('cc_addresses').nullable();
  });
}

export async function down(knex) {
  await knex.schema.alterTable('email_outbox', (t) => {
    t.dropColumn('cc_addresses');
  });
  await knex.schema.dropTable('email_optouts');
  await knex.schema.dropTable('notification_copies');
}
