/**
 * Messenger CRM chat titles (B-12): the list follows the record's current
 * name unless the user renamed the chat.
 * Run: npx --yes vite-node src/entities/messenger/lib/crm-entities.hop.test.ts
 */
import {
  formatMessengerCrmChatTitle,
  resolveMessengerChatTitles,
} from "./crm-entities";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const ENTITIES = [
  { id: "entity-lead", name: "Лид", namePlural: "Лиды" },
  { id: "entity-contract", name: "Договор", namePlural: "Договоры" },
];

function main() {
  assert(
    formatMessengerCrmChatTitle(ENTITIES[1]!, "Договор № 7") ===
      "Договор — Договор № 7",
    "title = type label + record name",
  );

  const stored = {
    title: "Договор — Старое имя",
    entity_title: "Договор — Старое имя",
    entity_id: "entity-contract",
  };
  const live = resolveMessengerChatTitles(stored, "Договор № 7", ENTITIES) as {
    title: string;
    entity_title: string;
  };
  assert(
    live.title === "Договор — Договор № 7" &&
      live.entity_title === "Договор — Договор № 7",
    "unrenamed record chat: both titles follow the record",
  );

  const renamed = resolveMessengerChatTitles(
    { ...stored, title: "Срочно!" },
    "Договор № 7",
    ENTITIES,
  );
  assert(
    !("title" in renamed) && renamed.entity_title === "Договор — Договор № 7",
    "user-given title stays, the record subtitle follows",
  );

  const camelCase = resolveMessengerChatTitles(
    {
      title: "Договор — Старое имя",
      entityTitle: "Договор — Старое имя",
      entityId: "entity-contract",
    },
    "Договор № 7",
    ENTITIES,
  );
  assert(
    camelCase.title === "Договор — Договор № 7",
    "camelCase columns (realtime payloads) are read too",
  );

  const isEmpty = (patch: object) => Object.keys(patch).length === 0;

  assert(
    isEmpty(resolveMessengerChatTitles(stored, null, ENTITIES)),
    "no record name in the preview (migration not applied) → stored titles",
  );
  assert(
    isEmpty(
      resolveMessengerChatTitles(
        { ...stored, entity_id: "entity-gone" },
        "Договор № 7",
        ENTITIES,
      ),
    ),
    "entity outside the catalog → stored titles",
  );
  assert(
    isEmpty(
      resolveMessengerChatTitles(
        { title: "", entity_title: null, entity_id: null },
        null,
        ENTITIES,
      ),
    ),
    "chat without a record → stored titles",
  );

  console.log("crm-entities.hop.test.ts: ok");
}

main();
