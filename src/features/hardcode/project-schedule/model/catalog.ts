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

export type ScheduleDepartmentCode = string;

export type ScheduleDepartmentRef = {
  code: string;
  name: string;
  aliases: readonly string[];
  stageCode?: string;
};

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

export function scheduleLinkRuleLabel(
  ruleCode: string | null | undefined,
): string {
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

export type ScheduleDocumentType = string;

export type ScheduleDocumentTypeRef = {
  code: string;
  name: string;
  aliases: string[];
};

export const SCHEDULE_DOCUMENT_TYPE_REFS: ScheduleDocumentTypeRef[] =
  SCHEDULE_DOCUMENT_TYPES.map((code) => ({
    code,
    name: code,
    aliases: [code],
  }));

/** Комплекты и разделы из ТЗ §5.3 (перечень по файлу задач). */
export const SCHEDULE_KITS = [
  "СИД",
  "ПЗ",
  "ОСК",
  "ИИ",
  "ТХ",
  "ТР",
  "ТК",
  "ТИ",
  "АТХ",
  "ИОС",
  "АК",
  "АОВ",
  "АПТ",
  "ПС",
  "СС",
  "ГГС",
  "СКС",
  "НСС",
  "СКУД",
  "СВН",
  "ОС",
  "МПБ",
  "ЭМ",
  "ЭН",
  "ЭС",
  "ЭО",
  "ЭГ",
  "АР",
  "КЖ",
  "КМ",
  "АС",
  "КР",
  "НК",
  "ВК",
  "НВК",
  "ПТ",
  "ОВ",
  "ТС",
  "ГП",
  "ПЗУ",
  "СД",
] as const;

export type ScheduleKitRef = {
  code: string;
  name: string;
};

export const SCHEDULE_KIT_REFS: ScheduleKitRef[] = SCHEDULE_KITS.map(
  (code) => ({
    code,
    name: code,
  }),
);

export type ScheduleStageTemplateStep = {
  code: string;
  name: string;
  taskTypes: string[];
  documentTypes: string[];
  namePatterns: string[];
};

export type ScheduleStageTemplate = {
  code: string;
  name: string;
  kind: "document" | "assignment";
  steps: ScheduleStageTemplateStep[];
};

const RD_TEMPLATE_STEPS: ScheduleStageTemplateStep[] = [
  {
    code: "id_request",
    name: "Запрос ИД",
    taskTypes: ["organizational"],
    documentTypes: [],
    namePatterns: ["запрос"],
  },
  {
    code: "ppo",
    name: "ППО",
    taskTypes: [],
    documentTypes: ["ППО"],
    namePatterns: ["ппо"],
  },
  {
    code: "otr",
    name: "ОТР",
    taskTypes: [],
    documentTypes: ["ОТР"],
    namePatterns: [],
  },
  {
    code: "rd",
    name: "РД",
    taskTypes: ["documentation"],
    documentTypes: ["РД"],
    namePatterns: [],
  },
  {
    code: "nk",
    name: "НК",
    taskTypes: ["normocontrol"],
    documentTypes: [],
    namePatterns: ["нормоконтроль"],
  },
  {
    code: "remarks",
    name: "Отработка замечаний",
    taskTypes: ["remarks"],
    documentTypes: [],
    namePatterns: ["отработка замечан"],
  },
];

export const SCHEDULE_STAGE_TEMPLATES: ScheduleStageTemplate[] = [
  {
    code: "rd",
    name: "РД-шаблон",
    kind: "document",
    steps: RD_TEMPLATE_STEPS,
  },
  {
    code: "pd",
    name: "ПД-шаблон",
    kind: "document",
    steps: [
      RD_TEMPLATE_STEPS[0]!,
      RD_TEMPLATE_STEPS[1]!,
      RD_TEMPLATE_STEPS[2]!,
      {
        code: "pd",
        name: "ПД",
        taskTypes: ["documentation"],
        documentTypes: ["ПД"],
        namePatterns: [],
      },
      RD_TEMPLATE_STEPS[4]!,
      RD_TEMPLATE_STEPS[5]!,
    ],
  },
  {
    code: "assignment",
    name: "Задание-шаблон",
    kind: "assignment",
    steps: [
      {
        code: "issue",
        name: "Выдача",
        taskTypes: ["assignment"],
        documentTypes: ["Задание"],
        namePatterns: ["подготовка задания"],
      },
      {
        code: "accept",
        name: "Приём",
        taskTypes: [],
        documentTypes: [],
        namePatterns: [],
      },
      {
        code: "start",
        name: "Старт работ смежника",
        taskTypes: [],
        documentTypes: [],
        namePatterns: [],
      },
    ],
  },
];

export const DEFAULT_DEPARTMENT_STAGE_CODES: Record<string, string> = {
  ГИП: "survey",
  ТХО: "technology",
  МРО: "equipment",
  АСО: "structures",
  ОАиС: "adjacent",
  ЭТО: "adjacent",
  ОВК: "adjacent",
  ООВиК: "adjacent",
  ГП: "genplan",
  СМО: "construction",
  "ТО(НК)": "control",
};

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

export type ScheduleStageCode = string;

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
  departments: readonly ScheduleDepartmentRef[] = SCHEDULE_DEPARTMENTS,
): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const compact = text.replace(/\s+/g, " ");
  for (const dept of departments) {
    if (dept.code === compact || dept.name === compact) return dept.code;
    if (dept.aliases.some((alias) => alias === compact)) return dept.code;
  }
  const lower = compact.toLocaleLowerCase("ru");
  for (const dept of departments) {
    if (
      dept.name.toLocaleLowerCase("ru") === lower ||
      dept.code.toLocaleLowerCase("ru") === lower ||
      dept.aliases.some((alias) => alias.toLocaleLowerCase("ru") === lower)
    ) {
      return dept.code;
    }
  }
  return null;
}

