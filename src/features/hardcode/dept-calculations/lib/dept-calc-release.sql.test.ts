/**
 * Closing «Заполнить разбор ТКП» must release GIP approval for every
 * department that has already submitted, including departments that finished
 * before the approval step existed. A still-pending fill stays unreleased.
 *
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/lib/dept-calc-release.sql.test.ts
 */
import {
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const SETUP = `
create table if not exists public.automation_processes (
  id text primary key,
  name text not null,
  entity_id text not null,
  trigger_field_id text not null default ''
);
create table if not exists public.automation_scenarios (
  id text primary key,
  process_id text not null,
  name text not null
);
create table if not exists public.automation_task_templates (
  id text primary key,
  scenario_id text not null,
  name text not null,
  created_at timestamptz not null default now()
);
create table public.deptcalc_spawn_log (
  calc_id text primary key,
  gip_id text,
  title text
);
create table public.deptcalc_advance_log (
  tkp_id text primary key
);

create or replace function public.deptcalc_norm(p_text text)
returns text language sql immutable as $$
  select replace(lower(btrim(coalesce(p_text, ''))), 'ё', 'е');
$$;

create or replace function public.er_relation_ids(p_value text)
returns text[] language sql immutable as $$
  select case
    when nullif(btrim(coalesce(p_value, '')), '') is null then array[]::text[]
    when left(btrim(p_value), 1) = '[' then coalesce(
      (select array_agg(value) from jsonb_array_elements_text(p_value::jsonb)),
      array[]::text[]
    )
    else array[btrim(p_value)]
  end;
$$;

create or replace function public.automation_field_ids(value text)
returns text[] language sql immutable as $$
  select public.er_relation_ids(value);
$$;

create or replace function public.tkp_resolve_bindings()
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'entityId', 'ent-tkp',
    'stageFieldId', 'stage'
  );
$$;

create or replace function public.deptcalc_resolve_bindings()
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'entityId', 'ent-calc',
    'departmentsEntityId', 'ent-dept',
    'managerFieldId', 'manager',
    'performerFieldId', 'performer',
    'parentLinkFieldIds', jsonb_build_array('parent')
  );
$$;

create or replace function public.deptcalc_field_by_name(
  p_entity_id text,
  p_name text,
  p_type text default null
) returns jsonb language plpgsql stable as $$
declare
  v_field jsonb;
begin
  select f into v_field
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f
  where e.id = p_entity_id
    and public.deptcalc_norm(f ->> 'name') = public.deptcalc_norm(p_name)
    and (p_type is null or f ->> 'type' = p_type)
  limit 1;
  return v_field;
end;
$$;

create or replace function public.deptcalc_status_option_id(p_label text)
returns text language sql stable as $$
  select case public.deptcalc_norm(p_label)
    when 'на утверждении гипом' then 'opt-await'
    when 'утвержден' then 'opt-ok'
    else null
  end;
$$;

create or replace function public.automation_trigger_gip_user_ids(
  p_record_id text,
  p_values jsonb default '{}'::jsonb
) returns text[] language sql stable as $$
  select array['user-gip']::text[];
$$;

create or replace function public.deptcalc_approval_template()
returns public.automation_task_templates language sql stable as $$
  select t from public.automation_task_templates t where t.id = 'tmpl-approval';
$$;

create or replace function public.deptcalc_calc_is_gip(p_calc public.entity_records)
returns boolean language sql stable as $$
  select coalesce(p_calc.field_values ->> 'dept', '') = 'dept-gip';
$$;

create or replace function public.deptcalc_spawn_gip_approval(
  p_tkp_record_id text,
  p_calc_record_id text,
  p_gip_user_id text,
  p_title text default null
) returns text language plpgsql as $$
begin
  insert into public.deptcalc_spawn_log (calc_id, gip_id, title)
  values (p_calc_record_id, p_gip_user_id, p_title)
  on conflict (calc_id) do nothing;
  return p_calc_record_id;
end;
$$;

create or replace function public.deptcalc_try_advance_after_approvals(p_tkp_record_id text)
returns text language plpgsql as $$
begin
  insert into public.deptcalc_advance_log (tkp_id)
  values (p_tkp_record_id)
  on conflict (tkp_id) do nothing;
  return null;
end;
$$;
`;

const SEED = `
insert into public.entities (id, definition) values
  ('ent-tkp', '{"fields":[{"id":"stage","name":"Статус","type":"list","listOptions":[{"id":"st-dept","name":"На заполнении отделами"}]}]}'::jsonb),
  ('ent-calc', '{"fields":[
    {"id":"parent","name":"Разбор ТКП","type":"relation"},
    {"id":"dept","name":"Отдел","type":"relation"},
    {"id":"manager","name":"Руководитель","type":"relation"},
    {"id":"performer","name":"Исполнитель","type":"relation"},
    {"id":"status","name":"Статус","type":"list"}
  ]}'::jsonb),
  ('ent-dept', '{"fields":[
    {"id":"title","name":"Название","type":"text"},
    {"id":"head","name":"Руководитель","type":"relation"}
  ]}'::jsonb);

insert into public.entity_records (id, entity_id, field_values) values
  ('tkp-1', 'ent-tkp', '{"stage":"st-dept"}'::jsonb),
  ('dept-a', 'ent-dept', '{"title":"АР","head":"user-a"}'::jsonb),
  ('dept-b', 'ent-dept', '{"title":"КР","head":"user-b"}'::jsonb),
  ('dept-gip', 'ent-dept', '{"title":"ГИП","head":"user-gip"}'::jsonb),
  ('calc-a', 'ent-calc', '{"parent":"tkp-1","dept":"dept-a","manager":"user-a","status":""}'::jsonb),
  ('calc-b', 'ent-calc', '{"parent":"tkp-1","dept":"dept-b","manager":"user-b","status":""}'::jsonb),
  ('calc-gip', 'ent-calc', '{"parent":"tkp-1","dept":"dept-gip","manager":"user-gip","status":""}'::jsonb);

insert into public.automation_processes (id, name, entity_id)
  values ('proc-1', 'ТКП', 'ent-tkp');
insert into public.automation_scenarios (id, process_id, name)
  values ('scen-1', 'proc-1', 'Разбор');
insert into public.automation_task_templates (id, scenario_id, name) values
  ('tmpl-fill', 'scen-1', 'Заполнить разбор ТКП'),
  ('tmpl-approval', 'scen-1', 'Согласовать расчет отдела');

insert into public.automation_tasks (
  id, process_id, scenario_id, template_id, entity_id, record_id,
  assignee_user_id, status, name
) values
  ('fill-a', 'proc-1', 'scen-1', 'tmpl-fill', 'ent-tkp', 'tkp-1', 'user-a', 'completed', 'Лид_Заполнить разбор ТКП'),
  ('fill-b', 'proc-1', 'scen-1', 'tmpl-fill', 'ent-tkp', 'tkp-1', 'user-b', 'pending', 'Лид_Заполнить разбор ТКП');
`;

async function main() {
  const db = await newPgLite();
  try {
    await db.exec(SETUP);
    const { readFileSync } = await import("node:fs");
    await db.exec(
      readFileSync(
        "supabase/migrations/20261230150000_deptcalc_release_gip_after_fill.sql",
        "utf8",
      ),
    );
    await db.exec(SEED);

    await db.exec(
      `update public.automation_tasks set status = 'completed' where id = 'fill-b'`,
    );

    const spawned = await runJson<string[]>(
      db,
      `select coalesce(array_agg(calc_id order by calc_id), array[]::text[]) from public.deptcalc_spawn_log`,
    );
    assert(
      JSON.stringify(spawned) === JSON.stringify(["calc-a", "calc-b"]),
      `expected both submitted departments, got ${JSON.stringify(spawned)}`,
    );

    const statuses = await runJson<Record<string, string>>(
      db,
      `select jsonb_object_agg(id, field_values ->> 'status')
       from public.entity_records
       where id in ('calc-a', 'calc-b', 'calc-gip')`,
    );
    assert(statuses?.["calc-a"] === "opt-await", "submitted calc A awaits GIP");
    assert(statuses?.["calc-b"] === "opt-await", "submitted calc B awaits GIP");
    assert(
      (statuses?.["calc-gip"] ?? "") === "",
      "GIP calculation is not sent to department approval",
    );

    const advanced = await runJson<number>(
      db,
      `select count(*)::int from public.deptcalc_advance_log where tkp_id = 'tkp-1'`,
    );
    assert(advanced === 1, "release asks the approval gate to advance");

    await db.exec(`
      update public.entity_records
      set field_values = field_values || '{"status":""}'::jsonb
      where id in ('calc-a', 'calc-b');
      delete from public.deptcalc_spawn_log;
      insert into public.automation_tasks (
        id, process_id, scenario_id, template_id, entity_id, record_id,
        assignee_user_id, status, name
      ) values (
        'fill-b-again', 'proc-1', 'scen-1', 'tmpl-fill', 'ent-tkp', 'tkp-1',
        'user-b', 'pending', 'Лид_Заполнить разбор ТКП'
      );
    `);
    await db.query(
      `select public.deptcalc_release_gip_after_dept_fill('tkp-1')`,
    );
    const partial = await runJson<string[]>(
      db,
      `select coalesce(array_agg(calc_id order by calc_id), array[]::text[]) from public.deptcalc_spawn_log`,
    );
    assert(
      JSON.stringify(partial) === JSON.stringify(["calc-a"]),
      `pending fill must stay unreleased, got ${JSON.stringify(partial)}`,
    );

    console.log("dept-calc-release.sql.test: ok");
  } finally {
    await db.close();
  }
}

await main();
