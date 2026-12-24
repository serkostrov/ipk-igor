import * as XLSX from "xlsx";
import {
  departmentDisplayName,
  normalizeDepartmentCode,
  resolveStageCode,
} from "./catalog";
import { classifyScheduleTaskName } from "./classify";
import {
  blankScheduleSettings,
  type ScheduleSettingsConfig,
} from "./settings";
import type { ScheduleTemplateSheet } from "./template-catalog";
import type { ScheduleImportRow } from "./types";

export type ParsedDepartmentBlock = {
  departmentRaw: string;
  departmentCode: string;
  departmentName: string;
  tasks: string[];
  kits: string[];
  sections: string[];
  unknownDepartment: boolean;
};

function parseDepartmentHeader(value: string): string {
  return value.replace(/^Отдел\s+/i, "").trim();
}

function settingsOrDefault(
  settings?: ScheduleSettingsConfig,
): ScheduleSettingsConfig {
  return settings ?? blankScheduleSettings();
}

/** Parse sheet-like rows: «Отдел …» → tasks → Комплекты/Разделы. */
export function parseDepartmentTaskBlocks(
  lines: readonly (readonly (string | number | null | undefined)[])[],
  settings?: ScheduleSettingsConfig,
): ParsedDepartmentBlock[] {
  const config = settingsOrDefault(settings);
  const blocks: ParsedDepartmentBlock[] = [];
  let current: ParsedDepartmentBlock | null = null;

  const pushCurrent = () => {
    if (current && current.tasks.length > 0) blocks.push(current);
    current = null;
  };

  for (const row of lines) {
    const cells = row.map((cell) =>
      cell == null ? "" : String(cell).trim(),
    );
    const head = cells[0] ?? "";
    if (!head) continue;

    // Avoid `\b`: JS word-boundary is ASCII-only and breaks on Cyrillic «Отдел».
    if (/^отдел(?:\s|$)/i.test(head)) {
      pushCurrent();
      const raw = parseDepartmentHeader(head);
      const code = normalizeDepartmentCode(raw, config.departments) ?? raw;
      current = {
        departmentRaw: raw,
        departmentCode: code,
        departmentName: departmentDisplayName(code, config.departments) || raw,
        tasks: [],
        kits: [],
        sections: [],
        unknownDepartment:
          normalizeDepartmentCode(raw, config.departments) == null,
      };
      continue;
    }

    if (!current) continue;

    if (/^комплекты\s*:?/i.test(head)) {
      current.kits = cells.slice(1).filter(Boolean);
      continue;
    }
    if (/^разделы\s*:?/i.test(head)) {
      current.sections = cells.slice(1).filter(Boolean);
      continue;
    }

    const note = cells[1] ?? "";
    if (note.toLocaleLowerCase("ru").includes("только в ткп")) {
      continue;
    }
    current.tasks.push(head);
  }
  pushCurrent();
  return blocks;
}

export function templateSheetsToBlocks(
  sheets: readonly ScheduleTemplateSheet[],
  settings?: ScheduleSettingsConfig,
): ParsedDepartmentBlock[] {
  const config = settingsOrDefault(settings);
  return sheets
    .map((sheet) => {
      const code =
        normalizeDepartmentCode(sheet.departmentCode, config.departments) ??
        sheet.departmentCode;
      const tasks = sheet.tasks
        .map((task) => task.trim())
        .filter(
          (task) =>
            task.length > 0 &&
            !task.toLocaleLowerCase("ru").includes("только в ткп"),
        );
      return {
        departmentRaw: sheet.departmentCode,
        departmentCode: code,
        departmentName: departmentDisplayName(code, config.departments) || code,
        tasks,
        kits: [...sheet.kits],
        sections: [...sheet.sections],
        unknownDepartment:
          normalizeDepartmentCode(sheet.departmentCode, config.departments) ==
          null,
      } satisfies ParsedDepartmentBlock;
    })
    .filter((block) => block.tasks.length > 0);
}

