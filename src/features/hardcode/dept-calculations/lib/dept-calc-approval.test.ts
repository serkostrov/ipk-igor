/**
 * Approval task marker and status labels.
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/lib/dept-calc-approval.test.ts
 */
import type { Entity, EntityField, EntityRecord } from "@/entities/entity";
import {
  deptCalcApprovalDisplayDescription,
  deptCalcApprovalRecordId,
  isDeptCalcApprovalTask,
} from "./dept-calc-approval";
import {
  DEPT_CALC_STATUS_APPROVED,
  DEPT_CALC_STATUS_AWAITING,
  DEPT_CALC_STATUS_NEW,
  DEPT_CALC_STATUS_REWORK,
  deptCalcStatusIs,
  findDeptCalcStatusOptionId,
  withNewDeptCalcStatus,
} from "../model/status";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(
  isDeptCalcApprovalTask("Согласовать расчет отдела: АР"),
  "approval task is recognized by name",
);
assert(
  !isDeptCalcApprovalTask("Заполнить разбор ТКП"),
  "department fill is not an approval task",
);
assert(
  deptCalcApprovalRecordId("note [dept-calc:rec-1] tail") === "rec-1",
  "calc id is read from the task marker",
);
assert(deptCalcApprovalRecordId("") == null, "missing marker is empty");
assert(
  deptCalcApprovalDisplayDescription("[dept-calc:rec-1]") === "",
  "internal calc marker is hidden from the task description",
);
assert(
  deptCalcApprovalDisplayDescription("Проверьте расчёт [dept-calc:rec-1]") ===
    "Проверьте расчёт",
  "visible description keeps the human text",
);

const statusField = {
  id: "status",
  name: "Статус",
  type: "list",
  listOptions: [
    { id: "n", name: DEPT_CALC_STATUS_NEW, color: "", parentOptionId: null },
    {
      id: "a",
      name: DEPT_CALC_STATUS_AWAITING,
      color: "",
      parentOptionId: null,
    },
    { id: "r", name: DEPT_CALC_STATUS_REWORK, color: "", parentOptionId: null },
    {
      id: "ok",
      name: DEPT_CALC_STATUS_APPROVED,
      color: "",
      parentOptionId: null,
    },
  ],
} as EntityField;

const entity = {
  id: "dept",
  name: "Расчет отдела",
  fields: [statusField],
} as Entity;

assert(
  findDeptCalcStatusOptionId(statusField, "утвержден") === "ok",
  "approved option is found by label",
);

const blank = {
  id: "row",
  values: {},
  authUserId: null,
  createdBy: null,
  createdAt: null,
  schemaVersion: 1,
} as EntityRecord;
const stamped = withNewDeptCalcStatus(entity, blank.values);
assert(stamped.status === "n", "new department row starts as новый");

const awaiting = {
  id: "row",
  values: { status: "a" },
  authUserId: null,
  createdBy: null,
  createdAt: null,
  schemaVersion: 1,
} as EntityRecord;
assert(
  deptCalcStatusIs(entity, awaiting, DEPT_CALC_STATUS_AWAITING),
  "awaiting status matches",
);
assert(
  !deptCalcStatusIs(entity, awaiting, DEPT_CALC_STATUS_APPROVED),
  "awaiting is not approved",
);

const kept = withNewDeptCalcStatus(entity, { status: "a" });
assert(kept.status === "a", "existing status is not overwritten");
