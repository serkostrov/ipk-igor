import type { Entity } from "@/entities/entity";

const CRM_ENTITY_SPECS = [
  {
    typeLabel: "Лид",
    names: ["Лид", "Лиды", "Lead", "Leads"],
  },
  {
    typeLabel: "Сделка",
    names: ["Сделка", "Сделки", "Deal", "Deals"],
  },
  {
    typeLabel: "Проект",
    names: ["Проект", "Проекты", "Project", "Projects"],
  },
  {
    typeLabel: "Договор",
    names: ["Договор", "Договоры", "Contract", "Contracts"],
  },
  {
    typeLabel: "ТКП",
    names: ["ТКП", "Разбор ТКП", "TKP"],
  },
] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru");
}

function entityNameMatches(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  keys: readonly string[],
): boolean {
  const candidates = [entity.id, entity.name, entity.namePlural]
    .map((value) => value.trim())
    .filter(Boolean)
    .map(normalizeName);
  return keys.some((key) => candidates.includes(normalizeName(key)));
}

export function getMessengerCrmTypeLabel(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): string | null {
  for (const spec of CRM_ENTITY_SPECS) {
    if (entityNameMatches(entity, spec.names)) return spec.typeLabel;
  }
  return null;
}

export function isMessengerCrmEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): boolean {
  return getMessengerCrmTypeLabel(entity) != null;
}

export function formatMessengerCrmChatTitle(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  recordTitle: string,
): string {
  const typeLabel = getMessengerCrmTypeLabel(entity) ?? entity.name;
  const name = recordTitle.trim() || "Без названия";
  return `${typeLabel} — ${name}`;
}

type StoredChatTitles = {
  title?: unknown;
  entity_title?: unknown;
  entityTitle?: unknown;
  entity_id?: unknown;
  entityId?: unknown;
};

/**
 * Patch with the current titles of a record-bound chat. The stored
 * `entity_title` — and the `title` of a chat the user never renamed (it equals
 * the entity title since creation) — were written once, when the chat was
 * created or the record bound, and go stale once the record is renamed; the
 * chat preview carries the record's current name. A name the user gave the
 * chat stays. Without a record name to show the patch is empty.
 */
export function resolveMessengerChatTitles(
  row: StoredChatTitles,
  recordLabel: string | null | undefined,
  entities: readonly Pick<Entity, "id" | "name" | "namePlural">[],
): { title?: string; entity_title?: string } {
  const storedTitle = row.title;
  const storedEntityTitle = row.entity_title ?? row.entityTitle;
  const entityId = row.entity_id ?? row.entityId;
  const entity = entities.find((item) => item.id === entityId);
  if (!recordLabel || !entity) return {};
  const live = formatMessengerCrmChatTitle(entity, recordLabel);
  const untitledByUser =
    typeof storedTitle === "string" &&
    typeof storedEntityTitle === "string" &&
    storedTitle.trim() === storedEntityTitle.trim();
  return untitledByUser
    ? { title: live, entity_title: live }
    : { entity_title: live };
}

export function getMessengerCrmNavigateLabel(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): string {
  const typeLabel = getMessengerCrmTypeLabel(entity);
  if (!typeLabel) return "Перейти к записи";
  if (typeLabel === "ТКП") return "Перейти к ТКП";
  return `Перейти к ${typeLabel.toLocaleLowerCase("ru")}`;
}
