/**
 * Paid payment request creates one DDS expense from the request payment fields.
 * Run: npm run test:sql
 */
import {
  loadMigration,
  newPgLite,
} from "../../../../entities/entity/__sql_tests__/sql-test-utils";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const db = await newPgLite(["20261220120000_payment_request_payments.sql"]);

await db.exec(`
  insert into public.entities (id, definition) values
  (
    'entity-request',
    '{
      "id":"entity-request",
      "name":"Заявка на оплату",
      "fields":[
        {"id":"f-name","name":"Название","type":"text","locked":true},
        {"id":"f-stage","name":"Стадия","type":"list","listOptions":[
          {"id":"opt-pay","name":"В оплате"},
          {"id":"opt-paid","name":"Оплачено"}
        ]},
        {"id":"f-legal","name":"Юрлицо","type":"relation"},
        {"id":"f-cpty","name":"Контрагент","type":"relation"},
        {"id":"f-article","name":"Статья затрат","type":"relation"},
        {"id":"f-net","name":"Сумма платежа (без НДС)","type":"formula","allowManualInput":true},
        {"id":"f-gross","name":"Сумма платежа (с НДС)","type":"formula","allowManualInput":true},
        {"id":"f-vat","name":"НДС","type":"formula","allowManualInput":true},
        {"id":"f-rate","name":"Ставка НДС","type":"number"}
      ]
    }'::jsonb
  ),
  (
    'entity-wallet',
    '{"id":"entity-wallet","name":"Кошельки","fields":[
      {"id":"w-name","name":"Название","type":"text"},
      {"id":"w-legal","name":"Юрлицо","type":"relation"},
      {"id":"w-level","name":"Уровень ДДС","type":"text"}
    ]}'::jsonb
  ),
  (
    'entity-safe',
    '{"id":"entity-safe","name":"Сейф","fields":[
      {"id":"s-name","name":"Название","type":"text"},
      {"id":"s-wallet","name":"Кошелек","type":"relation"}
    ]}'::jsonb
  ),
  (
    'entity-dds',
    '{"id":"entity-dds","name":"ДДС","fields":[
      {"id":"d-name","name":"Название","type":"text","locked":true},
      {"id":"d-date","name":"Дата","type":"datetime"},
      {"id":"d-wallet","name":"Кошелек","type":"relation"},
      {"id":"d-safe","name":"Сейф","type":"relation"},
      {"id":"d-legal","name":"Юрлицо","type":"relation"},
      {"id":"d-cpty","name":"Контрагент","type":"relation"},
      {"id":"d-article","name":"Статья","type":"relation"},
      {"id":"d-move","name":"Тип движения","type":"list"},
      {"id":"d-rate","name":"Ставка НДС, %","type":"list","listOptions":[
        {"id":"vat-22","name":"22"},
        {"id":"vat-0","name":"0"}
      ]},
      {"id":"d-gross","name":"Всего с НДС","type":"formula","allowManualInput":true},
      {"id":"d-net","name":"Сумма без НДС","type":"formula","allowManualInput":true},
      {"id":"d-vat","name":"НДС","type":"formula","allowManualInput":true},
      {"id":"d-verified","name":"Проверено","type":"boolean","required":true}
    ]}'::jsonb
  );

  insert into public.app_documents (key, value) values
  (
    'contract_payment_settings',
    '{
      "requestEntityId":"entity-request",
        "request":{
        "stage":"f-stage",
        "legal":"f-legal",
        "counterparty":"f-cpty-stale",
        "article":"f-article",
        "net":"f-net",
        "gross":"f-gross",
        "vat":"f-vat",
        "rate":"f-rate"
      }
    }'::jsonb
  );

  insert into public.dds_settings (id, config) values
  (
    'default',
    '{
      "operations":{
        "entityId":"entity-dds",
        "date":{"path":["d-date"]},
        "wallet":{"path":["d-wallet"]},
        "safe":{"path":["d-safe"]},
        "legalEntity":{"path":["d-legal"]},
        "counterparty":{"path":["d-cpty"]},
        "article":{"path":["d-article"]},
        "movement":{"path":["d-move"]},
        "movementExpenseOption":"move-out",
        "vatRate":{"path":["d-rate"]},
        "amountWithVat":{"path":["d-gross"]},
        "amountWithoutVat":{"path":["d-net"]},
        "verified":{"path":["d-verified"]}
      },
      "wallets":{
        "entityId":"entity-wallet",
        "legalEntity":{"path":["w-legal"]},
        "level":{"path":["w-level"]}
      },
      "safes":{
        "entityId":"entity-safe",
        "wallet":{"path":["s-wallet"]}
      }
    }'::jsonb
  );

  insert into public.entity_records (id, entity_id, field_values) values
  ('wallet-bank', 'entity-wallet', '{"w-name":"ВТБ","w-legal":"legal-1","w-level":"1"}'::jsonb),
  ('wallet-safe', 'entity-wallet', '{"w-name":"Сейф","w-legal":"legal-1","w-level":"1"}'::jsonb),
  ('safe-1', 'entity-safe', '{"s-name":"СЕЙФ","s-wallet":"wallet-safe"}'::jsonb),
  (
    'req-pay',
    'entity-request',
    '{
      "f-name":"Оплата подрядчику",
      "f-stage":"opt-pay",
      "f-legal":"legal-1",
      "f-cpty":"cpty-1",
      "f-article":"article-1",
      "f-net":"100000",
      "f-gross":"122000",
      "f-rate":"22"
    }'::jsonb
  );
`);

