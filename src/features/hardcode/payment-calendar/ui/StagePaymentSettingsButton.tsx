import { useState, useSyncExternalStore } from "react";
import { useEntityConfig, type Entity } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { notifyError } from "@/shared/lib/notify";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { SettingSelect } from "@/shared/ui/setting-controls";
import {
  blankContractPaymentSettings,
  fetchPaymentSettingsForEdit,
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  savePaymentSettings,
  subscribeContractPaymentSettings,
  type ContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";
import {
  getPaymentBinding,
  paymentBindingOptions,
  stagePaymentBindings,
} from "../model/stage-payment-bindings";

type SettingsDocument = {
  settings: ContractPaymentSettings;
  updatedAt: string | null;
};

function PaymentBindingsForm({
  document,
  onClose,
}: {
  document: SettingsDocument;
  onClose: () => void;
}) {
  const { entities } = useEntityConfig();
  const [draft, setDraft] = useState(document.settings);
  const [saving, setSaving] = useState(false);
  const fields = stagePaymentBindings.map((slot) => ({
    slot,
    value: getPaymentBinding(draft, slot),
    options: paymentBindingOptions(slot, draft, entities),
  }));
  const distinctOrders =
    new Set([draft.order.advance, draft.order.mixed, draft.order.postpay])
      .size === 3;
  const valid =
    distinctOrders &&
    fields.every(
      ({ value, options }) =>
        Boolean(value) && options.some((option) => option.value === value),
    );

  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    try {
      await savePaymentSettings(draft, document.updatedAt);
      onClose();
    } catch (error) {
      notifyError("Не удалось сохранить привязки оплаты", error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(({ slot, value, options }) => (
          <SettingSelect
            key={slot.section + slot.key}
            id={`payment-${slot.section}-${slot.key}`}
            title={slot.title}
            value={value}
            options={options}
            disabled={saving}
            noOptionsLabel="В настройках сущности нет подходящих полей или вариантов"
            onChange={(next) => {
              if (next)
                setDraft((current) => ({
                  ...current,
                  [slot.section]: {
                    ...current[slot.section],
                    [slot.key]: next,
                  },
                }));
            }}
          />
        ))}
      </div>
      {!distinctOrders && (
        <p className="text-sm text-destructive">
          Выберите три разных варианта порядка оплаты.
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" disabled={saving} onClick={onClose}>
          Отмена
        </Button>
        <Button
          disabled={!valid || saving || draft === document.settings}
          onClick={save}
        >
          Сохранить
        </Button>
      </DialogFooter>
    </>
  );
}

function PaymentBindingsEditor({ onClose }: { onClose: () => void }) {
  const document = useAsyncValue(fetchPaymentSettingsForEdit, []);
  if (document.status === "error")
    return <p role="alert">Не удалось загрузить привязки оплаты.</p>;
  if (document.status !== "ready")
    return <p role="status">Загрузка привязок…</p>;
  return (
    <PaymentBindingsForm
      document={{
        settings: document.value.settings ?? blankContractPaymentSettings(),
        updatedAt: document.value.updatedAt,
      }}
      onClose={onClose}
    />
  );
}

export function StagePaymentSettingsButton({ entity }: { entity: Entity }) {
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  const settings = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);
  const [open, setOpen] = useState(false);
  if (
    settings.status !== "ready" ||
    entity.id !== settings.value?.stageEntityId
  )
    return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Привязки оплаты
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Привязки оплаты</DialogTitle>
            <DialogDescription>
              Поля этапа, договора и деталей оплаты, из которых сделка и
              платёжный календарь получают данные.
            </DialogDescription>
          </DialogHeader>
          {open && <PaymentBindingsEditor onClose={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
