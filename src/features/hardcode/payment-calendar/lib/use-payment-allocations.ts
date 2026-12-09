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
export function usePaymentAllocations(recordId?: string) {
  const current = useSyncExternalStore(subscribe, getVersion, getVersion);
  return useAsyncValue(() => {
    void current;
    return fetchPaymentAllocations(recordId);
  }, [current, recordId]);
}

export function useManualReceiptIds() {
  const current = useSyncExternalStore(subscribe, getVersion, getVersion);
  return useAsyncValue(() => {
    void current;
    return fetchManualReceiptIds();
  }, [current]);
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
