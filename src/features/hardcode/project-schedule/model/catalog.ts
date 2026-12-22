/** Dictionaries for project schedule import / generation (ТЗ §5.2–5.3). */

export const SCHEDULE_DEPARTMENTS = [
  { code: "ГИП", name: "ГИП", aliases: ["ГИП"] },
  { code: "ТХО", name: "ТХО", aliases: ["ТХО"] },
  { code: "МРО", name: "МРО", aliases: ["МРО"] },
  { code: "ОАиС", name: "ОАиС", aliases: ["ОАиС"] },
  { code: "ЭТО", name: "ЭТО", aliases: ["ЭТО"] },
  { code: "АСО", name: "АСО", aliases: ["АСО"] },
  { code: "ОВК", name: "ОВК", aliases: ["ОВК", "ОВиК"] },
  { code: "ООВиК", name: "ООВиК", aliases: ["ООВиК"] },
  { code: "ГП", name: "ГП", aliases: ["ГП", "ОГП"] },
  { code: "СМО", name: "СМО", aliases: ["СМО"] },
  { code: "ТО(НК)", name: "ТО(НК)", aliases: ["ТО(НК)", "ТО (НК)", "НК"] },
] as const;

export type ScheduleDepartmentCode =
  (typeof SCHEDULE_DEPARTMENTS)[number]["code"];

export const SCHEDULE_TASK_TYPES = [
  "organizational",
  "survey",
  "design_study",
  "customer_approval",
  "assignment",
  "documentation",
  "normocontrol",
  "remarks",
  "expertise",
  "other",
] as const;

export type ScheduleTaskType = (typeof SCHEDULE_TASK_TYPES)[number];

export const SCHEDULE_TASK_TYPE_LABELS: Record<ScheduleTaskType, string> = {
  organizational: "Организационная",
  survey: "Изыскания/обследование",
  design_study: "Проектная проработка",
  customer_approval: "Согласование с заказчиком",
  assignment: "Задание смежнику",
  documentation: "Документация",
  normocontrol: "Нормоконтроль",
  remarks: "Отработка замечаний",
  expertise: "Экспертиза",
  other: "Прочее",
};

/** Human-readable names for auto-link rule codes (ТЗ §rules 1–9). */
export const SCHEDULE_LINK_RULE_LABELS: Record<string, string> = {
  rule_1: "Последовательность в отделе",
  rule_2: "Замечания → ПД",
  rule_3: "Задание → старт отдела",
  rule_4: "Согласование → задания",
  rule_5: "МРО/обследование → расчёт АСО",
  rule_6: "Задание на ГП → РД ГП",
  rule_7: "Замечания отделов → ПЗ ГИП",
  rule_8: "Замечания ГИП → экспертиза",
  rule_9: "Документация → нормоконтроль",
};

export function scheduleLinkRuleLabel(ruleCode: string | null | undefined): string {
  if (!ruleCode) return "автосвязь";
  return SCHEDULE_LINK_RULE_LABELS[ruleCode] ?? ruleCode;
}

export const SCHEDULE_DOCUMENT_TYPES = [
  "ППО",
  "ОТР",
  "РД",
  "ПД",
  "ПССР",
  "Задание",
  "НК",
  "Согласование",
  "Изыскания",
  "Экспертиза",
  "Прочее",
] as const;

export type ScheduleDocumentType = (typeof SCHEDULE_DOCUMENT_TYPES)[number];

export const SCHEDULE_STAGES = [
  { code: "survey", name: "ИД и изыскания", order: 1 },
  { code: "technology", name: "Технология и согласования", order: 2 },
  { code: "equipment", name: "Оборудование", order: 3 },
  { code: "structures", name: "Конструкции", order: 4 },
  { code: "adjacent", name: "Смежные разделы", order: 5 },
  { code: "genplan", name: "Генплан", order: 6 },
  { code: "construction", name: "Строительные решения", order: 7 },
  { code: "summary", name: "Сводный том", order: 8 },
  { code: "control", name: "Контроль и экспертиза", order: 9 },
] as const;

export type ScheduleStageCode = (typeof SCHEDULE_STAGES)[number]["code"];

export const DEFAULT_DURATIONS: Record<ScheduleTaskType, number> = {
  organizational: 3,
  survey: 10,
  design_study: 5,
  customer_approval: 5,
  assignment: 3,
  documentation: 15,
  normocontrol: 5,
  remarks: 5,
  expertise: 20,
  other: 5,
};

export const MILESTONE_WAIT_BUSINESS_DAYS = 5;

export function normalizeDepartmentCode(
  raw: string | null | undefined,
): ScheduleDepartmentCode | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const compact = text.replace(/\s+/g, " ");
  for (const dept of SCHEDULE_DEPARTMENTS) {
    if (dept.code === compact || dept.name === compact) return dept.code;
    if (dept.aliases.some((alias) => alias === compact)) return dept.code;
  }
  const lower = compact.toLocaleLowerCase("ru");
  for (const dept of SCHEDULE_DEPARTMENTS) {
    if (dept.aliases.some((alias) => alias.toLocaleLowerCase("ru") === lower)) {
      return dept.code;
    }
  }
  return null;
}

export function resolveStageCode(input: {
  departmentCode: string | null | undefined;
  taskType: ScheduleTaskType;
  name: string;
}): ScheduleStageCode {
  const name = input.name.toLocaleLowerCase("ru");
  const dept = input.departmentCode ?? "";
  if (
    input.taskType === "expertise" ||
    input.taskType === "normocontrol" ||
    input.taskType === "remarks" ||
    dept === "ТО(НК)"
  ) {
    return "control";
  }
  if (
    input.taskType === "organizational" ||
    input.taskType === "survey" ||
    /изыскан|обследован|ппо|запрос недостающих/.test(name)
  ) {
    return "survey";
  }
  if (dept === "ТХО") return "technology";
  if (dept === "МРО") return "equipment";
  if (dept === "АСО") return "structures";
  if (dept === "ОАиС" || dept === "ЭТО" || dept === "ОВК" || dept === "ООВиК") {
    return "adjacent";
  }
  if (dept === "ГП") return "genplan";
  if (dept === "СМО") return "construction";
  if (dept === "ГИП") {
    if (/пз|спецраздел|сид|оск|комплект/.test(name)) return "summary";
    if (/экспертиз/.test(name)) return "control";
    return "survey";
  }
  return "adjacent";
}
