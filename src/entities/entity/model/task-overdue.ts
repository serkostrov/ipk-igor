/**
 * Overdue rules for the CRM tracker «Задачи» and «Подзадачи задачника».
 * Field / option ids are resolved by name so TEST and PROD can differ.
 */

import { extractIsoDate, todayIsoDate } from "@/shared/lib/business-days";
import { parseLocalDatetime } from "@/shared/lib/datetime";
import {
  findEntityFieldByName,
  isTaskMeetingTracker,
} from "./task-meeting";
import {
  getEntityFieldDisplayName,
  isEntityDatetimeWithTime,
  parseEntityRelationIds,
} from "./field";
import { isEntityListOptionFinal } from "./list-process";
import type { EntityTableNestedTarget } from "./table-hierarchy";
import type {
  Entity,
  EntityField,
  EntityListOption,
  EntityRecord,
} from "./types";
import { getEntityListOption, resolveEntityListFieldOptions } from "./types";

export const TASK_DEADLINE_FIELD_NAME = "Срок";
export const TASK_STATUS_FIELD_NAME = "Статус";
export const TASK_TITLE_FIELD_NAME = "Название";
export const TASK_ASSIGNEE_FIELD_NAME = "Исполнитель";
export const TASK_SETTER_FIELD_NAME = "Постановщик";

export const TASK_OVERDUE_LABEL = "Просрочено";
export const TASK_HAS_OVERDUE_SUBTASK_LABEL = "Есть просроченная подзадача";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/** Linked subtasks entity of the general tracker. */
export function isTaskTrackerSubtasksEntity(
  entity: Pick<Entity, "name" | "namePlural"> | null | undefined,
): boolean {
  if (!entity) return false;
  return (
    normalizeName(entity.name) === "подзадачи задачника" &&
    normalizeName(entity.namePlural) === "подзадачи задачника"
  );
}

/** Entities that use tracker overdue rules (tasks + linked subtasks). */
export function isTaskOverdueSubjectEntity(
  entity: Pick<Entity, "name" | "namePlural"> | null | undefined,
): boolean {
  return isTaskMeetingTracker(entity) || isTaskTrackerSubtasksEntity(entity);
}

export function findTaskDeadlineField(
  entity: Pick<Entity, "fields">,
): EntityField | null {
  const field = findEntityFieldByName(entity, TASK_DEADLINE_FIELD_NAME);
  return field?.type === "datetime" ? field : null;
}

export function findTaskStatusField(
  entity: Pick<Entity, "fields">,
): EntityField | null {
  const field = findEntityFieldByName(entity, TASK_STATUS_FIELD_NAME);
  return field?.type === "list" ? field : null;
}

/** Status option name matches «на проверке…». */
export function isTaskStatusSubmittedForReview(
  option: Pick<EntityListOption, "name"> | null | undefined,
): boolean {
  if (!option) return false;
  return normalizeName(option.name).includes("на проверке");
}

/**
 * Whether a list-field option (usually «Статус») exempts the record from
 * overdue — closed (final) or submitted for review.
 */
export function isTaskStatusExemptFromOverdue(
  option: Pick<EntityListOption, "name" | "final"> | null | undefined,
): boolean {
  if (!option) return false;
  return (
    isEntityListOptionFinal(option) || isTaskStatusSubmittedForReview(option)
  );
}

/**
 * Due moment has passed. Date-only: overdue from the next calendar day.
 * Date+time: overdue when the wall-clock instant is past `now`.
 */
export function isTaskDeadlinePassed(
  deadlineRaw: string | undefined,
  field: Pick<EntityField, "type" | "datetimeWithTime">,
  now: Date = new Date(),
  today: string = todayIsoDate(),
): boolean {
  const raw = deadlineRaw?.trim() ?? "";
  if (!raw) return false;
  if (isEntityDatetimeWithTime(field)) {
    const due = parseLocalDatetime(raw);
    if (!due) {
      const date = extractIsoDate(raw);
      return date != null && date < today;
    }
    return due.getTime() < now.getTime();
  }
  const date = extractIsoDate(raw);
  return date != null && date < today;
}

