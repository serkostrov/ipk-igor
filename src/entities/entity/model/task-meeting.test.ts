/**
 * Separate meeting entity: create defaults, tab rules, save checks.
 * Run: npx --yes vite-node src/entities/entity/model/task-meeting.test.ts
 */

import {
  applyTaskMeetingInsertDefaults,
  canCreateFromTaskMeetingTab,
  finalizeTaskMeetingLinkedCreate,
  isMeetingEntity,
  isTaskMeetingTracker,
  taskMeetingSaveBlockReason,
  taskMeetingTabPresets,
} from "./task-meeting";
import { viewerMayEditProjectTaskRecord } from "./project-task-edit-policy";
import type { Entity, EntityField, EntityRecord, EntityTab } from "./types";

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

function record(values: Record<string, string>): EntityRecord {
  return {
    id: "rec-1",
    values,
    authUserId: null,
    createdBy: "auth-1",
    createdAt: null,
    schemaVersion: 1,
  };
}

const tracker = entity("Задачи", "Задачи", [
  field({ id: "name", name: "Название", type: "text", locked: true }),
  field({
    id: "setter",
    name: "Постановщик",
    type: "relation",
    relationEntityId: "entity-system-users",
  }),
  field({
    id: "assignee",
    name: "Исполнитель",
    type: "relation",
    relationEntityId: "entity-system-users",
  }),
]);

const meetings = entity("Встреча", "Встречи", [
  field({ id: "name", name: "Название", type: "text", locked: true }),
  field({
    id: "status",
    name: "Статус",
    type: "list",
    listOptions: [
      {
        id: "opt-planned",
        name: "Запланирована",
        color: "#000",
        parentOptionId: null,
      },
      {
        id: "opt-held",
        name: "Проведена",
        color: "#000",
        parentOptionId: null,
      },
    ],
  }),
  field({
    id: "organizer",
    name: "Организатор",
    type: "relation",
    relationEntityId: "entity-system-users",
  }),
  field({
    id: "participants",
    name: "Участники",
    type: "relation",
    relationEntityId: "entity-system-users",
    relationMultiple: true,
  }),
  field({
    id: "parent",
    name: "Родительская задача",
    type: "relation",
    relationEntityId: tracker.id,
  }),
  field({
    id: "start",
    name: "Начало",
    type: "datetime",
    datetimeWithTime: true,
  }),
  field({
    id: "end",
    name: "Окончание",
    type: "datetime",
    datetimeWithTime: true,
  }),
  field({ id: "outcomes", name: "Итоги", type: "textarea" }),
]);

const subtasks = entity("Подзадачи задачника", "Подзадачи задачника", [
  field({
    id: "sub-parent",
    name: "Задачи",
    type: "relation",
    relationEntityId: tracker.id,
  }),
  field({
    id: "sub-source",
    name: "Встреча-источник",
    type: "relation",
    relationEntityId: meetings.id,
  }),
]);

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

const meeting = record({
  organizer: "user-org",
  parent: "task-1",
  start: "2026-12-21T10:00",
  end: "2026-12-21T11:00",
  status: "opt-planned",
});

assert(isTaskMeetingTracker(tracker), "general tracker is detected");
assert(isMeetingEntity(meetings), "meeting entity is detected");
assert(!isMeetingEntity(tracker), "tracker is not a meeting entity");

const defaults = applyTaskMeetingInsertDefaults(meetings, {});
assert(defaults.status === "opt-planned", "meeting insert sets planned status");

const meetingsTab: Pick<EntityTab, "name"> = { name: "Встречи" };
assert(
  canCreateFromTaskMeetingTab({
    hostEntity: tracker,
    hostRecord: record({ setter: "user-setter" }),
    tab: meetingsTab,
  }),
  "task card can create a meeting",
);

const presets = taskMeetingTabPresets({
  hostEntity: tracker,
  hostRecord: record({ setter: "user-setter", assignee: "user-assignee" }),
  tab: meetingsTab,
  linkedEntity: meetings,
});
assert(presets.status === "opt-planned", "meeting tab presets planned status");
assert(
  presets.participants?.includes("user-setter") &&
    presets.participants.includes("user-assignee"),
  "meeting from a task keeps the task team among participants",
);

const subtaskValues = finalizeTaskMeetingLinkedCreate({
  hostEntity: meetings,
  hostRecord: meeting,
  tab: { name: "Подзадачи по итогам" },
  linkedEntity: subtasks,
  values: { "sub-parent": "rec-1", "sub-source": "rec-1" },
});
assert(
  subtaskValues["sub-parent"] === "task-1",
  "follow-up subtask uses the parent task, not the meeting",
);

assert(
  taskMeetingSaveBlockReason(meetings, {
    start: "2026-12-21T12:00",
    end: "2026-12-21T11:00",
  }) != null,
  "end before start is rejected",
);
assert(
  taskMeetingSaveBlockReason(meetings, {
    start: "2026-12-21T23:50",
    end: "2026-12-21",
  }) == null,
  "date-only end on the same day is allowed",
);
assert(
  taskMeetingSaveBlockReason(meetings, {
    status: "opt-held",
    outcomes: "<p></p>",
  }) != null,
  "held meeting requires outcomes",
);
assert(
  taskMeetingSaveBlockReason(meetings, {
    status: "opt-held",
    outcomes: "<p>Договорились</p>",
  }) == null,
  "held meeting with outcomes is accepted",
);
assert(
  taskMeetingSaveBlockReason(tracker, { status: "opt-held" }) == null,
  "task save is not blocked by meeting checks",
);

assert(
  viewerMayEditProjectTaskRecord(meetings, meeting, {
    currentUserRecordId: "user-org",
  }),
  "organizer may edit a meeting",
);
assert(
  !viewerMayEditProjectTaskRecord(meetings, meeting, {
    currentUserRecordId: "user-setter",
  }),
  "task setter does not edit a meeting unless they are the organizer",
);

console.log("task-meeting tests passed");
