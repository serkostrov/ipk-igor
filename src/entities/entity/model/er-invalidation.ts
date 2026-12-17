import { getSessionUser } from "@/entities/session";
import { queryClient } from "@/shared/api/query-client";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import { getEntityConfig } from "../store/entity-store";
import { erImpactEntityIds } from "./er-impact";
import { erKeys } from "./er-keys";

export type ErInvalidationRule = {
  table?: string;
  entityId?: string | "*";
  keys: (args: {
    recordId: string | null;
    authUserId: string | null;
  }) => readonly unknown[][];
};

const rules: ErInvalidationRule[] = [];

/** Регистрируется один раз при импорте api-модуля предметного модуля. */
export function registerErInvalidationRule(
  rule: ErInvalidationRule,
): () => void {
  rules.push(rule);
  return () => {
    const index = rules.indexOf(rule);
    if (index >= 0) rules.splice(index, 1);
  };
}

function resolveCurrentUid(): string | null {
  return getSessionUser()?.id ?? (isSupabaseConfigured ? null : "offline");
}

function runRules(
  args: { recordId: string | null },
  pick: (rule: ErInvalidationRule) => boolean,
): void {
  const authUserId = resolveCurrentUid();
  if (!authUserId) return;
  for (const rule of rules) {
    if (!pick(rule)) continue;
    for (const prefix of rule.keys({ recordId: args.recordId, authUserId })) {
      void queryClient.invalidateQueries({ queryKey: [...prefix] });
    }
  }
}

/** Изменились записи сущности `entityId` (или любых, если null). */
export function invalidateErEntityRecords(
  entityId: string | null,
  recordIds: readonly string[] = [],
): void {
  const uid = resolveCurrentUid();
  if (!uid) return;
  if (entityId) {
    for (const impacted of erImpactEntityIds(
      entityId,
      getEntityConfig().entities,
    )) {
      void queryClient.invalidateQueries({
        queryKey: erKeys.page(uid, impacted),
      });
      void queryClient.invalidateQueries({
        queryKey: erKeys.linked(uid, impacted),
      });
      void queryClient.invalidateQueries({
        queryKey: erKeys.options(uid, impacted),
      });
    }
  } else {
    void queryClient.invalidateQueries({ queryKey: erKeys.all(uid) });
  }
  for (const id of recordIds) {
    void queryClient.invalidateQueries({ queryKey: erKeys.record(uid, id) });
  }
  if (recordIds.length > 0 || !entityId) {
    void queryClient.invalidateQueries({ queryKey: erKeys.byIds(uid) });
  }
  runRules(
    { recordId: recordIds[0] ?? null },
    (rule) =>
      !rule.table &&
      (!rule.entityId || rule.entityId === "*" || rule.entityId === entityId),
  );
}

/** Изменилась строка другой таблицы публикации (settings, allocations, tasks…). */
export function invalidateErTable(
  table: string,
  recordIds: readonly string[] = [],
): void {
  runRules({ recordId: recordIds[0] ?? null }, (rule) => rule.table === table);
}
