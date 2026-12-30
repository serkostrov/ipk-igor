import { useEffect, useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  useEntityConfig,
  useErUid,
  useRecordChanges,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  deptCalcKeys,
  fetchDeptCalcRows,
  registerDeptCalcInvalidationRules,
} from "../api/deptcalc-rows";
import { resolveDeptCalculationsNestedTarget } from "../model/resolve-nested";

/**
 * Rows of one «Разбор ТКП» from `deptcalc_rows`. While mounted, a change of
 * a calculation row or of its lines re-reads them.
 */
export function useDeptCalcRows(
  deptEntity: Entity | null,
  tkpRecordId: string | null,
  taskId: string | null = null,
): UseQueryResult<EntityRecord[]> {
  const { entities } = useEntityConfig();
  const entityIds = useMemo(() => {
    if (!deptEntity) return [];
    const nested = resolveDeptCalculationsNestedTarget(deptEntity, entities);
    return [deptEntity.id, ...(nested ? [nested.entity.id] : [])];
  }, [deptEntity, entities]);
  useEffect(() => {
    if (entityIds.length > 0) registerDeptCalcInvalidationRules(entityIds);
  }, [entityIds]);
  useRecordChanges(
    useMemo(
      () =>
        entityIds.map((entityId) => ({ kind: "records" as const, entityId })),
      [entityIds],
    ),
  );

  const uid = useErUid();
  const enabled = uid != null && deptEntity != null && Boolean(tkpRecordId);
  return useQuery({
    queryKey: deptCalcKeys.rows(uid, tkpRecordId ?? "", taskId),
    queryFn: () => fetchDeptCalcRows(tkpRecordId!, taskId),
    enabled,
  });
}
