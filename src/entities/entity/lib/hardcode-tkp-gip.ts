/**
 * Product hardcode: «Разбор ТКП» → «Расчёты отделов».
 *
 * When nested «Стадии/отделы» includes department «ГИП», руководитель and
 * исполнитель on the calculation come from the parent record’s «ГИП» Users
 * field — not from the department catalog head. The same person is shown in
 * relationGroups extras and used for assignee resolution through that dept.
 */

import {
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  parseEntityListValueIds,
  parseEntityRelationIds,
  serializeEntityListValueIds,
  serializeEntityRelationIds,
} from "../model/field";
import {
  getEntityListOption,
  resolveEntityListFieldOptions,
} from "../model/types";
import {
  collectRelationGroupsLeafIds,
  getRelationGroupsLeafEntityId,
  parseEntityRelationGroups,
  serializeEntityRelationGroups,
} from "../model/relation-groups";
import { collectViewerDepartmentIds } from "../model/departments";
import { relatedLeadForeignDepartmentIds } from "../api/related-lead-foreign-departments";
import {
  getEntityRecordById,
  getEntityRecords,
  getEntityRecordsLinkedByField,
} from "../model/record-queries";
import {
  findSystemUserByAuthId,
  getSystemUserName,
  getSystemUsersEntity,
  SYSTEM_USERS_ENTITY_ID,
} from "../model/system-entities";
import {
  isEntityNameField,
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "../model/types";
import {
  formatRecordFieldValue,
  getEntityParentLinkField,
  getEntityValueContext,
  getRecordFieldIds,
  resolveEntityFieldSource,
  type EntityValueContext,
} from "../model/field-value";
import { findEntityManagerUserField } from "../model/table-hierarchy";
import { resolveUserIdsFromPeopleField } from "./people-field-user-ids";

/** Merge draft over live without blanking filled lead fields with "". */
function mergeLeadFieldValues(
  live: Record<string, string> | undefined,
  draft: Record<string, string> | undefined,
): Record<string, string> {
  const next: Record<string, string> = { ...(live ?? {}) };
  for (const [key, value] of Object.entries(draft ?? {})) {
    if (value.trim() === "") continue;
    next[key] = value;
  }
  return next;
}

/**
 * Parent record for soft-fill / GIP chip labels: form edits overlay the
 * stored lead, but empty draft keys do not wipe «ГИП» / other filled fields.
 */
export function buildTkpGipSoftFillParentRecord(
  record: EntityRecord,
  formValues: Record<string, string>,
): EntityRecord {
  const localDraft = Object.fromEntries(
    Object.entries(formValues).filter(([key]) => !key.includes(":")),
  );
  return {
    ...record,
    values: mergeLeadFieldValues(record.values, localDraft),
  };
}

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function entityMatches(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  keys: readonly string[],
): boolean {
  const candidates = [entity.id, entity.name, entity.namePlural]
    .map((value) => value.trim())
    .filter(Boolean);
  return keys.some((key) =>
    candidates.some((value) => normalizeName(value) === normalizeName(key)),
  );
}

/** Exact match or name contains the key (e.g. «Расчёты отделов ТКП»). */
function entityMatchesLoose(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  keys: readonly string[],
): boolean {
  if (entityMatches(entity, keys)) return true;
  const candidates = [entity.name, entity.namePlural]
    .map((value) => normalizeName(value))
    .filter(Boolean);
  return keys.some((key) => {
    const needle = normalizeName(key);
    return candidates.some((value) => value.includes(needle));
  });
}

/**
 * Exact, spaced prefix («Руководитель отдела»), or simple plural
 * («Руководитель» → «Руководители»).
 */
function fieldNameMatches(
  field: EntityField,
  keys: readonly string[],
): boolean {
  const name = normalizeName(getEntityFieldDisplayName(field));
  return keys.some((key) => {
    const needle = normalizeName(key);
    if (!needle) return false;
    if (name === needle || name.startsWith(`${needle} `)) return true;
    if (!name.startsWith(needle) || name.length <= needle.length) return false;
    const suffix = name.slice(needle.length);
    // «и» / «ы» / «а» plurals and short endings only.
    return /^[аеиыя]{1,3}$/i.test(suffix);
  });
}

const TKP_ANALYSIS_KEYS = ["Разбор ТКП", "Разборы ТКП"] as const;
const DEPT_CALC_KEYS = [
  "Расчёты отделов",
  "Расчеты отделов",
  "Расчёт отделов",
  "Расчет отделов",
  "Расчёт отдела",
  "Расчет отдела",
  "Расчёты отдела",
  "Расчеты отдела",
] as const;
const GIP_KEYS = ["ГИП", "Гип"] as const;
/**
 * Process stage «На заполнении ГИПа».
 * Must not match «На заполнении отделами».
 */
const GIP_FILLING_STAGE_MARKERS = ["гип"] as const;
const GIP_FILLING_STAGE_CONTEXT = ["заполн"] as const;
/** Exact «лид» / «лиды» — not «Главный инженер» or other people fields. */
const LEAD_FIELD_KEYS = ["Лид", "Лиды"] as const;
/** Lead «Главный инженер» — not GIP / manager. */
const CHIEF_ENGINEER_KEYS = [
  "Главный инженер",
  "Главный инженер ЦИПК",
] as const;
/** Lead «Менеджер» (project manager) — not «Руководитель» / GIP. */
const LEAD_MANAGER_KEYS = ["Менеджер", "Менеджеры"] as const;
const MANAGER_KEYS = ["Руководитель", "Руководители"] as const;
const PERFORMER_KEYS = ["Исполнитель", "Исполнители"] as const;

export function isTkpAnalysisEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): boolean {
  if (entityMatchesLoose(entity, TKP_ANALYSIS_KEYS)) return true;
  const text = normalizeName(`${entity.name} ${entity.namePlural}`);
  return text.includes("разбор") && text.includes("ткп");
}

/** Kanban / «Стадия» list on «Разбор ТКП». */
export function findTkpAnalysisStageField(
  entity: Pick<Entity, "fields" | "kanbanFieldId">,
): EntityField | null {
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

/**
 * New TKP rows must start at «Создано». The entity defaultValue was wrongly
 * set to «Выбор отделов для расчета», so Lead createRecord immediately spawned
 * department-head tasks while «Ознакомиться с ТЗ» (which advances the stage)
 * was still open.
 */
export function applyTkpAnalysisCreateDefaults(
  entity: Entity,
  values: Record<string, string>,
  entities: readonly Entity[] = [],
): Record<string, string> {
  if (!isTkpAnalysisEntity(entity)) return values;
  const stageField = findTkpAnalysisStageField(entity);
  if (!stageField) return values;

  const resolved = resolveEntityListFieldOptions(stageField, entities);
  const options =
    resolved.length > 0 ? resolved : (stageField.listOptions ?? []);
  const created = options.find((option) => {
    const name = normalizeName(option.name);
    return name === "создано" || name.startsWith("создано ");
  });
  if (!created) return values;

  const selectDepts = options.find((option) => {
    const name = normalizeName(option.name);
    return name.includes("выбор отдел") && name.includes("расчет");
  });
  const current = parseEntityListValueIds(values[stageField.id])[0] ?? "";
  // Keep an explicit later stage; replace empty / mis-default «Выбор отделов».
  if (current && (!selectDepts || current !== selectDepts.id)) {
    return values;
  }
  return {
    ...values,
    [stageField.id]: serializeEntityListValueIds([created.id]),
  };
}

export function isDeptCalculationsEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): boolean {
  if (entityMatchesLoose(entity, DEPT_CALC_KEYS)) return true;
  const text = normalizeName(`${entity.name} ${entity.namePlural}`);
  return text.includes("отдел") && text.includes("расчет");
}

/**
 * True for stage option names like «На заполнении ГИПа».
 * False for «На заполнении отделами» (has «заполн» but not «гип»).
 */
export function isTkpGipFillingStageName(name: string): boolean {
  const normalized = normalizeName(name);
  if (!normalized) return false;
  const hasGip = GIP_FILLING_STAGE_MARKERS.some((marker) =>
    normalized.includes(marker),
  );
  if (!hasGip) return false;
  return GIP_FILLING_STAGE_CONTEXT.some((marker) =>
    normalized.includes(marker),
  );
}

/** Resolve list option display name from a raw field value. */
export function resolveEntityListOptionName(
  field: EntityField,
  raw: string | undefined,
  entities: readonly Entity[],
): string {
  const optionId = parseEntityListValueIds(raw ?? "")[0] ?? (raw ?? "").trim();
  if (!optionId) return "";
  const options = resolveEntityListFieldOptions(field, entities);
  const option = getEntityListOption(options, optionId);
  return (option?.name ?? "").trim() || optionId;
}

