import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { cn } from "@/shared/lib/cn";
import { PAYMENT_AMOUNT_MODES, type PaymentAmountMode } from "../model/amounts";

export function PaymentDisplayControls({
  amountMode,
  onAmountModeChange,
  showDeviations,
  onShowDeviationsChange,
  className,
}: {
  amountMode: PaymentAmountMode;
  onAmountModeChange: (value: PaymentAmountMode) => void;
  showDeviations: boolean;
  onShowDeviationsChange?: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-wrap items-center justify-end gap-2", className)}
    >
      <Tabs
        value={amountMode}
        onValueChange={(next) => {
          if (next === "gross" || next === "net") onAmountModeChange(next);
        }}
      >
        <TabsList aria-label="Отображение НДС" className="!h-7 gap-0.5 p-0.5">
          {PAYMENT_AMOUNT_MODES.map(({ value, label }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="h-full px-2 text-xs"
            >
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {onShowDeviationsChange ? (
        <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={showDeviations}
            onChange={(event) => onShowDeviationsChange(event.target.checked)}
            className="size-4 accent-primary"
          />
          Показывать отклонения
        </label>
      ) : null}
    </div>
  );
}
