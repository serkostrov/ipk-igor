import {
  getEntityFieldDisplayName,
  parseEntityListValueIds,
  parseEntityRelationIds,
} from "../model/field";
import type { Entity, EntityField, EntityRecord } from "../model/types";
import {
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
} from "./hardcode-tkp-gip";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

function entityNameText(entity: Pick<Entity, "name" | "namePlural">): string {
  return normalizeName(`${entity.name} ${entity.namePlural}`);
}

export function isLeadsEntity(
  entity: Pick<Entity, "name" | "namePlural">,
): boolean {
  const text = entityNameText(entity);
  return text === "лид" || text === "лиды" || text.startsWith("лид ");
}

export function isLaunchProtocolEntity(
  entity: Pick<Entity, "name" | "namePlural">,
): boolean {
  return entityNameText(entity).includes("протокол запуска");
}

export function isLeadStageArtifactEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): boolean {
  return (
    isLaunchProtocolEntity(entity) ||
    isTkpAnalysisEntity(entity) ||
    isDeptCalculationsEntity(entity)
  );
}

export function isDealOrContractEntity(
  entity: Pick<Entity, "name" | "namePlural">,
): boolean {
  const name = normalizeName(entity.name);
  const plural = normalizeName(entity.namePlural);
  return (
    name === "сделка" ||
    plural === "сделки" ||
    name === "договор" ||
    plural === "договоры"
  );
}

export function findLeadStageField(entity: Entity): EntityField | null {
  if (entity.kanbanFieldId) {
    const kanban =
      entity.fields.find((field) => field.id === entity.kanbanFieldId) ?? null;
    if (kanban?.type === "list") return kanban;
  }
  return (
    entity.fields.find((field) => {
      if (field.type !== "list") return false;
      return normalizeName(getEntityFieldDisplayName(field)) === "стадия";
    }) ?? null
  );
}

export function findLeadRelationField(entity: Entity): EntityField | null {
  return (
    entity.fields.find((field) => {
      if (field.type !== "relation" && field.type !== "belonging") return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name === "лид" || name === "лиды";
    }) ?? null
  );
}

/** Lead is closed when its stage option is marked final (успех / провал). */
export function isLeadClosed(entity: Entity, record: EntityRecord): boolean {
  if (!isLeadsEntity(entity)) return false;
  const stageField = findLeadStageField(entity);
  if (!stageField) return false;
  const optionId =
    parseEntityListValueIds(record.values[stageField.id])[0] ??
    (record.values[stageField.id] ?? "").trim();
  if (!optionId) return false;
  return stageField.listOptions.some(
    (option) => option.id === optionId && option.final === true,
  );
}

export function readLeadRelationId(
  entity: Entity,
  record: EntityRecord,
): string | null {
  const field = findLeadRelationField(entity);
  if (!field) return null;
  return parseEntityRelationIds(record.values[field.id])[0] ?? null;
}
