/**
 * GIP fill cannot submit a section without labor.
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/lib/assert-gip-calc-lines.test.ts
 */
import {
  gipCalculationRequired,
  gipSectionFillError,
} from "./assert-gip-calc-lines";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(
  gipSectionFillError({
    stageLabel: "ОТР",
    deadline: "",
    deadlineRequired: true,
    lineCount: 0,
  }) === "Укажите срок выполнения работ ГИПа по разделу «ОТР»",
  "empty deadline blocks the section",
);
assert(
  gipSectionFillError({
    stageLabel: "ОТР",
    deadline: "3",
    deadlineRequired: true,
    lineCount: 0,
  }) ===
    "Заполните трудозатраты ГИПа по разделу «ОТР»: добавьте хотя бы одну подзадачу",
  "empty labor blocks the section",
);
assert(
  gipSectionFillError({
    stageLabel: "ПД",
    deadline: "45",
    deadlineRequired: true,
    lineCount: 1,
  }) == null,
  "filled section passes",
);
assert(
  !gipCalculationRequired({
    gipRowCount: 0,
    gipDepartmentSelected: false,
  }),
  "GIP calculation is optional when GIP was not selected",
);
assert(
  gipCalculationRequired({
    gipRowCount: 0,
    gipDepartmentSelected: true,
  }),
  "selected GIP still needs a calculation row",
);
assert(
  gipCalculationRequired({
    gipRowCount: 1,
    gipDepartmentSelected: false,
  }),
  "existing GIP rows are still validated",
);
