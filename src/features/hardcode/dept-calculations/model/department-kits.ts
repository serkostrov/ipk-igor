/**
 * Kits offered on a department labor line come from the schedule template
 * sheet of that department — not from the full project kit catalog.
 */

import {
  normalizeDepartmentCode,
  type ScheduleDepartmentRef,
  type ScheduleKitRef,
} from "../../project-schedule/model/catalog";
import type { ScheduleTemplateSheet } from "../../project-schedule/model/template-catalog";

/** Catalog names that differ from the schedule department code. */
const CATALOG_DEPARTMENT_ALIASES: Record<string, string> = {
  то: "ТО(НК)",
  "отдел генеральных планов": "ГП",
  "генеральных планов": "ГП",
};

export type DepartmentKitScope = {
  matched: boolean;
  departmentCode: string | null;
  kits: ScheduleKitRef[];
};

function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function labelCandidates(label: string): string[] {
  const compact = label.trim().replace(/\s+/g, " ");
  if (!compact) return [];
  const stripped = compact.replace(/^отдел\s+/i, "").trim();
  return stripped && stripped !== compact ? [compact, stripped] : [compact];
}

function codeExists(
  code: string,
  departments: readonly ScheduleDepartmentRef[],
  sheets: readonly ScheduleTemplateSheet[],
): boolean {
  return (
    departments.some((dept) => dept.code === code) ||
    sheets.some((sheet) => sheet.departmentCode === code || sheet.sheet === code)
  );
}

export function matchScheduleDepartmentCode(
  departmentLabel: string,
  departments: readonly ScheduleDepartmentRef[],
  sheets: readonly ScheduleTemplateSheet[] = [],
): string | null {
  for (const candidate of labelCandidates(departmentLabel)) {
    const direct = normalizeDepartmentCode(candidate, departments);
    if (direct) return direct;
    const alias = CATALOG_DEPARTMENT_ALIASES[normalizeLabel(candidate)];
    if (alias && codeExists(alias, departments, sheets)) return alias;
  }
  const wanted = new Set(labelCandidates(departmentLabel).map(normalizeLabel));
  for (const sheet of sheets) {
    if (
      wanted.has(normalizeLabel(sheet.departmentCode)) ||
      wanted.has(normalizeLabel(sheet.sheet))
    ) {
      return sheet.departmentCode;
    }
  }
  return null;
}

function sheetMatchesCode(
  sheet: ScheduleTemplateSheet,
  code: string,
  departments: readonly ScheduleDepartmentRef[],
): boolean {
  if (sheet.departmentCode === code || sheet.sheet === code) return true;
  return (
    normalizeDepartmentCode(sheet.departmentCode, departments) === code ||
    normalizeDepartmentCode(sheet.sheet, departments) === code
  );
}

/** Kits of the department template. Unmatched departments get an empty list. */
export function scheduleKitsForDepartment(options: {
  departmentLabel: string;
  sheets: readonly ScheduleTemplateSheet[];
  departments: readonly ScheduleDepartmentRef[];
  kits: readonly ScheduleKitRef[];
}): DepartmentKitScope {
  const code = matchScheduleDepartmentCode(
    options.departmentLabel,
    options.departments,
    options.sheets,
  );
  if (!code) {
    return { matched: false, departmentCode: null, kits: [] };
  }

  const allowed: string[] = [];
  const seen = new Set<string>();
  for (const sheet of options.sheets) {
    if (!sheetMatchesCode(sheet, code, options.departments)) continue;
    for (const raw of sheet.kits) {
      const kit = raw.trim();
      if (!kit || seen.has(kit)) continue;
      seen.add(kit);
      allowed.push(kit);
    }
  }

  const catalog = new Map(
    options.kits.map((kit) => [kit.code.trim(), kit] as const),
  );
  const kits = allowed.map((kitCode) => {
    const known = catalog.get(kitCode);
    return {
      code: kitCode,
      name: known?.name.trim() || kitCode,
    };
  });
  return { matched: true, departmentCode: code, kits };
}

export function departmentKitsHint(options: {
  departmentLabel: string;
  scope: DepartmentKitScope;
  ready: boolean;
}): string {
  const label = options.departmentLabel.trim() || "отдела";
  if (!options.ready) return "Загрузка комплектов отдела";
  if (!options.scope.matched) {
    return `Для отдела «${label}» в таблице шаблонов нет комплектов`;
  }
  if (options.scope.kits.length === 0) {
    return `Для отдела «${label}» комплекты не заданы`;
  }
  return `Только комплекты отдела «${label}»`;
}