/**
 * True when any list field on the host is currently on «На заполнении ГИПа».
 */
export function isTkpHostOnGipFillingStage(
  hostEntity: Entity,
  hostValues: Record<string, string | undefined>,
  entities: readonly Entity[],
): boolean {
  if (!isTkpAnalysisEntity(hostEntity)) return false;
  for (const field of hostEntity.fields) {
    if (field.type !== "list") continue;
    const name = resolveEntityListOptionName(
      field,
      hostValues[field.id],
      entities,
    );
    if (isTkpGipFillingStageName(name)) return true;
  }
  return false;
}

/** True when the given list option id/name is the GIP-filling stage. */
export function isTkpGipFillingStageOption(
  hostEntity: Entity,
  field: EntityField,
  optionId: string,
  entities: readonly Entity[],
): boolean {
  if (!isTkpAnalysisEntity(hostEntity) || field.type !== "list") return false;
  const name = resolveEntityListOptionName(field, optionId, entities);
  return isTkpGipFillingStageName(name);
}

/**
 * True when `optionId` is the «На заполнении ГИПа» option on any list field
 * of the TKP host (used for task.triggerOptionId before the record stage moves).
 */
export function isTkpGipFillingOptionId(
  hostEntity: Entity,
  optionId: string,
  entities: readonly Entity[],
): boolean {
  const id = optionId.trim();
  if (!id || !isTkpAnalysisEntity(hostEntity)) return false;
  for (const field of hostEntity.fields) {
    if (field.type !== "list") continue;
    if (isTkpGipFillingStageOption(hostEntity, field, id, entities)) {
      return true;
    }
  }
  // Fallback: raw label stored as the option id / value.
  return isTkpGipFillingStageName(id);
}

/** Current process-stage option id from the first matching list field value. */
export function resolveTkpHostStageOptionId(
  hostEntity: Entity,
  hostValues: Record<string, string | undefined>,
): string {
  if (!isTkpAnalysisEntity(hostEntity)) return "";
  for (const field of hostEntity.fields) {
    if (field.type !== "list") continue;
    const raw = hostValues[field.id];
    const optionId =
      parseEntityListValueIds(raw ?? "")[0] ?? (raw ?? "").trim();
    if (optionId) return optionId;
  }
  return "";
}

function departmentRecordLabel(
  departmentEntity: Entity,
  record: EntityRecord,
  entities?: readonly Entity[],
): string {
  const nameField = departmentEntity.fields.find((field) =>
    isEntityNameField(field),
  );
  const fromName = nameField ? (record.values[nameField.id] ?? "").trim() : "";
  if (fromName) return fromName;
  return (
    resolveRelationRecordLabel(departmentEntity, record.id, entities) ?? ""
  );
}

export function isGipDepartmentRecord(
  departmentEntity: Entity,
  record: EntityRecord,
  entities?: readonly Entity[],
): boolean {
  // Prefer catalog code `gip` when present (ТЗ §10 п.5).
  const codeField = departmentEntity.fields.find((field) => {
    const name = normalizeName(getEntityFieldDisplayName(field));
    return name === "код" || name === "code";
  });
  if (codeField) {
    const code = normalizeName(record.values[codeField.id] ?? "");
    if (code === "gip" || code === "гип") return true;
  }

  const label = normalizeName(
    departmentRecordLabel(departmentEntity, record, entities),
  );
  if (!label) return false;
  // Exact name «ГИП» only — not «Отдел ГИПов» / free-text «гип проверит».
  return GIP_KEYS.some((key) => label === normalizeName(key));
}

/** Catalog id of the department named «ГИП», if present. */
export async function findGipDepartmentRecordId(
  departmentEntity: Entity,
  entities?: readonly Entity[],
): Promise<string | null> {
  for (const record of await getEntityRecords(departmentEntity)) {
    if (isGipDepartmentRecord(departmentEntity, record, entities)) {
      return record.id;
    }
  }
  return null;
}

function isUsersRelationField(field: EntityField): boolean {
  return (
    (field.type === "relation" || field.type === "belonging") &&
    getEntityRelationTargetId(field) === SYSTEM_USERS_ENTITY_ID
  );
}

/** Department chip extras that should yield to the lead’s «ГИП». */
function isManagerLikeDisplayField(field: EntityField): boolean {
  if (isUsersRelationField(field)) return true;
  if (field.type !== "relation" && field.type !== "belonging") return false;
  return (
    fieldNameMatches(field, MANAGER_KEYS) || fieldNameMatches(field, GIP_KEYS)
  );
}

function entityHasGipUserField(
  entity: Entity,
  entities: readonly Entity[] = [],
): boolean {
  return findTkpGipUserField(entity, entities) != null;
}

export function findTkpGipUserField(
  entity: Entity,
  entities: readonly Entity[] = [],
): EntityField | null {
  const usersMatch = entity.fields.find(
    (field) => isUsersRelationField(field) && fieldNameMatches(field, GIP_KEYS),
  );
  if (usersMatch) return usersMatch;
  // Custom people catalog still named «ГИП».
  const namedRelation = entity.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      fieldNameMatches(field, GIP_KEYS),
  );
  if (namedRelation) return namedRelation;

  // Lookup «ГИП» that resolves to a relation (users / people).
  if (entities.length === 0) return null;
  return (
    entity.fields.find((field) => {
      if (field.type !== "lookup" || !fieldNameMatches(field, GIP_KEYS)) {
        return false;
      }
      const source = resolveEntityFieldSource(entity, field, entities);
      return (
        source?.field.type === "relation" || source?.field.type === "belonging"
      );
    }) ?? null
  );
}

/**
 * Relation to the Lead record: field named «лид», or target entity named «лид».
 * Never matches «Главный инженер» / other people fields.
 */
export function findTkpLeadRelationField(
  entity: Entity,
  entities: readonly Entity[] = [],
): EntityField | null {
  const byName = entity.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      fieldNameMatches(field, LEAD_FIELD_KEYS),
  );
  if (byName) return byName;

  for (const field of entity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId || targetId === SYSTEM_USERS_ENTITY_ID) continue;
    const target = entities.find((item) => item.id === targetId);
    if (!target) continue;
    const label = normalizeName(`${target.name} ${target.namePlural}`);
    if (!label.includes("лид")) continue;
    // Avoid «руководитель» / engineer-like entities named with «лид» substring edge cases.
    if (label.includes("инженер")) continue;
    return field;
  }
  return null;
}

/**
 * People fields on Lead that identify the GIP, in product order:
 * «ГИП» → «руководитель» → catalog manager. Never «Главный инженер».
 *
 * «Руководитель» often defaults to currentUser — it must not win over «ГИП».
 */
function leadGipPeopleFieldCandidates(
  leadEntity: Entity,
  entities: readonly Entity[],
): EntityField[] {
  const out: EntityField[] = [];
  const seen = new Set<string>();
  const push = (field: EntityField | null | undefined) => {
    if (!field || seen.has(field.id)) return;
    seen.add(field.id);
    out.push(field);
  };
  push(findTkpGipUserField(leadEntity, entities));
  push(
    leadEntity.fields.find(
      (field) =>
        isUsersRelationField(field) && fieldNameMatches(field, MANAGER_KEYS),
    ),
  );
  push(findEntityManagerUserField(leadEntity));
  return out;
}

/**
 * «ГИП» user ids for a TKP host: field «ГИП» on the host, else hop via «лид»
 * to the Lead and read «ГИП» (fallback «руководитель» if «ГИП» is empty).
 */
export async function resolveTkpGipUserIdsFromHost(options: {
  hostEntity: Entity;
  hostValues: Record<string, string | undefined>;
  entities: readonly Entity[];
}): Promise<string[]> {
  const { hostEntity, hostValues, entities } = options;

  const direct = findTkpGipUserField(hostEntity, entities);
  if (direct) {
    const ids = parseEntityRelationIds(hostValues[direct.id]);
    if (ids.length > 0) return ids;
  }

  const leadField = findTkpLeadRelationField(hostEntity, entities);
  if (!leadField) return [];
  const leadEntityId = getEntityRelationTargetId(leadField);
  if (!leadEntityId) return [];
  const leadEntity = entities.find((item) => item.id === leadEntityId);
  if (!leadEntity) return [];
  const leadRecordId = parseEntityRelationIds(hostValues[leadField.id])[0];
  if (!leadRecordId) return [];
  const leadRecord = await getEntityRecordById(leadEntity, leadRecordId);
  if (!leadRecord) return [];

  // Prefer filled «ГИП»; empty «ГИП» may fall back to «руководитель».
  for (const peopleField of leadGipPeopleFieldCandidates(
    leadEntity,
    entities,
  )) {
    const ids = parseEntityRelationIds(leadRecord.values[peopleField.id]);
    if (ids.length > 0) return ids;
  }
  return [];
}

