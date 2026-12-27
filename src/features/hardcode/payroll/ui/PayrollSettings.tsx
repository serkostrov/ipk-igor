import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { fetchPayrollBootstrap, savePayrollSettings } from "../api/payroll-rpc";

export function PayrollSettings() {
  const boot = useAsyncValue(() => fetchPayrollBootstrap(), []);

  if (boot.status === "loading") {
    return <p className="text-sm text-muted-foreground">Загрузка настроек…</p>;
  }
  if (boot.status === "error") {
    return (
      <p className="text-sm text-destructive">
        Не удалось загрузить настройки зарплаты.
      </p>
    );
  }

  return <PayrollSettingsForm settings={boot.value.settings} />;
}

function PayrollSettingsForm({
  settings,
}: {
  settings: Record<string, unknown>;
}) {
  const [ndfl, setNdfl] = useState(String(settings.ndflRate ?? 13));
  const [insurance, setInsurance] = useState(String(settings.insuranceRate ?? 30));
  const [accident, setAccident] = useState(String(settings.accidentRate ?? 0.2));
  const [advanceDay, setAdvanceDay] = useState(String(settings.advanceDay ?? 20));
  const [payoutDay, setPayoutDay] = useState(String(settings.payoutDay ?? 5));
  const [roundMinutes, setRoundMinutes] = useState(
    String(settings.roundMinutes ?? 1),
  );

  async function save() {
    try {
      await savePayrollSettings({
        ndflRate: Number(ndfl),
        insuranceRate: Number(insurance),
        accidentRate: Number(accident),
        advanceDay: Number(advanceDay),
        payoutDay: Number(payoutDay),
        roundMinutes: Number(roundMinutes),
        taxRates: [
          {
            from: "2026-01-01",
            ndfl: Number(ndfl),
            insurance: Number(insurance),
            accident: Number(accident),
          },
        ],
      });
      toast.success("Настройки зарплаты сохранены");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось сохранить");
    }
  }

  return (
    <div className="grid max-w-xl gap-4">
      <p className="text-sm text-muted-foreground">
        Ставки управленческого расчёта и даты выплат. Привязки сущностей уже
        записаны в документ настроек модуля.
      </p>
      <label className="grid gap-1 text-sm">
        НДФЛ, %
        <Input value={ndfl} onChange={(event) => setNdfl(event.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">
        Страховые взносы, %
        <Input
          value={insurance}
          onChange={(event) => setInsurance(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        Взносы от НС и ПЗ, %
        <Input
          value={accident}
          onChange={(event) => setAccident(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        День аванса
        <Input
          value={advanceDay}
          onChange={(event) => setAdvanceDay(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        День окончательной выплаты
        <Input
          value={payoutDay}
          onChange={(event) => setPayoutDay(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        Округление часов, минуты
        <Input
          value={roundMinutes}
          onChange={(event) => setRoundMinutes(event.target.value)}
        />
      </label>
      <div className="text-xs text-muted-foreground">
        Пользователи: {String(settings.usersEntityId ?? "—")}
      </div>
      <Button type="button" onClick={() => void save()}>
        Сохранить
      </Button>
    </div>
  );
}
