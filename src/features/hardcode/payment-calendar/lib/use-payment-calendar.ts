import { useMemo, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { readVisibleEntityRecords, scopeValueContext } from "@/entities/access";
import { useNow } from "@/shared/hooks/use-now";
import { toProjectIsoDate } from "@/shared/lib/datetime";
import {
  getWorkCalendarConfig,
  subscribeWorkCalendarConfig,
} from "@/entities/work-calendar";
import {
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  subscribeContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";
import {
  getCurrentUserRecordId,
  getRecordPrimeVersion,
  useEntityConfig,
  useEntityValueContext,
  useErUid,
  usePageRecordScope,
} from "@/entities/entity";
import { paymentCalendarKeys } from "../api/calendar-query";
import {
  fetchPaymentCalendarSlice,
  type PaymentCalendarScope,
} from "../api/calendar-slice-api";
import {
  listPaymentCalendarSourceIds,
  resolvePaymentCalendarSources,
  type PaymentCalendarSources,
} from "../match";
import {
  collectPaymentCalendarData,
  collectPaymentCalendarRequests,
  collectPaymentCalendarStages,
} from "../model/collect";
import {
  validatePaymentCalendarSettings,
  type PaymentSettingsIssue,
} from "../model/payment-settings-validation";
import { buildPaymentCalendar } from "../model/schedule";
import type { PaymentCalendar } from "../model/types";
import {
  useManualReceiptIds,
  usePaymentAllocations,
} from "./use-payment-allocations";
import { usePaymentCalendarChanges } from "./use-payment-calendar-changes";
import { usePaymentCalendarFact } from "./use-payment-calendar-fact";

export type PaymentCalendarState = {
  sources: PaymentCalendarSources | null;
  ready: boolean;
  calendar: PaymentCalendar | null;
  today: string;
  loadingSettings: boolean;
  configIssues: PaymentSettingsIssue[];
  /** Effective visible DDS record IDs from `dds_registry_rows`, or null on fallback. */
  effectiveDdsIds: ReadonlySet<string> | null;
  /** True when `dds_settings.operations.status` defines conducted fact on the server. */
  hasStatusField: boolean;
};

/**
 * Loads a scoped payment calendar slice from Supabase (`payment_calendar_slice`),
 * falling back to the client computation only when the server RPC is not yet
 * available on the stand. While mounted, a change of a bound record, a link,
 * the manual mode or the config re-reads it.
 */
export function usePaymentCalendar(
  scope?: PaymentCalendarScope,
): PaymentCalendarState {
  const { entities } = useEntityConfig();
  const ctx = useEntityValueContext();
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  // Plan dates depend on the admin work calendar.
  const workCalendar = useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarConfig,
    getWorkCalendarConfig,
  );

  const settings = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);
  const configIssues = useMemo(
    () =>
      settings.status === "ready" && settings.value
        ? validatePaymentCalendarSettings(settings.value, entities)
        : [],
    [entities, settings],
  );
  const sources = useMemo(
    () =>
      resolvePaymentCalendarSources(
        entities,
        settings.status === "ready" ? settings.value : null,
      ),
    [entities, settings],
  );

  const dealId = scope?.dealId;
  const stageId = scope?.stageId;
  const openForDdsId = scope?.openForDdsId;
  const includeEffectiveIds = scope?.includeEffectiveIds === true;

  // Primary path: single scoped server RPC (avoids loading 8 entities into store).
  const canQueryServer =
    sources != null &&
    sources.contract != null &&
    sources.stage != null &&
    sources.details != null &&
    sources.dds != null;
  const uid = useErUid();
  usePaymentCalendarChanges(sources);
  const sliceScope = { dealId, stageId, openForDdsId, includeEffectiveIds };
  const serverSlice = useQuery({
    queryKey: paymentCalendarKeys.slice(uid, sliceScope),
    queryFn: () =>
      fetchPaymentCalendarSlice(
        { userId: getCurrentUserRecordId() },
        sliceScope,
      ),
    enabled: uid != null && canQueryServer,
  });
  const serverValue = canQueryServer ? serverSlice.data : undefined;

  const useFallback = serverValue === null;

  // Fallback path (only when `payment_calendar_slice` RPC is not installed yet).
  const fallbackSourceIds = useMemo(
    () => (useFallback && sources ? listPaymentCalendarSourceIds(sources) : []),
    [useFallback, sources],
  );
  const { ready: recordsReady } = usePageRecordScope(fallbackSourceIds);
  const visibleIds = useAsyncValue(async () => {
    const map = new Map<string, Set<string>>();
    if (!useFallback) return map;
    for (const id of fallbackSourceIds) {
      const source = entities.find((item) => item.id === id);
      if (!source) continue;
      const records = await readVisibleEntityRecords(source);
      map.set(source.id, new Set(records.map((item) => item.id)));
    }
    return map;
  }, [entities, fallbackSourceIds, useFallback]);
  const scoped =
    useFallback && visibleIds.status === "ready"
      ? scopeValueContext(ctx, visibleIds.value)
      : null;

  const allocations = usePaymentAllocations(undefined, {
    enabled: useFallback,
  });
  const manual = useManualReceiptIds(useFallback);
  const serverFact = usePaymentCalendarFact(useFallback);
  const manualReceiptIds = manual.data ?? null;
  const allocationList = allocations.data ?? null;
  const factReady = !useFallback || serverFact.data !== undefined;
  const resolvedServerFact = useFallback ? (serverFact.data ?? null) : null;

  const clientToday = toProjectIsoDate(new Date(useNow(60_000)));
  const primeVersion = getRecordPrimeVersion();

  const fallbackReady =
    useFallback &&
    recordsReady &&
    factReady &&
    allocationList != null &&
    scoped != null &&
    manualReceiptIds != null;

  const fallbackCalendar = useMemo(() => {
    if (!sources || !fallbackReady || !scoped) return null;
    const includeRequests = !dealId && !stageId && !openForDdsId;
    const { stages, receipts, requests } = resolvedServerFact
      ? {
          stages: collectPaymentCalendarStages(scoped, sources),
          receipts: resolvedServerFact.receipts,
          requests: includeRequests
            ? collectPaymentCalendarRequests(scoped, sources)
            : [],
        }
      : {
          ...collectPaymentCalendarData(scoped, sources),
          requests: includeRequests
            ? collectPaymentCalendarRequests(scoped, sources)
            : [],
        };
    return buildPaymentCalendar({
      stages,
      receipts,
      requests,
      allocations: allocationList,
      manualReceiptIds,
      today: clientToday,
      requireDateUpToToday: resolvedServerFact
        ? !resolvedServerFact.hasStatusField
        : true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- primeVersion re-runs the read after async priming
  }, [
    scoped,
    sources,
    fallbackReady,
    allocationList,
    manualReceiptIds,
    clientToday,
    primeVersion,
    workCalendar,
    resolvedServerFact,
  ]);

  if (settings.status === "error") throw settings.error;
  if (serverSlice.isError) throw serverSlice.error;
  if (useFallback && visibleIds.status === "error") throw visibleIds.error;
  if (useFallback && allocations.isError) throw allocations.error;
  if (useFallback && manual.isError) throw manual.error;
  if (useFallback && serverFact.isError) throw serverFact.error;

  if (serverValue) {
    return {
      sources,
      ready: true,
      calendar: serverValue.calendar,
      today: serverValue.today || clientToday,
      loadingSettings: settings.status === "loading",
      configIssues,
      effectiveDdsIds: serverValue.effectiveDdsIds,
      hasStatusField: serverValue.hasStatusField,
    };
  }

  return {
    sources,
    ready: fallbackReady,
    calendar: fallbackCalendar,
    today: clientToday,
    loadingSettings: settings.status === "loading",
    configIssues,
    effectiveDdsIds: resolvedServerFact?.effectiveIds ?? null,
    hasStatusField: resolvedServerFact?.hasStatusField ?? false,
  };
}
