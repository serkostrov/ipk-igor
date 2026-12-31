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
const REGISTRY_STATUSES = loadMigration(
  "20261222160000_payment_registry_statuses.sql",
);
const FOUNDER_DECISION = loadMigration(
  "20261222170000_payment_founder_distribution_decision.sql",
);
const SPLIT_REUSE_REGISTRY = loadMigration(
  "20261222190000_payment_split_reuse_registry.sql",
);
const SPLIT_SYNC_GROSS = loadMigration(
  "20261222191000_payment_split_sync_gross.sql",
);
const REGISTRY_DISTRIBUTION_DATE = loadMigration(
  "20261223140000_payment_registry_distribution_date.sql",
);
const REGISTRY_BOARD = loadMigration(
  "20261223170000_payment_registry_board.sql",
);
const REGISTRY_DESIRED_UNLOCK = loadMigration(
  "20261223171000_payment_registry_desired_date_unlock.sql",
);
const REGISTRY_CRM_BOARD = loadMigration(
  "20261223173000_payment_registry_crm_board.sql",
);
const REGISTRY_KANBAN_VIEW = loadMigration(
  "20261223174000_payment_registry_kanban_view.sql",
);
const REGISTRY_QUEUE_AND_WALLET = loadMigration(
  "20261224120000_payment_registry_queue_and_wallet_money.sql",
);
const REGISTRY_OVERDUE_COLUMN = loadMigration(
  "20261225150000_payment_registry_overdue_column.sql",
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
        {"id":"f-gross","name":"Сумма платежа (с НДС)","type":"formula","allowManualInput":true},
        {"id":"f-date","name":"Согласованная плановая дата","type":"datetime"},
        {"id":"f-desired","name":"Желаемая дата платежа","type":"datetime"},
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
    '{"f-name":"Заявка 1","f-stage":"opt-draft","f-net":"100","f-gross":"120","f-date":"2026-12-20","f-rate":"20","f-cpty":"cpty-1"}'::jsonb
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
assert(
  afterEnter.rows[0]?.n === 1,
  "registry is created when the request enters distribution",
);
assert(
  Number(afterEnter.rows[0]?.net) === 80,
  "registry copies the request amount",
);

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
assert(
  afterAgain.rows[0]?.n === 1,
  "second write on distribution does not duplicate the registry",
);

await db.exec(REGISTRY_STATUSES);
await db.exec(REGISTRY_STATUSES);

const statusField = await db.query<{
  id: string;
  source: string | null;
  fixed: boolean;
  names: string;
  hidden_paid: boolean;
}>(
  `select
     f ->> 'id' as id,
     nullif(f ->> 'listSourceFieldId', '') as source,
     coalesce((f ->> 'listFixed')::boolean, false) as fixed,
     (
       select string_agg(opt ->> 'name', ' | ' order by ord)
       from jsonb_array_elements(f -> 'listOptions') with ordinality as t(opt, ord)
     ) as names,
     exists (
       select 1
       from jsonb_array_elements(f -> 'listOptions') opt
       where opt ->> 'name' = 'Оплачено'
         and coalesce((opt ->> 'hiddenByDefault')::boolean, false)
         and coalesce((opt ->> 'final')::boolean, false)
     ) as hidden_paid
   from public.entities e
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   where e.id = $1
     and f ->> 'name' = 'Статус'`,
  [paymentId],
);
assert(statusField.rows[0]?.id, "registry status field exists");
assert(
  statusField.rows[0]?.source == null,
  "registry status is not sourced from the request",
);
assert(statusField.rows[0]?.fixed === true, "registry status is display-only");
assert(
  statusField.rows[0]?.names === "На распределении | Ожидает оплаты | Оплачено",
  "registry has the three statuses",
);
assert(
  statusField.rows[0]?.hidden_paid === true,
  "paid registry rows can be hidden",
);

const enteredStatus = await db.query<{ name: string }>(
  `select opt ->> 'name' as name
   from public.entity_records r
   join public.entities e on e.id = r.entity_id
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   cross join lateral jsonb_array_elements(f -> 'listOptions') opt
   where r.entity_id = $1
     and public.prp_first_id(r.field_values ->> $2) = 'req-enter'
     and f ->> 'id' = $3
     and opt ->> 'id' = public.prp_first_id(r.field_values ->> $3)`,
  [paymentId, link, statusField.rows[0]!.id],
);
assert(
  enteredStatus.rows[0]?.name === "На распределении",
  "registry row on distribution is «На распределении»",
);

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
assert(Number(byId.get("req-1")?.net) === 60, "source request reduced to 60");
assert(
  Number(byId.get(result.newRequestId!)?.net) === 40,
  "new request has split amount",
);
assert(
  byId.get(result.newRequestId!)?.stage === "opt-pay",
  "new request is «В оплате»",
);

const splitStatuses = await db.query<{ request_id: string; name: string }>(
  `select
     public.prp_first_id(r.field_values ->> $2) as request_id,
     opt ->> 'name' as name
   from public.entity_records r
   join public.entities e on e.id = r.entity_id
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   cross join lateral jsonb_array_elements(f -> 'listOptions') opt
   where r.entity_id = $1
     and f ->> 'name' = 'Статус'
     and opt ->> 'id' = public.prp_first_id(r.field_values ->> (f ->> 'id'))
     and public.prp_first_id(r.field_values ->> $2) in ('req-1', $3)`,
  [paymentId, link, result.newRequestId],
);
const statusByRequest = new Map(
  splitStatuses.rows.map((row) => [row.request_id, row.name]),
);
assert(
  statusByRequest.get("req-1") === "На распределении",
  "remainder registry stays «На распределении»",
);
assert(
  statusByRequest.get(result.newRequestId!) === "Ожидает оплаты",
  "split registry row is «Ожидает оплаты»",
);

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
   where id = $1`,
  [result.newRequestId],
);
const paidStatus = await db.query<{ name: string }>(
  `select opt ->> 'name' as name
   from public.entity_records r
   join public.entities e on e.id = r.entity_id
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   cross join lateral jsonb_array_elements(f -> 'listOptions') opt
   where r.entity_id = $1
     and public.prp_first_id(r.field_values ->> $2) = $3
     and f ->> 'name' = 'Статус'
     and opt ->> 'id' = public.prp_first_id(r.field_values ->> (f ->> 'id'))`,
  [paymentId, link, result.newRequestId],
);
assert(
  paidStatus.rows[0]?.name === "Оплачено",
  "finished payment task marks the registry row «Оплачено»",
);

await db.exec(FOUNDER_DECISION);
await db.exec(FOUNDER_DECISION);

await db.query(
  `insert into public.entity_records (id, entity_id, field_values)
   values (
     'req-direct-pay',
     'entity-request',
     '{"f-name":"Сразу в оплату","f-stage":"opt-draft","f-net":"25","f-date":"2026-12-22"}'::jsonb
   )`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-pay"}'::jsonb
   where id = 'req-direct-pay'`,
);
const directPay = await db.query<{ n: number; name: string | null }>(
  `select
     count(*)::int as n,
     min(opt ->> 'name') as name
   from public.entity_records r
   join public.entities e on e.id = r.entity_id
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   cross join lateral jsonb_array_elements(f -> 'listOptions') opt
   where r.entity_id = $1
     and public.prp_first_id(r.field_values ->> $2) = 'req-direct-pay'
     and f ->> 'name' = 'Статус'
     and opt ->> 'id' = public.prp_first_id(r.field_values ->> (f ->> 'id'))`,
  [paymentId, link],
);
assert(
  directPay.rows[0]?.n === 1,
  "straight «В оплату» creates the registry row",
);
assert(
  directPay.rows[0]?.name === "Ожидает оплаты",
  "straight «В оплату» marks the registry «Ожидает оплаты»",
);

