import { formatEntityDecimalTotal } from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import { moneyOrDash } from "../../deal-card/model/format";
import { paymentVat } from "../model/amounts";
import type { PaymentAmount } from "../model/types";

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

export function PaymentAmountBreakdown({
  amount,
  compact = false,
}: {
  amount: PaymentAmount | null;
  compact?: boolean;
}) {
  const values = [
    { label: "Всего", value: amount?.amount },
    { label: "Без НДС", value: amount?.amountWithoutVat },
    { label: "НДС", value: amount && paymentVat(amount) },
  ];

  return (
    <span className="grid min-w-0 gap-0.5 text-[11px] leading-4 tabular-nums">
      {values.map(({ label, value }, index) => {
        const text =
          compact && value != null
            ? formatEntityDecimalTotal(value)
            : moneyOrDash(value);
        return (
          <span
            key={label}
            className="flex items-baseline justify-between gap-1.5"
          >
            <span className="shrink-0 text-muted-foreground">{label}</span>
            <span
              className={cn("min-w-0 truncate", index === 0 && "font-semibold")}
              title={text}
            >
              {text}
            </span>
          </span>
        );
      })}
    </span>
  );
}