/** Whether `userId` is the lead GIP for this TKP host. */
export async function isTkpLeadGipUser(options: {
  hostEntity: Entity;
  hostValues: Record<string, string | undefined>;
  entities: readonly Entity[];
  userId: string | null | undefined;
}): Promise<boolean> {
  const userId = options.userId?.trim() ?? "";
  if (!userId) return false;
  return (await resolveTkpGipUserIdsFromHost(options)).includes(userId);
}

/** Users-relation «Главный инженер» on the Lead (never «ГИП»). */
export function findLeadChiefEngineerUserField(
  leadEntity: Entity,
): EntityField | null {
  return (
    leadEntity.fields.find(
      (field) =>
        isUsersRelationField(field) &&
        fieldNameMatches(field, CHIEF_ENGINEER_KEYS),
    ) ??
    leadEntity.fields.find((field) => {
      if (!isUsersRelationField(field)) return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name.includes("главн") && name.includes("инженер");
    }) ??
    null
  );
}

/**
 * «Главный инженер» user ids for a TKP: hop «Разбор ТКП» → «лид» →
 * «Главный инженер» (same shape as GIP resolution, different people field).
 */
export async function resolveTkpChiefUserIdsFromHost(options: {
  hostEntity: Entity;
  hostValues: Record<string, string | undefined>;
  entities: readonly Entity[];
}): Promise<string[]> {
  const { hostEntity, hostValues, entities } = options;
  const leadField = findTkpLeadRelationField(hostEntity, entities);
  if (!leadField) return [];
  const leadEntityId = getEntityRelationTargetId(leadField);
  if (!leadEntityId) return [];
  const leadEntity = entities.find((item) => item.id === leadEntityId);
  if (!leadEntity) return [];
  const chiefField =
    findLeadChiefEngineerUserField(leadEntity) ??
    leadEntity.fields.find((field) => {
      const name = normalizeName(getEntityFieldDisplayName(field));
      return (
        (field.type === "lookup" || field.type === "relation") &&
        name.includes("главн") &&
        name.includes("инженер")
      );
    }) ??
    null;
  if (!chiefField) return [];
  const leadRecordId = parseEntityRelationIds(hostValues[leadField.id])[0];
  if (!leadRecordId) return [];
  const leadRecord = await getEntityRecordById(leadEntity, leadRecordId);
  if (!leadRecord) return [];
  return resolveUserIdsFromPeopleField({
    entity: leadEntity,
    field: chiefField,
    values: leadRecord.values,
    entities,
  });
}

/** Whether `userId` is the lead’s chief engineer for this TKP. */
export async function isTkpLeadChiefUser(options: {
  hostEntity: Entity;
  hostValues: Record<string, string | undefined>;
  entities: readonly Entity[];
  userId: string | null | undefined;
}): Promise<boolean> {
  const userId = options.userId?.trim() ?? "";
  if (!userId) return false;
  return (await resolveTkpChiefUserIdsFromHost(options)).includes(userId);
}

/** Users-relation «Менеджер» on the Lead (project manager, not department head). */
export function findLeadManagerUserField(
  leadEntity: Entity,
): EntityField | null {
  return (
    leadEntity.fields.find(
      (field) =>
        isUsersRelationField(field) &&
        fieldNameMatches(field, LEAD_MANAGER_KEYS),
    ) ?? null
  );
}

/**
 * «Менеджер» user ids for a TKP: hop «Разбор ТКП» → «лид» → «Менеджер»
 * (TKP has no direct Users «Менеджер» field — only «Отдел менеджера»).
 */
export async function resolveTkpManagerUserIdsFromHost(options: {
  hostEntity: Entity;
  hostValues: Record<string, string | undefined>;
  entities: readonly Entity[];
}): Promise<string[]> {
  const { hostEntity, hostValues, entities } = options;
  const leadField = findTkpLeadRelationField(hostEntity, entities);
  if (!leadField) return [];
  const leadEntityId = getEntityRelationTargetId(leadField);
  if (!leadEntityId) return [];
  const leadEntity = entities.find((item) => item.id === leadEntityId);
  if (!leadEntity) return [];
  const managerField = findLeadManagerUserField(leadEntity);
  if (!managerField) return [];
  const leadRecordId = parseEntityRelationIds(hostValues[leadField.id])[0];
  if (!leadRecordId) return [];
  const leadRecord = await getEntityRecordById(leadEntity, leadRecordId);
  if (!leadRecord) return [];
  return parseEntityRelationIds(leadRecord.values[managerField.id]);
}

/** Whether `userId` is the lead’s project manager for this TKP. */
export async function isTkpLeadManagerUser(options: {
  hostEntity: Entity;
  hostValues: Record<string, string | undefined>;
  entities: readonly Entity[];
  userId: string | null | undefined;
}): Promise<boolean> {
  const userId = options.userId?.trim() ?? "";
  if (!userId) return false;
  return (await resolveTkpManagerUserIdsFromHost(options)).includes(userId);
}

/**
 * Lead («Разбор ТКП») whose «ГИП» users override department catalog heads.
 * Prefer explicit softFill parent; else the host itself; else parent link
 * from a «Расчёты отделов» row.
 */
export async function resolveTkpGipLeadContext(options: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  entities: readonly Entity[];
  softFillParent?: { entity: Entity; record: EntityRecord } | null;
}): Promise<{ entity: Entity; record: EntityRecord } | null> {
  const { hostEntity, hostRecord, entities, softFillParent } = options;

  async function withLiveValues(
    entity: Entity,
    record: EntityRecord,
  ): Promise<{ entity: Entity; record: EntityRecord }> {
    const live = await getEntityRecordById(entity, record.id);
    if (!live) {
      return {
        entity,
        record: {
          ...record,
          values: mergeLeadFieldValues(undefined, record.values),
        },
      };
    }
    return {
      entity,
      record: {
        ...live,
        values: mergeLeadFieldValues(live.values, record.values),
      },
    };
  }

  // Explicit form parent (related ask / linked child): prefer whenever it
  // looks like the lead — by name or by having a «ГИП» people field.
  if (
    softFillParent &&
    (isTkpAnalysisEntity(softFillParent.entity) ||
      (isDeptCalculationsEntity(hostEntity) &&
        entityHasGipUserField(softFillParent.entity, entities)))
  ) {
    return await withLiveValues(softFillParent.entity, softFillParent.record);
  }

  if (
    isTkpAnalysisEntity(hostEntity) ||
    entityHasGipUserField(hostEntity, entities)
  ) {
    return await withLiveValues(hostEntity, hostRecord);
  }

  if (!isDeptCalculationsEntity(hostEntity)) return null;

  for (const field of hostEntity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entities.find((item) => item.id === targetId);
    if (
      !target ||
      (!isTkpAnalysisEntity(target) && !entityHasGipUserField(target, entities))
    ) {
      continue;
    }
    const parentId = parseEntityRelationIds(hostRecord.values[field.id])[0];
    if (!parentId) continue;
    const parentRecord = await getEntityRecordById(target, parentId);
    if (!parentRecord) continue;
    return await withLiveValues(target, parentRecord);
  }

  return null;
}

export function findDeptCalculationUserFields(entity: Entity): {
  manager: EntityField | null;
  performer: EntityField | null;
} {
  let manager: EntityField | null = null;
  let performer: EntityField | null = null;
  for (const field of entity.fields) {
    if (!isUsersRelationField(field)) continue;
    if (!manager && fieldNameMatches(field, MANAGER_KEYS)) manager = field;
    if (!performer && fieldNameMatches(field, PERFORMER_KEYS)) {
      performer = field;
    }
  }
  return { manager, performer };
}

/**
 * Child→parent link fields for «Расчёты отделов».
 * `parentEntityId` is often unset in live schemas — still treat a relation to
 * the known parent host (linked tab / heal parent) as the belonging link.
 * SQL mirror: `deptcalc_resolve_bindings().parentLinkFieldIds` (parent = «Разбор ТКП»).
 */
export function findDeptCalculationParentLinkFields(
  entity: Pick<Entity, "fields" | "parentEntityId">,
  parentEntity?: Pick<Entity, "id"> | null,
): EntityField[] {
  const owned = getEntityParentLinkField(entity);
  const parentId =
    parentEntity?.id?.trim() || entity.parentEntityId?.trim() || "";
  const result: EntityField[] = [];
  const seen = new Set<string>();
  for (const field of entity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const isParent =
      field.id === owned?.id ||
      field.type === "belonging" ||
      (parentId !== "" && targetId === parentId);
    if (!isParent || seen.has(field.id)) continue;
    seen.add(field.id);
    result.push(field);
  }
  return result;
}

