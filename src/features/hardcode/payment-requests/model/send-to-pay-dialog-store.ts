import { extractIsoDate, todayIsoDate } from "@/shared/lib/business-days";

export type PaymentSendToPayDialogState = {
  requestId: string;
  title: string;
  defaultDate: string;
};

type PendingSend = PaymentSendToPayDialogState & {
  resolve: (sent: boolean) => void;
};

let pending: PendingSend | null = null;
let snapshot: PaymentSendToPayDialogState | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribePaymentSendToPayDialog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPaymentSendToPayDialog(): PaymentSendToPayDialogState | null {
  return snapshot;
}

export function requestPaymentSendToPayDialog(input: {
  requestId: string;
  title: string;
  defaultDate?: string | null;
}): Promise<boolean> {
  if (pending) pending.resolve(false);
  const defaultDate = extractIsoDate(input.defaultDate) ?? todayIsoDate();
  return new Promise((resolve) => {
    pending = {
      requestId: input.requestId,
      title: input.title.trim() || "Заявка на оплату",
      defaultDate,
      resolve,
    };
    snapshot = {
      requestId: pending.requestId,
      title: pending.title,
      defaultDate: pending.defaultDate,
    };
    emit();
  });
}

export function closePaymentSendToPayDialog(sent: boolean) {
  const current = pending;
  pending = null;
  snapshot = null;
  emit();
  current?.resolve(sent);
}