await db.exec(SPLIT_REUSE_REGISTRY);
await db.exec(SPLIT_REUSE_REGISTRY);

await db.query(
  `insert into public.entity_records (id, entity_id, field_values)
   values (
     'req-split-after-pay',
     'entity-request',
     '{"f-name":"Дробление после оплаты","f-stage":"opt-draft","f-net":"10000","f-gross":"12200","f-rate":"22","f-date":"2026-12-22"}'::jsonb
   )`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-dist"}'::jsonb
   where id = 'req-split-after-pay'`,
);

const splitAfterPay = await db.query<{ result: unknown }>(
  `select public.prp_split_payment_request_part('req-split-after-pay', 2000, '2027-02-02') as result`,
);
const splitAfterPayResult = splitAfterPay.rows[0]?.result as {
  newRequestId?: string;
  remainder?: number;
  splitAmount?: number;
};
assert(
  splitAfterPayResult?.newRequestId,
  "split after registry-on-pay succeeds",
);
assert(
  Number(splitAfterPayResult.remainder) === 8000,
  "remainder after 2000 split is 8000",
);
assert(
  Number(splitAfterPayResult.splitAmount) === 2000,
  "split amount is 2000",
);

const splitAfterPayState = await db.query<{
  source_net: string;
  child_net: string;
  child_rows: number;
  source_rows: number;
  child_registry_net: string;
  source_registry_net: string;
}>(
  `select
     (select field_values ->> 'f-net' from public.entity_records where id = 'req-split-after-pay') as source_net,
     (select field_values ->> 'f-net' from public.entity_records where id = $1) as child_net,
     (
       select count(*)::int
       from public.entity_records
       where entity_id = $2
         and public.prp_first_id(field_values ->> $3) = $1
     ) as child_rows,
     (
       select count(*)::int
       from public.entity_records
       where entity_id = $2
         and public.prp_first_id(field_values ->> $3) = 'req-split-after-pay'
     ) as source_rows,
     (
       select field_values ->> $4
       from public.entity_records
       where entity_id = $2
         and public.prp_first_id(field_values ->> $3) = $1
     ) as child_registry_net,
     (
       select field_values ->> $4
       from public.entity_records
       where entity_id = $2
         and public.prp_first_id(field_values ->> $3) = 'req-split-after-pay'
     ) as source_registry_net`,
  [splitAfterPayResult.newRequestId, paymentId, link, net],
);
assert(
  Number(splitAfterPayState.rows[0]?.source_net) === 8000,
  "source request is reduced to 8000",
);
assert(
  Number(splitAfterPayState.rows[0]?.child_net) === 2000,
  "split request keeps 2000",
);
assert(
  splitAfterPayState.rows[0]?.child_rows === 1,
  "split request has exactly one registry row",
);
assert(
  splitAfterPayState.rows[0]?.source_rows === 1,
  "source request keeps exactly one registry row",
);
assert(
  Number(splitAfterPayState.rows[0]?.child_registry_net) === 2000,
  "split registry amount is 2000",
);
assert(
  Number(splitAfterPayState.rows[0]?.source_registry_net) === 8000,
  "source registry amount is 8000",
);

await db.exec(SPLIT_SYNC_GROSS);
await db.exec(SPLIT_SYNC_GROSS);

const splitGross = await db.query<{
  source_gross: string;
  child_gross: string;
  first_source_gross: string;
}>(
  `select
     (select field_values ->> 'f-gross' from public.entity_records where id = 'req-split-after-pay') as source_gross,
     (select field_values ->> 'f-gross' from public.entity_records where id = $1) as child_gross,
     (select field_values ->> 'f-gross' from public.entity_records where id = 'req-1') as first_source_gross`,
  [splitAfterPayResult.newRequestId],
);
assert(
  Number(splitGross.rows[0]?.source_gross) === 9760,
  "split remainder rewrites the stored gross total",
);
assert(
  Number(splitGross.rows[0]?.child_gross) === 2440,
  "split part stores gross from its own net",
);
assert(
  Number(splitGross.rows[0]?.first_source_gross) === 72,
  "earlier split remainder is backfilled to the matching gross",
);

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-dist"}'::jsonb
   where id = 'req-split-after-pay'`,
);
const splitAfterGross = await db.query<{ result: unknown }>(
  `select public.prp_split_payment_request_part('req-split-after-pay', 1000, null) as result`,
);
const splitAfterGrossResult = splitAfterGross.rows[0]?.result as {
  newRequestId?: string;
  remainder?: number;
};
assert(
  Number(splitAfterGrossResult.remainder) === 7000,
  "second split remainder is 7000",
);
const secondGross = await db.query<{
  source_gross: string;
  child_gross: string;
}>(
  `select
     (select field_values ->> 'f-gross' from public.entity_records where id = 'req-split-after-pay') as source_gross,
     (select field_values ->> 'f-gross' from public.entity_records where id = $1) as child_gross`,
  [splitAfterGrossResult.newRequestId],
);
assert(
  Number(secondGross.rows[0]?.source_gross) === 8540,
  "later split keeps gross aligned with the new remainder",
);
assert(
  Number(secondGross.rows[0]?.child_gross) === 1220,
  "later split part stores its own gross",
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
assert(
  allow.rows[0]?.dist === true,
  "allow-list includes «Распределение платежей»",
);
assert(allow.rows[0]?.old === false, "allow-list drops «В распределении»");

await db.exec(REGISTRY_DISTRIBUTION_DATE);
await db.exec(REGISTRY_DISTRIBUTION_DATE);

const dateFields = await db.query<{ pay_date: string; req_date: string }>(
  `select
     value #>> '{payment,date}' as pay_date,
     value #>> '{request,date}' as req_date
   from public.app_documents
   where key = 'contract_payment_settings'`,
);
const payDate = dateFields.rows[0]?.pay_date;
const reqDate = dateFields.rows[0]?.req_date;
assert(payDate && reqDate, "agreed date field slots are stored");

const remainderDate = await db.query<{
  registry_date: string | null;
  request_date: string | null;
}>(
  `select
     (
       select nullif(btrim(field_values ->> $3), '')
       from public.entity_records
       where entity_id = $1
         and public.prp_first_id(field_values ->> $2) = 'req-1'
     ) as registry_date,
     (
       select nullif(btrim(field_values ->> $4), '')
       from public.entity_records
       where id = 'req-1'
     ) as request_date`,
  [paymentId, link, payDate, reqDate],
);
assert(
  remainderDate.rows[0]?.registry_date == null,
  "remainder registry «На распределении» has no agreed date",
);
assert(
  remainderDate.rows[0]?.request_date == null,
  "remainder request in distribution has no agreed date",
);

const waitingDate = await db.query<{ pay_date: string | null }>(
  `select nullif(btrim(field_values ->> $3), '') as pay_date
   from public.entity_records
   where entity_id = $1
     and public.prp_first_id(field_values ->> $2) = 'req-direct-pay'`,
  [paymentId, link, payDate],
);
assert(
  waitingDate.rows[0]?.pay_date === "2026-12-22",
  "waiting registry keeps the agreed payment date",
);

await db.query(
  `insert into public.entity_records (id, entity_id, field_values)
   values (
     'req-date-rule',
     'entity-request',
     '{"f-name":"Дата распределения","f-stage":"opt-draft","f-net":"50","f-date":"2026-12-28","f-desired":"2026-12-30"}'::jsonb
   )`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-dist"}'::jsonb
   where id = 'req-date-rule'`,
);
const enteredDate = await db.query<{
  registry_date: string | null;
  request_date: string | null;
}>(
  `select
     (
       select nullif(btrim(field_values ->> $3), '')
       from public.entity_records
       where entity_id = $1
         and public.prp_first_id(field_values ->> $2) = 'req-date-rule'
     ) as registry_date,
     (
       select nullif(btrim(field_values ->> $4), '')
       from public.entity_records
       where id = 'req-date-rule'
     ) as request_date`,
  [paymentId, link, payDate, reqDate],
);
assert(
  enteredDate.rows[0]?.registry_date == null,
  "distribution registry is created without an agreed date",
);
assert(
  enteredDate.rows[0]?.request_date == null,
  "request in distribution does not keep an agreed date",
);

const dateSplit = await db.query<{ result: unknown }>(
  `select public.prp_split_payment_request_part('req-date-rule', 20, '2027-01-15') as result`,
);
const dateSplitResult = dateSplit.rows[0]?.result as { newRequestId?: string };
assert(
  dateSplitResult?.newRequestId,
  "date-rule split returns the new request",
);

const splitDates = await db.query<{
  remainder_registry: string | null;
  remainder_request: string | null;
  child_registry: string | null;
  child_request: string | null;
}>(
  `select
     (
       select nullif(btrim(field_values ->> $4), '')
       from public.entity_records
       where entity_id = $1
         and public.prp_first_id(field_values ->> $2) = 'req-date-rule'
     ) as remainder_registry,
     (
       select nullif(btrim(field_values ->> $5), '')
       from public.entity_records
       where id = 'req-date-rule'
     ) as remainder_request,
     (
       select nullif(btrim(field_values ->> $4), '')
       from public.entity_records
       where entity_id = $1
         and public.prp_first_id(field_values ->> $2) = $3
     ) as child_registry,
     (
       select nullif(btrim(field_values ->> $5), '')
       from public.entity_records
       where id = $3
     ) as child_request`,
  [paymentId, link, dateSplitResult.newRequestId, payDate, reqDate],
);
assert(
  splitDates.rows[0]?.remainder_registry == null,
  "split remainder registry stays without an agreed date",
);
assert(
  splitDates.rows[0]?.remainder_request == null,
  "split remainder request stays without an agreed date",
);
assert(
  splitDates.rows[0]?.child_registry === "2027-01-15",
  "distributed registry row gets the split payment date",
);
assert(
  splitDates.rows[0]?.child_request === "2027-01-15",
  "distributed request gets the split payment date",
);

await db.exec(REGISTRY_BOARD);
await db.exec(REGISTRY_BOARD);
await db.exec(REGISTRY_DESIRED_UNLOCK);
await db.exec(REGISTRY_DESIRED_UNLOCK);

const boardField = await db.query<{
  id: string;
  type: string;
  target: string | null;
  locked: boolean;
}>(
  `select
     f ->> 'id' as id,
     f ->> 'type' as type,
     f #>> '{lookup,targetFieldId}' as target,
     coalesce((f ->> 'locked')::boolean, false) as locked
   from public.entities e
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   where e.id = $1
     and f ->> 'name' = 'Желаемая дата платежа'`,
  [paymentId],
);
assert(boardField.rows[0]?.id, "registry gets the desired payment date");
assert(
  boardField.rows[0]?.type === "lookup",
  "desired payment date is copied from the request",
);
assert(
  boardField.rows[0]?.target === "f-desired",
  "desired payment date lookup points at the request field",
);
assert(
  boardField.rows[0]?.locked === false,
  "desired payment date stays an unlocked lookup",
);

const boardStatus = await db.query<{
  waiting_hidden: boolean;
  paid_hidden: boolean;
}>(
  `select
     exists (
       select 1
       from jsonb_array_elements(f -> 'listOptions') opt
       where opt ->> 'name' = 'Ожидает оплаты'
         and coalesce((opt ->> 'hiddenByDefault')::boolean, false)
     ) as waiting_hidden,
     exists (
       select 1
       from jsonb_array_elements(f -> 'listOptions') opt
       where opt ->> 'name' = 'Оплачено'
         and coalesce((opt ->> 'hiddenByDefault')::boolean, false)
     ) as paid_hidden
   from public.entities e
   cross join lateral jsonb_array_elements(e.definition -> 'fields') f
   where e.id = $1
     and f ->> 'name' = 'Статус'`,
  [paymentId],
);
assert(
  boardStatus.rows[0]?.waiting_hidden === false,
  "waiting registry rows stay visible",
);
assert(
  boardStatus.rows[0]?.paid_hidden === true,
  "paid registry rows stay hidden",
);

const desiredCopy = await db.query<{ desired: string | null }>(
  `select nullif(btrim(field_values ->> $3), '') as desired
   from public.entity_records
   where entity_id = $1
     and public.prp_first_id(field_values ->> $2) = 'req-date-rule'`,
  [paymentId, link, boardField.rows[0]?.id],
);
assert(
  desiredCopy.rows[0]?.desired === "2026-12-30",
  "registry desired date is copied from the request",
);

await db.exec(REGISTRY_CRM_BOARD);
await db.exec(REGISTRY_CRM_BOARD);

const crmBoard = await db.query<{
  queue_type: string | null;
  queue_formula: string | null;
  kanban_field: string | null;
  records_mode: string | null;
  reserve_title: string | null;
}>(
  `select
     (
       select f ->> 'type'
       from jsonb_array_elements(e.definition -> 'fields') f
       where f ->> 'name' = 'Очередь оплаты'
     ) as queue_type,
     (
       select f #>> '{formula,expression}'
       from jsonb_array_elements(e.definition -> 'fields') f
       where f ->> 'name' = 'Очередь оплаты'
     ) as queue_formula,
     e.definition ->> 'kanbanFieldId' as kanban_field,
     (
       select p ->> 'mode'
       from jsonb_array_elements(e.definition -> 'pageLayout' -> 'panels') p
       where p ->> 'type' = 'records'
     ) as records_mode,
     (
       select p ->> 'title'
       from jsonb_array_elements(e.definition -> 'pageLayout' -> 'panels') p
       where p ->> 'type' = 'aggregate'
     ) as reserve_title
   from public.entities e
   where e.id = $1`,
  [paymentId],
);
assert(
  crmBoard.rows[0]?.queue_type === "list",
  "registry gets a payment queue list",
);
assert(
  Boolean(crmBoard.rows[0]?.queue_formula?.includes("EOMONTH")),
  "payment queue is calculated from the desired date",
);
assert(
  Boolean(crmBoard.rows[0]?.kanban_field),
  "kanban groups the registry by the payment queue",
);
assert(
  crmBoard.rows[0]?.records_mode === "kanban",
  "the registry page layout shows the kanban",
);
assert(
  crmBoard.rows[0]?.reserve_title === "Зарезервировано в оплату",
  "the page layout reserve summary keeps the finance title",
);

await db.exec(REGISTRY_KANBAN_VIEW);
await db.exec(REGISTRY_KANBAN_VIEW);

const kanbanView = await db.query<{
  views: unknown;
  default_view: string | null;
  records_mode: string | null;
  kanban_field: string | null;
}>(
  `select
     e.definition -> 'views' as views,
     e.definition ->> 'defaultView' as default_view,
     (
       select p ->> 'mode'
       from jsonb_array_elements(e.definition -> 'pageLayout' -> 'panels') p
       where p ->> 'type' = 'records'
     ) as records_mode,
     e.definition ->> 'kanbanFieldId' as kanban_field
   from public.entities e
   where e.id = $1`,
  [paymentId],
);
assert(
  Array.isArray(kanbanView.rows[0]?.views) &&
    kanbanView.rows[0].views.includes("table") &&
    kanbanView.rows[0].views.includes("kanban"),
  "registry settings enable the kanban view",
);
assert(
  kanbanView.rows[0]?.default_view === "kanban",
  "registry opens on the kanban view",
);
assert(
  kanbanView.rows[0]?.records_mode == null,
  "the table page layout stays a table",
);
assert(
  Boolean(kanbanView.rows[0]?.kanban_field),
  "kanban settings keep the payment queue as the column field",
);

await db.exec(REGISTRY_QUEUE_AND_WALLET);
await db.exec(REGISTRY_QUEUE_AND_WALLET);

const queueAndWallet = await db.query<{
  queue_formula: string | null;
  aggregate_count: number | null;
  filters_count: number | null;
}>(
  `select
     (
       select f #>> '{formula,expression}'
       from jsonb_array_elements(e.definition -> 'fields') f
       where f ->> 'name' = 'Очередь оплаты'
     ) as queue_formula,
     (
       select count(*)::int
       from jsonb_array_elements(e.definition -> 'pageLayout' -> 'panels') p
       where p ->> 'type' = 'aggregate'
     ) as aggregate_count,
     (
       select count(*)::int
       from jsonb_array_elements(e.definition -> 'pageLayout' -> 'panels') p
       where p ->> 'type' = 'filters'
     ) as filters_count
   from public.entities e
   where e.id = $1`,
  [paymentId],
);
assert(
  Boolean(queueAndWallet.rows[0]?.queue_formula?.includes("Ожидает оплаты")),
  "payment queue keeps waiting-payment rows in the waiting column",
);
assert(
  Boolean(queueAndWallet.rows[0]?.queue_formula?.includes('="Ожидает оплаты"')),
  "payment queue reads the payment status before the desired date",
);
assert(
  queueAndWallet.rows[0]?.aggregate_count === 0,
  "the separate reserve summary leaves the page layout",
);
assert(
  queueAndWallet.rows[0]?.filters_count === 1,
  "the registry chrome keeps the filters beside the wallet summary",
);

await db.exec(REGISTRY_OVERDUE_COLUMN);
await db.exec(REGISTRY_OVERDUE_COLUMN);

const overdueColumn = await db.query<{
  first_option: string | null;
  queue_formula: string | null;
}>(
  `select
     (
       select f -> 'listOptions' -> 0 ->> 'name'
       from jsonb_array_elements(e.definition -> 'fields') f
       where f ->> 'name' = 'Очередь оплаты'
     ) as first_option,
     (
       select f #>> '{formula,expression}'
       from jsonb_array_elements(e.definition -> 'fields') f
       where f ->> 'name' = 'Очередь оплаты'
     ) as queue_formula
   from public.entities e
   where e.id = $1`,
  [paymentId],
);
assert(
  overdueColumn.rows[0]?.first_option === "Просроченные платежи",
  "the payment queue starts with the overdue column",
);
assert(
  Boolean(
    overdueColumn.rows[0]?.queue_formula?.includes("Просроченные платежи") &&
    overdueColumn.rows[0]?.queue_formula?.includes("<TODAY()"),
  ),
  "distribution rows with a desired date before today enter the overdue column",
);

const SEND_REMAINDER = loadMigration(
  "20261231160000_payment_request_send_remainder_to_pay.sql",
);
await db.exec(SEND_REMAINDER);
await db.exec(SEND_REMAINDER);

await db.query(
  `insert into public.entity_records (id, entity_id, field_values)
   values (
     'req-send-pay',
     'entity-request',
     '{"f-name":"В оплату с датой","f-stage":"opt-draft","f-net":"80","f-desired":"2027-01-15"}'::jsonb
   )`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-dist"}'::jsonb
   where id = 'req-send-pay'`,
);
await db.query(
  `insert into public.automation_tasks (
     id, process_id, scenario_id, template_id, entity_id, record_id,
     trigger_field_id, trigger_option_id, status, is_blocking, name, config
   ) values (
     'task-send-pay',
     'proc-1',
     'scen-1',
     'atpl-prp-distribution-split',
     'entity-request',
     'req-send-pay',
     'f-stage',
     'opt-dist',
     'pending',
     true,
     'Дробление платежа по заявке В оплату с датой',
     '{"outcomes":[{"id":"out-remain","label":"Остаток в оплату"}]}'::jsonb
   )`,
);

let missingDateBlocked = false;
try {
  await db.query(
    `select public.prp_send_payment_request_to_pay('req-send-pay', '')`,
  );
} catch (error) {
  missingDateBlocked = String(error).includes("дату");
}
assert(missingDateBlocked, "send to pay requires a payment date");

const sent = await db.query<{ result: { paymentDate?: string } }>(
  `select public.prp_send_payment_request_to_pay('req-send-pay', '2027-01-20') as result`,
);
assert(
  sent.rows[0]?.result?.paymentDate === "2027-01-20",
  "send to pay returns the agreed date",
);

const sentState = await db.query<{
  stage: string | null;
  request_date: string | null;
  registry_date: string | null;
  registry_status: string | null;
  task_status: string | null;
}>(
  `select
     (select field_values ->> 'f-stage' from public.entity_records where id = 'req-send-pay') as stage,
     (select field_values ->> 'f-date' from public.entity_records where id = 'req-send-pay') as request_date,
     (
       select nullif(btrim(field_values ->> $2), '')
       from public.entity_records
       where entity_id = $1
         and public.prp_first_id(field_values ->> $3) = 'req-send-pay'
     ) as registry_date,
     (
       select field_values ->> (
         select f ->> 'id'
         from public.entities e,
           jsonb_array_elements(e.definition -> 'fields') f
         where e.id = $1 and f ->> 'name' = 'Статус'
         limit 1
       )
       from public.entity_records
       where entity_id = $1
         and public.prp_first_id(field_values ->> $3) = 'req-send-pay'
     ) as registry_status,
     (select status from public.automation_tasks where id = 'task-send-pay') as task_status`,
  [paymentId, payDate, link],
);
assert(
  sentState.rows[0]?.stage === "opt-pay",
  "remainder request moves to «В оплате»",
);
assert(
  sentState.rows[0]?.request_date === "2027-01-20",
  "remainder request keeps the agreed date",
);
assert(
  sentState.rows[0]?.registry_date === "2027-01-20",
  "registry row receives the agreed date",
);
assert(
  sentState.rows[0]?.task_status === "completed",
  "the blocking split task is completed",
);

const SPLIT_EXPLICIT_DATE = loadMigration(
  "20261231250000_payment_split_requires_explicit_date.sql",
);
await db.exec(SPLIT_EXPLICIT_DATE);
await db.exec(SPLIT_EXPLICIT_DATE);

await db.query(
  `insert into public.entity_records (id, entity_id, field_values)
   values (
     'req-split-date-required',
     'entity-request',
     '{"f-name":"Дробление с датой","f-stage":"opt-draft","f-net":"90","f-desired":"2026-12-31"}'::jsonb
   )`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-dist"}'::jsonb
   where id = 'req-split-date-required'`,
);

let missingSplitDateBlocked = false;
try {
  await db.query(
    `select public.prp_split_payment_request_part('req-split-date-required', 20, null)`,
  );
} catch (error) {
  missingSplitDateBlocked = String(error).includes("дату");
}
assert(missingSplitDateBlocked, "split requires an explicit payment date");

const explicitSplit = await db.query<{ result: { newRequestId?: string } }>(
  `select public.prp_split_payment_request_part('req-split-date-required', 20, '2027-03-04') as result`,
);
const explicitSplitId = explicitSplit.rows[0]?.result?.newRequestId;
assert(explicitSplitId, "split with an explicit date returns the new request");

const explicitSplitDates = await db.query<{
  child_request: string | null;
  child_registry: string | null;
  remainder_request: string | null;
}>(
  `select
     (select nullif(btrim(field_values ->> 'f-date'), '')
      from public.entity_records where id = $1) as child_request,
     (
       select nullif(btrim(field_values ->> $3), '')
       from public.entity_records
       where entity_id = $2
         and public.prp_first_id(field_values ->> $4) = $1
     ) as child_registry,
     (select nullif(btrim(field_values ->> 'f-date'), '')
      from public.entity_records where id = 'req-split-date-required') as remainder_request`,
  [explicitSplitId, paymentId, payDate, link],
);
assert(
  explicitSplitDates.rows[0]?.child_request === "2027-03-04",
  "split writes only the date entered by the user",
);
assert(
  explicitSplitDates.rows[0]?.child_registry === "2027-03-04",
  "split registry row gets the date entered by the user",
);
assert(
  explicitSplitDates.rows[0]?.remainder_request == null,
  "split remainder does not inherit the desired date as an agreed date",
);

console.log("payment-split.sql.test.ts: ok");
await db.close();
