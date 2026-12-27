/**
 * Department labor lines offer only that department's template kits.
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/model/department-kits.test.ts
 */
import { SCHEDULE_DEPARTMENTS, SCHEDULE_KIT_REFS } from "../../project-schedule/model/catalog";
import { DEFAULT_SCHEDULE_TEMPLATE_SHEETS } from "../../project-schedule/model/template-catalog";
import {
  matchScheduleDepartmentCode,
  scheduleKitsForDepartment,
} from "./department-kits";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function codes(label: string): string[] {
  return scheduleKitsForDepartment({
    departmentLabel: label,
    sheets: DEFAULT_SCHEDULE_TEMPLATE_SHEETS,
    departments: SCHEDULE_DEPARTMENTS,
    kits: SCHEDULE_KIT_REFS,
  }).kits.map((kit) => kit.code);
}

assert(
  codes("ЭТО").join(",") === "ЭМ,ЭН,ЭС,ЭО,ЭГ",
  "ЭТО sees only its template kits",
);
assert(
  codes("АСО").join(",") === "АР,КЖ,КМ,АС",
  "АСО sees only its template kits",
);
assert(!codes("ЭТО").includes("АР"), "ЭТО does not see АСО kits");
assert(!codes("АСО").includes("ЭО"), "АСО does not see ЭТО kits");
assert(codes("Отдел ЭТО").join(",") === "ЭМ,ЭН,ЭС,ЭО,ЭГ", "Отдел prefix is ignored");
assert(codes("ТО").length === 0, "ТО matches the empty kit sheet");
assert(
  matchScheduleDepartmentCode("ТО", SCHEDULE_DEPARTMENTS, DEFAULT_SCHEDULE_TEMPLATE_SHEETS) ===
    "ТО(НК)",
  "catalog name ТО maps to ТО(НК)",
);
assert(codes("Отдел генеральных планов").join(",") === "ГП", "genplan catalog name maps to ГП");
assert(codes("ОСК").length === 0, "department outside the table gets no kits");
assert(
  !scheduleKitsForDepartment({
    departmentLabel: "ОСК",
    sheets: DEFAULT_SCHEDULE_TEMPLATE_SHEETS,
    departments: SCHEDULE_DEPARTMENTS,
    kits: SCHEDULE_KIT_REFS,
  }).matched,
  "ОСК is not treated as a schedule department",
);