await db.exec(loadMigration("20261230120000_payment_request_dds_on_paid.sql"));

const fields = await db.query<{ name: string }>(
  `select f ->> 'name' as name
   from public.entities e,
        jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-request'
     and f ->> 'name' in ('Дата оплаты', 'Кошелёк оплаты', 'Сейф оплаты')`,
);
assert(fields.rows.length === 3, "payment fields are added to the request");

let blocked = false;
try {
  await db.query(
    `update public.entity_records
     set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
     where id = 'req-pay'`,
  );
} catch (error) {
  blocked = String(error).includes("дату фактической оплаты");
}
assert(blocked, "paid request without payment date is rejected");

await db.query(
  `update public.entity_records
   set field_values = field_values || jsonb_build_object(
     'field-prp-pay-date', '2026-12-28',
     'field-prp-pay-wallet', 'wallet-bank'
   )
   where id = 'req-pay'`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
   where id = 'req-pay'`,
);

const created = await db.query<{
  id: string;
  wallet: string;
  pay_date: string;
  gross: string;
  vat: string;
  rate: string;
  movement: string;
  request_id: string;
}>(
  `select
     id,
     field_values ->> 'd-wallet' as wallet,
     field_values ->> 'd-date' as pay_date,
     field_values ->> 'd-gross' as gross,
     field_values ->> 'd-vat' as vat,
     field_values ->> 'd-rate' as rate,
     field_values ->> 'd-move' as movement,
     field_values ->> 'field-prp-dds-request' as request_id
   from public.entity_records
   where entity_id = 'entity-dds'`,
);
assert(created.rows.length === 1, "one DDS operation is created");
assert(
  created.rows[0]?.wallet === "wallet-bank",
  "DDS wallet comes from the request",
);
assert(
  created.rows[0]?.pay_date === "2026-12-28",
  "DDS date is the payment date",
);
assert(
  created.rows[0]?.gross === "122000.00",
  "DDS amount comes from the request",
);
assert(
  created.rows[0]?.vat === "22000.00",
  "missing request VAT is filled from gross minus net",
);
assert(
  created.rows[0]?.rate === "vat-22",
  "VAT rate is mapped to the DDS list option",
);
assert(created.rows[0]?.movement === "move-out", "DDS movement is expense");
assert(
  created.rows[0]?.request_id === "req-pay",
  "DDS operation is linked to the request",
);

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
   where id = 'req-pay'`,
);
const again = await db.query<{ n: number }>(
  `select count(*)::int as n from public.entity_records where entity_id = 'entity-dds'`,
);
assert(
  again.rows[0]?.n === 1,
  "saving an already paid request does not create a second operation",
);

