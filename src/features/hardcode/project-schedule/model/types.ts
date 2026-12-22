import type {
  ScheduleDepartmentCode,
  ScheduleDocumentType,
  ScheduleStageCode,
  ScheduleTaskType,
} from "./catalog";

export type ScheduleImportRow = {
  sourceLine: string;
  departmentCode: ScheduleDepartmentCode | string;
  departmentName: string;
  name: string;
  taskType: ScheduleTaskType;
  documentType: ScheduleDocumentType;
  kitCode: string | null;
  sectionCodes: string[];
  stageCode?: ScheduleStageCode;
  durationBusinessDays?: number;
  isMilestone?: boolean;
  confidence: number;
};

export type ScheduleSliceWorkItem = {
  id: string;
  stage_id: string | null;
  name: string;
  task_start_date: string | null;
  task_due_date: string | null;
  row_order: number;
  planned_hours: number | null;
  department_id: string | null;
  department_name: string | null;
  status: string;
  status_color: string | null;
  is_done: boolean;
  completion_percent: number;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_role: string | null;
  task_type: string | null;
  document_type: string | null;
  kit_code: string | null;
  section_codes: string[] | null;
  is_milestone: boolean;
  duration_business_days: number | null;
  early_start: string | null;
  early_finish: string | null;
  late_start: string | null;
  late_finish: string | null;
  total_float: number | null;
  is_critical: boolean;
  lock_reason: string | null;
  version: number;
  stage_code: string | null;
};

export type ScheduleSliceDependency = {
  id: string;
  predecessor_work_item_id: string;
  successor_work_item_id: string;
  dependency_type: string;
  lag_business_days: number;
  source: "auto_rule" | "manual" | string;
  rule_code: string | null;
};

export type ScheduleSliceStage = {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  sort_order: number;
};

export type ScheduleSlice = {
  project: {
    id: string;
    title: string;
    status: string;
    leadingDepartmentId: string | null;
    leadingDepartmentName: string | null;
  };
  stages: ScheduleSliceStage[];
  workItems: ScheduleSliceWorkItem[];
  dependencies: ScheduleSliceDependency[];
};
