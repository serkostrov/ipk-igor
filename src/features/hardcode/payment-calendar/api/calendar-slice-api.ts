import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { isMissingDdsFunction } from "../../dds-registry/api/registry-api";
import type {
  CalendarReceipt,
  PaymentCalendar,
  PaymentRow,
  UnallocatedReceipt,
} from "../model/types";

export type PaymentCalendarScope = {
  /** Return rows & unallocated receipts for one deal only. */
  dealId?: string;
  /** Return rows & unallocated receipts for one contract stage only. */
  stageId?: string;
  /** Return open planned payments + rows already linked to this DDS record. */
  openForDdsId?: string;
  /** Include all effective visible DDS record IDs (needed by PaymentGraph). */
  includeEffectiveIds?: boolean;
};

export type PaymentCalendarServerSlice = {
  calendar: PaymentCalendar;
  today: string;
  hasStatusField: boolean;
  effectiveDdsIds: ReadonlySet<string> | null;
};

type RawSliceResponse = {
  available?: boolean;
  today?: string;
  hasStatusField?: boolean;
  effectiveIds?: unknown;
  rows?: unknown;
  receipts?: unknown;
  unallocated?: unknown;
};

function asNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asNullableNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeReceipt(raw: CalendarReceipt): CalendarReceipt {
  return {
    ...raw,
    amount: asNumber(raw.amount),
    amountWithoutVat: asNullableNumber(raw.amountWithoutVat),
  };
}

function normalizeRow(raw: PaymentRow): PaymentRow {
  return {
    ...raw,
    direction: raw.direction === "expense" ? "expense" : "income",
    sourceEntityId: raw.sourceEntityId ?? null,
    sourceRecordId: raw.sourceRecordId ?? null,
    amount: asNumber(raw.amount),
    amountWithoutVat: asNullableNumber(raw.amountWithoutVat),
    paid: asNumber(raw.paid),
    paidWithoutVat: asNullableNumber(raw.paidWithoutVat),
    remaining: asNumber(raw.remaining),
    overdueDays: asNumber(raw.overdueDays),
    stage: {
      ...raw.stage,
      cost: asNullableNumber(raw.stage.cost),
      costWithoutVat: asNullableNumber(raw.stage.costWithoutVat),
      advanceAmount: asNullableNumber(raw.stage.advanceAmount),
      advanceAmountWithoutVat: asNullableNumber(
        raw.stage.advanceAmountWithoutVat,
      ),
      advancePercent: asNullableNumber(raw.stage.advancePercent),
      acceptanceDays: asNumber(raw.stage.acceptanceDays),
      deferralDays: asNumber(raw.stage.deferralDays),
    },
    receipts: (raw.receipts ?? []).map((share) => ({
      ...share,
      amount: asNumber(share.amount),
      amountWithoutVat: asNullableNumber(share.amountWithoutVat),
      manual: share.manual === true,
    })),
  };
}

function normalizeUnallocated(raw: UnallocatedReceipt): UnallocatedReceipt {
  return {
    receipt: normalizeReceipt(raw.receipt),
    amount: asNumber(raw.amount),
    amountWithoutVat: asNullableNumber(raw.amountWithoutVat),
  };
}

/**
 * Fetches a server-computed, scope-filtered payment calendar slice via
 * `payment_calendar_slice(p_viewer, p_scope)`.
 *
 * Returns `null` when the RPC or underlying DDS registry is unavailable, so
 * callers degrade gracefully to the client fallback without breaking the screen.
 */
export async function fetchPaymentCalendarSlice(
  viewer: { userId: string | null },
  scope: PaymentCalendarScope = {},
): Promise<PaymentCalendarServerSlice | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  const pScope: Record<string, unknown> = {};
  if (scope.dealId) pScope.dealId = scope.dealId;
  if (scope.stageId) pScope.stageId = scope.stageId;
  if (scope.openForDdsId) pScope.openForDdsId = scope.openForDdsId;
  if (scope.includeEffectiveIds) pScope.includeEffectiveIds = true;

  const { data, error } = await supabase.rpc("payment_calendar_slice", {
    p_viewer: { userId: viewer.userId },
    p_scope: pScope,
  });
  if (error) {
    if (isMissingDdsFunction(error)) return null;
    throw error;
  }

  const payload = (data ?? null) as RawSliceResponse | null;
  if (!payload || payload.available !== true) return null;

  const rows = Array.isArray(payload.rows)
    ? (payload.rows as PaymentRow[]).map(normalizeRow)
    : [];
  const receipts = Array.isArray(payload.receipts)
    ? (payload.receipts as CalendarReceipt[]).map(normalizeReceipt)
    : [];
  const unallocated = Array.isArray(payload.unallocated)
    ? (payload.unallocated as UnallocatedReceipt[]).map(normalizeUnallocated)
    : [];

  let effectiveDdsIds: ReadonlySet<string> | null = null;
  if (Array.isArray(payload.effectiveIds)) {
    const ids = new Set<string>();
    for (const item of payload.effectiveIds) {
      if (typeof item === "string" && item.trim()) ids.add(item.trim());
    }
    effectiveDdsIds = ids;
  }

  return {
    calendar: {
      rows,
      receiptsById: new Map(receipts.map((item) => [item.id, item])),
      unallocated,
    },
    today: typeof payload.today === "string" ? payload.today : "",
    hasStatusField: payload.hasStatusField === true,
    effectiveDdsIds,
  };
}
