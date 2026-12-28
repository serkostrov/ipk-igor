import { registerErInvalidationRule } from "@/entities/entity";

/**
 * react-query keys of the deal card (refactoring plan, stream C, module
 * keys). Everything under `all(uid)` is re-read when a record of a source
 * entity changes.
 */
export const dealCardKeys = {
  all: (uid: string | null) => ["deal-card", uid] as const,
  card: (uid: string | null, recordId: string) =>
    ["deal-card", uid, recordId] as const,
};

/** Entity ids known only once the payment settings are read. */
let registered: { signature: string; unregister: (() => void)[] } = {
  signature: "",
  unregister: [],
};

/**
 * Bind the deal card reads to the records of its source entities; the same
 * binding is registered once.
 */
export function registerDealCardInvalidationRules(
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
        keys: ({ authUserId }) => [[...dealCardKeys.all(authUserId)]],
      }),
    ),
  };
}
