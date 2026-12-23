import {
  getEntityFieldDisplayName,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

export function findFieldByName(
  entity: Entity,
  name: string,
  type?: EntityField["type"],
): EntityField | null {
  const wanted = normalizeName(name);
  return (
    entity.fields.find((field) => {
      if (type && field.type !== type) return false;
      return normalizeName(getEntityFieldDisplayName(field)) === wanted;
    }) ?? null
  );
}

export function isLaunchProtocolEntity(
  entity: Pick<Entity, "name" | "namePlural">,
): boolean {
  const text = normalizeName(`${entity.name} ${entity.namePlural}`);
  return text.includes("протокол запуска");
}

export function isTkpRecalcLead(entity: Entity): boolean {
  return isLeadsEntity(entity);
}

export function isRecordFrozen(entity: Entity, record: EntityRecord): boolean {
  const field = findFieldByName(entity, "Заморожено", "boolean");
  if (!field) return false;
  const value = (record.values[field.id] ?? "").trim().toLowerCase();
  return value === "true" || value === "1" || value === "да";
}

export function findLeadStageField(entity: Entity): EntityField | null {
  return findFieldByName(entity, "Стадия", "list");
}

export function findRecalcStageOptionId(entity: Entity): string | null {
  const field = findLeadStageField(entity);
  if (!field) return null;
  const option = field.listOptions.find(
    (item) => normalizeName(item.name) === "нужен пересчет",
  );
  return option?.id ?? null;
}

export function listOptionId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed) && typeof parsed[0] === "string") {
        return parsed[0];
      }
    } catch {
      return trimmed;
    }
  }
  return trimmed.split(",")[0]?.trim() ?? trimmed;
}
