/**
 * Tracker overdue: rule, sort, parent-has-overdue-subtask.
 * Run: npx --yes vite-node src/entities/entity/model/task-overdue.test.ts
 */

import type { Entity, EntityField, EntityRecord } from "./types";
import {
  hostIdsWithOverdueSubtasks,
  isTaskDeadlinePassed,
  isTaskOverdueSubjectEntity,
  isTaskRecordOverdue,
  isTaskStatusExemptFromOverdue,
  isTaskTrackerSubtasksEntity,
  sortTaskRecordsByOverdue,
  TASK_HAS_OVERDUE_SUBTASK_LABEL,
  TASK_OVERDUE_LABEL,
} from "./task-overdue";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> & Partial<EntityField>,
): EntityField {
  return {
    hint: "",
    group: "",
    tabId: "overview",
    required: false,
    locked: false,
    systemKey: null,
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    tableWidthPercent: null,
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 2,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: false,
    listShowEmptyValue: true,
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 4,
    rowSpan: 1,
    ...partial,
  };
}

function entity(
  name: string,
  namePlural: string,
  fields: EntityField[],
): Entity {
  return {
    id: `entity-${name}`,
    name,
    namePlural,
    description: "",
    nameTemplate: "",
    views: ["table"],
    defaultView: "table",
    fields,
    headerFieldId: "status",
    kanbanFieldId: "status",
    kanbanCardFieldIds: null,
    kanbanShowFilters: true,
    kanbanSumFieldId: null,
    tableMassSelection: false,
    tableParentFieldId: null,
    tableSubgroupFieldId: null,
    tableNestedEntityId: null,
    tabs: [],
    fieldGroups: [],
    systemKey: null,
    parentEntityId: null,
    recordsDisplay: "table",
    timeTracking: null,
    records: [],
    locked: false,
    recordColumns: 1,
    timeline: null,
    pageLayout: null,
    publishedVersion: 1,
    createUpload: null,
  };
}

function record(
  id: string,
  values: Record<string, string>,
): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const statusField = field({
  id: "status",
  name: "Статус",
  type: "list",
  listOptions: [
    {
      id: "opt-work",
      name: "В работе",
      color: "",
      parentOptionId: null,
      final: false,
    },
    {
      id: "opt-review",
      name: "На проверке постановщика",
      color: "",
      parentOptionId: null,
      final: false,
    },
    {
      id: "opt-done",
      name: "Принята",
      color: "",
      parentOptionId: null,
      final: true,
    },
  ],
});

const deadlineField = field({
  id: "deadline",
  name: "Срок",
  type: "datetime",
  datetimeWithTime: false,
});

const deadlineWithTime = field({
  id: "deadline-time",
  name: "Срок",
  type: "datetime",
  datetimeWithTime: true,
});

const tracker = entity("Задачи", "Задачи", [statusField, deadlineField]);
const subtasks = entity("Подзадачи задачника", "Подзадачи задачника", [
  statusField,
  deadlineField,
  field({
    id: "parent",
    name: "Задачи",
    type: "relation",
    relationEntityId: tracker.id,
  }),
]);

assert(isTaskOverdueSubjectEntity(tracker), "tracker is overdue subject");
assert(isTaskTrackerSubtasksEntity(subtasks), "subtasks entity detected");
assert(
  !isTaskTrackerSubtasksEntity(tracker),
  "tracker is not subtasks entity",
);

assert(
  isTaskStatusExemptFromOverdue({
    name: "На проверке принимающего",
    final: false,
  }),
  "review status is exempt",
);
assert(
  isTaskStatusExemptFromOverdue({ name: "Принята", final: true }),
  "final status is exempt",
);
assert(
  !isTaskStatusExemptFromOverdue({ name: "В работе", final: false }),
  "open status is not exempt",
);

const today = "2026-12-22";
assert(
  isTaskDeadlinePassed("2026-12-21", deadlineField, new Date(), today),
  "date-only yesterday is overdue",
);
assert(
  !isTaskDeadlinePassed("2026-12-22", deadlineField, new Date(), today),
  "date-only today is not overdue yet",
);
assert(
  !isTaskDeadlinePassed("", deadlineField, new Date(), today),
  "empty deadline is never overdue",
);

const now = new Date("2026-12-22T12:00:00+03:00");
assert(
  isTaskDeadlinePassed(
    "2026-12-22T10:00",
    deadlineWithTime,
    now,
    today,
  ),
  "datetime before now is overdue",
);
assert(
  !isTaskDeadlinePassed(
    "2026-12-22T18:00",
    deadlineWithTime,
    now,
    today,
  ),
  "datetime after now is not overdue",
);

const overdueRec = record("t1", {
  status: "opt-work",
  deadline: "2026-12-20",
});
const reviewRec = record("t2", {
  status: "opt-review",
  deadline: "2026-12-20",
});
const doneRec = record("t3", {
  status: "opt-done",
  deadline: "2026-12-20",
});
const futureRec = record("t4", {
  status: "opt-work",
  deadline: "2026-12-25",
});
const undatedRec = record("t5", {
  status: "opt-work",
  deadline: "",
});

assert(
  isTaskRecordOverdue(tracker, overdueRec, { today }),
  "open past-due task is overdue",
);
assert(
  !isTaskRecordOverdue(tracker, reviewRec, { today }),
  "review past-due is not overdue",
);
assert(
  !isTaskRecordOverdue(tracker, doneRec, { today }),
  "closed past-due is not overdue",
);
assert(
  !isTaskRecordOverdue(tracker, futureRec, { today }),
  "future due is not overdue",
);
assert(
  !isTaskRecordOverdue(tracker, undatedRec, { today }),
  "undated is not overdue",
);

const sorted = sortTaskRecordsByOverdue(
  tracker,
  [futureRec, undatedRec, overdueRec, record("t6", {
    status: "opt-work",
    deadline: "2026-12-10",
  })],
  { today },
);
assert(sorted[0]?.id === "t6", "earliest overdue first");
assert(sorted[1]?.id === "t1", "later overdue second");
assert(sorted[2]?.id === "t4", "non-overdue dated next");
assert(sorted[3]?.id === "t5", "undated last");

const overdueChild = record("s1", {
  status: "opt-work",
  deadline: "2026-12-20",
  parent: "host-1",
});
const openChild = record("s2", {
  status: "opt-work",
  deadline: "2026-12-25",
  parent: "host-2",
});
const hosts = hostIdsWithOverdueSubtasks(
  { entity: subtasks, parentLinkFieldId: "parent" },
  [overdueChild, openChild],
  { today },
);
assert(hosts.has("host-1"), "parent of overdue subtask flagged");
assert(!hosts.has("host-2"), "parent of open subtask not flagged");

assert(TASK_OVERDUE_LABEL === "Просрочено", "overdue label");
assert(
  TASK_HAS_OVERDUE_SUBTASK_LABEL === "Есть просроченная подзадача",
  "parent indicator label",
);

console.log("task-overdue.test.ts: ok");
