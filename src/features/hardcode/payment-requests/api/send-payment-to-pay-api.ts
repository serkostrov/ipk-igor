import { getEntityConfig, invalidateErEntityRecords } from "@/entities/entity";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import {
  isPaymentRegistryEntity,
  isPaymentRequestEntity,
} from "../model/match";

export type PaymentRequestSendToPayResult = {
  requestId: string;
  paymentId: string;
  paymentDate: string;
};

function parseResult(raw: unknown): PaymentRequestSendToPayResult {
  const row =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const requestId = String(row.requestId ?? "").trim();
  const paymentId = String(row.paymentId ?? "").trim();
  const paymentDate = String(row.paymentDate ?? "").trim();
  if (!requestId || !paymentId || !paymentDate) {
    throw new Error("Сервер не вернул результат перевода в оплату");
  }
  return { requestId, paymentId, paymentDate };
}

/** Move the distribution remainder to «В оплате» with an agreed date. */
export async function sendPaymentRequestToPay(options: {
  requestId: string;
  paymentDate: string;
}): Promise<PaymentRequestSendToPayResult> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase не настроен");
  }
  const requestId = options.requestId.trim();
  const paymentDate = options.paymentDate.trim();
  if (!requestId) throw new Error("Не указана заявка");
  if (!paymentDate) throw new Error("Укажите дату платежа");

  const { data, error } = await supabase.rpc(
    "prp_send_payment_request_to_pay",
    {
      p_request_id: requestId,
      p_payment_date: paymentDate,
    },
  );
  if (error) {
    throw new Error(error.message || "Не удалось перевести заявку в оплату");
  }
  const result = parseResult(data);
  const entities = getEntityConfig().entities;
  const requestEntity = entities.find((entity) =>
    isPaymentRequestEntity(entity),
  );
  const paymentEntity = entities.find((entity) =>
    isPaymentRegistryEntity(entity),
  );
  if (requestEntity) {
    invalidateErEntityRecords(requestEntity.id, [result.requestId]);
  }
  if (paymentEntity) {
    invalidateErEntityRecords(paymentEntity.id, [result.paymentId]);
  }
  return result;
}
