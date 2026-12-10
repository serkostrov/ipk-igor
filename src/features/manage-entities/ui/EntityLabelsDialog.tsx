import { useState, type ReactNode } from "react";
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
import { SettingLabel } from "@/shared/ui/setting-controls";
import {
  ENTITY_VIEW_OPTIONS,
  getEntityBrowseViews,
  getEntityRecordDialogTexts,
  updateEntity,
  type Entity,
  type EntityBrowseView,
  type EntityLabels,
} from "@/entities/entity";

type EntityLabelsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entity: Entity;
};

/** Captions as typed: a blank falls back to the common wording. */
type LabelsDraft = {
  views: Partial<Record<EntityBrowseView, string>>;
  timelineRows: string;
  create: string;
  edit: string;
  fields: string;
};

function toDraft(labels: EntityLabels | null | undefined): LabelsDraft {
  return {
    views: { ...labels?.views },
    timelineRows: labels?.timelineRows ?? "",
    create: labels?.record?.create ?? "",
    edit: labels?.record?.edit ?? "",
    fields: labels?.record?.fields ?? "",
  };
}

function toLabels(draft: LabelsDraft): EntityLabels {
  return {
    views: draft.views,
    timelineRows: draft.timelineRows,
    record: {
      create: draft.create,
      edit: draft.edit,
      fields: draft.fields,
    },
  };
}

function defaultViewLabel(view: EntityBrowseView): string {
  return (
    ENTITY_VIEW_OPTIONS.find((option) => option.value === view)?.label ?? view
  );
}

function CaptionInput({
  id,
  title,
  placeholder,
  value,
  onChange,
}: {
  id: string;
  title: string;
  /** The wording used when the caption is blank. */
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <SettingLabel htmlFor={id} title={title} />
      <Input
        id={id}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function SettingsSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-0.5 px-0.5">
        <h3 className="text-sm font-medium tracking-tight text-foreground">
          {title}
        </h3>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/15 p-3">
        {children}
      </div>
    </section>
  );
}

function LabelsForm({
  entity,
  onClose,
}: {
  entity: Entity;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<LabelsDraft>(() => toDraft(entity.labels));
  const browseViews = getEntityBrowseViews(entity.views);

  function patch(next: Partial<LabelsDraft>) {
    setDraft((current) => ({ ...current, ...next }));
  }

  // The record dialog as it will read with the captions typed so far.
  const createTexts = getEntityRecordDialogTexts(
    {
      name: entity.name,
      namePlural: entity.namePlural,
      labels: toLabels(draft),
    },
    "create",
  );
  const editTexts = getEntityRecordDialogTexts(
    {
      name: entity.name,
      namePlural: entity.namePlural,
      labels: toLabels(draft),
    },
    "edit",
  );

  function save() {
    updateEntity(entity.id, {
      // The store trims the captions and drops the blank ones.
      labels: toLabels({
        ...draft,
        views: Object.fromEntries(
          browseViews.map((view) => [view, draft.views[view] ?? ""]),
        ),
      }),
    });
    onClose();
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Подписи в интерфейсе</DialogTitle>
        <DialogDescription>
          Названия вкладок и окна записи этой сущности. Пустое поле — общая
          подпись.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-5">
        <SettingsSection
          title="Вкладки"
          description="Названия разделов над списком записей"
        >
          <div className="grid grid-cols-2 gap-3">
            {browseViews.map((view) => (
              <CaptionInput
                key={view}
                id={`entity-label-view-${view}`}
                title={`Вкладка «${defaultViewLabel(view)}»`}
                placeholder={defaultViewLabel(view)}
                value={draft.views[view] ?? ""}
                onChange={(next) =>
                  patch({ views: { ...draft.views, [view]: next } })
                }
              />
            ))}
          </div>
          {entity.views.includes("timeline") ? (
            <CaptionInput
              id="entity-label-timeline-rows"
              title="Строки графика"
              placeholder="Записи"
              value={draft.timelineRows}
              onChange={(timelineRows) => patch({ timelineRows })}
            />
          ) : null}
        </SettingsSection>

        <SettingsSection
          title="Окно записи"
          description="Заголовок и подсказка при создании и редактировании"
        >
          <div className="grid grid-cols-2 gap-3">
            <CaptionInput
              id="entity-label-record-create"
              title="Создание"
              placeholder="Новая запись"
              value={draft.create}
              onChange={(create) => patch({ create })}
            />
            <CaptionInput
              id="entity-label-record-edit"
              title="Редактирование"
              placeholder="Редактировать запись"
              value={draft.edit}
              onChange={(edit) => patch({ edit })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <CaptionInput
              id="entity-label-record-fields"
              title="Что заполняют"
              placeholder="сущности «{{entity}}»"
              value={draft.fields}
              onChange={(fields) => patch({ fields })}
            />
            <p className="text-[11px] leading-snug text-muted-foreground">
              В родительном падеже. {"{{entity}}"} заменяется на название
              сущности.
            </p>
          </div>
          <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-background/80 px-3 py-2.5 text-xs leading-relaxed">
            <p>
              <span className="font-medium text-foreground">
                {createTexts.title}
              </span>
              <span className="text-muted-foreground">
                {" "}
                — {createTexts.description}
              </span>
            </p>
            <p>
              <span className="font-medium text-foreground">
                {editTexts.title}
              </span>
              <span className="text-muted-foreground">
                {" "}
                — {editTexts.description}
              </span>
            </p>
          </div>
        </SettingsSection>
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

export function EntityLabelsDialog({
  open,
  onOpenChange,
  entity,
}: EntityLabelsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent forceOverlay className="sm:max-w-lg">
        {open ? (
          <LabelsForm
            key={entity.id}
            entity={entity}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