export function findDeptCalculationsGroupsField(
  entity: Entity,
): EntityField | null {
  return (
    entity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ?? null
  );
}

/** One «Расчёты отделов» row = one stage root × one nested department. */
export type TkpStageDepartmentPair = {
  stageId: string;
  departmentId: string;
};

/**
 * Serialize stage→department map as a relationGroups value (stable stage order
 * of first appearance, departments sorted for stable compare).
 */
export function serializeTkpStageDepartmentPairs(
  pairs: readonly TkpStageDepartmentPair[],
): string {
  const byStage = new Map<string, Set<string>>();
  const stageOrder: string[] = [];
  for (const pair of pairs) {
    const stageId = pair.stageId.trim();
    const departmentId = pair.departmentId.trim();
    if (!stageId || !departmentId) continue;
    if (!byStage.has(stageId)) {
      byStage.set(stageId, new Set());
      stageOrder.push(stageId);
    }
    byStage.get(stageId)!.add(departmentId);
  }
  if (byStage.size === 0) return "";
  return serializeEntityRelationGroups(
    stageOrder.map((stageId) => ({
      id: stageId,
      children: [...(byStage.get(stageId) ?? [])]
        .sort()
        .map((id) => ({ id, children: [] })),
    })),
  );
}

/** Union two «Стадия/отделы» trees without dropping pairs from either side. */
export function unionTkpStageDepartmentGroupsValues(
  left: string | undefined,
  right: string | undefined,
): string {
  return serializeTkpStageDepartmentPairs([
    ...collectTkpStageDepartmentPairs(left),
    ...collectTkpStageDepartmentPairs(right),
  ]);
}

/**
 * Nested «Стадия/отделы» must be department catalog ids. Managers-task /
 * related-ask sometimes persist Users ids in those slots — remap to the
 * department they head (or «ГИП» for lead GIP users) so assignee
 * relatedField → depth 1 → Отдел.Руководители can resolve.
 */
export async function coerceTkpNestedIdsToDepartments(options: {
  groupsValue: string | undefined;
  hostEntity: Entity;
  entities: readonly Entity[];
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
}): Promise<string> {
  const { groupsValue, hostEntity, entities, parentEntity, parentRecord } =
    options;
  const departmentEntity = resolveDepartmentEntity(hostEntity, entities);
  if (!departmentEntity) return groupsValue?.trim() ?? "";

  const pairs = collectTkpStageDepartmentPairs(groupsValue);
  if (pairs.length === 0) return groupsValue?.trim() ?? "";

  const departmentRecords = await getEntityRecords(departmentEntity);
  const deptById = new Map(
    departmentRecords.map((record) => [record.id, record]),
  );
  const deptManager =
    departmentEntity.fields.find((field) => {
      if (field.type !== "relation" && field.type !== "belonging") return false;
      if (getEntityRelationTargetId(field) !== SYSTEM_USERS_ENTITY_ID) {
        return false;
      }
      return fieldNameMatches(field, MANAGER_KEYS);
    }) ?? findEntityManagerUserField(departmentEntity);

  const managerToDepts = new Map<string, string[]>();
  if (deptManager) {
    for (const record of departmentRecords) {
      for (const userId of parseEntityRelationIds(
        record.values[deptManager.id],
      )) {
        const list = managerToDepts.get(userId) ?? [];
        list.push(record.id);
        managerToDepts.set(userId, list);
      }
    }
  }

  const gipDeptId = await findGipDepartmentRecordId(departmentEntity, entities);
  const gipUserIds = new Set<string>();
  if (parentEntity && parentRecord) {
    for (const id of await resolveTkpGipUserIdsFromHost({
      hostEntity: parentEntity,
      hostValues: parentRecord.values,
      entities,
    })) {
      gipUserIds.add(id);
    }
  }

  const coerced: TkpStageDepartmentPair[] = [];
  const seen = new Set<string>();
  for (const pair of pairs) {
    const stageId = pair.stageId.trim();
    let departmentId = pair.departmentId.trim();
    if (!stageId || !departmentId) continue;

    if (!deptById.has(departmentId)) {
      if (gipDeptId && gipUserIds.has(departmentId)) {
        departmentId = gipDeptId;
      } else {
        const headed = managerToDepts.get(departmentId) ?? [];
        if (headed.length === 0) continue;
        departmentId = headed[0]!;
      }
    }

    const key = `${stageId}\0${departmentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    coerced.push({ stageId, departmentId });
  }

  return serializeTkpStageDepartmentPairs(coerced);
}

function deptCalculationParentLinkFields(
  entity: Entity,
  entities: readonly Entity[] = [],
): EntityField[] {
  const owned = getEntityParentLinkField(entity);
  return entity.fields.filter((field) => {
    if (field.type !== "relation" && field.type !== "belonging") return false;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) return false;
    if (
      field.id === owned?.id ||
      field.type === "belonging" ||
      (entity.parentEntityId != null && targetId === entity.parentEntityId)
    ) {
      return true;
    }
    // Live «Расчёт отдела» often has parentEntityId unset — still treat a
    // relation to «Разбор ТКП» as the parent link.
    const target = entities.find((item) => item.id === targetId);
    return target != null && isTkpAnalysisEntity(target);
  });
}

/**
 * Every «Расчёты отделов» row for one parent — child→parent belonging and
 * parent forward relation. Does not require seed ids (heal / ensure).
 */
export async function collectDeptCalculationRecordsForParent(
  entity: Entity,
  parent: {
    entity: Entity;
    recordId: string;
  },
): Promise<EntityRecord[]> {
  if (!isDeptCalculationsEntity(entity)) return [];
  const parentRecordId = parent.recordId.trim();
  if (!parentRecordId) return [];

  const byId = new Map<string, EntityRecord>();

  const linkFields = deptCalculationParentLinkFields(entity, [
    entity,
    parent.entity,
  ]);

  // Database rows win over a stale page cache: spawn checks read «Руководитель»
  // immediately after ensure / related-lead placeholders are written.
  for (const field of linkFields) {
    if (getEntityRelationTargetId(field) !== parent.entity.id) continue;
    const linked = await getEntityRecordsLinkedByField(
      entity,
      field.id,
      parentRecordId,
    );
    for (const record of linked) byId.set(record.id, record);
  }

  const entityRecords = await getEntityRecords(entity);
  for (const record of entityRecords) {
    if (byId.has(record.id)) continue;
    const belongs = linkFields.some(
      (field) =>
        getEntityRelationTargetId(field) === parent.entity.id &&
        parseEntityRelationIds(record.values[field.id]).includes(
          parentRecordId,
        ),
    );
    if (belongs) byId.set(record.id, record);
  }

  const parentRecord = await getEntityRecordById(parent.entity, parentRecordId);
  for (const field of parent.entity.fields) {
    if (field.type !== "relation" && field.type !== "dependencies") continue;
    if (getEntityRelationTargetId(field) !== entity.id) continue;
    for (const id of parseEntityRelationIds(
      parentRecord?.values[field.id] ?? "",
    )) {
      if (byId.has(id)) continue;
      const record = await getEntityRecordById(entity, id);
      if (record) byId.set(record.id, record);
    }
  }

  return [...byId.values()];
}

/**
 * «Разбор ТКП» is visible to a department head when at least one linked
 * «Расчёты отделов» row matches their direct data scope (department / own).
 * Avoids requiring the head on a TKP user field (creator is usually GIP).
 */
export async function tkpRecordVisibleViaDeptCalculationScope(options: {
  tkpEntity: Entity;
  tkpRecord: EntityRecord;
  entities: readonly Entity[];
  isDeptCalcInScope: (
    deptCalcEntity: Entity,
    record: EntityRecord,
  ) => Promise<boolean>;
}): Promise<boolean> {
  if (!isTkpAnalysisEntity(options.tkpEntity)) return false;
  const deptCalcEntity =
    options.entities.find((item) => isDeptCalculationsEntity(item)) ?? null;
  if (!deptCalcEntity) return false;

  const children = await collectDeptCalculationRecordsForParent(
    deptCalcEntity,
    {
      entity: options.tkpEntity,
      recordId: options.tkpRecord.id,
    },
  );
  for (const child of children) {
    if (await options.isDeptCalcInScope(deptCalcEntity, child)) return true;
  }
  return false;
}

/**
 * Parent TKP ids that have at least one «Расчёты отделов» row in scope.
 * Built once per list pass so each TKP row does not re-query children.
 */
export async function collectTkpIdsVisibleViaDeptCalculations(options: {
  entities: readonly Entity[];
  isDeptCalcInScope: (
    deptCalcEntity: Entity,
    record: EntityRecord,
  ) => Promise<boolean>;
}): Promise<ReadonlySet<string>> {
  const deptCalcEntity =
    options.entities.find((item) => isDeptCalculationsEntity(item)) ?? null;
  if (!deptCalcEntity) return new Set();

  const linkFields = deptCalculationParentLinkFields(deptCalcEntity, [
    ...options.entities,
  ]);
  if (linkFields.length === 0) return new Set();

  const rows = await getEntityRecords(deptCalcEntity);
  const ids = new Set<string>();
  for (const row of rows) {
    if (!(await options.isDeptCalcInScope(deptCalcEntity, row))) continue;
    for (const field of linkFields) {
      for (const parentId of parseEntityRelationIds(row.values[field.id])) {
        if (parentId) ids.add(parentId);
      }
    }
  }
  return ids;
}

/**
 * All «Расчёты отделов» rows that share a parent with any seed id —
 * used when the ask layout only discovered a subset of fan-out siblings.
 *
 * Discovers via child→parent belonging and, when `parent` is passed, also via
 * the parent forward relation (orphans often hang only on that side).
 */
export async function collectDeptCalculationSiblingRecords(
  entity: Entity,
  seedIds: readonly string[],
  parent?: {
    entity: Entity;
    recordId: string;
  } | null,
): Promise<EntityRecord[]> {
  if (!isDeptCalculationsEntity(entity) || seedIds.length === 0) return [];
  const seedSet = new Set(
    seedIds.map((id) => id.trim()).filter((id) => id.length > 0),
  );
  if (seedSet.size === 0) return [];
  const entityRecords = await getEntityRecords(entity);
  const seeds = entityRecords.filter((record) => seedSet.has(record.id));
  if (seeds.length === 0) return [];

  // Prefer exact parent scope when known — avoids pulling other ТКП via seeds.
  if (parent?.recordId && parent.entity.id) {
    const scoped = await collectDeptCalculationRecordsForParent(entity, parent);
    if (scoped.length > 0) {
      const byId = new Map(scoped.map((record) => [record.id, record]));
      for (const seed of seeds) {
        if (!byId.has(seed.id)) byId.set(seed.id, seed);
      }
      return [...byId.values()];
    }
  }

  const linkFields = deptCalculationParentLinkFields(
    entity,
    parent?.entity ? [entity, parent.entity] : [entity],
  );

  const parentKeys = new Set<string>();
  for (const seed of seeds) {
    for (const field of linkFields) {
      for (const parentId of parseEntityRelationIds(seed.values[field.id])) {
        parentKeys.add(`${field.id}:${parentId}`);
      }
    }
  }
  if (parent?.recordId && parent.entity.id) {
    for (const field of linkFields) {
      if (getEntityRelationTargetId(field) !== parent.entity.id) continue;
      parentKeys.add(`${field.id}:${parent.recordId}`);
    }
  }

  const result: EntityRecord[] = [];
  const seen = new Set<string>();
  const push = (record: EntityRecord) => {
    if (seen.has(record.id)) return;
    seen.add(record.id);
    result.push(record);
  };
  for (const seed of seeds) push(seed);

  if (parentKeys.size > 0) {
    for (const record of entityRecords) {
      const linked = linkFields.some((field) =>
        parseEntityRelationIds(record.values[field.id]).some((parentId) =>
          parentKeys.has(`${field.id}:${parentId}`),
        ),
      );
      if (linked) push(record);
    }
  }

  // Parent forward relation may list fan-out children that never got belonging.
  if (parent) {
    const parentRecord = await getEntityRecordById(
      parent.entity,
      parent.recordId,
    );
    for (const field of parent.entity.fields) {
      if (field.type !== "relation" && field.type !== "dependencies") continue;
      if (getEntityRelationTargetId(field) !== entity.id) continue;
      for (const id of parseEntityRelationIds(
        parentRecord?.values[field.id] ?? "",
      )) {
        const record = await getEntityRecordById(entity, id);
        if (record) push(record);
      }
    }
  }

  return result;
}

/**
 * Expand a 2-level relationGroups value into stage×department pairs.
 * Stages without nested departments are skipped.
 */
export function collectTkpStageDepartmentPairs(
  groupsValue: string | undefined,
): TkpStageDepartmentPair[] {
  const roots = parseEntityRelationGroups(groupsValue);
  const pairs: TkpStageDepartmentPair[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const stageId = root.id.trim();
    if (!stageId) continue;
    for (const child of root.children) {
      const departmentId = child.id.trim();
      if (!departmentId) continue;
      const key = `${stageId}\0${departmentId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ stageId, departmentId });
    }
  }
  return pairs;
}

