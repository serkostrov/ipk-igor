import { useState } from "react";
import { isAdminRole, useCurrentRole } from "@/entities/access";
import {
  formatRecordFieldValue,
  getEntityConfig,
  getEntityRecordById,
  getEntityRecordTitle,
  getEntityValueContext,
  parseEntityRelationIds,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { notifyError } from "@/shared/lib/notify";
import { Button } from "@/shared/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  listRelatedLeads,
  type RelatedLeadSyncRow,
} from "../api/related-leads-api";
import { retryRelatedLeadsSync } from "../lib/sync-related-leads";
import {
  findLeadFieldByName,
  findLeadRelatedDirectionsField,
  findLeadRelatedErrorField,
  findLeadRelatedStatusField,
} from "../model/fields";

type RelatedLeadView = RelatedLeadSyncRow & {
  title: string;
  directions: string;
  chief: string;
  gip: string;
  stage: string;
  legalName: string;
};

function listLabel(entity: Entity, fieldName: string, value: string): string {
  const field = findLeadFieldByName(entity, fieldName, "list");
  if (!field) return value || "—";
  const option = field.listOptions.find((item) => item.id === value);
  return option?.name ?? (value || "—");
}

function displayField(
  ctx: ReturnType<typeof getEntityValueContext>,
  entity: Entity,
  record: EntityRecord | undefined,
  field: EntityField | null,
): string {
  if (!record || !field) return "—";
  const value = formatRecordFieldValue(ctx, entity, record, field).trim();
  return value && value !== "—" ? value : "—";
}

function statusLabel(
  entity: Entity,
  child: EntityRecord | undefined,
  linkStatus: string,
): string {
  const statusField = findLeadRelatedStatusField(entity);
  if (child && statusField) {
    const label = listLabel(
      entity,
      "Статус создания связанного лида",
      child.values[statusField.id] ?? "",
    );
    if (label && label !== "—") return label;
  }
  if (linkStatus === "created") return "Создан";
  if (linkStatus === "error") return "Ошибка";
  return linkStatus || "—";
}

async function primeRelationTargets(
  record: EntityRecord,
  entity: Entity,
  entities: readonly Entity[],
): Promise<void> {
  for (const field of entity.fields) {
    if (field.type !== "relation") continue;
    const target = entities.find((item) => item.id === field.relationEntityId);
    if (!target) continue;
    for (const id of parseEntityRelationIds(record.values[field.id])) {
      await getEntityRecordById(target, id);
    }
  }
}

async function primeLookupRecords(
  entity: Entity,
  child: EntityRecord,
  entities: readonly Entity[],
): Promise<void> {
  await primeRelationTargets(child, entity, entities);
  const funnelField = findLeadFieldByName(entity, "Воронка", "relation");
  const funnelId = funnelField
    ? parseEntityRelationIds(child.values[funnelField.id])[0]
    : undefined;
  const funnelEntity =
    entities.find((item) => item.id === funnelField?.relationEntityId) ?? null;
  const funnel =
    funnelEntity && funnelId
      ? await getEntityRecordById(funnelEntity, funnelId)
      : undefined;
  if (!funnel || !funnelEntity) return;
  await primeRelationTargets(funnel, funnelEntity, entities);
}