function resolveStatusOption(
  entity: Pick<Entity, "fields">,
  record: Pick<EntityRecord, "values">,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">> = [],
): EntityListOption | null {
  const statusField = findTaskStatusField(entity);
  if (!statusField) return null;
  return getEntityListOption(
    resolveEntityListFieldOptions(statusField, entities),
    record.values[statusField.id],
  );
}

/** Tracker overdue predicate (pure; recomputes from current values). */
export function isTaskRecordOverdue(
  entity: Pick<Entity, "fields" | "name" | "namePlural">,
  record: Pick<EntityRecord, "values">,
  options?: {
    entities?: ReadonlyArray<Pick<Entity, "id" | "fields">>;
    now?: Date;
    today?: string;
  },
): boolean {
  if (!isTaskOverdueSubjectEntity(entity)) return false;
  const deadlineField = findTaskDeadlineField(entity);
  if (!deadlineField) return false;
  if (
    !isTaskDeadlinePassed(
      record.values[deadlineField.id],
      deadlineField,
      options?.now,
      options?.today,
    )
  ) {
    return false;
  }
  const status = resolveStatusOption(entity, record, options?.entities ?? []);
  if (isTaskStatusExemptFromOverdue(status)) return false;
  return true;
}

/** Sort key for due date: ISO date/datetime string, or null when empty. */
export function getTaskDeadlineSortKey(
  entity: Pick<Entity, "fields">,
  record: Pick<EntityRecord, "values">,
): string | null {
  const field = findTaskDeadlineField(entity);
  if (!field) return null;
  const raw = record.values[field.id]?.trim() ?? "";
  if (!raw) return null;
  if (isEntityDatetimeWithTime(field)) {
    const due = parseLocalDatetime(raw);
    if (due) return due.toISOString();
  }
  return extractIsoDate(raw);
}

/**
 * Default list order: overdue first (earliest due inside), then the rest
 * by earliest due, undated last. Stable for equal keys.
 */
export function sortTaskRecordsByOverdue(
  entity: Pick<Entity, "fields" | "name" | "namePlural">,
  records: readonly EntityRecord[],
  options?: {
    entities?: ReadonlyArray<Pick<Entity, "id" | "fields">>;
    now?: Date;
    today?: string;
  },
): EntityRecord[] {
  return records
    .map((record, index) => ({
      record,
      index,
      overdue: isTaskRecordOverdue(entity, record, options),
      due: getTaskDeadlineSortKey(entity, record),
    }))
    .sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      if (a.due == null || b.due == null) {
        if (a.due == null && b.due == null) return a.index - b.index;
        return a.due == null ? 1 : -1;
      }
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      return a.index - b.index;
    })
    .map((item) => item.record);
}

/**
 * Host record ids that have at least one overdue nested subtask.
 * Does not mark the host itself overdue.
 */
export function hostIdsWithOverdueSubtasks(
  nested: Pick<EntityTableNestedTarget, "entity" | "parentLinkFieldId"> | null,
  nestedRecords: readonly EntityRecord[],
  options?: {
    entities?: ReadonlyArray<Pick<Entity, "id" | "fields">>;
    now?: Date;
    today?: string;
  },
): Set<string> {
  const result = new Set<string>();
  if (!nested) return result;
  if (!isTaskTrackerSubtasksEntity(nested.entity)) return result;
  for (const child of nestedRecords) {
    if (!isTaskRecordOverdue(nested.entity, child, options)) continue;
    for (const hostId of parseEntityRelationIds(
      child.values[nested.parentLinkFieldId],
    )) {
      result.add(hostId);
    }
  }
  return result;
}

/** Whether this datetime field is the tracker «Срок» on a subject entity. */
export function isTaskOverdueDeadlineField(
  entity: Pick<Entity, "name" | "namePlural" | "fields">,
  field: EntityField,
): boolean {
  if (!isTaskOverdueSubjectEntity(entity)) return false;
  if (field.type !== "datetime") return false;
  return (
    normalizeName(getEntityFieldDisplayName(field)) ===
    normalizeName(TASK_DEADLINE_FIELD_NAME)
  );
}