/** Stage root ids from «Стадия/отделы», including roots with no departments. */
export function collectTkpStageRootIds(
  groupsValue: string | undefined,
): string[] {
  const roots = parseEntityRelationGroups(groupsValue);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const stageId = root.id.trim();
    if (!stageId || seen.has(stageId)) continue;
    seen.add(stageId);
    ids.push(stageId);
  }
  return ids;
}

/**
 * Put `departmentId` under the chosen stages. Existing choices stay.
 * `stageIds` omitted — every selected stage. Returns the next tree and
 * the stages that did not have this department yet.
 */
export function addDepartmentToTkpStages(
  groupsValue: string | undefined,
  departmentId: string,
  stageIds?: readonly string[] | null,
): { value: string; addedStageIds: string[] } {
  const department = departmentId.trim();
  const roots = parseEntityRelationGroups(groupsValue);
  if (!department || roots.length === 0) {
    return {
      value: serializeEntityRelationGroups(roots),
      addedStageIds: [],
    };
  }
  const allowed =
    stageIds == null
      ? null
      : new Set(stageIds.map((id) => id.trim()).filter(Boolean));
  const addedStageIds: string[] = [];
  const next = roots.map((root) => {
    const stageId = root.id.trim();
    const children = root.children.map((child) => ({
      id: child.id,
      children: [] as typeof child.children,
    }));
    if (
      stageId &&
      (allowed == null || allowed.has(stageId)) &&
      !children.some((child) => child.id.trim() === department)
    ) {
      children.push({ id: department, children: [] });
      addedStageIds.push(stageId);
    }
    return { id: root.id, children };
  });
  return {
    value: serializeEntityRelationGroups(next),
    addedStageIds,
  };
}

/**
 * Put `departmentId` under every selected stage. Existing choices stay.
 * Returns the next tree and the stages that did not have this department yet.
 */
export function addDepartmentToEveryTkpStage(
  groupsValue: string | undefined,
  departmentId: string,
): { value: string; addedStageIds: string[] } {
  return addDepartmentToTkpStages(groupsValue, departmentId);
}

/**
 * When creating «Расчёты отделов» from «Разбор ТКП», fan out to one child
 * per selected nested department under each stage — not one row with the
 * whole tree (UI would only show the first nested chip, often «ГИП»).
 */
export async function resolveDeptCalculationsCreateFanOut(options: {
  triggerEntity: Entity;
  targetEntity: Entity;
  triggerValues: Record<string, string | undefined>;
  /** Mapped / ask values for the child (may already copy the full tree). */
  createValues?: Record<string, string | undefined>;
  entities?: readonly Entity[];
  /** Разбор ТКП: отделы другого юрлица не порождают расчёт на основном лиде. */
  triggerRecordId?: string | null;
  /**
   * Kept for callers. Fan-out follows the explicit «Стадия/отделы» selection,
   * including «ГИП» only when it was chosen.
   */
  includeGip?: boolean;
}): Promise<{
  groupsField: EntityField;
  pairs: TkpStageDepartmentPair[];
} | null> {
  const { triggerEntity, targetEntity, triggerValues, createValues } = options;
  if (!isTkpAnalysisEntity(triggerEntity)) return null;
  if (!isDeptCalculationsEntity(targetEntity)) return null;

  const groupsField = findDeptCalculationsGroupsField(targetEntity);
  if (!groupsField) return null;

  const triggerGroupsField =
    findDeptCalculationsGroupsField(triggerEntity) ??
    triggerEntity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ??
    null;

  const sources = [
    createValues?.[groupsField.id],
    triggerGroupsField ? triggerValues[triggerGroupsField.id] : undefined,
  ];

  // Union mapped + trigger trees so a partial ask/mapping never drops stages.
  const pairByKey = new Map<string, TkpStageDepartmentPair>();
  for (const source of sources) {
    if (!source) continue;
    for (const pair of collectTkpStageDepartmentPairs(source)) {
      const key = `${pair.stageId}\0${pair.departmentId}`;
      if (!pairByKey.has(key)) pairByKey.set(key, pair);
    }
  }

  const foreign = options.triggerRecordId
    ? await relatedLeadForeignDepartmentIds(options.triggerRecordId)
    : new Set<string>();
  const pairs = [...pairByKey.values()].filter(
    (pair) =>
      Boolean(pair.departmentId.trim()) && !foreign.has(pair.departmentId.trim()),
  );
  if (pairs.length === 0) return null;
  return { groupsField, pairs };
}

