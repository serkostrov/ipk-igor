import { useQuery } from "@tanstack/react-query";
import { getCurrentUserRecordId, useErUid } from "@/entities/entity";
import { fetchPaymentCalendarDdsFact } from "../api/calendar-fact-api";
import {
  invalidatePaymentCalendar,
  paymentCalendarKeys,
} from "../api/calendar-query";

/**
 * Refreshes both server-side DDS fact rows and manual allocations across all
 * mounted calendar, deal-card and stage-payments views (e.g. after a split,
 * correction, transfer or archive in the DDS register).
 */
export function notifyPaymentCalendarDdsChanged() {
  invalidatePaymentCalendar();
}

/**
 * Loads effective DDS fact operations from `payment_calendar_dds_fact` for the
 * current user. Re-read when a DDS operation changes (the screen listens
 * through `usePaymentCalendarChanges`).
 */
export function usePaymentCalendarFact(enabled: boolean) {
  const uid = useErUid();
  return useQuery({
    queryKey: paymentCalendarKeys.fact(uid),
    queryFn: () =>
      fetchPaymentCalendarDdsFact({ userId: getCurrentUserRecordId() }),
    enabled: uid != null && enabled,
  });
}