export function departmentDisplayName(
  code: string,
  departments: readonly ScheduleDepartmentRef[] = SCHEDULE_DEPARTMENTS,
): string {
  return departments.find((dept) => dept.code === code)?.name ?? code;
}

/** Resolve assignment target department from task name using dictionary aliases. */
export function resolveAssignmentTargetDepartment(
  name: string,
  departments: readonly ScheduleDepartmentRef[] = SCHEDULE_DEPARTMENTS,
): string | null {
  const text = name.trim();
  if (!text) return null;
  const ranked = departments
    .flatMap((dept) =>
      [dept.code, dept.name, ...dept.aliases].map((alias) => ({
        code: dept.code,
        alias: alias.trim(),
      })),
    )
    .filter((item) => item.alias.length > 0)
    .sort(
      (a, b) =>
        b.alias.length - a.alias.length || a.alias.localeCompare(b.alias, "ru"),
    );

  for (const item of ranked) {
    const escaped = item.alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`,
      "iu",
    );
    if (pattern.test(text)) return item.code;
  }
  return null;
}

export function matchKitCode(
  name: string,
  kits: readonly string[],
): string | null {
  const text = name.trim();
  if (!text) return null;
  const ranked = [
    ...new Set(kits.map((kit) => kit.trim()).filter(Boolean)),
  ].sort((a, b) => b.length - a.length || a.localeCompare(b, "ru"));
  for (const kit of ranked) {
    const escaped = kit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`,
      "iu",
    );
    if (pattern.test(text)) return kit;
  }
  return null;
}

export function resolveStageCode(input: {
  departmentCode: string | null | undefined;
  taskType: ScheduleTaskType;
  name: string;
  departments?: readonly ScheduleDepartmentRef[];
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
  if (dept === "ГИП") {
    if (/пз|спецраздел|сид|оск|комплект/.test(name)) return "summary";
    if (/экспертиз/.test(name)) return "control";
    return "survey";
  }
  const configured = input.departments?.find(
    (item) => item.code === dept,
  )?.stageCode;
  if (configured) return configured;
  return DEFAULT_DEPARTMENT_STAGE_CODES[dept] ?? "adjacent";
}
