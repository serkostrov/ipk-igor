import {
  DEFAULT_DEPARTMENT_STAGE_CODES,
  DEFAULT_DURATIONS,
  MILESTONE_WAIT_BUSINESS_DAYS,
  SCHEDULE_DEPARTMENTS,
  SCHEDULE_DOCUMENT_TYPE_REFS,
  SCHEDULE_KIT_REFS,
  SCHEDULE_STAGES,
  SCHEDULE_STAGE_TEMPLATES,
  SCHEDULE_TASK_TYPES,
  type ScheduleDocumentTypeRef,
  type ScheduleKitRef,
  type ScheduleStageTemplate,
  type ScheduleStageTemplateStep,
  type ScheduleTaskType,
} from "./catalog";
import {
  cloneTemplateSheets,
  type ScheduleTemplateSheet,
} from "./template-catalog";

export type ScheduleDepartmentConfig = {
  code: string;
  name: string;
  aliases: string[];
  stageCode?: string;
};

export type ScheduleStageConfig = {
  code: string;
  name: string;
  order: number;
};

export type ScheduleSettingsConfig = {
  departments: ScheduleDepartmentConfig[];
  documentTypes: ScheduleDocumentTypeRef[];
  kits: ScheduleKitRef[];
  stages: ScheduleStageConfig[];
  stageTemplates: ScheduleStageTemplate[];
  defaultDurations: Record<ScheduleTaskType, number>;
  rdToPdLagBusinessDays: number;
  milestoneWaitBusinessDays: number;
  templateSheets: ScheduleTemplateSheet[];
};

function cloneStep(step: ScheduleStageTemplateStep): ScheduleStageTemplateStep {
  return {
    code: step.code,
    name: step.name,
    taskTypes: [...step.taskTypes],
    documentTypes: [...step.documentTypes],
    namePatterns: [...step.namePatterns],
  };
}

function cloneTemplate(template: ScheduleStageTemplate): ScheduleStageTemplate {
  return {
    code: template.code,
    name: template.name,
    kind: template.kind,
    steps: template.steps.map(cloneStep),
  };
}

export function blankScheduleSettings(): ScheduleSettingsConfig {
  return {
    departments: SCHEDULE_DEPARTMENTS.map((dept) => ({
      code: dept.code,
      name: dept.name,
      aliases: [...dept.aliases],
      stageCode: DEFAULT_DEPARTMENT_STAGE_CODES[dept.code],
    })),
    documentTypes: SCHEDULE_DOCUMENT_TYPE_REFS.map((item) => ({
      code: item.code,
      name: item.name,
      aliases: [...item.aliases],
    })),
    kits: SCHEDULE_KIT_REFS.map((item) => ({
      code: item.code,
      name: item.name,
    })),
    stages: SCHEDULE_STAGES.map((stage) => ({
      code: stage.code,
      name: stage.name,
      order: stage.order,
    })),
    stageTemplates: SCHEDULE_STAGE_TEMPLATES.map(cloneTemplate),
    defaultDurations: { ...DEFAULT_DURATIONS },
    rdToPdLagBusinessDays: 0,
    milestoneWaitBusinessDays: MILESTONE_WAIT_BUSINESS_DAYS,
    templateSheets: cloneTemplateSheets(),
  };
}

function normalizeTemplateSheets(
  value: unknown,
): ScheduleTemplateSheet[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const departmentCode = String(
        row.departmentCode ?? row.department ?? "",
      ).trim();
      const sheet = String(row.sheet ?? departmentCode).trim();
      if (!departmentCode || !sheet) return null;
      const tasks = asStringList(row.tasks).filter(
        (task) => !task.toLocaleLowerCase("ru").includes("только в ткп"),
      );
      if (tasks.length === 0) return null;
      return {
        sheet,
        departmentCode,
        tasks,
        kits: asStringList(row.kits),
        sections: asStringList(row.sections),
      } satisfies ScheduleTemplateSheet;
    })
    .filter((item): item is ScheduleTemplateSheet => item != null);
  return rows.length > 0 ? rows : null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item).trim()).filter(Boolean);
}

function normalizeDepartments(
  value: unknown,
): ScheduleDepartmentConfig[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const code = String(row.code ?? "").trim();
      if (!code) return null;
      const stageCode =
        String(row.stageCode ?? "").trim() ||
        DEFAULT_DEPARTMENT_STAGE_CODES[code] ||
        "";
      return {
        code,
        name: String(row.name ?? code).trim() || code,
        aliases: asStringList(row.aliases).length
          ? asStringList(row.aliases)
          : [code],
        ...(stageCode ? { stageCode } : {}),
      };
    })
    .filter((item): item is ScheduleDepartmentConfig => item != null);
  return rows.length > 0 ? rows : null;
}

function normalizeDocumentTypes(
  value: unknown,
): ScheduleDocumentTypeRef[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value
    .map((item) => {
      if (typeof item === "string") {
        const code = item.trim();
        return code ? { code, name: code, aliases: [code] } : null;
      }
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const code = String(row.code ?? "").trim();
      if (!code) return null;
      return {
        code,
        name: String(row.name ?? code).trim() || code,
        aliases: asStringList(row.aliases).length
          ? asStringList(row.aliases)
          : [code],
      };
    })
    .filter(
      (item): item is { code: string; name: string; aliases: string[] } =>
        item != null,
    );
  return rows.length > 0 ? rows : null;
}

