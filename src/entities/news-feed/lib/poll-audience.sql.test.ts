/**
 * Poll audience is computed on the server (B-13): `feed_poll_audience_expand`
 * / `feed_poll_audience_preview` over the er kernel on in-memory PGlite —
 * legal entities, branches, employees, empty and malformed targets, the viewer
 * without a role; publishing (`feed_replace_poll`) stores the same audience
 * and the poll payload names the targets.
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import { createAdminRole, ROLE_ADMIN_ID } from "@/entities/access";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "@/entities/entity";
import {
  assertJsonEqual,
  loadMigration,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "@/entities/entity/__sql_tests__/sql-test-utils";

const KERNEL_MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
];
const FEED_MIGRATION = "20261230160002_feed_poll_audience_server.sql";

/** Feed tables the migration's functions read and write; columns they use. */
const FEED_STUB = `
  do $$ declare r text; begin
    foreach r in array array['anon', 'service_role'] loop
      if not exists (select 1 from pg_roles where rolname = r) then
        execute format('create role %I', r);
      end if;
    end loop;
  end $$;
  create table public.feed_posts (
    id text primary key,
    author_id text,
    title text,
    body text,
    targets_all boolean,
    targets_all_cities boolean,
    created_at timestamptz,
    updated_at timestamptz,
    edited_at timestamptz
  );
  create table public.feed_polls (
    id text primary key default gen_random_uuid()::text,
    post_id text not null,
    question text not null,
    allow_multiple boolean not null default false,
    ends_at timestamptz,
    audience_mode text not null default 'legal_entities'
  );
  create table public.feed_poll_options (
    id text primary key default gen_random_uuid()::text,
    poll_id text not null,
    label text not null,
    sort_order integer not null default 0
  );
  create table public.feed_poll_votes (
    id text primary key default gen_random_uuid()::text,
    poll_id text not null,
    option_id text not null,
    user_id text not null,
    created_at timestamptz not null default now()
  );
  create table public.feed_poll_audience_targets (
    poll_id text not null,
    kind text not null,
    target_id text not null
  );
  create table public.feed_poll_eligible_users (
    poll_id text not null,
    user_id text not null
  );
  -- Feed functions the migration calls but does not redefine.
  create function public.feed_can_manage_post(p_post_id text)
  returns boolean language sql stable as $$ select false $$;
  create function public.feed_poll_user_eligible(p_poll_id text, p_user_id text)
  returns boolean language sql stable as $$
    select case
      when not exists (
        select 1 from public.feed_poll_eligible_users where poll_id = p_poll_id
      ) then true -- legacy polls without audience snapshot
      else exists (
        select 1 from public.feed_poll_eligible_users
        where poll_id = p_poll_id and user_id = p_user_id
      )
    end;
  $$;
`;

const POST_ID = "post-1";

const ENT_LEGAL = "entity-legal";
const ENT_BRANCHES = "entity-branches";
const F_NAME = "field-user-name";
const F_LEGAL = "field-user-legal";
const F_BRANCH = "field-user-branch";
const F_REGION = "field-user-region";

const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";
const UID_C = "33333333-3333-4333-8333-333333333333";
const UID_E = "55555555-5555-4555-8555-555555555555";

function field(
  id: string,
  name: string,
  type: string,
  extra: Record<string, unknown> = {},
) {
  return { id, name, type, listOptions: [], ...extra };
}

