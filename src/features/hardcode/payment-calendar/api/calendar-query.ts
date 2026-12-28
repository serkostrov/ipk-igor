import {
  invalidateErTable,
  registerErInvalidationRule,
} from "@/entities/entity";
import type { PaymentCalendarScope } from "./calendar-slice-api";

/** Manual operation → planned payment links. */
const PAYMENT_ALLOCATIONS_TABLE = "payment_allocations";
/** Receipts switched to manual allocation. */
const PAYMENT_RECEIPT_MANUAL_MODE_TABLE = "payment_receipt_manual_mode";
/** The DDS config: the server reads the operations from it. */
const DDS_SETTINGS_TABLE = "dds_settings";
/** The calendar config and the work calendar live in system documents. */
const APP_DOCUMENTS_TABLE = "app_documents";

/** Tables every calendar read is built from, besides the bound records. */
export const PAYMENT_CALENDAR_TABLES = [
  PAYMENT_ALLOCATIONS_TABLE,
  PAYMENT_RECEIPT_MANUAL_MODE_TABLE,
  DDS_SETTINGS_TABLE,
  APP_DOCUMENTS_TABLE,
] as const;

/**
 * react-query keys of the payment calendar reads (refactoring plan, stream C,
 * module keys). Everything under `all(uid)` is re-read when a bound record,
 * a link or the config changes; only what goes to the server is in a key.
 */
export const paymentCalendarKeys = {
  all: (uid: string | null) => ["payment-calendar", uid] as const,
  slice: (uid: string | null, scope: PaymentCalendarScope) =>
    [
      "payment-calendar",
      uid,
      "slice",
      scope.dealId ?? null,
      scope.stageId ?? null,
      scope.openForDdsId ?? null,
      scope.includeEffectiveIds === true,
    ] as const,
  fact: (uid: string | null) => ["payment-calendar", uid, "fact"] as const,
  allocations: (
    uid: string | null,
    recordId: string | null,
    stageId: string | null,
  ) => ["payment-calendar", uid, "allocations", recordId, stageId] as const,
  manual: (uid: string | null) => ["payment-calendar", uid, "manual"] as const,
};

for (const table of PAYMENT_CALENDAR_TABLES) {
  registerErInvalidationRule({
    table,
    keys: ({ authUserId }) => [[...paymentCalendarKeys.all(authUserId)]],
  });
}

/** Re-read every mounted calendar view (after a save in this tab). */
export function invalidatePaymentCalendar(): void {
  invalidateErTable(PAYMENT_ALLOCATIONS_TABLE);
}

/** Entity ids known only once the config is read. */
let registered: { signature: string; unregister: (() => void)[] } = {
  signature: "",
  unregister: [],
};

/**
 * Bind the calendar reads to the records of the bound entities; the same
 * binding is registered once.
 */
export function registerPaymentCalendarInvalidationRules(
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
        keys: ({ authUserId }) => [[...paymentCalendarKeys.all(authUserId)]],
      }),
    ),
  };
}
