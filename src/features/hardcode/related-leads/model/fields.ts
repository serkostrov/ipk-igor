import {
  getEntityFieldDisplayName,
  type Entity,
  type EntityField,
} from "@/entities/entity";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

export function findLeadFieldByName(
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

export function findLeadParentField(entity: Entity): EntityField | null {
  return findLeadFieldByName(entity, "Основной лид", "relation");
}

export function findLeadRelatedDirectionsField(
  entity: Entity,
): EntityField | null {
  return findLeadFieldByName(entity, "Направления связанного лида", "relation");
}

export function findLeadRelatedStatusField(entity: Entity): EntityField | null {
  return findLeadFieldByName(
    entity,
    "Статус создания связанного лида",
    "list",
  );
}

export function findLeadRelatedErrorField(entity: Entity): EntityField | null {
  return findLeadFieldByName(entity, "Ошибка связанного лида", "textarea");
}

export function leadParentId(
  entity: Entity,
  values: Record<string, string | undefined>,
): string | null {
  const field = findLeadParentField(entity);
  if (!field) return null;
  const raw = values[field.id]?.trim() ?? "";
  return raw || null;
}

export function isLeadEntity(entity: Pick<Entity, "name" | "namePlural">) {
  return isLeadsEntity(entity);
}