async function loadRelatedLeadViews(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<RelatedLeadView[]> {
  const links = await listRelatedLeads(record.id);
  const directionsField = findLeadRelatedDirectionsField(entity);
  const errorField = findLeadRelatedErrorField(entity);
  const gipField = findLeadFieldByName(entity, "ГИП", "relation");
  const giField = findLeadFieldByName(entity, "Главный инженер");
  const stageField = findLeadFieldByName(entity, "Стадия", "list");
  const legalField = findLeadFieldByName(entity, "Юрлицо");
  const next: RelatedLeadView[] = [];
  for (const link of links) {
    const child = link.childLeadId
      ? await getEntityRecordById(entity, link.childLeadId)
      : undefined;
    if (child) await primeLookupRecords(entity, child, entities);
    const liveEntities = getEntityConfig().entities;
    const ctx = getEntityValueContext(liveEntities, null);
    next.push({
      ...link,
      title: child
        ? getEntityRecordTitle(ctx, entity, child, "").trim() || child.id
        : "Лид ещё не создан",
      directions: displayField(ctx, entity, child, directionsField),
      chief: displayField(ctx, entity, child, giField),
      gip: displayField(ctx, entity, child, gipField),
      stage: displayField(ctx, entity, child, stageField),
      legalName: displayField(ctx, entity, child, legalField),
      error:
        link.error ||
        (child && errorField ? child.values[errorField.id] || null : null),
      status: statusLabel(entity, child, link.status),
    });
  }
  return next;
}

export function RelatedLeadsTab({
  entity,
  record,
  entities,
  onOpenRelation,
}: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const role = useCurrentRole();
  const canRetry = isAdminRole(role);
  const [reloadKey, setReloadKey] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const result = useAsyncValue(async () => {
    void reloadKey;
    return loadRelatedLeadViews(entity, record, entities);
  }, [entity, record, entities, reloadKey]);
  const rows = result.status === "ready" ? result.value : [];

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Лиды юрлиц, чьи отделы выбраны в разборе ТКП.
        </p>
        {canRetry ? (
          <Button
            variant="outline"
            disabled={retrying}
            onClick={() => {
              void (async () => {
                setRetrying(true);
                try {
                  await retryRelatedLeadsSync(record.id);
                  setReloadKey((value) => value + 1);
                } catch (error) {
                  notifyError("Не удалось повторить создание", error);
                } finally {
                  setRetrying(false);
                }
              })();
            }}
          >
            Повторить создание
          </Button>
        ) : null}
      </div>
      {result.status === "loading" ? (
        <p className="text-sm text-muted-foreground">Загрузка…</p>
      ) : result.status === "error" ? (
        <p className="text-sm text-destructive">
          Не удалось загрузить связанные лиды.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Связанных лидов пока нет. Они появятся после выбора отделов в разборе
          ТКП.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Лид</TableHead>
              <TableHead>Юрлицо</TableHead>
              <TableHead>Направления</TableHead>
              <TableHead>Главный инженер</TableHead>
              <TableHead>ГИП</TableHead>
              <TableHead>Стадия</TableHead>
              <TableHead>Статус</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={`${row.legalEntityId}:${row.childLeadId ?? "none"}`}
              >
                <TableCell>
                  {row.childLeadId ? (
                    <button
                      type="button"
                      className="text-left text-primary underline-offset-2 hover:underline"
                      onClick={() =>
                        onOpenRelation?.(entity.id, row.childLeadId!)
                      }
                    >
                      {row.title}
                    </button>
                  ) : (
                    row.title
                  )}
                  {row.error ? (
                    <div className="text-xs text-destructive">{row.error}</div>
                  ) : null}
                </TableCell>
                <TableCell>{row.legalName}</TableCell>
                <TableCell>{row.directions}</TableCell>
                <TableCell>{row.chief}</TableCell>
                <TableCell>{row.gip}</TableCell>
                <TableCell>{row.stage}</TableCell>
                <TableCell>{row.status || "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export function RelatedLeadParentBanner({
  entity,
  record,
  onOpenRelation,
}: {
  entity: Entity;
  record: EntityRecord;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const parentField = findLeadFieldByName(entity, "Основной лид", "relation");
  const parentId = parentField
    ? parseEntityRelationIds(record.values[parentField.id])[0]
    : undefined;
  const result = useAsyncValue(async () => {
    if (!parentId) return "";
    const parent = await getEntityRecordById(entity, parentId);
    if (!parent) return parentId;
    return (
      getEntityRecordTitle(
        getEntityValueContext([entity], null),
        entity,
        parent,
        "",
      ).trim() || parent.id
    );
  }, [entity, parentId]);

  if (!parentId) return null;
  const title = result.status === "ready" ? result.value : "";
  return (
    <div className="mb-3 rounded-md border border-border px-3 py-2 text-sm">
      Основной лид:{" "}
      <button
        type="button"
        className="text-primary underline-offset-2 hover:underline"
        onClick={() => onOpenRelation?.(entity.id, parentId)}
      >
        {title || "Открыть"}
      </button>
    </div>
  );
}
