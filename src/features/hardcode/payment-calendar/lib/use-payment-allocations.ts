import { useSyncExternalStore } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  fetchPaymentAllocations,
  fetchManualReceiptIds,
  replacePaymentAllocations,
  type PaymentAllocationInput,
} from "../api/allocations-api";

const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getVersion() {
  return version;
}

/** Re-read allocations in every mounted calendar view. */
export function bumpPaymentAllocations() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Manual operation → planned payment links; re-read after every save. */
export function usePaymentAllocations(
  recordId?: string,
  options?: { enabled?: boolean; stageId?: string },
) {
  const enabled = options?.enabled ?? true;
  const stageId = options?.stageId;
  const current = useSyncExternalStore(subscribe, getVersion, getVersion);
  return useAsyncValue(() => {
    void current;
    if (!enabled) return Promise.resolve([]);
    return fetchPaymentAllocations(recordId, stageId);
  }, [current, enabled, recordId, stageId]);
}

export function useManualReceiptIds(enabled = true) {
  const current = useSyncExternalStore(subscribe, getVersion, getVersion);
  return useAsyncValue(() => {
    void current;
    if (!enabled)
      return Promise.resolve(new Set<string>() as ReadonlySet<string>);
    return fetchManualReceiptIds();
  }, [current, enabled]);
}

export function subscribePaymentAllocations(listener: () => void) {
  return subscribe(listener);
}

export function getPaymentAllocationsVersion() {
  return getVersion();
}

/** DB first; calendar views refresh once the server accepted the links. */
export async function savePaymentAllocations(
  ddsRecordId: string,
  operationAmount: number | null,
  items: readonly PaymentAllocationInput[],
): Promise<void> {
  await replacePaymentAllocations(ddsRecordId, operationAmount, items);
  bumpPaymentAllocations();
}
