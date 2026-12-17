/**
 * Push «Стадия/отделы» chosen by GIP on «Разбор ТКП» onto the linked Lead.
 * - relationGroups «Стадия/отделы» — full stage→department tree (same as the task)
 * - multi-relation «Отделы для расчёта» — unique departments (filters), without «ГИП»
 */

import {
  collectTkpStageDepartmentPairs,
  findDeptCalculationsGroupsField,
  findDepartmentsEntity,
  findGipDepartmentRecordId,
  findTkpLeadRelationField,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  getEntityRelationTargetId,
  isTkpAnalysisEntity,
  parseEntityRelationGroups,
  parseEntityRelationIds,
  serializeEntityRelationGroups,
  serializeEntityRelationIds,
  serializeTkpStageDepartmentPairs,
  updateEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { isLeadsEntity } from "../tkp-review/model/lead-match";

const LEAD_STAGE_DEPARTMENTS_NAMES = ["Стадия/отделы"] as const;
const LEAD_DEPARTMENTS_NAMES = ["Отделы для расчёта"] as const;

/** Stable ids from migration `20261217150000_lead_tkp_departments.sql`. */
export const LEAD_TKP_STAGE_DEPARTMENTS_FIELD_ID =
  "field-lead-tkp-stage-departments";
export const LEAD_TKP_DEPARTMENTS_FIELD_ID = "field-lead-tkp-departments";

const SELECT_DEPTS_TRIGGER_IDS = ["list-tkp-select-departments"] as const;

export type TkpDepartmentsSyncMode = "overwrite" | "fill-empty";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

/** True when the completed automation task is GIP «выбор отделов». */
export function isTkpSelectDepartmentsTask(args: {
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const trigger = (args.triggerOptionId ?? "").trim();
  if (trigger && SELECT_DEPTS_TRIGGER_IDS.some((id) => id === trigger)) {
    return true;
  }
  const name = normalizeName(args.taskName ?? "");
  if (!name) return false;
  return (
    name.includes("выбрать руководителей отделов") ||
    (name.includes("выбор отдел") && name.includes("руководител"))
  );
}

function findNamedRelationGroupsField(
  entity: Entity,
  names: readonly string[],
  preferredId?: string,
): EntityField | null {
  if (preferredId) {
    const byId = entity.fields.find((field) => field.id === preferredId);
    if (byId?.type === "relationGroups") return byId;
  }
  const wanted = names.map(normalizeName);
  for (const name of wanted) {
    const field = entity.fields.find(
      (item) =>
        item.type === "relationGroups" && normalizeName(item.name) === name,
    );
    if (field) return field;
  }
  return null;
}

function findNamedRelationField(
  entity: Entity,
  names: readonly string[],
  preferredId?: string,
): EntityField | null {
  if (preferredId) {
    const byId = entity.fields.find((field) => field.id === preferredId);
    if (byId?.type === "relation") return byId;
  }
  const wanted = names.map(normalizeName);
  for (const name of wanted) {
    const field = entity.fields.find(
      (item) => item.type === "relation" && normalizeName(item.name) === name,
    );
    if (field) return field;
  }
  return null;
}

export function findLeadTkpStageDepartmentsField(
  leadEntity: Entity,
): EntityField | null {
  return findNamedRelationGroupsField(
    leadEntity,
    LEAD_STAGE_DEPARTMENTS_NAMES,
    LEAD_TKP_STAGE_DEPARTMENTS_FIELD_ID,
  );
}

export function findLeadTkpDepartmentsField(
  leadEntity: Entity,
): EntityField | null {
  return findNamedRelationField(
    leadEntity,
    LEAD_DEPARTMENTS_NAMES,
    LEAD_TKP_DEPARTMENTS_FIELD_ID,
  );
}

/** Drop synthetic «ГИП» department from the stage tree for the lead snapshot. */
export async function stripGipFromStageDepartmentsValue(input: {
  groupsValue: string | undefined;
  entities: readonly Entity[];
}): Promise<string> {
  const raw = (input.groupsValue ?? "").trim();
  if (!raw || raw === "[]") return "";

  const departmentEntity = findDepartmentsEntity(input.entities);
  const gipId = departmentEntity
    ? await findGipDepartmentRecordId(departmentEntity, input.entities)
    : null;
  if (!gipId) return raw;

  const pairs = collectTkpStageDepartmentPairs(raw).filter(
    (pair) => pair.departmentId !== gipId,
  );
  // Keep stage roots even when only GIP was nested (empty children).
  const roots = parseEntityRelationGroups(raw);
  if (pairs.length === 0) {
    return serializeEntityRelationGroups(
      roots.map((root) => ({
        id: root.id,
        children: root.children.filter((child) => child.id.trim() !== gipId),
      })),
    );
  }
  return serializeTkpStageDepartmentPairs(pairs);
}

/**
 * Unique department catalog ids from «Стадия/отделы», without the synthetic «ГИП» row.
 */
export async function collectSelectedDepartmentIds(input: {
  groupsValue: string | undefined;
  entities: readonly Entity[];
}): Promise<string[]> {
  const pairs = collectTkpStageDepartmentPairs(input.groupsValue);
  if (pairs.length === 0) return [];

  const departmentEntity = findDepartmentsEntity(input.entities);
  const gipId = departmentEntity
    ? await findGipDepartmentRecordId(departmentEntity, input.entities)
    : null;

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const pair of pairs) {
    const id = pair.departmentId.trim();
    if (!id || seen.has(id)) continue;
    if (gipId && id === gipId) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function sameRelationIds(left: string, right: string): boolean {
  const a = parseEntityRelationIds(left).slice().sort();
  const b = parseEntityRelationIds(right).slice().sort();
  if (a.length !== b.length) return false;
  return a.every((id, index) => id === b[index]);
}

function sameGroupsValue(left: string, right: string): boolean {
  const a = serializeTkpStageDepartmentPairs(
    collectTkpStageDepartmentPairs(left),
  );
  const b = serializeTkpStageDepartmentPairs(
    collectTkpStageDepartmentPairs(right),
  );
  return a === b;
}

function buildLeadDepartmentsPatch(input: {
  leadEntity: Entity;
  currentValues: Readonly<Record<string, string>>;
  stageDepartmentsValue: string;
  departmentIds: readonly string[];
  mode: TkpDepartmentsSyncMode;
}): Record<string, string> | null {
  const patch: Record<string, string> = {};

  const stageField = findLeadTkpStageDepartmentsField(input.leadEntity);
  if (stageField) {
    const current = input.currentValues[stageField.id] ?? "";
    const hasTree =
      collectTkpStageDepartmentPairs(current).length > 0 ||
      parseEntityRelationGroups(current).length > 0;
    if (!(input.mode === "fill-empty" && hasTree)) {
      if (!sameGroupsValue(current, input.stageDepartmentsValue)) {
        patch[stageField.id] = input.stageDepartmentsValue;
      }
    }
  }

  const flatField = findLeadTkpDepartmentsField(input.leadEntity);
  if (flatField) {
    const current = input.currentValues[flatField.id] ?? "";
    if (!(
      input.mode === "fill-empty" && parseEntityRelationIds(current).length > 0
    )) {
      const next = serializeEntityRelationIds(input.departmentIds);
      if (!sameRelationIds(current, next)) {
        patch[flatField.id] = next;
      }
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Write selected stage/departments onto the Lead linked from a TKP record.
 */
export async function syncTkpDepartmentsToLead(input: {
  tkpEntity: Entity;
  tkpRecord: EntityRecord;
  entities: readonly Entity[];
  mode?: TkpDepartmentsSyncMode;
}): Promise<boolean> {
  const mode = input.mode ?? "overwrite";
  if (!isTkpAnalysisEntity(input.tkpEntity)) return false;

  const groupsField = findDeptCalculationsGroupsField(input.tkpEntity);
  if (!groupsField) return false;

  const sourceValue = input.tkpRecord.values[groupsField.id];
  const stageDepartmentsValue = await stripGipFromStageDepartmentsValue({
    groupsValue: sourceValue,
    entities: input.entities,
  });
  const departmentIds = await collectSelectedDepartmentIds({
    groupsValue: sourceValue,
    entities: input.entities,
  });

  // Nothing selected yet — still allow overwrite to clear stale lead data.
  if (
    mode === "fill-empty" &&
    departmentIds.length === 0 &&
    collectTkpStageDepartmentPairs(stageDepartmentsValue).length === 0
  ) {
    return false;
  }

  const leadField = findTkpLeadRelationField(input.tkpEntity, input.entities);
  if (!leadField) return false;

  const leadId =
    parseEntityRelationIds(input.tkpRecord.values[leadField.id])[0] ?? null;
  if (!leadId) return false;

  const leadEntityId = getEntityRelationTargetId(leadField);
  const leadEntity = leadEntityId
    ? (input.entities.find((item) => item.id === leadEntityId) ?? null)
    : (input.entities.find((item) => isLeadsEntity(item)) ?? null);
  if (!leadEntity || !isLeadsEntity(leadEntity)) return false;
  if (
    !findLeadTkpStageDepartmentsField(leadEntity) &&
    !findLeadTkpDepartmentsField(leadEntity)
  ) {
    return false;
  }

  const record = await getEntityRecordById(leadEntity, leadId);
  if (!record) return false;

  const patch = buildLeadDepartmentsPatch({
    leadEntity,
    currentValues: record.values,
    stageDepartmentsValue,
    departmentIds,
    mode,
  });
  if (!patch) return false;

  await updateEntityRecord(leadEntity.id, leadId, patch);
  return true;
}

/**
 * Backfill empty lead department fields from the linked TKP.
 */
export async function ensureLeadDepartmentsFromLinkedTkp(input: {
  leadEntity: Entity;
  leadRecord: EntityRecord;
  entities: readonly Entity[];
}): Promise<void> {
  if (!isLeadsEntity(input.leadEntity)) return;

  const stageField = findLeadTkpStageDepartmentsField(input.leadEntity);
  const flatField = findLeadTkpDepartmentsField(input.leadEntity);
  if (!stageField && !flatField) return;

  const stageFilled =
    stageField &&
    (collectTkpStageDepartmentPairs(input.leadRecord.values[stageField.id])
      .length > 0 ||
      parseEntityRelationGroups(input.leadRecord.values[stageField.id]).length >
        0);
  const flatFilled =
    flatField &&
    parseEntityRelationIds(input.leadRecord.values[flatField.id]).length > 0;
  if (stageFilled && flatFilled) return;
  if (stageFilled && !flatField) return;
  if (flatFilled && !stageField) return;

  const tkpEntity =
    input.entities.find((item) => isTkpAnalysisEntity(item)) ?? null;
  if (!tkpEntity) return;

  const leadField = findTkpLeadRelationField(tkpEntity, input.entities);
  if (!leadField) return;

  const tkpRecords = await getEntityRecordsLinkedByField(
    tkpEntity,
    leadField.id,
    input.leadRecord.id,
  );
  if (tkpRecords.length === 0) return;

  for (const tkpRecord of tkpRecords) {
    const ok = await syncTkpDepartmentsToLead({
      tkpEntity,
      tkpRecord,
      entities: input.entities,
      mode: "fill-empty",
    });
    if (ok) return;
  }
}
