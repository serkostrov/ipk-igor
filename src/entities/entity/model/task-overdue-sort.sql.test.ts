/**
 * Default tracker page order: overdue first, then earliest due.
 * Run: npx --yes vite-node src/entities/entity/model/task-overdue-sort.sql.test.ts
 */
import { createAdminRole, ROLE_ADMIN_ID } from "@/entities/access";
import {
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";
import type { ErPageResult } from "./er-types";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";

const MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221162001_er_00_infra.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261224140000_task_overdue_default_sort.sql",
];

const UID = "11111111-1111-4111-8111-111111111111";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function shiftIsoDate(days: number): string {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function main() {
  const db = await newPgLite(MIGRATIONS);
  try {
    await setTestAuthUid(db, UID);
    await db.query(
      `insert into public.app_documents (key, value) values
       ('roles', $1::jsonb),
       ('menu', '{"entries":[]}'::jsonb)`,
      [JSON.stringify({ roles: [createAdminRole()] })],
    );
    await db.query(
      `insert into public.entities (id, definition) values ($1, $2::jsonb)`,
      [
        SYSTEM_USERS_ENTITY_ID,
        JSON.stringify({
          id: SYSTEM_USERS_ENTITY_ID,
          name: "Пользователи",
          namePlural: "Пользователи",
          fields: [
            {
              id: SYSTEM_USERS_FIELD_ROLE_ID,
              name: "Роль",
              type: "list",
            },
          ],
        }),
      ],
    );
    await db.query(
      `insert into public.entity_records (id, entity_id, field_values, auth_user_id)
       values ('u-admin', $1, $2::jsonb, $3::uuid)`,
      [
        SYSTEM_USERS_ENTITY_ID,
        JSON.stringify({ [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID }),
        UID,
      ],
    );

    const entityId = "entity-tasks";
    const definition = {
      id: entityId,
      name: "Задачи",
      namePlural: "Задачи",
      fields: [
        {
          id: "status",
          name: "Статус",
          type: "list",
          listOptions: [
            { id: "opt-new", name: "Новая", final: false },
            {
              id: "opt-review",
              name: "На проверке постановщика",
              final: false,
            },
            { id: "opt-done", name: "Принята", final: true },
          ],
        },
        {
          id: "deadline",
          name: "Срок",
          type: "datetime",
          datetimeWithTime: false,
        },
      ],
    };
    await db.query(
      `insert into public.entities (id, definition) values ($1, $2::jsonb)`,
      [entityId, JSON.stringify(definition)],
    );

    const rows: Array<[string, string, string, string]> = [
      ["t-future", "opt-new", shiftIsoDate(10), "2026-12-20T10:00:00Z"],
      ["t-overdue-late", "opt-new", shiftIsoDate(-4), "2026-12-21T10:00:00Z"],
      ["t-review", "opt-review", shiftIsoDate(-14), "2026-12-22T10:00:00Z"],
      ["t-overdue-early", "opt-new", shiftIsoDate(-20), "2026-12-23T10:00:00Z"],
      ["t-done", "opt-done", shiftIsoDate(-30), "2026-12-24T10:00:00Z"],
      ["t-undated", "opt-new", "", "2026-12-25T10:00:00Z"],
    ];
    for (const [id, status, deadline, created] of rows) {
      await db.query(
        `insert into public.entity_records (id, entity_id, field_values, created_at)
         values ($1, $2, $3::jsonb, $4::timestamptz)`,
        [id, entityId, JSON.stringify({ status, deadline }), created],
      );
    }

    const page = await runJson<ErPageResult>(
      db,
      `select public.er_records_page($1, '{"limit":25}'::jsonb)`,
      [entityId],
    );
    const ids = page.items.map((item) => item.id);
    assert(
      ids[0] === "t-overdue-early" && ids[1] === "t-overdue-late",
      `overdue group first by earliest due, got ${ids.join(",")}`,
    );
    assert(
      ids.indexOf("t-overdue-late") < ids.indexOf("t-done") &&
        ids.indexOf("t-overdue-late") < ids.indexOf("t-review") &&
        ids.indexOf("t-overdue-late") < ids.indexOf("t-future"),
      `non-overdue stay after the overdue group, got ${ids.join(",")}`,
    );
    assert(ids.includes("t-undated"), "undated tasks stay visible");

    const byDeadline = await runJson<ErPageResult>(
      db,
      `select public.er_records_page($1, '{"limit":25,"sort":{"field":"deadline","dir":"asc"}}'::jsonb)`,
      [entityId],
    );
    const deadlineIds = byDeadline.items.map((item) => item.id);
    assert(
      deadlineIds[0] === "t-done",
      `explicit deadline sort stays a column sort, got ${deadlineIds.join(",")}`,
    );

    console.log("task-overdue-sort.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
