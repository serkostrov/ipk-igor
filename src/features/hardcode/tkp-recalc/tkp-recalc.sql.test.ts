/**
 * Повторный расчёт ТКП: старт, заморозка, отделы и повторный прогон миграций.
 * Run: npm run test:sql
 */
import {
  newPgLite,
  setTestAuthUid,
} from "../../../entities/entity/__sql_tests__/sql-test-utils";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const MIGRATIONS = [
  "20261223160000_tkp_recalc_schema.sql",
  "20261223161000_tkp_recalc_start.sql",
  "20261223162000_tkp_recalc_gip_protocol.sql",
  "20261223163000_tkp_recalc_review_departments.sql",
  "20261223164000_tkp_recalc_freeze_guards.sql",
  "20261223165000_tkp_recalc_automations.sql",
  "20261223166000_tkp_recalc_history.sql",
  "20261223167000_tkp_recalc_manual_tasks.sql",
  "20261223168000_tkp_recalc_commit_followup.sql",
  "20261223169000_tkp_recalc_manager_names.sql",
  "20261224150000_tkp_recalc_tz_gaps.sql",
  "20261224151000_tkp_recalc_tz_followup.sql",
  "20261224152000_tkp_recalc_history_totals.sql",
  "20261225183000_tkp_recalc_commit_only_open_version.sql",
  "20261228190000_tkp_recalc_allow_frozen_delete.sql",
  "20261231260000_tkp_recalc_tz_complete.sql",
  "20261231270000_tkp_recalc_chief_and_selection_task.sql",
  "20261231280000_tkp_recalc_started_task_status.sql",
] as const;

const db = await newPgLite();

