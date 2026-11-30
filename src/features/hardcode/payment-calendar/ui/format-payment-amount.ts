import { moneyOrDash } from "../../deal-card/model/format";
import {
  getPaymentAmountValue,
  type PaymentAmountMode,
} from "../model/amounts";
import type { PaymentAmount } from "../model/types";

export function formatPaymentAmount(
  amount: PaymentAmount | null,
  mode: PaymentAmountMode,
) {
  return moneyOrDash(getPaymentAmountValue(amount, mode));
}