export function catalogRowsFromSettings(
  settings?: ScheduleSettingsConfig,
): ScheduleImportRow[] {
  const config = settingsOrDefault(settings);
  return blocksToImportRows(
    templateSheetsToBlocks(config.templateSheets, config),
    config,
  );
}

export function blocksToImportRows(
  blocks: readonly ParsedDepartmentBlock[],
  settings?: ScheduleSettingsConfig,
): ScheduleImportRow[] {
  const config = settingsOrDefault(settings);
  const catalogKits = config.kits.map((kit) => kit.code);
  const rows: ScheduleImportRow[] = [];
  for (const block of blocks) {
    for (const taskName of block.tasks) {
      const classified = classifyScheduleTaskName(taskName, {
        departmentKits: block.kits,
        departmentSections: block.sections,
        catalogKits,
      });
      const isMilestone = classified.isMilestone;
      const duration = isMilestone
        ? config.milestoneWaitBusinessDays
        : config.defaultDurations[classified.taskType];
      rows.push({
        sourceLine: taskName,
        departmentCode: block.departmentCode,
        departmentName: block.departmentName,
        name: taskName,
        taskType: classified.taskType,
        documentType: classified.documentType,
        kitCode: classified.kitCode,
        sectionCodes: [...block.sections],
        stageCode: resolveStageCode({
          departmentCode: block.departmentCode,
          taskType: classified.taskType,
          name: taskName,
          departments: config.departments,
        }),
        durationBusinessDays: duration,
        isMilestone,
        confidence: classified.confidence,
      });
    }
  }
  return rows;
}

export function parseDepartmentTasksCsv(
  text: string,
  settings?: ScheduleSettingsConfig,
): ScheduleImportRow[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.split(/;|\t|,/).map((cell) => cell.trim()));
  return blocksToImportRows(parseDepartmentTaskBlocks(lines, settings), settings);
}

export function parseDepartmentTasksXlsx(
  buffer: ArrayBuffer,
  settings?: ScheduleSettingsConfig,
): ScheduleImportRow[] {
  const config = settingsOrDefault(settings);
  const workbook = XLSX.read(buffer, { type: "array" });
  const allBlocks: ParsedDepartmentBlock[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
      header: 1,
      defval: null,
      raw: false,
    });
    const blocks = parseDepartmentTaskBlocks(rows, config);
    if (blocks.length === 0) {
      // Sheet named as department with plain task list
      const code =
        normalizeDepartmentCode(sheetName, config.departments) ??
        normalizeDepartmentCode(
          sheetName.replace(/^Отдел\s+/i, ""),
          config.departments,
        );
      const tasks: string[] = [];
      let kits: string[] = [];
      let sections: string[] = [];
      for (const row of rows) {
        const head = row[0] == null ? "" : String(row[0]).trim();
        if (!head) continue;
        if (/^отдел(?:\s|$)/i.test(head)) continue;
        if (/^комплекты\s*:?/i.test(head)) {
          kits = row
            .slice(1)
            .map((c) => (c == null ? "" : String(c).trim()))
            .filter(Boolean);
          continue;
        }
        if (/^разделы\s*:?/i.test(head)) {
          sections = row
            .slice(1)
            .map((c) => (c == null ? "" : String(c).trim()))
            .filter(Boolean);
          continue;
        }
        const note = row[1] == null ? "" : String(row[1]).trim();
        if (note.toLocaleLowerCase("ru").includes("только в ткп")) continue;
        tasks.push(head);
      }
      if (tasks.length > 0) {
        allBlocks.push({
          departmentRaw: sheetName,
          departmentCode: code ?? sheetName,
          departmentName: code
            ? departmentDisplayName(code, config.departments)
            : sheetName,
          tasks,
          kits,
          sections,
          unknownDepartment: code == null,
        });
      }
    } else {
      allBlocks.push(...blocks);
    }
  }
  return blocksToImportRows(allBlocks, config);
}

export function classificationRate(rows: readonly ScheduleImportRow[]): number {
  if (rows.length === 0) return 0;
  const known = rows.filter((row) => row.taskType !== "other").length;
  return known / rows.length;
}