/** Stage×dept pairs plus «ГИП» under every distinct stage. */
export function withGipDepartmentPairs(
  pairs: readonly TkpStageDepartmentPair[],
  gipDepartmentId: string,
): TkpStageDepartmentPair[] {
  const gipId = gipDepartmentId.trim();
  if (!gipId) {
    return pairs.filter((pair) => Boolean(pair.departmentId.trim()));
  }
  const next: TkpStageDepartmentPair[] = [];
  const seen = new Set<string>();
  const stages = new Set<string>();
  for (const pair of pairs) {
    const stageId = pair.stageId.trim();
    const departmentId = pair.departmentId.trim();
    if (!stageId) continue;
    stages.add(stageId);
    if (!departmentId) continue;
    const key = `${stageId}\0${departmentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    next.push({ stageId, departmentId });
  }
  for (const stageId of stages) {
    const key = `${stageId}\0${gipId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    next.push({ stageId, departmentId: gipId });
  }
  return next;
}

async function findGipDepartmentRecordIdFromHost(
  hostEntity: Entity,
  entities: readonly Entity[],
): Promise<string | null> {
  const departmentEntity = resolveDepartmentEntity(hostEntity, entities);
  if (!departmentEntity) return null;
  return findGipDepartmentRecordId(departmentEntity, entities);
}

/**
 * «ГИП» is an explicit choice in «Стадия/отделы». Do not append it to stages
 * that did not select it.
 */
export async function ensureTkpGipDepartmentInGroupsValue(options: {
  value: string;
  hostEntity: Entity;
  entities: readonly Entity[];
}): Promise<string> {
  void options.hostEntity;
  void options.entities;
  return options.value;
}

/**
 * Remove nested «ГИП» from a «Стадия/отделы» tree.
 */
export async function stripTkpGipDepartmentFromGroupsValue(options: {
  value: string;
  hostEntity: Entity;
  entities: readonly Entity[];
}): Promise<string> {
  const { value, hostEntity, entities } = options;
  if (
    !isTkpAnalysisEntity(hostEntity) &&
    !isDeptCalculationsEntity(hostEntity)
  ) {
    return value;
  }
  const gipId = await findGipDepartmentRecordIdFromHost(hostEntity, entities);
  if (!gipId) return value;
  const roots = parseEntityRelationGroups(value);
  if (roots.length === 0) return value;
  let changed = false;
  const next = roots.map((root) => {
    const children = root.children.filter((child) => child.id.trim() !== gipId);
    if (children.length === root.children.length) return root;
    changed = true;
    return { ...root, children };
  });
  return changed ? serializeEntityRelationGroups(next) : value;
}

/** Catalog id of «ГИП» for a TKP / dept-calc host, if resolvable. */
export async function resolveTkpGipDepartmentRecordId(
  hostEntity: Entity,
  entities: readonly Entity[],
): Promise<string | null> {
  if (
    !isTkpAnalysisEntity(hostEntity) &&
    !isDeptCalculationsEntity(hostEntity)
  ) {
    return null;
  }
  return findGipDepartmentRecordIdFromHost(hostEntity, entities);
}

/** Encode one stage × one department for a «Расчёты отделов» row. */
export function encodeTkpStageDepartmentPair(
  pair: TkpStageDepartmentPair,
): string {
  const stageId = pair.stageId.trim();
  const departmentId = pair.departmentId.trim();
  if (!stageId || !departmentId) return "";
  return serializeEntityRelationGroups([
    {
      id: stageId,
      children: [{ id: departmentId, children: [] }],
    },
  ]);
}

/**
 * Sole stage×department on a fan-out row, or null when the value is empty /
 * multi-pair (legacy full tree).
 */
export function deptCalculationSoleStagePair(
  groupsValue: string | undefined,
): TkpStageDepartmentPair | null {
  const pairs = collectTkpStageDepartmentPairs(groupsValue);
  if (pairs.length !== 1) return null;
  const sole = pairs[0]!;
  if (!sole.stageId.trim() || !sole.departmentId.trim()) return null;
  return sole;
}

/** True when a child row is exactly one stage + one nested department. */
export function deptCalculationValuesMatchStagePair(
  groupsValue: string | undefined,
  pair: TkpStageDepartmentPair,
): boolean {
  const sole = deptCalculationSoleStagePair(groupsValue);
  if (!sole) return false;
  return (
    sole.stageId === pair.stageId.trim() &&
    sole.departmentId === pair.departmentId.trim()
  );
}

/** Leaf department catalog entity for «Расчёты отделов» relationGroups. */
export function resolveDepartmentEntity(
  childEntity: Entity,
  entities: readonly Entity[],
): Entity | null {
  const groupsField = findDeptCalculationsGroupsField(childEntity);
  if (!groupsField?.relationGroups) return null;
  const resolveFieldTarget = (entityId: string, fieldId: string) => {
    const host = entities.find((item) => item.id === entityId);
    const source = host?.fields.find((item) => item.id === fieldId);
    return source ? getEntityRelationTargetId(source) : null;
  };
  const departmentEntityId = getRelationGroupsLeafEntityId(
    groupsField.relationGroups,
    resolveFieldTarget,
  );
  return departmentEntityId
    ? (entities.find((item) => item.id === departmentEntityId) ?? null)
    : null;
}

export async function childValuesSelectGipDepartment(options: {
  childEntity: Entity;
  childValues: Record<string, string | undefined>;
  entities: readonly Entity[];
}): Promise<boolean> {
  const { childEntity, childValues, entities } = options;
  if (!isDeptCalculationsEntity(childEntity)) return false;
  const groupsField = findDeptCalculationsGroupsField(childEntity);
  const departmentEntity = resolveDepartmentEntity(childEntity, entities);
  if (!groupsField || !departmentEntity) return false;
  const leafIds = collectRelationGroupsLeafIds(
    parseEntityRelationGroups(childValues[groupsField.id]),
  );
  const departmentRecords = await getEntityRecords(departmentEntity);
  return leafIds.some((leafId) => {
    const record = departmentRecords.find((item) => item.id === leafId);
    return record
      ? isGipDepartmentRecord(departmentEntity, record, entities)
      : false;
  });
}

export type TkpGipDepartmentUsersResult = {
  values: Record<string, string>;
  overriddenFieldIds: string[];
  applied: boolean;
};

export async function applyTkpGipDepartmentUsers(options: {
  childEntity: Entity;
  childValues: Record<string, string>;
  entities: readonly Entity[];
  parentEntity: Entity;
  parentRecord: EntityRecord;
  changedFieldId?: string | null;
}): Promise<TkpGipDepartmentUsersResult> {
  const {
    childEntity,
    childValues,
    entities,
    parentEntity,
    parentRecord,
    changedFieldId = null,
  } = options;

  const empty: TkpGipDepartmentUsersResult = {
    values: childValues,
    overriddenFieldIds: [],
    applied: false,
  };

  const canResolveGip =
    isTkpAnalysisEntity(parentEntity) ||
    entityHasGipUserField(parentEntity, entities) ||
    findTkpLeadRelationField(parentEntity, entities) != null;
  if (!canResolveGip) return empty;
  if (!isDeptCalculationsEntity(childEntity)) return empty;

  const groupsField = findDeptCalculationsGroupsField(childEntity);
  if (!groupsField?.relationGroups) return empty;
  if (changedFieldId != null && changedFieldId !== groupsField.id) {
    return empty;
  }

  const { manager, performer } = findDeptCalculationUserFields(childEntity);
  if (!manager && !performer) return empty;

  const liveParent = await getEntityRecordById(parentEntity, parentRecord.id);
  const parentValues = mergeLeadFieldValues(
    liveParent?.values,
    parentRecord.values,
  );
  const resolvedGipIds = await resolveTkpGipUserIdsFromHost({
    hostEntity: parentEntity,
    hostValues: parentValues,
    entities,
  });
  if (resolvedGipIds.length === 0) return empty;

  if (
    !(await childValuesSelectGipDepartment({
      childEntity,
      childValues,
      entities,
    }))
  ) {
    return empty;
  }

  let next = childValues;
  const overriddenFieldIds: string[] = [];

  function assign(fieldId: string, multiple: boolean) {
    const value = multiple
      ? serializeEntityRelationIds(resolvedGipIds)
      : serializeEntityRelationIds(resolvedGipIds.slice(0, 1));
    if ((next[fieldId] ?? "") === value) {
      overriddenFieldIds.push(fieldId);
      return;
    }
    if (next === childValues) next = { ...childValues };
    next[fieldId] = value;
    overriddenFieldIds.push(fieldId);
  }

  if (manager) assign(manager.id, manager.relationMultiple === true);
  if (performer) assign(performer.id, performer.relationMultiple === true);

  return {
    values: next,
    overriddenFieldIds,
    applied: true,
  };
}

/**
 * Label extras for a nested department chip: for «ГИП» under «Разбор ТКП»
 * always show the lead’s «ГИП» user(s), not the catalog department head.
 *
 * Works both when the relationGroups field lives on «Разбор ТКП» itself and
 * when it lives on a child «Расчёты отделов» with softFillParent = lead.
 */
export async function formatTkpGipDepartmentExtras(options: {
  ctx: EntityValueContext;
  hostEntity: Entity;
  parentEntity: Entity;
  parentRecord: EntityRecord;
  departmentEntity: Entity;
  departmentRecordId: string;
  displayFieldIds: readonly string[];
  defaultExtras: string;
}): Promise<string | null> {
  const {
    ctx,
    hostEntity,
    parentEntity,
    parentRecord,
    departmentEntity,
    departmentRecordId,
    displayFieldIds,
  } = options;
  const entities = ctx.entities ?? [];

  const record = await getEntityRecordById(
    departmentEntity,
    departmentRecordId,
  );
  if (!record) return null;
  if (!isGipDepartmentRecord(departmentEntity, record, entities)) {
    return null;
  }

  // Lead host = softFill parent when child form, or the host itself when
  // «Стадия/отделы» lives on «Разбор ТКП». «ГИП» may sit on the lead via «лид».
  const leadHost = entityHasGipUserField(parentEntity, entities)
    ? parentEntity
    : findTkpLeadRelationField(parentEntity, entities)
      ? parentEntity
      : entityHasGipUserField(hostEntity, entities)
        ? hostEntity
        : findTkpLeadRelationField(hostEntity, entities)
          ? hostEntity
          : isTkpAnalysisEntity(parentEntity)
            ? parentEntity
            : isTkpAnalysisEntity(hostEntity)
              ? hostEntity
              : null;
  if (!leadHost) return null;

  const liveLead = await getEntityRecordById(leadHost, parentRecord.id);
  const hostValues = mergeLeadFieldValues(
    liveLead?.values,
    parentRecord.values,
  );
  const gipIds = await resolveTkpGipUserIdsFromHost({
    hostEntity: leadHost,
    hostValues,
    entities,
  });
  // Known «ГИП» department under a lead — never fall back to catalog head.
  let text = gipIds
    .map((id) => getSystemUserName(entities, id)?.trim())
    .filter((name): name is string => Boolean(name))
    .join(", ");
  if (!text) {
    // Fallback: format via direct «ГИП» field when present on the host.
    const gipField = findTkpGipUserField(leadHost, entities);
    if (gipField) {
      const leadForFormat: EntityRecord = {
        ...parentRecord,
        values: hostValues,
      };
      text = formatRecordFieldValue(
        ctx,
        leadHost,
        leadForFormat,
        gipField,
      ).trim();
      if (!text || text === "—") {
        const ids = getRecordFieldIds(ctx, leadHost, leadForFormat, gipField);
        text = ids
          .map((id) => getSystemUserName(entities, id)?.trim())
          .filter((name): name is string => Boolean(name))
          .join(", ");
      }
    }
  }
  if (!text || text === "—") {
    return "";
  }

  // Replace руководитель / ГИП display fields with the lead’s «ГИП»;
  // keep unrelated extras as-is.
  if (displayFieldIds.length === 0) return text;

  const parts: string[] = [];
  let replacedUserExtra = false;
  for (const fieldId of displayFieldIds) {
    const extraField = departmentEntity.fields.find(
      (item) => item.id === fieldId,
    );
    if (!extraField) continue;
    if (isManagerLikeDisplayField(extraField)) {
      if (!replacedUserExtra) {
        parts.push(text);
        replacedUserExtra = true;
      }
      continue;
    }
    const other = formatRecordFieldValue(
      ctx,
      departmentEntity,
      record,
      extraField,
    );
    if (!other || other === "—") continue;
    parts.push(other);
  }
  if (!replacedUserExtra) parts.unshift(text);
  return parts.join(" · ");
}

/**
 * When resolving assignees through a department named «ГИП» (catalog) or a
 * «Расчёты отделов» row that selects that department, use the lead’s «ГИП»
 * users instead of the catalog manager.
 */
export async function resolveTkpGipAssigneeUserIds(options: {
  triggerEntity: Entity;
  triggerValues: Record<string, string | undefined>;
  triggerRecordId?: string | null;
  departmentEntity: Entity;
  departmentRecord: EntityRecord;
  entities?: readonly Entity[];
  fallbackUserIds: string[];
}): Promise<string[] | null> {
  const {
    triggerEntity,
    triggerValues,
    triggerRecordId = null,
    departmentEntity,
    departmentRecord,
    entities = [],
    fallbackUserIds,
  } = options;
  const canResolveGip =
    isTkpAnalysisEntity(triggerEntity) ||
    entityHasGipUserField(triggerEntity, entities) ||
    findTkpLeadRelationField(triggerEntity, entities) != null;
  if (!canResolveGip) {
    return null;
  }

  const catalog =
    entities.length > 0 ? entities : [triggerEntity, departmentEntity];
  const isGipCatalog = isGipDepartmentRecord(
    departmentEntity,
    departmentRecord,
    catalog,
  );
  const isGipCalc =
    !isGipCatalog &&
    (await childValuesSelectGipDepartment({
      childEntity: departmentEntity,
      childValues: departmentRecord.values,
      entities: catalog,
    }));
  if (!isGipCatalog && !isGipCalc) return null;

  const live = triggerRecordId
    ? await getEntityRecordById(triggerEntity, triggerRecordId)
    : null;
  // Prefer filled live lead values; draft empties must not wipe «ГИП».
  const draft: Record<string, string> = {};
  for (const [key, value] of Object.entries(triggerValues)) {
    if (value == null) continue;
    draft[key] = value;
  }
  const merged = mergeLeadFieldValues(live?.values, draft);
  const ids = await resolveTkpGipUserIdsFromHost({
    hostEntity: triggerEntity,
    hostValues: merged,
    entities: catalog,
  });
  if (ids.length === 0) return null;
  void fallbackUserIds;
  return ids;
}

async function recordManagerUserIds(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<string[]> {
  const { manager, performer } = findDeptCalculationUserFields(entity);
  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const field of [manager, performer]) {
    if (!field) continue;
    for (const id of parseEntityRelationIds(record.values[field.id])) {
      push(id);
    }
  }
  // Fallback: catalog «Руководитель» of the nested department (assignee path
  // often walks the catalog even when the calc row manager is still empty).
  if (ids.length === 0) {
    const departmentEntity = resolveDepartmentEntity(entity, entities);
    if (departmentEntity) {
      // Prefer literal «Руководитель» over a soft «Менеджер» users match.
      const deptManager =
        departmentEntity.fields.find((field) => {
          if (field.type !== "relation" && field.type !== "belonging") {
            return false;
          }
          if (getEntityRelationTargetId(field) !== SYSTEM_USERS_ENTITY_ID) {
            return false;
          }
          return fieldNameMatches(field, MANAGER_KEYS);
        }) ?? findEntityManagerUserField(departmentEntity);
      if (deptManager) {
        const groupsField = findDeptCalculationsGroupsField(entity);
        for (const pair of collectTkpStageDepartmentPairs(
          groupsField ? record.values[groupsField.id] : undefined,
        )) {
          if (!pair.departmentId.trim()) continue;
          const deptRecord = await getEntityRecordById(
            departmentEntity,
            pair.departmentId,
          );
          if (!deptRecord) continue;
          if (isGipDepartmentRecord(departmentEntity, deptRecord, entities)) {
            continue;
          }
          for (const id of parseEntityRelationIds(
            deptRecord.values[deptManager.id],
          )) {
            push(id);
          }
        }
      }
    }
  }
  return ids;
}

function collectAssigneeUserIds(options: {
  assigneeUserId?: string | null;
  assigneeUserIds?: readonly string[] | null;
}): Set<string> {
  const ids = new Set<string>();
  const primary = options.assigneeUserId?.trim() ?? "";
  if (primary) ids.add(primary);
  for (const raw of options.assigneeUserIds ?? []) {
    const id = raw?.trim() ?? "";
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Expand auth user ids ↔ Users-entity record ids so manager/performer
 * relations match regardless of which id the caller passed.
 */
function expandAssigneeUserIds(
  entities: readonly Entity[],
  userIds: ReadonlySet<string>,
): Set<string> {
  if (userIds.size === 0) return new Set();
  const next = new Set(userIds);
  const usersEntity = getSystemUsersEntity(entities);
  if (!usersEntity) return next;

  const ctx = getEntityValueContext(entities);
  for (const id of userIds) {
    const byRecord = ctx.getRecord(usersEntity.id, id);
    if (byRecord?.authUserId) next.add(byRecord.authUserId);
    const byAuth = findSystemUserByAuthId(entities, id);
    if (byAuth) next.add(byAuth.id);
  }
  return next;
}

/** Department ids nested on a «Расчёты отделов» row (стадия × отдел). */
function recordDepartmentIds(entity: Entity, record: EntityRecord): string[] {
  const groupsField = findDeptCalculationsGroupsField(entity);
  if (!groupsField) return [];
  const found = new Set<string>();
  for (const pair of collectTkpStageDepartmentPairs(
    record.values[groupsField.id],
  )) {
    const departmentId = pair.departmentId.trim();
    if (departmentId) found.add(departmentId);
  }
  return [...found];
}

async function assigneeOwnsNonGipDepartment(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  userIds: ReadonlySet<string>;
}): Promise<boolean> {
  if (options.userIds.size === 0) return false;
  for (const record of options.records) {
    if (
      await childValuesSelectGipDepartment({
        childEntity: options.entity,
        childValues: record.values,
        entities: options.entities,
      })
    ) {
      continue;
    }
    const managerIds = await recordManagerUserIds(
      options.entity,
      record,
      options.entities,
    );
    if (managerIds.some((id) => options.userIds.has(id))) return true;
  }
  return false;
}

async function resolveAssigneeIsLeadGip(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  userIds: ReadonlySet<string>;
  leadParent?: { entity: Entity; record: EntityRecord } | null;
  restrictToOwnDepartments?: boolean;
}): Promise<boolean> {
  if (options.restrictToOwnDepartments) return false;
  if (options.userIds.size === 0 || !options.leadParent) return false;
  let listedAsGip = false;
  for (const userId of options.userIds) {
    if (
      await isTkpLeadGipUser({
        hostEntity: options.leadParent.entity,
        hostValues: options.leadParent.record.values,
        entities: options.entities,
        userId,
      })
    ) {
      listedAsGip = true;
      break;
    }
  }
  if (!listedAsGip) return false;
  // Prefer department-head scope when the person manages real departments
  // (avoids full GIP table if they were also listed on the lead «ГИП» field).
  if (
    await assigneeOwnsNonGipDepartment({
      entity: options.entity,
      records: options.records,
      entities: options.entities,
      userIds: options.userIds,
    })
  ) {
    return false;
  }
  return true;
}

/**
 * Keep existing «ГИП» calculation rows visible.
 * Production reviews stored GIP labor on these rows even when «ГИП» was not
 * nested in «Стадия/отделы»; hiding them made the GIP calculation and labor
 * disappear from the TKP table.
 */
export async function filterDeptCalculationRowsToSelectedGipStages(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  parentEntity: Entity;
  parentRecord: EntityRecord;
}): Promise<EntityRecord[]> {
  const { entity, records, parentEntity } = options;
  if (!isDeptCalculationsEntity(entity) || !isTkpAnalysisEntity(parentEntity)) {
    return [...records];
  }
  return [...records];
}