await db.exec(`
  create or replace function public.app_current_user_role_id()
  returns text language sql stable as $$ select 'role-system-admin'::text $$;

  insert into public.entities (id, definition) values
  (
    'entity-system-users',
    '{"name":"Пользователь","namePlural":"Пользователи","fields":[{"id":"field-user-name","name":"Название","type":"text"}]}'::jsonb
  ),
  (
    'entity-lead',
    '{
      "name":"Лид","namePlural":"Лиды",
      "fields":[
        {"id":"lead-name","name":"Название","type":"text"},
        {"id":"lead-stage","name":"Стадия","type":"list","listOptions":[
          {"id":"st-draft","name":"Черновик"},
          {"id":"st-gip","name":"ГИП / ведущий отдел"},
          {"id":"st-calc","name":"Расчет ТКП"},
          {"id":"st-recalc","name":"Нужен пересчет"}
        ]},
        {"id":"lead-gip","name":"ГИП","type":"relation"},
        {"id":"lead-manager","name":"Менеджер","type":"relation"},
        {"id":"lead-chief","name":"Главный инженер","type":"lookup"},
        {"id":"lead-mgr-dept","name":"Отдел менеджера","type":"lookup"},
        {"id":"lead-groups","name":"Стадия/отделы","type":"relationGroups"},
        {"id":"lead-gip-date","name":"Дата назначения ГИПа","type":"datetime"}
      ]
    }'::jsonb
  ),
  (
    'entity-protocol',
    '{
      "name":"Протокол запуска","namePlural":"Протокол запуска",
      "fields":[
        {"id":"proto-name","name":"Название","type":"text"},
        {"id":"proto-lead","name":"Лид","type":"relation"},
        {"id":"proto-tkp","name":"Разбор ТКП","type":"relation"},
        {"id":"proto-note","name":"Краткое описание объекта ГИПом","type":"textarea"}
      ]
    }'::jsonb
  ),
  (
    'entity-tkp',
    '{
      "name":"Разбор ТКП","namePlural":"Разборы ТКП",
      "fields":[
        {"id":"tkp-name","name":"Название","type":"text"},
        {"id":"tkp-status","name":"Статус","type":"list","listOptions":[
          {"id":"tkp-select","name":"Выбор отделов"},
          {"id":"tkp-price","name":"Цена ТКП"}
        ]},
        {"id":"tkp-lead","name":"Лид","type":"relation"},
        {"id":"tkp-groups","name":"Стадия/отделы","type":"relationGroups"},
        {"id":"tkp-gip","name":"ГИП","type":"lookup"},
        {"id":"tkp-manager","name":"Менеджер","type":"lookup"},
        {"id":"tkp-reason","name":"Причина возврата на доработку","type":"textarea"}
      ]
    }'::jsonb
  ),
  (
    'entity-calc',
    '{
      "name":"Расчет отдела","namePlural":"Расчеты отделов",
      "fields":[
        {"id":"calc-name","name":"Название","type":"text"},
        {"id":"calc-parent","name":"Разбор ТКП","type":"relation"},
        {"id":"calc-groups","name":"Стадия/отделы","type":"relationGroups"},
        {"id":"calc-manager","name":"Руководитель","type":"relation"},
        {"id":"calc-dept","name":"Отдел","type":"relation"},
        {"id":"calc-status","name":"Статус","type":"list","listOptions":[
          {"id":"calc-new","name":"новый"},
          {"id":"calc-gip","name":"на утверждении ГИПом"}
        ]}
      ]
    }'::jsonb
  ),
  (
    'entity-line',
    '{
      "name":"Подзадача отдела","namePlural":"Подзадачи отдела",
      "fields":[
        {"id":"line-parent","name":"Расчёты отделов","type":"relation"}
      ]
    }'::jsonb
  ),
  (
    'entity-dept',
    '{
      "name":"Отдел","namePlural":"Отделы",
      "fields":[
        {"id":"dept-name","name":"Название","type":"text"},
        {"id":"dept-head","name":"Руководитель","type":"relation"}
      ]
    }'::jsonb
  );

  insert into public.entity_records (id, entity_id, field_values, auth_user_id) values
  ('user-admin', 'entity-system-users', '{"field-user-name":"Админ"}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('user-gip', 'entity-system-users', '{"field-user-name":"ГИП"}', null),
  ('user-head-a', 'entity-system-users', '{"field-user-name":"Рук А"}', null),
  ('user-head-b', 'entity-system-users', '{"field-user-name":"Рук Б"}', null),
  ('user-head-c', 'entity-system-users', '{"field-user-name":"Рук В"}', null),
  ('dept-a', 'entity-dept', '{"dept-name":"Отдел А","dept-head":"user-head-a"}', null),
  ('dept-b', 'entity-dept', '{"dept-name":"Отдел Б","dept-head":"user-head-b"}', null),
  ('dept-c', 'entity-dept', '{"dept-name":"Отдел В","dept-head":"user-head-c"}', null);
`);

for (const file of MIGRATIONS) {
  const { loadMigration } =
    await import("../../../entities/entity/__sql_tests__/sql-test-utils");
  await db.exec(loadMigration(file));
}

await db.exec(`
  create table if not exists public.automation_processes (
    id text primary key,
    name text not null,
    entity_id text not null,
    trigger_field_id text not null default '',
    created_at timestamptz not null default now()
  );
  create table if not exists public.automation_scenarios (
    id text primary key,
    process_id text not null,
    name text not null default 'Основной',
    is_default boolean not null default true,
    created_at timestamptz not null default now()
  );
  create table if not exists public.automation_task_templates (
    id text primary key,
    scenario_id text not null,
    name text not null,
    name_template text not null default '',
    trigger_option_id text not null default '',
    step_order integer not null default 0,
    is_blocking boolean not null default false,
    kind text not null default 'single',
    assignee jsonb not null default '{}'::jsonb,
    outcomes jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  insert into public.automation_processes (id, name, entity_id, trigger_field_id) values
    ('proc-tkp', 'Разбор ТКП · автоматизация', 'entity-tkp', 'tkp-status'),
    ('proc-lead', 'Лид · автоматизация', 'entity-lead', 'lead-stage');
  insert into public.automation_scenarios (id, process_id) values
    ('sc-tkp', 'proc-tkp'),
    ('sc-lead', 'proc-lead');
  insert into public.automation_task_templates (id, scenario_id, name) values
    ('tmpl-fill', 'sc-tkp', 'Заполнить разбор ТКП'),
    ('tmpl-select', 'sc-tkp', 'Выбрать руководителей отделов для расчета трудозатрат по лиду'),
    ('tmpl-gip', 'sc-lead', 'Назначить ГИПа на пересчет'),
    ('tmpl-proto', 'sc-lead', 'Заполнить протокол запуска проекта — версия');
`);

