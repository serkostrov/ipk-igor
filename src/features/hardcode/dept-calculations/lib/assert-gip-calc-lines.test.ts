/**
 * GIP fill cannot submit a section without labor.
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/lib/assert-gip-calc-lines.test.ts
 */
import { gipSectionFillError } from "./assert-gip-calc-lines";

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
