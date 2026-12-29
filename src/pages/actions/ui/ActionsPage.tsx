import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  canEntity,
  canField,
  ROLE_EMPLOYEE_ID,
  useCurrentRole,
} from "@/entities/access";
import {
  SYSTEM_ENTITY_KEY_USERS,
  SYSTEM_USERS_FIELD_ROLE_ID,
  useCurrentUserRecordId,
  useEntityConfig,
} from "@/entities/entity";
import { useMenuConfig } from "@/entities/menu";
import {
  buildCrmCreateCatalog,
  createRecordsFromActions,
  CrmActionCatalog,
  CrmActionResult,
  filterCrmActionGroups,
  resolveCrmActionStagePlan,
  stagePlanStartValue,
  type CrmActionCreateResult,
  type CrmCreateEntityAction,
} from "@/features/crm-actions";
import { EntityRecordDialog } from "@/pages/entity/ui/EntityRecordDialog";

export function ActionsPage({
  onOpenRecord,
}: {
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const menu = useMenuConfig();
  const currentUserRecordId = useCurrentUserRecordId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<CrmCreateEntityAction | null>(null);
  const [result, setResult] = useState<CrmActionCreateResult | null>(null);

  const catalog = useMemo(
    () =>
      buildCrmCreateCatalog({
        role,
        entities,
        menuEntries: menu.entries,
      }),
    [entities, menu.entries, role],
  );
  const visibleGroups = useMemo(
    () => filterCrmActionGroups(catalog, query),
    [catalog, query],
  );

  const selectedEntity = selected
    ? (entities.find((entity) => entity.id === selected.entityId) ?? null)
    : null;
  const stagePlan = selectedEntity
    ? resolveCrmActionStagePlan(selectedEntity, entities, currentUserRecordId)
    : null;
  const canAdvance = Boolean(
    selectedEntity &&
    stagePlan?.nextOptionId &&
    canEntity(role, selectedEntity.id, "update", entities),
  );

  const presetValues = useMemo(() => {
    if (!selectedEntity) return undefined;
    const next: Record<string, string> = {};
    if (selectedEntity.systemKey === SYSTEM_ENTITY_KEY_USERS) {
      next[SYSTEM_USERS_FIELD_ROLE_ID] = ROLE_EMPLOYEE_ID;
    }
    if (stagePlan) {
      next[stagePlan.fieldId] = stagePlanStartValue(stagePlan);
    }
    return Object.keys(next).length > 0 ? next : undefined;
  }, [selectedEntity, stagePlan]);

  const hiddenFieldIds = useMemo(() => {
    if (!stagePlan) return undefined;
    return new Set([stagePlan.fieldId]);
  }, [stagePlan]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-6 md:p-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Действие</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Единая точка запуска операций CRM
        </p>
      </div>

      {result ? (
        <CrmActionResult
          result={result}
          onOpen={(recordId) => onOpenRecord?.(result.entityId, recordId)}
          onDismiss={() => setResult(null)}
        />
      ) : null}

      <CrmActionCatalog
        groups={visibleGroups}
        catalogGroups={catalog}
        query={query}
        onQueryChange={setQuery}
        emptyCatalog={catalog.length === 0}
        onSelect={(action) => {
          setSelected(action);
        }}
      />

      {selectedEntity ? (
        <EntityRecordDialog
          open
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
          entity={selectedEntity}
          entities={entities}
          presetValues={presetValues}
          hiddenFieldIds={hiddenFieldIds}
          requireAccountPassword={
            selectedEntity.systemKey === SYSTEM_ENTITY_KEY_USERS
          }
          titleOverride={selected?.title}
          submitLabel={
            selectedEntity.systemKey === SYSTEM_ENTITY_KEY_USERS
              ? "Создать аккаунт"
              : "Создать"
          }
          secondarySubmitLabel={
            canAdvance && stagePlan?.nextOptionName
              ? `Создать и перевести на «${stagePlan.nextOptionName}»`
              : undefined
          }
          onOpenRelation={onOpenRecord}
          onSubmit={async (values, meta) => {
            const nextValues = { ...values };
            if (
              stagePlan &&
              canField(role, selectedEntity.id, stagePlan.fieldId, "edit")
            ) {
              nextValues[stagePlan.fieldId] = stagePlanStartValue(stagePlan);
            }
            const created = await createRecordsFromActions({
              role,
              entity: selectedEntity,
              entities,
              values: nextValues,
              recordId: meta.recordId,
              password: meta.password,
              advance: Boolean(meta.advanceStage),
              stagePlan,
            });
            setResult(created);
            if (created.advanceBlocked) {
              toast.warning("Переход на следующую стадию недоступен", {
                description:
                  "Запись создана и осталась на стартовой стадии. Откройте карточку, чтобы продолжить.",
              });
            }
          }}
        />
      ) : null}
    </div>
  );
}
