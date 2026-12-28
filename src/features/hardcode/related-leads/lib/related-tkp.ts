import {
  fetchRecordsByIds,
  getEntityFieldDisplayName,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  type Entity,
} from "@/entities/entity";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";
import { findLeadParentField } from "../model/fields";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

function findTkpLeadField(entity: Entity) {
  return (
    entity.fields.find((field) => {
      if (field.type !== "relation") return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name === "лид" || name === "лиды";
    }) ?? null
  );
}

/** Разбор ТКП принадлежит смежному лиду: у лида заполнено «Основной лид». */
export async function tkpBelongsToRelatedLead(
  entities: readonly Entity[],
  tkpEntityId: string,
  tkpRecordId: string,
): Promise<boolean> {
  const tkpEntity = entities.find((entity) => entity.id === tkpEntityId);
  if (!tkpEntity || !isTkpAnalysisEntity(tkpEntity)) return false;
  const leadField = findTkpLeadField(tkpEntity);
  const leadEntity = entities.find((entity) => isLeadsEntity(entity));
  if (!leadField || !leadEntity) return false;

  const tkp = (await fetchRecordsByIds([tkpRecordId]))[0];
  if (!tkp) return false;
  const leadId = parseEntityRelationIds(tkp.values[leadField.id])[0] ?? "";
  if (!leadId) return false;

  const lead = (await fetchRecordsByIds([leadId]))[0];
  if (!lead) return false;
  const parentField = findLeadParentField(leadEntity);
  if (!parentField) return false;
  return parseEntityRelationIds(lead.values[parentField.id]).length > 0;
}