await db.exec(`
  insert into public.entity_records (id, entity_id, field_values) values
  (
    'req-safe',
    'entity-request',
    '{
      "f-name":"Выплата из сейфа",
      "f-stage":"opt-pay",
      "f-legal":"legal-1",
      "f-cpty":"cpty-1",
      "f-article":"article-1",
      "f-net":"1000",
      "f-gross":"1000",
      "f-vat":"0",
      "f-rate":"0",
      "field-prp-pay-date":"2026-12-28",
      "field-prp-pay-wallet":"wallet-safe"
    }'::jsonb
  );
`);

let safeBlocked = false;
try {
  await db.query(
    `update public.entity_records
     set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
     where id = 'req-safe'`,
  );
} catch (error) {
  safeBlocked = String(error).includes("сейф");
}
assert(safeBlocked, "safe wallet without a safe is rejected");

await db.query(
  `update public.entity_records
   set field_values = field_values || '{"field-prp-pay-safe":"safe-1"}'::jsonb
   where id = 'req-safe'`,
);
await db.query(
  `update public.entity_records
   set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
   where id = 'req-safe'`,
);
const safeOp = await db.query<{ safe: string }>(
  `select field_values ->> 'd-safe' as safe
   from public.entity_records
   where entity_id = 'entity-dds'
     and field_values ->> 'field-prp-dds-request' = 'req-safe'`,
);
assert(
  safeOp.rows[0]?.safe === "safe-1",
  "safe payment stores the chosen safe",
);

await db.exec(loadMigration("20261230160000_payment_request_drop_safe.sql"));

const safeField = await db.query<{ show_on_record: string | null }>(
  `select f ->> 'showOnRecord' as show_on_record
   from public.entities e,
        jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-request'
     and f ->> 'name' = 'Сейф оплаты'`,
);
assert(
  safeField.rows[0]?.show_on_record === "false",
  "safe field is hidden on the payment request",
);

assert(
  (
    await db.query<{ ok: boolean }>(
      `select public.prp_payment_picker_allows('entity-wallet', 'wallet-bank', 'req-pay') as ok`,
    )
  ).rows[0]?.ok === true,
  "bank wallet stays available for the payment request",
);
assert(
  (
    await db.query<{ ok: boolean }>(
      `select public.prp_payment_picker_allows('entity-wallet', 'wallet-safe', 'req-pay') as ok`,
    )
  ).rows[0]?.ok === false,
  "safe wallet is omitted from the payment request picker",
);

await db.exec(`
  insert into public.entity_records (id, entity_id, field_values) values
  (
    'req-safe-blocked',
    'entity-request',
    '{
      "f-name":"Выплата из сейфа",
      "f-stage":"opt-pay",
      "f-legal":"legal-1",
      "f-cpty":"cpty-1",
      "f-article":"article-1",
      "f-net":"1000",
      "f-gross":"1000",
      "f-vat":"0",
      "f-rate":"0",
      "field-prp-pay-date":"2026-12-28",
      "field-prp-pay-wallet":"wallet-safe",
      "field-prp-pay-safe":"safe-1"
    }'::jsonb
  );
`);

let safePaymentBlocked = false;
try {
  await db.query(
    `update public.entity_records
     set field_values = field_values || '{"f-stage":"opt-paid"}'::jsonb
     where id = 'req-safe-blocked'`,
  );
} catch (error) {
  safePaymentBlocked = String(error).includes("сейф");
}
assert(safePaymentBlocked, "paying a request from a safe wallet is rejected");

await db.exec(loadMigration("20261230120000_payment_request_dds_on_paid.sql"));
await db.exec(loadMigration("20261230160000_payment_request_drop_safe.sql"));
const fieldCount = await db.query<{ n: number }>(
  `select count(*)::int as n
   from public.entities e,
        jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-request'
     and f ->> 'name' = 'Кошелёк оплаты'`,
);
assert(fieldCount.rows[0]?.n === 1, "rerun does not duplicate payment fields");

const hiddenAgain = await db.query<{ show_on_record: string | null }>(
  `select f ->> 'showOnRecord' as show_on_record
   from public.entities e,
        jsonb_array_elements(e.definition -> 'fields') f
   where e.id = 'entity-request'
     and f ->> 'name' = 'Сейф оплаты'`,
);
assert(
  hiddenAgain.rows[0]?.show_on_record === "false",
  "rerun keeps the safe field hidden",
);

console.log("payment-dds.sql.test.ts ok");