const USERS_ENTITY = {
  id: SYSTEM_USERS_ENTITY_ID,
  name: "Пользователь",
  namePlural: "Пользователи",
  fields: [
    field(F_NAME, "ФИО", "text"),
    field(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    field(F_LEGAL, "Юрлицо", "relation", {
      relationEntityId: ENT_LEGAL,
      relationMultiple: true,
    }),
    field(F_BRANCH, "Филиал", "relation", {
      relationEntityId: ENT_BRANCHES,
      relationMultiple: true,
    }),
    // Another link to the same catalog: not named «Филиал» — ignored while a
    // named field exists (branches.ts: getNamedBranchLinkFields).
    field(F_REGION, "Регион", "relation", {
      relationEntityId: ENT_BRANCHES,
      relationMultiple: true,
    }),
  ],
};

type UserRow = {
  id: string;
  values: Record<string, string>;
  authUserId: string | null;
};

const USERS: UserRow[] = [
  {
    id: "rec-u1",
    values: {
      [F_NAME]: "Первый",
      [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID,
      [F_LEGAL]: '["legal-1"]',
      [F_BRANCH]: '["branch-1"]',
    },
    authUserId: UID_A,
  },
  {
    id: "rec-u2",
    values: {
      [F_NAME]: "Второй",
      [F_LEGAL]: "legal-2",
      [F_BRANCH]: '["branch-2"]',
      // Linked to branch-1 only through the unnamed field.
      [F_REGION]: '["branch-1"]',
    },
    authUserId: UID_B,
  },
  {
    id: "rec-u3",
    values: { [F_NAME]: "Третий" },
    authUserId: UID_C,
  },
  // Without an auth id the record is not an active user.
  {
    id: "rec-u4",
    values: { [F_NAME]: "Без входа", [F_LEGAL]: '["legal-1"]' },
    authUserId: null,
  },
  {
    id: "rec-u5",
    values: {
      [F_NAME]: "Пятый",
      [F_LEGAL]: '["legal-1","legal-2"]',
    },
    authUserId: UID_E,
  },
];

async function seed(db: PGlite) {
  const entities = [
    {
      id: ENT_LEGAL,
      name: "Юрлица",
      namePlural: "Юрлица",
      fields: [field("field-legal-name", "Название", "text", { locked: true })],
    },
    {
      id: ENT_BRANCHES,
      name: "Филиалы",
      namePlural: "Филиалы",
      fields: [
        field("field-branch-name", "Название", "text", { locked: true }),
      ],
    },
    USERS_ENTITY,
  ];
  for (const [index, entity] of entities.entries()) {
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [
        entity.id,
        JSON.stringify(entity),
        new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      ],
    );
  }
  const records: Array<[string, string, Record<string, string>]> = [
    ["legal-1", ENT_LEGAL, { "field-legal-name": "ООО Первый" }],
    ["legal-2", ENT_LEGAL, { "field-legal-name": "ООО Второй" }],
    ["branch-1", ENT_BRANCHES, { "field-branch-name": "Офис Москва" }],
    ["branch-2", ENT_BRANCHES, { "field-branch-name": "Офис Уфа" }],
    ...USERS.map((user): [string, string, Record<string, string>] => [
      user.id,
      USERS_ENTITY.id,
      user.values,
    ]),
  ];
  for (const [id, entityId, values] of records) {
    await db.query(
      "INSERT INTO public.entity_records (id, entity_id, field_values) VALUES ($1, $2, $3::jsonb)",
      [id, entityId, JSON.stringify(values)],
    );
  }
  for (const user of USERS) {
    if (!user.authUserId) continue;
    await db.query(
      "UPDATE public.entity_records SET auth_user_id = $1::uuid WHERE id = $2",
      [user.authUserId, user.id],
    );
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles: [createAdminRole()] })],
  );
}

async function preview(
  db: PGlite,
  mode: string,
  targets: Array<{ kind?: string; id?: string }> | null,
) {
  const { rows } = await db.query<{ result: unknown }>(
    "SELECT public.feed_poll_audience_preview($1, $2::jsonb) as result",
    [mode, targets == null ? null : JSON.stringify(targets)],
  );
  return rows[0]?.result;
}

