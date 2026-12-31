import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";

export type PaymentRequestSplitResult = {
  requestId: string;
  newRequestId: string;
  newPaymentId: string;
  splitAmount: number;
  remainder: number;
  paymentId: string;
};

function asNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseResult(raw: unknown): PaymentRequestSplitResult {
  const row =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const requestId = String(row.requestId ?? "").trim();
  const newRequestId = String(row.newRequestId ?? "").trim();
  const newPaymentId = String(row.newPaymentId ?? "").trim();
  const paymentId = String(row.paymentId ?? "").trim();
  if (!requestId || !newRequestId || !newPaymentId) {
    throw new Error("Сервер не вернул результат дробления");
  }
  return {
    requestId,
    newRequestId,
    newPaymentId,
    paymentId,
    splitAmount: asNumber(row.splitAmount),
    remainder: asNumber(row.remainder),
  };
}

/** Cut `splitAmount` (net) from the request into a new request+registry pair. */
export async function splitPaymentRequestPart(options: {
  requestId: string;
  splitAmount: number;
  paymentDate: string;
}): Promise<PaymentRequestSplitResult> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase не настроен");
  }
  const requestId = options.requestId.trim();
  const paymentDate = options.paymentDate.trim();
  if (!requestId) throw new Error("Не указана заявка");
  if (!(options.splitAmount > 0)) {
    throw new Error("Сумма отделения должна быть больше 0");
  }
  if (!paymentDate) throw new Error("Укажите дату части");

  const { data, error } = await supabase.rpc("prp_split_payment_request_part", {
    p_request_id: requestId,
    p_split_amount: options.splitAmount,
    p_payment_date: paymentDate,
  });
  if (error) {
    throw new Error(error.message || "Не удалось отделить сумму");
  }
  return parseResult(data);
}
