/**
 * `messenger_chat_previews` (B-12): the chat's current CRM record label comes
 * with the preview and does not depend on the chat's messages; the latest
 * visible message is still the preview, as before.
 *
 * Run: npm run test:sql
 */
import {
  assertJsonEqual,
  loadMigration,
  newPgLite,
} from "@/entities/entity/__sql_tests__/sql-test-utils";

const LABELS_MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
];
const PREVIEWS_MIGRATION =
  "20261230150002_messenger_chat_previews_record_label.sql";

/** Supabase roles of the migration's grants + the columns the function reads. */
const MESSENGER_STUB = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
      create role anon;
    end if;
  end $$;

  create table public.messenger_chats (
    id text primary key,
    kind text not null default 'group',
    title text not null default '',
    entity_title text,
    entity_id text,
    record_id text,
    status text not null default 'active',
    created_by text not null default '',
    last_message_has_attachment boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table public.messenger_messages (
    id text primary key,
    chat_id text not null references public.messenger_chats(id) on delete cascade,
    author_id uuid,
    kind text not null default 'text',
    body text not null default '',
    deleted_at timestamptz,
    created_at timestamptz not null default now()
  );
  create table public.messenger_attachments (
    id text primary key,
    message_id text not null references public.messenger_messages(id) on delete cascade
  );
`;

const ENTITY_ID = "entity-contract";
const FIELD_NAME = "f-name";
const RECORD_ID = "record-contract";

async function seed(db: Awaited<ReturnType<typeof newPgLite>>) {
  await db.query(
    "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
    [
      ENTITY_ID,
      JSON.stringify({
        id: ENTITY_ID,
        name: "Договор",
        nameTemplate: "",
        fields: [
          {
            id: FIELD_NAME,
            name: "Название",
            type: "text",
            locked: true,
            listOptions: [],
          },
        ],
      }),
    ],
  );
  await db.query(
    "INSERT INTO public.entity_records (id, entity_id, field_values) VALUES ($1, $2, $3::jsonb)",
    [RECORD_ID, ENTITY_ID, JSON.stringify({ [FIELD_NAME]: "Договор № 7" })],
  );

  const chats: [string, string | null][] = [
    ["chat-record", RECORD_ID],
    ["chat-record-empty", RECORD_ID],
    ["chat-record-deleted", RECORD_ID],
    ["chat-direct-attachment", null],
    ["chat-direct-empty", null],
  ];
  for (const [id, recordId] of chats) {
    await db.query(
      `INSERT INTO public.messenger_chats (id, title, entity_title, entity_id, record_id)
       VALUES ($1, 'Старый заголовок', 'Старый заголовок', $2, $3)`,
      [id, recordId ? ENTITY_ID : null, recordId],
    );
  }

  const messages: [id: string, chat: string, body: string, deleted: boolean][] =
    [
      ["msg-0", "chat-record", "Старое сообщение", false],
      ["msg-1", "chat-record", "Привет", false],
      ["msg-3", "chat-record-deleted", "Удалено", true],
      ["msg-4", "chat-direct-attachment", "", false],
      ["msg-5", "chat-direct-empty", "  ", false],
    ];
  for (const [id, chatId, body, deleted] of messages) {
    await db.query(
      `INSERT INTO public.messenger_messages (id, chat_id, body, deleted_at, created_at)
       VALUES ($1, $2, $3, $4, now() + ($5 || ' seconds')::interval)`,
      [id, chatId, body, deleted ? new Date() : null, id.slice(-1)],
    );
  }
  await db.query(
    "INSERT INTO public.messenger_attachments (id, message_id) VALUES ('att-1', 'msg-4')",
  );
}

async function main() {
  const db = await newPgLite(LABELS_MIGRATIONS);
  try {
    await db.exec(MESSENGER_STUB);
    await db.exec(loadMigration(PREVIEWS_MIGRATION));
    await seed(db);

    const { rows } = await db.query<{
      chat_id: string;
      last_message_at: Date | null;
      last_message_preview: string | null;
      last_message_has_attachment: boolean;
      record_label: string | null;
    }>("SELECT * FROM public.messenger_chat_previews($1::text[])", [
      [
        "chat-record",
        "chat-record-empty",
        "chat-record-deleted",
        "chat-direct-attachment",
        "chat-direct-empty",
        "chat-unknown",
      ],
    ]);
    const previews = Object.fromEntries(
      rows.map((row) => [
        row.chat_id,
        {
          hasMessage: row.last_message_at != null,
          preview: row.last_message_preview,
          hasAttachment: row.last_message_has_attachment,
          recordLabel: row.record_label,
        },
      ]),
    );

    assertJsonEqual(
      previews["chat-record"],
      {
        hasMessage: true,
        preview: "Привет",
        hasAttachment: false,
        recordLabel: "Договор № 7",
      },
      "record chat: the latest message + current record label",
    );
    assertJsonEqual(
      previews["chat-record-empty"],
      {
        hasMessage: false,
        preview: null,
        hasAttachment: false,
        recordLabel: "Договор № 7",
      },
      "record chat without messages: label still comes",
    );
    assertJsonEqual(
      previews["chat-record-deleted"],
      {
        hasMessage: false,
        preview: null,
        hasAttachment: false,
        recordLabel: "Договор № 7",
      },
      "record chat with only deleted messages: label still comes",
    );
    assertJsonEqual(
      previews["chat-direct-attachment"],
      {
        hasMessage: true,
        preview: "Вложение",
        hasAttachment: true,
        recordLabel: null,
      },
      "attachment-only message: «Вложение», no record label",
    );
    assertJsonEqual(
      previews["chat-direct-empty"],
      {
        hasMessage: true,
        preview: "",
        hasAttachment: false,
        recordLabel: null,
      },
      "empty message without attachments: empty preview, no record label",
    );
    assertJsonEqual(
      previews["chat-unknown"],
      {
        hasMessage: false,
        preview: null,
        hasAttachment: false,
        recordLabel: null,
      },
      "unknown chat id: an all-null row",
    );

    console.log("chat-previews.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