async function publishPoll(
  db: PGlite,
  poll: Record<string, unknown>,
): Promise<string | null> {
  try {
    await db.query("SELECT public.feed_replace_poll($1, $2::jsonb)", [
      POST_ID,
      JSON.stringify(poll),
    ]);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Audience stored for the post's poll: eligible users and targets. */
async function storedAudience(db: PGlite) {
  return runJson(
    db,
    `SELECT jsonb_build_object(
    'eligible', (
      select coalesce(jsonb_agg(e.user_id order by e.user_id), '[]'::jsonb)
      from public.feed_poll_eligible_users e
      where e.poll_id in (select id from public.feed_polls where post_id = $1)
    ),
    'targets', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('kind', t.kind, 'id', t.target_id)
          order by t.kind, t.target_id
        ),
        '[]'::jsonb
      )
      from public.feed_poll_audience_targets t
      where t.poll_id in (select id from public.feed_polls where post_id = $1)
    )
  ) as state`,
    [POST_ID],
  );
}

/** The poll payload `feed_*` RPCs return to the feed for the given user. */
async function pollPayload(db: PGlite, userId: string) {
  return runJson<Record<string, unknown>>(
    db,
    `SELECT public.feed_build_poll_json(
      (select id from public.feed_polls where post_id = $1), $2
    ) as poll`,
    [POST_ID, userId],
  );
}

function pick(payload: Record<string, unknown> | null) {
  return {
    audienceTargets: payload?.audience_targets ?? null,
    eligibleCount: payload?.eligible_count ?? null,
    canVote: payload?.can_vote ?? null,
  };
}

async function main() {
  const db = await newPgLite(KERNEL_MIGRATIONS);
  try {
    await db.exec(FEED_STUB);
    await db.exec(loadMigration(FEED_MIGRATION));
    await seed(db);
    await setTestAuthUid(db, UID_A);

    const legal = (id: string) => ({ kind: "legal_entity", id });
    const branch = (id: string) => ({ kind: "branch", id });
    const employee = (id: string) => ({ kind: "employee", id });

    assertJsonEqual(
      await preview(db, "legal_entities", []),
      { eligible_user_ids: [UID_A, UID_B, UID_C, UID_E], eligible_count: 4 },
      "legal entities, no targets: every active user",
    );
    assertJsonEqual(
      await preview(db, "legal_entities", null),
      { eligible_user_ids: [UID_A, UID_B, UID_C, UID_E], eligible_count: 4 },
      "legal entities, null targets: every active user",
    );
    assertJsonEqual(
      await preview(db, "legal_entities", [legal("legal-1")]),
      { eligible_user_ids: [UID_A, UID_E], eligible_count: 2 },
      "legal entities: users linked to the chosen one (string or array values)",
    );
    assertJsonEqual(
      await preview(db, "legal_entities", [legal("legal-1"), legal("legal-2")]),
      { eligible_user_ids: [UID_A, UID_B, UID_E], eligible_count: 3 },
      "legal entities: union of the chosen ones",
    );
    assertJsonEqual(
      await preview(db, "legal_entities", [legal("legal-missing")]),
      { eligible_user_ids: [], eligible_count: 0 },
      "legal entities: unknown target — nobody",
    );

    assertJsonEqual(
      await preview(db, "branches", [branch("branch-1")]),
      { eligible_user_ids: [UID_A], eligible_count: 1 },
      "branches: named «Филиал» field wins over other links to the catalog",
    );
    assertJsonEqual(
      await preview(db, "branches", [branch("branch-2")]),
      { eligible_user_ids: [UID_B], eligible_count: 1 },
      "branches: users of the chosen branch",
    );
    assertJsonEqual(
      await preview(db, "branches", []),
      { eligible_user_ids: [], eligible_count: 0 },
      "branches: no targets — nobody",
    );

    assertJsonEqual(
      await preview(db, "employees", [employee(UID_B), employee("rec-u3")]),
      { eligible_user_ids: [UID_B, UID_C], eligible_count: 2 },
      "employees: by auth id or by record id",
    );
    assertJsonEqual(
      await preview(db, "employees", [employee(UID_A), employee(UID_A)]),
      { eligible_user_ids: [UID_A], eligible_count: 1 },
      "employees: duplicates collapse",
    );
    assertJsonEqual(
      await preview(db, "employees", [
        { kind: "employee" },
        { id: "rec-u3" },
        employee("   "),
        employee("rec-u4"),
      ]),
      { eligible_user_ids: [], eligible_count: 0 },
      "employees: malformed targets and a record without auth id are skipped",
    );
    assertJsonEqual(
      await preview(db, "employees", [{ kind: "legal_entity", id: UID_B }]),
      { eligible_user_ids: [], eligible_count: 0 },
      "targets of another kind are ignored",
    );
    assertJsonEqual(
      await preview(db, "anything", []),
      { eligible_user_ids: [], eligible_count: 0 },
      "unknown mode — nobody",
    );

    // Publishing: the audience is stored from the targets — the list the
    // client sends along is ignored.
    await db.query(
      "INSERT INTO public.feed_posts (id, author_id, title) VALUES ($1, $2, 'Пост')",
      [POST_ID, UID_A],
    );
    const poll = {
      question: "Вопрос",
      allow_multiple: false,
      ends_at: null,
      options: [{ label: "Да" }, { label: "Нет" }],
      audience_mode: "legal_entities",
      audience_targets: [legal("legal-1")],
    };
    assertJsonEqual(
      await publishPoll(db, { ...poll, eligible_user_ids: [UID_B] }),
      null,
      "publish: ok",
    );
    const published = {
      eligible: [UID_A, UID_E],
      targets: [legal("legal-1")],
    };
    assertJsonEqual(
      await storedAudience(db),
      published,
      "publish: audience computed from the targets, not taken from the client",
    );
    assertJsonEqual(
      pick(await pollPayload(db, UID_B)),
      {
        audienceTargets: [{ ...legal("legal-1"), label: "ООО Первый" }],
        eligibleCount: 2,
        canVote: false,
      },
      "poll payload: targets come with server labels, eligibility by snapshot",
    );
    assertJsonEqual(
      pick(await pollPayload(db, UID_E)),
      {
        audienceTargets: [{ ...legal("legal-1"), label: "ООО Первый" }],
        eligibleCount: 2,
        canVote: true,
      },
      "poll payload: a user from the audience may vote",
    );

    // Nobody in the audience: publishing fails and the previous poll stays.
    assertJsonEqual(
      await publishPoll(db, {
        ...poll,
        audience_targets: [legal("legal-missing")],
      }),
      "В аудитории опроса нет участников",
      "publish with an empty audience is rejected",
    );
    assertJsonEqual(
      await storedAudience(db),
      published,
      "rejected publish keeps the previous poll",
    );

    assertJsonEqual(
      await publishPoll(db, {
        ...poll,
        audience_mode: "employees",
        audience_targets: [employee("rec-u3")],
      }),
      null,
      "publish employees: ok",
    );
    assertJsonEqual(
      {
        stored: await storedAudience(db),
        payload: pick(await pollPayload(db, UID_C)),
      },
      {
        stored: { eligible: [UID_C], targets: [employee("rec-u3")] },
        payload: {
          // Employees are named on the client, from the «Пользователи» catalog.
          audienceTargets: [{ ...employee("rec-u3"), label: null }],
          eligibleCount: 1,
          canVote: true,
        },
      },
      "publish employees: by record id, named on the client",
    );

    // The audience is what the publishing viewer may see: without a role the
    // viewer sees no user records.
    await setTestAuthUid(db, null);
    assertJsonEqual(
      await preview(db, "legal_entities", []),
      { eligible_user_ids: [], eligible_count: 0 },
      "viewer without a session — nobody",
    );

    console.log("poll-audience.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
