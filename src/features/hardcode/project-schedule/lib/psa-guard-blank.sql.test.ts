/**
 * Ordinary project saves must not fail when empty schedule fields are written
 * as blank strings over missing keys. Real status/revision changes stay blocked.
 *
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/lib/psa-guard-blank.sql.test.ts
 */
import {
  loadMigration,
  newPgLite,
} from "@/entities/entity/__sql_tests__/sql-test-utils";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const SETUP = `
create or replace function public.psa_config()
returns jsonb
language sql
stable
as $$
  select coalesce(
    (select value from public.app_documents where key = 'project_schedule_approval_settings'),
    '{}'::jsonb
  );
$$;

create or replace function public.psa_status_name(p_project_record_id text)
returns text
language sql
stable
as $$
  select 'Черновик';
$$;

create or replace function public.psa_status_locked(p_status text)
returns boolean
language sql
immutable
as $$
  select false;
$$;

insert into public.app_documents (key, value)
values (
  'project_schedule_approval_settings',
  jsonb_build_object(
    'projectEntityId', 'ent-project',
    'statusFieldId', 'status',
    'revisionFieldId', 'revision',
    'approversFieldId', 'approvers',
    'leadingDepartmentFieldId', 'lead'
  )
);

insert into public.entities (id, definition)
values ('ent-project', '{"name":"Проект"}'::jsonb);

insert into public.entity_records (id, entity_id, field_values)
values (
  'project-1',
  'ent-project',
  jsonb_build_object('name', 'Тест Дульцева Н.')
);
`;

async function updateValues(
  db: Awaited<ReturnType<typeof newPgLite>>,
  values: Record<string, string>,
) {
  await db.query(
    `update public.entity_records
     set field_values = field_values || $1::jsonb,
         updated_at = now()
     where id = 'project-1'`,
    [JSON.stringify(values)],
  );
}

async function expectFailure(
  db: Awaited<ReturnType<typeof newPgLite>>,
  values: Record<string, string>,
  message: string,
) {
  try {
    await updateValues(db, values);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    assert(text.includes(message), `expected "${message}", got "${text}"`);
    return;
  }
  throw new Error(`expected failure: ${message}`);
}

async function main() {
  const db = await newPgLite();
  try {
    await db.exec(SETUP);
    await db.exec(
      loadMigration("20261231230000_project_schedule_approval_blank_equals.sql"),
    );
    await db.exec(`
      drop trigger if exists trg_psa_guard_project_schedule_fields on public.entity_records;
      create trigger trg_psa_guard_project_schedule_fields
        before update of field_values on public.entity_records
        for each row execute function public.psa_guard_project_schedule_fields();
    `);

    await updateValues(db, {
      name: "Тест Дульцева Н.",
      status: "",
      revision: "",
      approvers: "[]",
      lead: "",
    });

    const saved = await db.query<{ field_values: Record<string, string> }>(
      `select field_values from public.entity_records where id = 'project-1'`,
    );
    assert(
      saved.rows[0]?.field_values.name === "Тест Дульцева Н.",
      "ordinary project save should succeed",
    );

    await expectFailure(
      db,
      { status: "list-published" },
      "Статус графика меняется только процессом согласования",
    );
    await expectFailure(
      db,
      { revision: "2" },
      "Ревизия графика меняется только процессом согласования",
    );
    await expectFailure(
      db,
      { approvers: '["user-1"]' },
      "Текущие согласующие графика меняются только процессом согласования",
    );

    await db.exec(`
      select set_config('project_schedule.allow_status_write', '1', false);
      update public.entity_records
      set field_values = field_values || '{"status":"list-published","revision":"1"}'::jsonb
      where id = 'project-1';
    `);
  } finally {
    await db.close();
  }
}

await main();
console.log("psa-guard-blank.sql.test.ts ok");
