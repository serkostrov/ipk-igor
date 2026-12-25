/**
 * Acceptance scenario from the overdue feature brief:
 * - one overdue task
 * - one overdue subtask under a parent with a still-valid deadline
 * Check: both overdue, both sort first in their lists, parent not overdue
 * but flagged as having an overdue subtask.
 *
 * Run: npx --yes vite-node src/entities/entity/model/task-overdue.acceptance.test.ts
 */

import type { Entity, EntityField, EntityRecord } from "./types";
import {
  hostIdsWithOverdueSubtasks,
  isTaskRecordOverdue,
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

function record(id: string, values: Record<string, string>): EntityRecord {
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

const today = "2026-12-22";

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

const tracker = entity("Задачи", "Задачи", [
  field({ id: "title", name: "Название", type: "text" }),
  statusField,
  deadlineField,
]);

const subtasks = entity("Подзадачи задачника", "Подзадачи задачника", [
  field({ id: "title", name: "Название", type: "text" }),
  statusField,
  deadlineField,
  field({
    id: "parent",
    name: "Задачи",
    type: "relation",
    relationEntityId: tracker.id,
  }),
]);

// Acceptance fixtures
const overdueTask = record("task-overdue", {
  title: "Просроченная задача",
  status: "opt-work",
  deadline: "2026-12-20",
});

const parentWithValidDeadline = record("task-parent", {
  title: "Родитель с действующим сроком",
  status: "opt-work",
  deadline: "2026-12-30",
});

const otherOpenTask = record("task-other", {
  title: "Обычная задача",
  status: "opt-work",
  deadline: "2026-12-28",
});

const overdueSubtask = record("sub-overdue", {
  title: "Просроченная подзадача",
  status: "opt-work",
  deadline: "2026-12-18",
  parent: parentWithValidDeadline.id,
});

const otherSubtask = record("sub-other", {
  title: "Обычная подзадача",
  status: "opt-work",
  deadline: "2026-12-29",
  parent: parentWithValidDeadline.id,
});

const opts = { today };

assert(
  isTaskRecordOverdue(tracker, overdueTask, opts),
  "overdue task is overdue",
);
assert(
  !isTaskRecordOverdue(tracker, parentWithValidDeadline, opts),
  "parent with future deadline is NOT overdue",
);
assert(
  isTaskRecordOverdue(subtasks, overdueSubtask, opts),
  "overdue subtask is overdue",
);

const sortedTasks = sortTaskRecordsByOverdue(
  tracker,
  [otherOpenTask, parentWithValidDeadline, overdueTask],
  opts,
);
assert(
  sortedTasks[0]?.id === overdueTask.id,
  "overdue task is first in task list",
);

const sortedSubs = sortTaskRecordsByOverdue(
  subtasks,
  [otherSubtask, overdueSubtask],
  opts,
);
assert(
  sortedSubs[0]?.id === overdueSubtask.id,
  "overdue subtask is first in subtask list",
);

const hosts = hostIdsWithOverdueSubtasks(
  { entity: subtasks, parentLinkFieldId: "parent" },
  [overdueSubtask, otherSubtask],
  opts,
);
assert(
  hosts.has(parentWithValidDeadline.id),
  "parent flagged as having overdue subtask",
);
assert(
  !isTaskRecordOverdue(tracker, parentWithValidDeadline, opts),
  "parent itself stays not overdue",
);

console.log("acceptance OK");
console.log(
  `- ${overdueTask.values.title}: ${TASK_OVERDUE_LABEL}, first in list`,
);
console.log(
  `- ${overdueSubtask.values.title}: ${TASK_OVERDUE_LABEL}, first in sublist`,
);
console.log(
  `- ${parentWithValidDeadline.values.title}: not overdue, chip «${TASK_HAS_OVERDUE_SUBTASK_LABEL}»`,
);
console.log(
  "- notifications: once-only via task_overdue_events (requires applied migration + cron/trigger)",
);
