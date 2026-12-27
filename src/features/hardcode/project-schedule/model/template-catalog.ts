import { DEPARTMENT_TASKS_FIXTURE } from "./fixtures/department-tasks";

export type ScheduleTemplateSheet = {
  sheet: string;
  departmentCode: string;
  tasks: string[];
  kits: string[];
  sections: string[];
};

export const DEFAULT_SCHEDULE_TEMPLATE_SHEETS: ScheduleTemplateSheet[] =
  DEPARTMENT_TASKS_FIXTURE.map((sheet) => ({
    sheet: sheet.sheet,
    departmentCode: sheet.department ?? sheet.sheet,
    tasks: [...sheet.tasks],
    kits: [...sheet.kits],
    sections: [...sheet.sections],
  }));

export function cloneTemplateSheets(
  sheets: readonly ScheduleTemplateSheet[] = DEFAULT_SCHEDULE_TEMPLATE_SHEETS,
): ScheduleTemplateSheet[] {
  return sheets.map((sheet) => ({
    sheet: sheet.sheet,
    departmentCode: sheet.departmentCode,
    tasks: [...sheet.tasks],
    kits: [...sheet.kits],
    sections: [...sheet.sections],
  }));
}

export function templateTaskKey(
  departmentCode: string,
  name: string,
  index: number,
): string {
  return `${departmentCode}::${index}::${name}`;
}
