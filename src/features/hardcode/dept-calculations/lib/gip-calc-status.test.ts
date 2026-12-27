/**
 * GIP calculation status outcomes.
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/lib/gip-calc-status.test.ts
 */
import {
  isChiefCalcAcceptOutcome,
  isChiefCalcRejectOutcome,
  isGipFillSubmitOutcome,
} from "./gip-calc-status";
import {
  DEPT_CALC_STATUS_AWAITING,
  DEPT_CALC_STATUS_AWAITING_GI,
  findDeptCalcStatusOptionId,
} from "../model/status";
import type { EntityField } from "@/entities/entity";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(isGipFillSubmitOutcome("Готово"), "GIP fill «Готово» submits the calc");
assert(
  !isGipFillSubmitOutcome("Нет объёмов"),
  "department no-volume is not a GIP submit",
);
assert(isChiefCalcAcceptOutcome("Согласовано"), "chief accept is recognized");
assert(
  !isChiefCalcAcceptOutcome("Не согласовано"),
  "chief reject is not an accept",
);
assert(
  isChiefCalcRejectOutcome("Не согласовано"),
  "chief reject is recognized",
);

const statusField = {
  id: "status",
  name: "Статус",
  type: "list",
  listOptions: [
    {
      id: "gi",
      name: DEPT_CALC_STATUS_AWAITING_GI,
      color: "",
      parentOptionId: null,
    },
  ],
} as EntityField;

assert(
  findDeptCalcStatusOptionId(statusField, DEPT_CALC_STATUS_AWAITING) == null,
  "department awaiting label does not match the chief option",
);
assert(
  findDeptCalcStatusOptionId(statusField, DEPT_CALC_STATUS_AWAITING_GI) ===
    "gi",
  "chief awaiting option is found by label",
);
