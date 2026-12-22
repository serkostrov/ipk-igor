import * as XLSX from "xlsx";
import {
  DEFAULT_DURATIONS,
  MILESTONE_WAIT_BUSINESS_DAYS,
  normalizeDepartmentCode,
  resolveStageCode,
  SCHEDULE_DEPARTMENTS,
} from "./catalog";
import { classifyScheduleTaskName } from "./classify";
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

/** Parse sheet-like rows: «Отдел …» → tasks → Комплекты/Разделы. */
export function parseDepartmentTaskBlocks(
  lines: readonly (readonly (string | number | null | undefined)[])[],
): ParsedDepartmentBlock[] {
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
      const code = normalizeDepartmentCode(raw) ?? raw;
      current = {
        departmentRaw: raw,
        departmentCode: code,
        departmentName:
          SCHEDULE_DEPARTMENTS.find((d) => d.code === code)?.name ?? raw,
        tasks: [],
        kits: [],
        sections: [],
        unknownDepartment: normalizeDepartmentCode(raw) == null,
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

export function blocksToImportRows(
  blocks: readonly ParsedDepartmentBlock[],
): ScheduleImportRow[] {
  const rows: ScheduleImportRow[] = [];
  for (const block of blocks) {
    for (const taskName of block.tasks) {
      const classified = classifyScheduleTaskName(taskName, {
        departmentKits: block.kits,
        departmentSections: block.sections,
      });
      const isMilestone = classified.isMilestone;
      const duration = isMilestone
        ? MILESTONE_WAIT_BUSINESS_DAYS
        : DEFAULT_DURATIONS[classified.taskType];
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
        }),
        durationBusinessDays: duration,
        isMilestone,
        confidence: classified.confidence,
      });
    }
  }
  return rows;
}

export function parseDepartmentTasksCsv(text: string): ScheduleImportRow[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.split(/;|\t|,/).map((cell) => cell.trim()));
  return blocksToImportRows(parseDepartmentTaskBlocks(lines));
}

export function parseDepartmentTasksXlsx(buffer: ArrayBuffer): ScheduleImportRow[] {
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
    const blocks = parseDepartmentTaskBlocks(rows);
    if (blocks.length === 0) {
      // Sheet named as department with plain task list
      const code =
        normalizeDepartmentCode(sheetName) ??
        normalizeDepartmentCode(sheetName.replace(/^Отдел\s+/i, ""));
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
          departmentName:
            SCHEDULE_DEPARTMENTS.find((d) => d.code === code)?.name ??
            sheetName,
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
  return blocksToImportRows(allBlocks);
}

export function classificationRate(rows: readonly ScheduleImportRow[]): number {
  if (rows.length === 0) return 0;
  const known = rows.filter((row) => row.taskType !== "other").length;
  return known / rows.length;
}
