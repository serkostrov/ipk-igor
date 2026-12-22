/**
 * Ceiling / draft-exit guards and atomic distribution split for payments.
 * Run: npm run test:sql
 */
import {
  loadMigration,
  newPgLite,
} from "../../../../entities/entity/__sql_tests__/sql-test-utils";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const MIGRATION = loadMigration("20261220120000_payment_request_payments.sql");
const ORDINARY = loadMigration("20261222003000_payment_entity_ordinary.sql");
const DISTRIBUTION = loadMigration(
  "20261222011000_payment_request_distribution.sql",
);
const SINGLE_STAGE = loadMigration(
  "20261222140000_payment_request_single_distribution_stage.sql",
);
const REGISTRY_ON_ENTER = loadMigration(
  "20261222150000_payment_registry_on_distribution_enter.sql",
);

const db = await newPgLite(["20261220120000_payment_request_payments.sql"]);

await db.exec(`
  insert into public.entities (id, definition) values
  (
    'entity-request',
    '{
      "id":"entity-request",
      "name":"Заявка на оплату",
      "namePlural":"Заявки на оплату",
      "fields":[
        {"id":"f-name","name":"Название","type":"text","locked":true},
        {"id":"f-stage","name":"Стадия","type":"list","listOptions":[
          {"id":"opt-draft","name":"Черновик"},
          {"id":"opt-founder","name":"Утверждение учредителем"},
          {"id":"opt-dist","name":"Распределение платежей"},
          {"id":"opt-pay","name":"В оплате"},
          {"id":"opt-paid","name":"Оплачено"}
        ]},
        {"id":"f-net","name":"Сумма платежа (без НДС)","type":"number"},
        {"id":"f-date","name":"Согласованная плановая дата","type":"datetime"},
        {"id":"f-rate","name":"Ставка НДС","type":"list"},
        {"id":"f-cpty","name":"Контрагент","type":"relation"}
      ],
      "tabs":[]
    }'::jsonb
  );
  insert into public.entity_records (id, entity_id, field_values) values
  (
    'req-1',
    'entity-request',
    '{"f-name":"Заявка 1","f-stage":"opt-draft","f-net":"100","f-date":"2026-12-20","f-rate":"20","f-cpty":"cpty-1"}'::jsonb
  );
`);

await db.exec(MIGRATION);

const paymentEntity = await db.query<{ id: string }>(
  `select value ->> 'paymentEntityId' as id
   from public.app_documents
   where key = 'contract_payment_settings'`,
);
const paymentId = paymentEntity.rows[0]?.id;
assert(paymentId, "payment entity is created");

await db.exec(ORDINARY);
const parent = await db.query<{ parent: string | null }>(
  `select nullif(btrim(definition ->> 'parentEntityId'), '') as parent
   from public.entities
   where id = $1`,
  [paymentId],
);
assert(
  parent.rows[0]?.parent == null,
  "payment entity is an ordinary root (no parentEntityId)",
);
await db.exec(ORDINARY);

const payments = await db.query<{ n: number }>(
  `select count(*)::int as n from public.entity_records where entity_id = $1`,
  [paymentId],
);
assert(
  payments.rows[0]?.n === 1,
  "one payment is created for the existing request",
);

const again = await db.query<{ n: number }>(
  `select count(*)::int as n from public.entity_records where entity_id = $1`,
  [paymentId],
);
await db.exec(MIGRATION);
const after = await db.query<{ n: number }>(
  `select count(*)::int as n from public.entity_records where entity_id = $1`,
  [paymentId],
);
assert(
  after.rows[0]?.n === again.rows[0]?.n,
  "rerun does not duplicate payments",
);

const cfg = await db.query<{ link: string; net: string; stage: string }>(
  `select
     value #>> '{payment,requestLink}' as link,
     value #>> '{payment,net}' as net,
     value #>> '{payment,stage}' as stage
   from public.app_documents
   where key = 'contract_payment_settings'`,
);
const link = cfg.rows[0]?.link;
const net = cfg.rows[0]?.net;
const stage = cfg.rows[0]?.stage;
assert(link && net && stage, "payment field slots are stored");