function normalizeKits(value: unknown): ScheduleKitRef[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value
    .map((item) => {
      if (typeof item === "string") {
        const code = item.trim();
        return code ? { code, name: code } : null;
      }
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const code = String(row.code ?? "").trim();
      if (!code) return null;
      return {
        code,
        name: String(row.name ?? code).trim() || code,
      };
    })
    .filter((item): item is ScheduleKitRef => item != null);
  return rows.length > 0 ? rows : null;
}

function normalizeStages(value: unknown): ScheduleStageConfig[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const code = String(row.code ?? "").trim();
      if (!code) return null;
      return {
        code,
        name: String(row.name ?? code).trim() || code,
        order: Number(row.order ?? 0) || 0,
      };
    })
    .filter((item): item is ScheduleStageConfig => item != null)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "ru"));
  return rows.length > 0 ? rows : null;
}

function normalizeStep(value: unknown): ScheduleStageTemplateStep | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const code = String(row.code ?? "").trim();
  const name = String(row.name ?? code).trim();
  if (!code || !name) return null;
  return {
    code,
    name,
    taskTypes: asStringList(row.taskTypes),
    documentTypes: asStringList(row.documentTypes),
    namePatterns: asStringList(row.namePatterns),
  };
}

function normalizeTemplates(value: unknown): ScheduleStageTemplate[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows = value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const code = String(row.code ?? "").trim();
      if (!code) return null;
      const kind = row.kind === "assignment" ? "assignment" : "document";
      const steps = Array.isArray(row.steps)
        ? row.steps
            .map(normalizeStep)
            .filter((step): step is ScheduleStageTemplateStep => step != null)
        : [];
      if (steps.length === 0) return null;
      return {
        code,
        name: String(row.name ?? code).trim() || code,
        kind,
        steps,
      } satisfies ScheduleStageTemplate;
    })
    .filter((item): item is ScheduleStageTemplate => item != null);
  return rows.length > 0 ? rows : null;
}

export function normalizeScheduleSettings(
  raw: unknown,
): ScheduleSettingsConfig {
  const base = blankScheduleSettings();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Record<string, unknown>;

  base.departments =
    normalizeDepartments(value.departments) ?? base.departments;
  base.documentTypes =
    normalizeDocumentTypes(value.documentTypes) ?? base.documentTypes;
  base.kits = normalizeKits(value.kits) ?? base.kits;
  base.stages = normalizeStages(value.stages) ?? base.stages;
  base.stageTemplates =
    normalizeTemplates(value.stageTemplates) ?? base.stageTemplates;

  if (value.defaultDurations && typeof value.defaultDurations === "object") {
    const durations = value.defaultDurations as Record<string, unknown>;
    for (const type of SCHEDULE_TASK_TYPES) {
      const days = Number(durations[type]);
      if (Number.isFinite(days) && days >= 1) {
        base.defaultDurations[type] = Math.floor(days);
      }
    }
  }

  const rdLag = Number(value.rdToPdLagBusinessDays);
  if (Number.isFinite(rdLag)) {
    base.rdToPdLagBusinessDays = Math.trunc(rdLag);
  }
  const wait = Number(value.milestoneWaitBusinessDays);
  if (Number.isFinite(wait) && wait >= 1) {
    base.milestoneWaitBusinessDays = Math.floor(wait);
  }

  base.templateSheets =
    normalizeTemplateSheets(value.templateSheets) ?? base.templateSheets;

  return base;
}

export function validateScheduleSettingsDraft(
  config: ScheduleSettingsConfig,
): string[] {
  const issues: string[] = [];
  const deptCodes = new Set<string>();
  for (const dept of config.departments) {
    const code = dept.code.trim();
    if (!code) issues.push("У отдела должен быть код");
    else if (deptCodes.has(code))
      issues.push(`Повторяется код отдела «${code}»`);
    else deptCodes.add(code);
  }
  if (config.departments.length === 0) issues.push("Нужен хотя бы один отдел");

  const docCodes = new Set<string>();
  for (const item of config.documentTypes) {
    const code = item.code.trim();
    if (!code) issues.push("У типа документа должен быть код");
    else if (docCodes.has(code)) {
      issues.push(`Повторяется тип документа «${code}»`);
    } else docCodes.add(code);
  }
  if (config.documentTypes.length === 0) {
    issues.push("Нужен хотя бы один тип документа");
  }

  const kitCodes = new Set<string>();
  for (const item of config.kits) {
    const code = item.code.trim();
    if (!code) issues.push("У комплекта должен быть код");
    else if (kitCodes.has(code)) issues.push(`Повторяется комплект «${code}»`);
    else kitCodes.add(code);
  }

  const stageCodes = new Set<string>();
  for (const stage of config.stages) {
    const code = stage.code.trim();
    if (!code) issues.push("У этапа должен быть код");
    else if (stageCodes.has(code)) issues.push(`Повторяется этап «${code}»`);
    else stageCodes.add(code);
  }

  for (const template of config.stageTemplates) {
    if (template.steps.length < 2) {
      issues.push(`В шаблоне «${template.name}» нужно минимум два шага`);
    }
  }

  const templateTaskCount = config.templateSheets.reduce(
    (sum, sheet) => sum + sheet.tasks.filter((task) => task.trim()).length,
    0,
  );
  if (templateTaskCount === 0) {
    issues.push("В шаблоне графика нужна хотя бы одна задача");
  }

  return issues;
}
