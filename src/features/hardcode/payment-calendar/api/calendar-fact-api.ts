import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { isMissingDdsFunction } from "../../dds-registry/api/registry-api";
import type { CalendarReceipt } from "../model/types";

export type PaymentCalendarDdsFact = {
  /** True when `dds_settings.operations.status` is mapped (`is_done` is authoritative). */
  hasStatusField: boolean;
  /** All effective visible non-archived DDS record IDs from `dds_registry_rows`. */
  effectiveIds: ReadonlySet<string>;
  /** Conducted, non-transfer incoming receipts for payment plan matching. */
  receipts: CalendarReceipt[];
};

type RawReceiptRow = {
  id?: unknown;
  title?: unknown;
  date?: unknown;
  amount?: unknown;
  amountWithoutVat?: unknown;
  dealId?: unknown;
  contractId?: unknown;
  stageId?: unknown;
  legalId?: unknown;
  counterpartyId?: unknown;
};

type RawDdsFactResponse = {
  available?: boolean;
  hasStatusField?: boolean;
  effectiveIds?: unknown;
  receipts?: unknown;
};

function asOptionalId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseReceipt(raw: RawReceiptRow): CalendarReceipt | null {
  const id = asOptionalId(raw.id);
  const date = asOptionalId(raw.date);
  const amount = asNumber(raw.amount);
  if (!id || !date || amount == null || amount <= 0) return null;
  return {
    id,
    title:
      typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : id,
    date,
    amount,
    amountWithoutVat: asNumber(raw.amountWithoutVat),
    dealId: asOptionalId(raw.dealId),
    contractId: asOptionalId(raw.contractId),
    stageId: asOptionalId(raw.stageId),
    legalId: asOptionalId(raw.legalId),
    counterpartyId: asOptionalId(raw.counterpartyId),
  };
}

/**
 * Fetches effective DDS fact operations for the current user from Supabase
 * (`payment_calendar_dds_fact` -> `dds_registry_rows`).
 *
 * Returns `null` when the RPC or DDS register is unavailable on the stand,
 * allowing callers to fall back to the client-side reader cleanly.
 */
export async function fetchPaymentCalendarDdsFact(viewer: {
  userId: string | null;
}): Promise<PaymentCalendarDdsFact | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase.rpc("payment_calendar_dds_fact", {
    p_viewer: { userId: viewer.userId },
  });
  if (error) {
    if (isMissingDdsFunction(error)) return null;
    throw error;
  }
  const payload = (data ?? null) as RawDdsFactResponse | null;
  if (!payload || payload.available !== true) return null;

  const effectiveIds = new Set<string>();
  if (Array.isArray(payload.effectiveIds)) {
    for (const item of payload.effectiveIds) {
      if (typeof item === "string" && item.trim()) {
        effectiveIds.add(item.trim());
      }
    }
  }

  const receipts: CalendarReceipt[] = [];
  if (Array.isArray(payload.receipts)) {
    for (const item of payload.receipts) {
      if (!item || typeof item !== "object") continue;
      const parsed = parseReceipt(item as RawReceiptRow);
      if (parsed) receipts.push(parsed);
    }
  }

  return {
    hasStatusField: payload.hasStatusField === true,
    effectiveIds,
    receipts,
  };
}
