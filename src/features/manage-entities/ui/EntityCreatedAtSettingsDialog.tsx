import { useState } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { SettingLabel, SettingSwitch } from "@/shared/ui/setting-controls";
import {
  DEFAULT_ENTITY_CREATED_AT_LABEL,
  resolveEntityCreatedAtSettings,
  setEntityCreatedAtSettings,
  type Entity,
  type EntityCreatedAtSettings,
} from "@/entities/entity";

type EntityCreatedAtSettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entity: Entity;
};

function CreatedAtSettingsForm({
  entity,
  onClose,
}: {
  entity: Entity;
  onClose: () => void;
}) {
  const initial = resolveEntityCreatedAtSettings(entity);
  const [label, setLabel] = useState(initial.label);
  const [showOnRecord, setShowOnRecord] = useState(initial.showOnRecord);
  const [showInFilters, setShowInFilters] = useState(initial.showInFilters);

  const previewLabel = label.trim() || DEFAULT_ENTITY_CREATED_AT_LABEL;

  function save() {
    const next: EntityCreatedAtSettings = {
      label: label.trim(),
      showOnRecord,
      showInFilters,
    };
    setEntityCreatedAtSettings(entity.id, next);
    onClose();
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Дата и время создания</DialogTitle>
        <DialogDescription>
          Системная метка записи — не поле формы. Настраивается отдельно для
          каждой сущности.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <SettingLabel
            htmlFor="entity-created-at-label"
            title="Название строки"
            description="Текст перед датой на карточке записи и в фильтре"
          />
          <Input
            id="entity-created-at-label"
            value={label}
            placeholder={DEFAULT_ENTITY_CREATED_AT_LABEL}
            onChange={(event) => setLabel(event.target.value)}
          />
          <p className="rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-center text-xs text-muted-foreground">
            {previewLabel} 11.12.2026 17:20
          </p>
        </div>

        <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/15 p-3">
          <SettingSwitch
            id="entity-created-at-show-on-record"
            title="На карточке записи"
            description="Показывать метку внизу страницы записи"
            checked={showOnRecord}
            onCheckedChange={setShowOnRecord}
          />
          <SettingSwitch
            id="entity-created-at-show-in-filters"
            title="Фильтр на странице сущности"
            description="Диапазон дат в панели фильтров списка"
            checked={showInFilters}
            onCheckedChange={setShowInFilters}
          />
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Отмена
        </Button>
        <Button type="button" onClick={save}>
          Сохранить
        </Button>
      </DialogFooter>
    </>
  );
}

export function EntityCreatedAtSettingsDialog({
  open,
  onOpenChange,
  entity,
}: EntityCreatedAtSettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent forceOverlay className="sm:max-w-md">
        {open ? (
          <CreatedAtSettingsForm
            key={entity.id}
            entity={entity}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
