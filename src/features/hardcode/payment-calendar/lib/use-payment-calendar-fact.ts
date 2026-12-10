import { useSyncExternalStore } from "react";
import { getCurrentUserRecordId, type Entity } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  fetchPaymentCalendarDdsFact,
  type PaymentCalendarDdsFact,
} from "../api/calendar-fact-api";
import { bumpPaymentAllocations } from "./use-payment-allocations";

const listeners = new Set<() => void>();
let factVersion = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getVersion() {
  return factVersion;
}

export function subscribePaymentCalendarDdsChanged(listener: () => void) {
  return subscribe(listener);
}

export function getPaymentCalendarDdsVersion() {
  return getVersion();
}

/**
 * Refreshes both server-side DDS fact rows and manual allocations across all
 * mounted calendar, deal-card and stage-payments views (e.g. after a split,
 * correction, transfer or archive in the DDS register).
 */
export function notifyPaymentCalendarDdsChanged() {
  factVersion += 1;
  for (const listener of listeners) listener();
  bumpPaymentAllocations();
}

/**
 * Loads effective DDS fact operations from `payment_calendar_dds_fact` for the
 * current user. Re-reads automatically whenever the DDS entity changes or
 * `notifyPaymentCalendarDdsChanged()` is called.
 */
export function usePaymentCalendarFact(
  ddsEntity: Entity | null,
  enabled: boolean,
) {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  return useAsyncValue<PaymentCalendarDdsFact | null>(async () => {
    void ddsEntity;
    void version;
    if (!enabled || !ddsEntity) return null;
    return fetchPaymentCalendarDdsFact({
      userId: getCurrentUserRecordId(),
    });
  }, [ddsEntity, enabled, version]);
}
