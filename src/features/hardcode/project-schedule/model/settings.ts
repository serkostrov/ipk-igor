import {
  DEFAULT_DURATIONS,
  MILESTONE_WAIT_BUSINESS_DAYS,
  SCHEDULE_DEPARTMENTS,
  SCHEDULE_STAGES,
  SCHEDULE_TASK_TYPES,
  type ScheduleTaskType,
} from "./catalog";

export type ScheduleDepartmentConfig = {
  code: string;
  name: string;
  aliases: string[];
};

export type ScheduleStageConfig = {
  code: string;
  name: string;
  order: number;
};

export type ScheduleSettingsConfig = {
  departments: ScheduleDepartmentConfig[];
  stages: ScheduleStageConfig[];
  defaultDurations: Record<ScheduleTaskType, number>;
  rdToPdLagBusinessDays: number;
  milestoneWaitBusinessDays: number;
};

export function blankScheduleSettings(): ScheduleSettingsConfig {
  return {
    departments: SCHEDULE_DEPARTMENTS.map((dept) => ({
      code: dept.code,
      name: dept.name,
      aliases: [...dept.aliases],
    })),
    stages: SCHEDULE_STAGES.map((stage) => ({
      code: stage.code,
      name: stage.name,
      order: stage.order,
    })),
    defaultDurations: { ...DEFAULT_DURATIONS },
    rdToPdLagBusinessDays: 0,
    milestoneWaitBusinessDays: MILESTONE_WAIT_BUSINESS_DAYS,
  };
}

export function normalizeScheduleSettings(
  raw: unknown,
): ScheduleSettingsConfig {
  const base = blankScheduleSettings();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Record<string, unknown>;

  if (Array.isArray(value.departments) && value.departments.length > 0) {
    base.departments = value.departments
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const row = item as Record<string, unknown>;
        const code = String(row.code ?? "").trim();
        if (!code) return null;
        return {
          code,
          name: String(row.name ?? code).trim() || code,
          aliases: Array.isArray(row.aliases)
            ? row.aliases.map((alias) => String(alias).trim()).filter(Boolean)
            : [code],
        };
      })
      .filter((item): item is ScheduleDepartmentConfig => item != null);
  }

  if (Array.isArray(value.stages) && value.stages.length > 0) {
    base.stages = value.stages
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
  }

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

  return base;
}
