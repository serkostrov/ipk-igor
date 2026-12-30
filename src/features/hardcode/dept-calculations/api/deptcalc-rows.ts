import {
  callEr,
  registerErInvalidationRule,
  toEntityRecord,
  type EntityRecord,
  type ErLabels,
  type ErRecordView,
} from "@/entities/entity";

/**
 * react-query keys of the department calculations (02-contracts, module
 * keys). Everything under `all(uid)` is re-read when a calculation row or
 * a line of one changes.
 */
export const deptCalcKeys = {
  all: (uid: string | null) => ["dept-calc", uid] as const,
  rows: (uid: string | null, tkpRecordId: string, taskId: string | null) =>
    ["dept-calc", uid, tkpRecordId, taskId] as const,
};

type DeptCalcRowsResult = { records: ErRecordView[]; labels: ErLabels };

/**
 * «Расчёты отделов» rows of one «Разбор ТКП», read on the server: the set of
 * `collectDeptCalculationRecordsForParent`, in its order. `taskId` is given
 * on task screens: a task of that TKP in the viewer's queue opens the rows
 * even when the role scope hides the TKP record.
 */
export async function fetchDeptCalcRows(
  tkpRecordId: string,
  taskId: string | null = null,
): Promise<EntityRecord[]> {
  const result = await callEr<DeptCalcRowsResult>("deptcalc_rows", {
    p_tkp_record_id: tkpRecordId,
    p_task_id: taskId,
  });
  return result.records.map(toEntityRecord);
}

let registered: { signature: string; unregister: (() => void)[] } = {
  signature: "",
  unregister: [],
};

/** Bind the reads to the records of the calculation entities, once. */
export function registerDeptCalcInvalidationRules(
  entityIds: readonly string[],
): void {
  const ids = [...new Set(entityIds)].sort();
  const signature = ids.join("\n");
  if (signature === registered.signature) return;
  for (const unregister of registered.unregister) unregister();
  registered = {
    signature,
    unregister: ids.map((entityId) =>
      registerErInvalidationRule({
        entityId,
        keys: ({ authUserId }) => [[...deptCalcKeys.all(authUserId)]],
      }),
    ),
  };
}
