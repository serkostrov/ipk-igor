import { useQuery } from "@tanstack/react-query";
import { useErUid } from "@/entities/entity";
import {
  fetchPaymentAllocations,
  fetchManualReceiptIds,
  replacePaymentAllocations,
  type PaymentAllocationInput,
} from "../api/allocations-api";
import {
  invalidatePaymentCalendar,
  paymentCalendarKeys,
} from "../api/calendar-query";

/** Re-read allocations in every mounted calendar view. */
export function bumpPaymentAllocations() {
  invalidatePaymentCalendar();
}

/**
 * Manual operation → planned payment links. Re-read when a link changes
 * (the screen listens through `usePaymentCalendarChanges`).
 */
export function usePaymentAllocations(
  recordId?: string,
  options?: { enabled?: boolean; stageId?: string },
) {
  const uid = useErUid();
  const stageId = options?.stageId;
  return useQuery({
    queryKey: paymentCalendarKeys.allocations(
      uid,
      recordId ?? null,
      stageId ?? null,
    ),
    queryFn: () => fetchPaymentAllocations(recordId, stageId),
    enabled: uid != null && (options?.enabled ?? true),
  });
}

/** Receipts switched to manual allocation. */
export function useManualReceiptIds(enabled = true) {
  const uid = useErUid();
  return useQuery({
    queryKey: paymentCalendarKeys.manual(uid),
    queryFn: fetchManualReceiptIds,
    enabled: uid != null && enabled,
  });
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