let ceilingBlocked = false;
try {
  await db.query(
    `insert into public.entity_records (id, entity_id, field_values)
     values ('pay-over', $1, jsonb_build_object($2::text, 'req-1', $3::text, '40', $4::text, 'opt-draft'))`,
    [paymentId, link, net, stage],
  );
} catch (error) {
  ceilingBlocked = String(error).includes("превышать сумму заявки");
}
assert(ceilingBlocked, "payment sum above the request ceiling is rejected");

let draftBlocked = false;
try {
  await db.query(
    `update public.entity_records
     set field_values = field_values || jsonb_build_object($1::text, 'opt-pay')
     where entity_id = $2`,
    [stage, paymentId],
  );
} catch (error) {
  draftBlocked = String(error).includes("после утверждения заявки");
}
assert(
  draftBlocked,
  "payment cannot leave draft before the request is approved",
);

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-pay"}'::jsonb
   where id = 'req-1'`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || jsonb_build_object($1::text, 'opt-pay')
   where entity_id = $2`,
  [stage, paymentId],
);

await db.exec(DISTRIBUTION);

const stages = await db.query<{ names: string }>(
  `select string_agg(opt.value ->> 'name', ' | ' order by opt.ordinality) as names
   from public.entities e
   cross join lateral jsonb_array_elements(
     (select f -> 'listOptions'
      from jsonb_array_elements(e.definition -> 'fields') f
      where f ->> 'id' = 'f-stage')
   ) with ordinality as opt
   where e.id = 'entity-request'`,
);
assert(
  (stages.rows[0]?.names ?? "").includes("В распределении"),
  "stage «В распределении» is added",
);

const sourceField = await db.query<{ id: string }>(
  `select f ->> 'id' as id
   from public.entities e
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-request'
     and f ->> 'name' = 'Исходная заявка'`,
);
assert(sourceField.rows[0]?.id, "field «Исходная заявка» exists");

const inDist = await db.query<{ id: string }>(
  `select opt ->> 'id' as id
   from public.entities e
   cross join lateral jsonb_array_elements(
     (select f -> 'listOptions'
      from jsonb_array_elements(e.definition -> 'fields') f
      where f ->> 'id' = 'f-stage')
   ) opt
   where e.id = 'entity-request'
     and lower(replace(opt ->> 'name', 'ё', 'е')) = 'в распределении'`,
);
const inDistId = inDist.rows[0]?.id;
assert(inDistId, "option «В распределении» id");

await db.query(
  `update public.entity_records
   set field_values = field_values
     || jsonb_build_object('f-stage', $1::text)
     || jsonb_build_object('f-net', '100')
   where id = 'req-1'`,
  [inDistId],
);

await db.exec(SINGLE_STAGE);
await db.exec(SINGLE_STAGE);

const collapsed = await db.query<{ names: string }>(
  `select string_agg(opt.value ->> 'name', ' | ' order by opt.ordinality) as names
   from public.entities e
   cross join lateral jsonb_array_elements(
     (select f -> 'listOptions'
      from jsonb_array_elements(e.definition -> 'fields') f
      where f ->> 'id' = 'f-stage')
   ) with ordinality as opt
   where e.id = 'entity-request'`,
);
assert(
  !(collapsed.rows[0]?.names ?? "").includes("В распределении"),
  "stage «В распределении» is removed",
);
assert(
  (collapsed.rows[0]?.names ?? "").includes("Распределение платежей"),
  "stage «Распределение платежей» remains",
);

const moved = await db.query<{ stage: string }>(
  `select field_values ->> 'f-stage' as stage
   from public.entity_records
   where id = 'req-1'`,
);
assert(
  moved.rows[0]?.stage === "opt-dist",
  "record from «В распределении» moves to «Распределение платежей»",
);

await db.exec(REGISTRY_ON_ENTER);
await db.exec(REGISTRY_ON_ENTER);

