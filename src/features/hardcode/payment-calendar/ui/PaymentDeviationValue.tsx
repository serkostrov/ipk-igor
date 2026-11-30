import { formatEntityDecimalTotal } from "@/entities/entity";
import { moneyOrDash } from "../../deal-card/model/format";

export function PaymentDeviationValue({
  value,
  compact = false,
}: {
  value: number | null;
  compact?: boolean;
}) {
  if (value == null) return "—";
  const formatted = compact
    ? formatEntityDecimalTotal(value)
    : moneyOrDash(value);
  return value > 0 ? `+${formatted}` : formatted;
}