await setTestAuthUid(db, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");

async function scalar<T>(sql: string): Promise<T> {
  const result = await db.query<Record<string, T>>(sql);
  const row = result.rows[0];
  const key = row ? Object.keys(row)[0] : undefined;
  return (key ? row[key] : null) as T;
}

async function expectReject(sql: string, part: string) {
  try {
    await db.exec(sql);
    throw new Error(`expected rejection: ${part}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("expected rejection")) throw error;
    assert(message.includes(part), `expected "${part}" in "${message}"`);
  }
}

const groupsAB =
  '[{"id":"stage-1","children":[{"id":"dept-a","children":[]},{"id":"dept-b","children":[]}]}]';
const groupsAC =
  '[{"id":"stage-1","children":[{"id":"dept-a","children":[]},{"id":"dept-c","children":[]}]}]';

await db.exec(`
  insert into public.entity_records (id, entity_id, field_values) values
  ('lead-empty', 'entity-lead', '{"lead-name":"Пустой","lead-stage":"st-calc","lead-manager":"user-admin"}'),
  ('lead-main', 'entity-lead', '{"lead-name":"Основной","lead-stage":"st-calc","lead-manager":"user-admin","lead-gip":"user-gip","lead-chief":"user-admin","lead-groups":${JSON.stringify(groupsAB)}}'),
  ('proto-1', 'entity-protocol', '{"proto-name":"Протокол","proto-lead":"lead-main","proto-tkp":"tkp-1","proto-note":"старое описание"}'),
  ('tkp-1', 'entity-tkp', '{"tkp-name":"Разбор","tkp-status":"tkp-price","tkp-lead":"lead-main","tkp-groups":${JSON.stringify(groupsAB)},"tkp-gip":"user-gip"}'),
  ('calc-a', 'entity-calc', '{"calc-name":"А","calc-parent":"tkp-1","calc-dept":"dept-a","calc-manager":"user-head-a","calc-status":"calc-gip"}'),
  ('calc-b', 'entity-calc', '{"calc-name":"Б","calc-parent":"tkp-1","calc-dept":"dept-b","calc-manager":"user-head-b","calc-status":"calc-new"}');

  insert into public.automation_tasks (
    id, process_id, scenario_id, template_id, entity_id, record_id, status, name
  ) values
  ('task-started', 'p', 's', 't', 'entity-calc', 'calc-a', 'pending', 'Заполнить А'),
  ('task-fresh', 'p', 's', 't', 'entity-calc', 'calc-b', 'pending', 'Заполнить Б');
  update public.automation_tasks
  set description = 'Версия расчета 1'
  where id = 'task-started';
`);

await expectReject(
  `select public.tkp_recalc_start('lead-empty', 'причина', '')`,
  "разбор ТКП",
);

await db.exec(`
  insert into public.entity_records (id, entity_id, field_values) values
  ('tkp-empty', 'entity-tkp', '{"tkp-name":"Без отделов","tkp-lead":"lead-empty","tkp-groups":"[]"}');
`);
await expectReject(
  `select public.tkp_recalc_start('lead-empty', 'причина', '')`,
  "отделы",
);

await db.exec(`
  update public.entity_records
  set field_values = field_values || '{"dept-head":""}'
  where id = 'dept-a';
`);
await expectReject(
  `select public.tkp_recalc_start('lead-main', 'причина', '')`,
  "руководителей",
);
await db.exec(`
  update public.entity_records
  set field_values = field_values || '{"dept-head":"user-head-a"}'
  where id = 'dept-a';
`);

await db.exec(`
  insert into public.entities (id, definition) values
  (
    'entity-funnel',
    '{"name":"Воронка","fields":[{"id":"funnel-chief","name":"Главный инженер","type":"relation"}]}'::jsonb
  );
  insert into public.entity_records (id, entity_id, field_values) values
  ('funnel-1', 'entity-funnel', '{"funnel-chief":"user-admin"}');
  update public.entities
  set definition = jsonb_set(
    definition,
    '{fields}',
    (
      select jsonb_agg(
        case
          when f ->> 'id' = 'lead-chief' then
            '{"id":"lead-chief","name":"Главный инженер","type":"lookup","lookup":{"relationFieldId":"lead-funnel","viaFieldId":"funnel-chief","targetFieldId":"field-user-name"}}'::jsonb
          else f
        end
      ) || '[{"id":"lead-funnel","name":"Воронка","type":"relation"}]'::jsonb
      from jsonb_array_elements(definition -> 'fields') as f
    )
  )
  where id = 'entity-lead';
  update public.entity_records
  set field_values = (field_values - 'lead-chief') || '{"lead-funnel":"funnel-1"}'
  where id = 'lead-main';
`);
const chiefFromFunnel = await scalar<string>(
  `select public.tkp_recalc_lead_chief_id('lead-main')`,
);
assert(
  chiefFromFunnel === "user-admin",
  "chief engineer is resolved from the funnel lookup",
);

const started = await scalar<Record<string, unknown>>(
  `select public.tkp_recalc_start('lead-main', 'заказчик изменил объём', 'комментарий') as result`,
);
assert(started && started.versionNo === 2, "first recalc opens version 2");

const giAssignee = await scalar<string>(
  `select assignee_user_id from public.automation_tasks
   where id = '${String(started.chiefTaskId ?? "")}'`,
);
assert(giAssignee === "user-admin", "GI task is assigned to the funnel chief");

const frozen = await scalar<string>(
  `select field_values ->> (
     select f ->> 'id' from public.entities e,
     jsonb_array_elements(e.definition -> 'fields') f
     where e.id = 'entity-tkp' and f ->> 'name' = 'Заморожено' limit 1
   ) from public.entity_records where id = 'tkp-1'`,
);
assert(frozen === "true", "version 1 review is frozen");

const protoNote = await scalar<string>(
  `select field_values ->> 'proto-note' from public.entity_records where id = 'proto-1'`,
);
assert(
  protoNote === "старое описание",
  "frozen protocol keeps original values",
);

const freshStatus = await scalar<string>(
  `select status from public.automation_tasks where id = 'task-fresh'`,
);
const freshText = await scalar<string>(
  `select description from public.automation_tasks where id = 'task-fresh'`,
);
assert(freshStatus === "cancelled", "not-started task is cancelled");
assert(
  freshText.includes("Аннулировано в связи с пересчетом"),
  "cancelled task shows recalc annulment text",
);

const startedCalc = await scalar<string>(
  `select id from public.entity_records where id = 'calc-a'`,
);
assert(startedCalc === "calc-a", "started department calc stays on version 1");
const startedText = await scalar<string>(
  `select description from public.automation_tasks where id = 'task-started'`,
);
assert(
  startedText.includes("Снято с текущего цикла"),
  "started task is released from the cycle with a readable status",
);

await db.exec(`select public.tkp_recalc_assign_gip('lead-main', 'user-gip')`);
const proto2 = await scalar<string>(
  `select protocol_id from public.tkp_calc_versions where lead_id = 'lead-main' and version_no = 2`,
);
assert(proto2, "version 2 protocol is created");
const proto2Note = await scalar<string>(
  `select field_values ->> 'proto-note' from public.entity_records where id = '${proto2}'`,
);
assert(
  proto2Note === "старое описание",
  "new protocol is copied from previous",
);

await db.exec(`
  update public.entity_records
  set field_values = field_values || '{"proto-note":"новое описание"}'
  where id = '${proto2}'
`);
const proto1NoteAfter = await scalar<string>(
  `select field_values ->> 'proto-note' from public.entity_records where id = 'proto-1'`,
);
assert(
  proto1NoteAfter === "старое описание",
  "editing version 2 does not change version 1",
);

await db.exec(`select public.tkp_recalc_create_review('lead-main')`);
const review2 = await scalar<string>(
  `select review_id from public.tkp_calc_versions where lead_id = 'lead-main' and version_no = 2`,
);
assert(review2, "version 2 review is created");

const selectionStatus = await scalar<string>(
  `select status from public.automation_tasks
   where record_id = '${review2}'
     and public.tkp_recalc_is_dedicated_selection_task(name)
   order by created_at desc
   limit 1`,
);
assert(
  selectionStatus === "pending",
  "dedicated department selection task stays open",
);

const groupsField = await scalar<string>(
  `select f ->> 'id' from public.entities e,
   jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-tkp' and f ->> 'name' = 'Стадия/отделы' limit 1`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || jsonb_build_object($1::text, $2::text)
   where id = $3`,
  [groupsField, groupsAC, review2],
);
await db.exec(`select public.tkp_recalc_commit_departments('${review2}')`);

const excluded = await scalar<string>(
  `select participation from public.tkp_calc_version_departments d
   join public.tkp_calc_versions v on v.id = d.version_id
   where v.lead_id = 'lead-main' and v.version_no = 2 and d.department_id = 'dept-b'`,
);
assert(excluded === "исключен", "department B is excluded in version 2");

const added = await scalar<string>(
  `select participation from public.tkp_calc_version_departments d
   join public.tkp_calc_versions v on v.id = d.version_id
   where v.lead_id = 'lead-main' and v.version_no = 2 and d.department_id = 'dept-c'`,
);
assert(added === "добавлен", "department C is added in version 2");

const calcBStill = await scalar<string>(
  `select field_values ->> 'calc-parent' from public.entity_records where id = 'calc-b'`,
);
assert(calcBStill === "tkp-1", "excluded department calc remains on version 1");

const calcBZero = await scalar<number>(
  `select count(*)::int from public.entity_records
   where entity_id = 'entity-calc'
     and field_values ->> 'calc-parent' = '${review2}'
     and field_values ->> 'calc-dept' = 'dept-b'`,
);
assert(calcBZero === 1, "excluded department gets a zeroed version 2 row");

const excludedTask = await scalar<number>(
  `select count(*)::int from public.automation_tasks t
   join public.entity_records r on r.id = t.record_id
   where r.field_values ->> 'calc-parent' = '${review2}'
     and r.field_values ->> 'calc-dept' = 'dept-b'
     and t.status in ('pending', 'returned')`,
);
assert(excludedTask === 0, "excluded department gets no version 2 task");

await expectReject(
  `update public.entity_records
   set field_values = field_values || '{"tkp-name":"правка"}'
   where id = 'tkp-1'`,
  "Зафиксированную версию",
);

const history = await scalar<Record<string, unknown>>(
  `select public.tkp_recalc_history('lead-main') as result`,
);
assert(
  Array.isArray(history.versions) && history.versions.length >= 2,
  "history returns versions",
);
const firstVersion = history.versions[0] as Record<string, unknown>;
assert(
  firstVersion.totals && typeof firstVersion.totals === "object",
  "history includes version totals",
);
assert(Array.isArray(firstVersion.events), "history includes events");

const reviewContext = await scalar<Record<string, unknown>>(
  `select public.tkp_recalc_task_context('${review2}') as result`,
);
assert(
  reviewContext.previousCalcId == null,
  "review task does not pick another department previous calc",
);

const calcC = await scalar<number>(
  `select count(*)::int from public.entity_records
   where entity_id = 'entity-calc'
     and field_values ->> 'calc-parent' = '${review2}'
     and field_values ->> 'calc-dept' = 'dept-c'`,
);
assert(calcC === 1, "added department gets a version 2 calc row");

const calcCVersionField = await scalar<string>(
  `select f ->> 'id' from public.entities e,
   jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-calc' and f ->> 'name' = 'Версия расчёта' limit 1`,
);
const calcCVersion = await scalar<string>(
  `select field_values ->> '${calcCVersionField}' from public.entity_records
   where entity_id = 'entity-calc'
     and field_values ->> 'calc-parent' = '${review2}'
     and field_values ->> 'calc-dept' = 'dept-c'`,
);
assert(calcCVersion === "2", "version 2 calc row keeps the version number");

const taskC = await scalar<number>(
  `select count(*)::int from public.automation_tasks t
   join public.entity_records r on r.id = t.record_id
   where r.field_values ->> 'calc-parent' = '${review2}'
     and r.field_values ->> 'calc-dept' = 'dept-c'`,
);
assert(taskC >= 1, "added department gets a version 2 task");

const taskCName = await scalar<string>(
  `select t.name from public.automation_tasks t
   join public.entity_records r on r.id = t.record_id
   where r.field_values ->> 'calc-parent' = '${review2}'
     and r.field_values ->> 'calc-dept' = 'dept-c'
     and t.status in ('pending', 'returned', 'completed')
   order by t.created_at
   limit 1`,
);
assert(
  taskCName === "Сформировать трудозатраты для расчета ТКП — версия 2",
  "department task uses the TZ name",
);

await db.exec(
  `select public.tkp_recalc_start('lead-main', 'повторный пересчет', '')`,
);
const version3 = await scalar<number>(
  `select version_no from public.tkp_calc_versions
   where lead_id = 'lead-main' and status = 'in_progress'`,
);
assert(version3 === 3, "second recalc creates version 3");

for (const file of MIGRATIONS) {
  const { loadMigration } =
    await import("../../../entities/entity/__sql_tests__/sql-test-utils");
  await db.exec(loadMigration(file));
}

const versions = await scalar<number>(
  `select count(*)::int from public.tkp_calc_versions where lead_id = 'lead-main'`,
);
assert(versions === 3, "re-running migrations keeps journal rows");

const autoTrigger = await scalar<string>(
  `select coalesce(max(trigger_option_id), '') from public.automation_task_templates
   where name in (
     'Назначить ГИПа на пересчет',
     'Заполнить протокол запуска проекта — версия'
   )`,
);
assert(
  autoTrigger === "",
  "recalc templates do not auto-start on stage change",
);

await db.exec(`
  insert into public.entity_records (id, entity_id, field_values) values
  (
    'tkp-plain',
    'entity-tkp',
    '{"tkp-name":"Обычный разбор","tkp-status":"tkp-select","tkp-lead":"lead-empty","tkp-groups":${JSON.stringify(groupsAB)}}'
  );
  insert into public.automation_tasks (
    id, process_id, scenario_id, template_id, entity_id, record_id, status, name
  ) values (
    'task-plain-select',
    'proc-tkp',
    'sc-tkp',
    'tmpl-select',
    'entity-tkp',
    'tkp-plain',
    'pending',
    'Выбрать руководителей отделов для расчета трудозатрат по лиду'
  );
  update public.automation_tasks
  set status = 'completed'
  where id = 'task-plain-select';
`);
const plainStatus = await scalar<string>(
  `select status from public.automation_tasks where id = 'task-plain-select'`,
);
assert(
  plainStatus === "completed",
  "ordinary department selection completes without an open recalc",
);

await expectReject(
  `delete from public.entity_records where id = 'tkp-1'`,
  "нельзя удалить",
);

console.log("tkp-recalc.sql.test.ts: ok");