await db.query(
  `insert into public.entity_records (id, entity_id, field_values)
   values (
     'req-enter',
     'entity-request',
     '{"f-name":"На распределение","f-stage":"opt-draft","f-net":"80","f-date":"2026-12-21"}'::jsonb
   )`,
);
const beforeEnter = await db.query<{ n: number }>(
  `select count(*)::int as n
   from public.entity_records
   where entity_id = $1
     and public.prp_first_id(field_values ->> $2) = 'req-enter'`,
  [paymentId, link],
);
assert(beforeEnter.rows[0]?.n === 0, "draft request has no registry row yet");

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-dist"}'::jsonb
   where id = 'req-enter'`,
);
const afterEnter = await db.query<{ n: number; net: string | null }>(
  `select count(*)::int as n, min(field_values ->> $3) as net
   from public.entity_records
   where entity_id = $1
     and public.prp_first_id(field_values ->> $2) = 'req-enter'`,
  [paymentId, link, net],
);
assert(afterEnter.rows[0]?.n === 1, "registry is created when the request enters distribution");
assert(Number(afterEnter.rows[0]?.net) === 80, "registry copies the request amount");

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-name":"На распределение"}'::jsonb
   where id = 'req-enter'`,
);
const afterAgain = await db.query<{ n: number }>(
  `select count(*)::int as n
   from public.entity_records
   where entity_id = $1
     and public.prp_first_id(field_values ->> $2) = 'req-enter'`,
  [paymentId, link],
);
assert(afterAgain.rows[0]?.n === 1, "second write on distribution does not duplicate the registry");

await db.query(
  `update public.entity_records
   set field_values = field_values || jsonb_build_object($1::text, '100')
   where entity_id = $2
     and public.prp_first_id(field_values ->> $3) = 'req-1'`,
  [net, paymentId, link],
);

const split = await db.query<{ result: unknown }>(
  `select public.prp_split_payment_request_part('req-1', 40, null) as result`,
);
const result = split.rows[0]?.result as {
  newRequestId?: string;
  remainder?: number;
  splitAmount?: number;
};
assert(result?.newRequestId, "split returns new request id");
assert(Number(result.remainder) === 60, "remainder is 60");
assert(Number(result.splitAmount) === 40, "split amount is 40");

const amounts = await db.query<{ id: string; net: string; stage: string }>(
  `select id,
          field_values ->> 'f-net' as net,
          field_values ->> 'f-stage' as stage
   from public.entity_records
   where entity_id = 'entity-request'
   order by id`,
);
const byId = new Map(amounts.rows.map((row) => [row.id, row]));
assert(
  Number(byId.get("req-1")?.net) === 60,
  "source request reduced to 60",
);
assert(
  Number(byId.get(result.newRequestId!)?.net) === 40,
  "new request has split amount",
);
assert(
  byId.get(result.newRequestId!)?.stage === "opt-pay",
  "new request is «В оплате»",
);

const sourceLink = await db.query<{ src: string }>(
  `select public.prp_first_id(field_values ->> $1) as src
   from public.entity_records
   where id = $2`,
  [sourceField.rows[0]!.id, result.newRequestId],
);
assert(sourceLink.rows[0]?.src === "req-1", "new request links to source");

let fullSplitBlocked = false;
try {
  await db.query(
    `select public.prp_split_payment_request_part('req-1', 60, null)`,
  );
} catch (error) {
  fullSplitBlocked = String(error).includes("меньше остатка");
}
assert(fullSplitBlocked, "splitting the whole remainder is rejected");

const allow = await db.query<{ dist: boolean; old: boolean }>(
  `select
     public.prp_request_allows_payment('Распределение платежей') as dist,
     public.prp_request_allows_payment('В распределении') as old`,
);
assert(allow.rows[0]?.dist === true, "allow-list includes «Распределение платежей»");
assert(allow.rows[0]?.old === false, "allow-list drops «В распределении»");

console.log("payment-split.sql.test.ts: ok");
await db.close();
