/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/wizard-prefill.test.ts
 */
import { blankScheduleSettings } from "./settings";
import { templateTaskKey } from "./template-catalog";
import type { ScheduleSlice, ScheduleSliceWorkItem } from "./types";
import {
  buildScheduleWizardPrefill,
  type ScheduleWizardPrefillTask,
} from "./wizard-prefill";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function workItem(
  partial: Partial<ScheduleSliceWorkItem> &
    Pick<ScheduleSliceWorkItem, "id" | "name" | "row_order">,
): ScheduleSliceWorkItem {
  return {
    stage_id: "stage-db-1",
    task_start_date: "2026-12-28",
    task_due_date: "2026-12-29",
    planned_hours: null,
    department_id: "ГИП",
    department_name: "ГИП",
    status: "Не начата",
    status_color: null,
    is_done: false,
    completion_percent: 0,
    assignee_id: null,
    assignee_name: null,
    assignee_role: null,
    task_type: "other",
    document_type: "Прочее",
    kit_code: null,
    section_codes: [],
    is_milestone: false,
    duration_business_days: 3,
    early_start: null,
    early_finish: null,
    late_start: null,
    late_finish: null,
    total_float: null,
    is_critical: false,
    lock_reason: null,
    version: 1,
    stage_code: "project-stage-1",
    ...partial,
  };
}

function catalogTask(
  departmentCode: string,
  name: string,
  index: number,
): ScheduleWizardPrefillTask {
  return {
    sourceLine: name,
    departmentCode,
    departmentName: departmentCode,
    name,
    taskType: "other",
    documentType: "Прочее",
    kitCode: null,
    sectionCodes: [],
    durationBusinessDays: 5,
    isMilestone: false,
    confidence: 1,
    tempId: templateTaskKey(departmentCode, name, index),
    defaultDurationBusinessDays: 5,
  };
}

const settings = blankScheduleSettings();
const projectStages = [
  {
    id: "project-stage-1",
    name: "ИИ",
    startDate: null,
    endDate: null,
    order: 1,
  },
  {
    id: "project-stage-2",
    name: "ПССР",
    startDate: null,
    endDate: null,
    order: 2,
  },
];
const catalog = [
  catalogTask("ГИП", "Инженерно-геодезические изыскания", 0),
  catalogTask("ГИП", "Разработка ПССР ПЗ", 0),
  catalogTask("ТХО", "Запрос недостающих ИД", 0),
  catalogTask("ТХО", "Запрос недостающих ИД", 1),
];

const slice: ScheduleSlice = {
  project: {
    id: "project-1",
    title: "Проект",
    status: "Черновик",
    leadingDepartmentId: null,
    leadingDepartmentName: null,
  },
  stages: [
    {
      id: "stage-db-1",
      name: "ИИ",
      start_date: null,
      end_date: null,
      sort_order: 1,
    },
    {
      id: "stage-db-2",
      name: "ПССР",
      start_date: null,
      end_date: null,
      sort_order: 2,
    },
  ],
  workItems: [
    workItem({
      id: "w1",
      name: "Инженерно-геодезические изыскания",
      row_order: 0,
      duration_business_days: 10,
      task_start_date: "2026-12-28",
      stage_code: "project-stage-1",
    }),
    workItem({
      id: "w2",
      name: "Запрос недостающих ИД",
      row_order: 1,
      department_id: "ТХО",
      department_name: "ТХО",
      duration_business_days: 3,
      task_start_date: "2027-01-11",
      stage_id: "stage-db-2",
      stage_code: null,
    }),
    workItem({
      id: "w3",
      name: "Запрос недостающих ИД",
      row_order: 2,
      department_id: "ТХО",
      department_name: "ТХО",
      duration_business_days: 3,
      task_start_date: "2027-01-28",
      stage_id: "stage-db-2",
      stage_code: "project-stage-2",
    }),
    workItem({
      id: "w4",
      name: "Своя задача",
      row_order: 3,
      department_id: "ГИП",
      department_name: "ГИП",
      duration_business_days: 4,
      task_start_date: "2027-02-04",
      stage_code: "project-stage-2",
      stage_id: "stage-db-2",
    }),
  ],
  dependencies: [
    {
      id: "d1",
      predecessor_work_item_id: "w1",
      successor_work_item_id: "w2",
      dependency_type: "finish_to_start",
      lag_business_days: 2,
      source: "auto_rule",
      rule_code: "row_order",
    },
    {
      id: "d2",
      predecessor_work_item_id: "w2",
      successor_work_item_id: "w3",
      dependency_type: "start_to_start",
      lag_business_days: 0,
      source: "manual",
      rule_code: null,
    },
  ],
};

const prefill = buildScheduleWizardPrefill({
  slice,
  catalog,
  projectStages,
  settings,
});

assert(
  prefill.stageIds.join("|") === "project-stage-1|project-stage-2",
  "used project stages",
);
assert(
  prefill.departmentCodes.join("|") === "ГИП|ТХО",
  "departments in settings order",
);
assert(
  prefill.selectedIds[0] ===
    templateTaskKey("ГИП", "Инженерно-геодезические изыскания", 0),
  "first catalog task",
);
assert(
  prefill.selectedIds[1] === templateTaskKey("ТХО", "Запрос недостающих ИД", 0),
  "first duplicate occurrence",
);
assert(
  prefill.selectedIds[2] === templateTaskKey("ТХО", "Запрос недостающих ИД", 1),
  "second duplicate occurrence",
);
assert(prefill.extraTasks.length === 1, "unmatched task kept");
assert(prefill.extraTasks[0]?.name === "Своя задача", "extra task name");
assert(
  prefill.taskStages[templateTaskKey("ТХО", "Запрос недостающих ИД", 0)] ===
    "project-stage-2",
  "stage restored by slice stage name",
);
assert(
  prefill.durations[
    templateTaskKey("ГИП", "Инженерно-геодезические изыскания", 0)
  ] === 10,
  "saved duration",
);
assert(prefill.startDate === "2026-12-28", "earliest start date");
assert(prefill.links.length === 2, "links remapped");
assert(prefill.links[0]?.lagBusinessDays === 2, "link lag");
assert(prefill.links[1]?.dependencyType === "start_to_start", "link type");
assert(prefill.links[0]?.source === "auto_rule", "auto link source");

console.log("wizard-prefill.test.ts ok");
