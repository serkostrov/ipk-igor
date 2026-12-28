import { useEffect, useMemo } from "react";
import { useRecordChanges, type ErChangeScope } from "@/entities/entity";
import {
  PAYMENT_CALENDAR_TABLES,
  registerPaymentCalendarInvalidationRules,
} from "../api/calendar-query";
import {
  listPaymentCalendarSourceIds,
  type PaymentCalendarSources,
} from "../match";

/**
 * While mounted (and `enabled`), listen to the changes the calendar is built
 * from: the records of the bound entities, the links, the manual mode and the
 * config. A change re-reads the keys through the rules of `calendar-query.ts`.
 */
export function usePaymentCalendarChanges(
  sources: PaymentCalendarSources | null,
  enabled = true,
): void {
  const entityIds = useMemo(
    () => (sources ? listPaymentCalendarSourceIds(sources) : []),
    [sources],
  );
  useEffect(() => {
    if (enabled) registerPaymentCalendarInvalidationRules(entityIds);
  }, [enabled, entityIds]);
  const scopes: ErChangeScope[] = enabled
    ? [
        ...PAYMENT_CALENDAR_TABLES.map((table) => ({
          kind: "table" as const,
          table,
        })),
        ...entityIds.map((entityId) => ({
          kind: "records" as const,
          entityId,
        })),
      ]
    : [];
  useRecordChanges(scopes);
}