/**
 * Rows visible in a department-fill / GIP-fill task:
 * - department head → their departments across stages (no GIP);
 * - lead GIP → **all** department rows (others read-only in the UI);
 * - no assignee → all non-GIP rows.
 * «ГИП» rows stay only on stages that selected «ГИП».
 */
export async function filterDeptCalculationRecordsForAssignee(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  assigneeUserId?: string | null;
  /** Extra ids for the same person (auth + users-entity record). */
  assigneeUserIds?: readonly string[] | null;
  /** «Разбор ТКП» / lead host — used to recognise the lead GIP assignee. */
  leadParent?: { entity: Entity; record: EntityRecord } | null;
  /**
   * Force department-head scope (role «руководитель отдела»): never open the
   * full lead-GIP table even if the user is listed on «ГИП».
   */
  restrictToOwnDepartments?: boolean;
  /**
   * Chief engineer (and similar): show every department row read-only.
   * Editability is decided separately via resolveEditableDeptCalculationRecordIds.
   */
  forceShowAllDepartments?: boolean;
}): Promise<EntityRecord[]> {
  const {
    entity,
    records: inputRecords,
    entities,
    leadParent = null,
    restrictToOwnDepartments = false,
    forceShowAllDepartments = false,
  } = options;
  const records =
    leadParent && isTkpAnalysisEntity(leadParent.entity)
      ? await filterDeptCalculationRowsToSelectedGipStages({
          entity,
          records: inputRecords,
          entities,
          parentEntity: leadParent.entity,
          parentRecord: leadParent.record,
        })
      : [...inputRecords];
  const rawUserIds = collectAssigneeUserIds(options);
  const userIds = expandAssigneeUserIds(entities, rawUserIds);

  // Chief engineer / forced full table: every department is visible.
  if (forceShowAllDepartments && !restrictToOwnDepartments) {
    return records;
  }

  const assigneeIsGip = await resolveAssigneeIsLeadGip({
    entity,
    records,
    entities,
    userIds,
    leadParent,
    restrictToOwnDepartments,
  });

  // GIP review task: every department is visible; editability is separate.
  if (assigneeIsGip) return records;

  // Prefer catalog departments the viewer heads / belongs to — more stable
  // than manager-field id matching alone (auth id vs Users record id).
  let authUserId: string | null = null;
  let currentUserRecordId: string | null = null;
  const usersEntity = getSystemUsersEntity(entities);
  for (const id of userIds) {
    const byAuth = findSystemUserByAuthId(entities, id);
    if (byAuth) {
      authUserId = id;
      currentUserRecordId = byAuth.id;
      break;
    }
    const byRecord = usersEntity
      ? getEntityValueContext(entities).getRecord(usersEntity.id, id)
      : undefined;
    if (byRecord) {
      currentUserRecordId = byRecord.id;
      authUserId = byRecord.authUserId;
      break;
    }
  }
  const viewerDepartmentIds = new Set(
    collectViewerDepartmentIds(entities, {
      authUserId,
      currentUserRecordId,
    }),
  );

  const foreignDepartments =
    leadParent && isTkpAnalysisEntity(leadParent.entity)
      ? await relatedLeadForeignDepartmentIds(leadParent.record.id)
      : new Set<string>();

  const visible: EntityRecord[] = [];
  for (const record of records) {
    const isGip = await childValuesSelectGipDepartment({
      childEntity: entity,
      childValues: record.values,
      entities,
    });
    if (isGip) continue;
    // Трудозатраты отдела другого юрлица считаются в связанном лиде.
    if (
      foreignDepartments.size > 0 &&
      recordDepartmentIds(entity, record).some((id) =>
        foreignDepartments.has(id),
      )
    ) {
      continue;
    }

    if (viewerDepartmentIds.size > 0) {
      const deptIds = recordDepartmentIds(entity, record);
      if (deptIds.some((id) => viewerDepartmentIds.has(id))) {
        visible.push(record);
        continue;
      }
    }

    if (userIds.size === 0) {
      // Department-head viewer without a resolved profile: show nothing safer
      // than every department.
      if (!restrictToOwnDepartments) visible.push(record);
      continue;
    }
    const managerIds = await recordManagerUserIds(entity, record, entities);
    if (managerIds.some((id) => userIds.has(id))) visible.push(record);
  }
  return visible;
}

