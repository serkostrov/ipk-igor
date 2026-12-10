import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import type { PaymentAllocation, StagePaymentKind } from "../model/types";

type AllocationRow = {
  id: string;
  dds_record_id: string;
  stage_id: string;
  part_kind: StagePaymentKind;
  amount: number | string;
};

export type PaymentAllocationInput = {
  stageId: string;
  partKind: StagePaymentKind;
  amount: number;
};

const PAGE_SIZE = 1000;

function toAllocation(row: AllocationRow): PaymentAllocation {
  return {
    id: row.id,
    ddsRecordId: row.dds_record_id,
    stageId: row.stage_id,
    partKind: row.part_kind,
    amount: Number(row.amount),
  };
}

/** The migration is not applied yet: PostgREST cannot find the table. */
function isMissingTable(error: { code?: string } | null) {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

/** Manual links «операция ДДС → плановый платёж», optionally scoped by receipt or stage. */
export async function fetchPaymentAllocations(
  ddsRecordId?: string,
  stageId?: string,
): Promise<PaymentAllocation[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const out: PaymentAllocation[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = supabase
      .from("payment_allocations")
      .select("id, dds_record_id, stage_id, part_kind, amount");
    if (ddsRecordId) query.eq("dds_record_id", ddsRecordId);
    if (stageId) query.eq("stage_id", stageId);
    const { data, error } = await query
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
    const page = (data ?? []) as AllocationRow[];
    out.push(...page.map(toAllocation));
    if (page.length < PAGE_SIZE) return out;
  }
}

/** Operations explicitly left unallocated, including previously removed links. */
export async function fetchManualReceiptIds(): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  if (!isSupabaseConfigured || !supabase) return ids;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("payment_receipt_manual_mode")
      .select("dds_record_id")
      .order("dds_record_id")
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) {
      if (isMissingTable(error)) return ids; // Compatible during migration rollout.
      throw error;
    }
    for (const item of data ?? []) ids.add(item.dds_record_id);
    if ((data?.length ?? 0) < PAGE_SIZE) return ids;
  }
}

/** Replaces the whole set of links of one operation (validated in the DB). */
export async function replacePaymentAllocations(
  ddsRecordId: string,
  operationAmount: number | null,
  items: readonly PaymentAllocationInput[],
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.rpc("replace_payment_allocations", {
    p_dds_record_id: ddsRecordId,
    p_operation_amount: operationAmount,
    p_allocations: items.map((item) => ({
      stageId: item.stageId,
      partKind: item.partKind,
      amount: item.amount,
    })),
  });
  if (error) {
    if (isMissingTable(error) || error.code === "PGRST202") {
      throw new Error(
        "Привязка к плановым платежам недоступна: на сервере не применена миграция payment_allocations.",
      );
    }
    throw error;
  }
}