/**
 * Record ids the assignee may edit in the departments table.
 * Lead GIP → only «ГИП» rows; department heads → their visible rows.
 */
export async function resolveEditableDeptCalculationRecordIds(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  assigneeUserId?: string | null;
  assigneeUserIds?: readonly string[] | null;
  leadParent?: { entity: Entity; record: EntityRecord } | null;
  restrictToOwnDepartments?: boolean;
  /** Role «ГИП» — treat as lead even if soft lead-field match is incomplete. */
  forceLeadGip?: boolean;
}): Promise<Set<string>> {
  const {
    entity,
    entities,
    leadParent = null,
    restrictToOwnDepartments = false,
    forceLeadGip = false,
  } = options;
  const visible = await filterDeptCalculationRecordsForAssignee(options);
  const userIds = collectAssigneeUserIds(options);
  const assigneeIsGip =
    forceLeadGip ||
    (await resolveAssigneeIsLeadGip({
      entity,
      records: options.records,
      entities,
      userIds,
      leadParent,
      restrictToOwnDepartments,
    }));
  if (!assigneeIsGip) {
    return new Set(visible.map((record) => record.id));
  }
  const editable = new Set<string>();
  for (const record of visible) {
    if (
      await childValuesSelectGipDepartment({
        childEntity: entity,
        childValues: record.values,
        entities,
      })
    ) {
      editable.add(record.id);
    }
  }
  return editable;
}
