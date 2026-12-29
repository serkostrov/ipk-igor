import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/cn";
import {
  getRelationGroupsLevelEntityId,
  parseEntityListValueIds,
  parseEntityRelationGroups,
  parseEntityRelationIds,
  keepStoredRelationGroupsCatalogId,
  pruneEntityRelationGroupsNodes,
  resolveRelationGroupsModeDepth,
  serializeEntityListValueIds,
  serializeEntityRelationGroups,
  serializeEntityRelationIds,
  updateRelationGroupsNodeChildren,
  type EntityRelationGroupNode,
  type EntityRelationGroupsMode,
} from "../model/field";
import {
  formatRecordFieldValue,
  recordMatchesRelationGroupsFilter,
  type EntityValueContext,
} from "../model/field-value";
import {
  getEntityDisplayName,
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  getRelationRecordOptions,
  isEntityRelationRecordGhost,
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityRelationFilter,
  type EntityRelationGroupsLevel,
  type RelationRecordOption,
} from "../model/types";
import { withDepartmentProductionCatalogFilter } from "../model/departments";
import { ListSelect } from "./ListSelect";
import { RelationSelect } from "./RelationSelect";

const EMPTY_HIDDEN_NESTED: ReadonlySet<string> = new Set();

type RelationGroupsFieldControlProps = {
  id: string;
  ctx: EntityValueContext;
  field: EntityField;
  value: string;
  onChange: (value: string) => void;
  mode?: EntityRelationGroupsMode;
  /**
   * Nested record ids hidden from the picker (chips + options) at depth ≥ 1.
   * Still may exist in the stored value — used by product hardcodes («ГИП»).
   */
  hiddenNestedRecordIds?: ReadonlySet<string>;
  /**
   * Record that owns this field — used as «эта запись» for catalog filters
   * (matches / equalsRecordField). Prefer over the tree parent (stage).
   */
  catalogFilterSource?: { entity: Entity; record: EntityRecord } | null;
  /**
   * Optional label extras override (e.g. product hardcode: «ГИП» → parent GIP).
   * Return `null` to keep the default catalog extras.
   */
  resolveRecordExtras?: (args: {
    entity: Entity;
    recordId: string;
    depth: number;
    fieldIds: readonly string[];
    defaultExtras: string;
  }) => string | null;
  /**
   * When set, a level's options are limited to these record ids.
   * Missing entity id — no options (still loading or denied).
   */
  allowedRecordIds?: ReadonlyMap<string, ReadonlySet<string>>;
};

function formatRecordExtras(
  ctx: EntityValueContext,
  entity: Entity,
  recordId: string,
  fieldIds: readonly string[],
): string {
  if (fieldIds.length === 0) return "";
  const record = ctx.getRecord(entity.id, recordId);
  if (!record) return "";
  const parts: string[] = [];
  for (const fieldId of fieldIds) {
    const extraField = entity.fields.find((item) => item.id === fieldId);
    if (!extraField) continue;
    const text = formatRecordFieldValue(ctx, entity, record, extraField);
    if (!text || text === "—") continue;
    parts.push(text);
  }
  return parts.join(" · ");
}

/** True when the catalog record exists and has a real title (not a ghost). */
function isSelectableRecord(
  entity: Entity | null | undefined,
  id: string,
  ctx: EntityValueContext,
) {
  if (!entity || !id.trim()) return false;
  if (!ctx.getRecord(entity.id, id)) return false;
  return !isEntityRelationRecordGhost(entity, id, ctx.entities, ctx);
}

/** Keep a stored tree id unless this context already resolved it as a ghost. */
function isKeptStoredGroupRecord(
  entity: Entity | null | undefined,
  id: string,
  ctx: EntityValueContext,
) {
  if (!entity || !id.trim()) return false;
  const record = ctx.getRecord(entity.id, id);
  return keepStoredRelationGroupsCatalogId(
    Boolean(record),
    record ? isEntityRelationRecordGhost(entity, id, ctx.entities, ctx) : false,
  );
}

function isSelectableListOption(
  field: EntityField | null | undefined,
  id: string,
) {
  if (!field || field.type !== "list" || !id.trim()) return false;
  const option = field.listOptions.find((item) => item.id === id);
  if (!option) return false;
  return Boolean(option.name.trim());
}

function recordTitle(
  entity: Entity,
  recordId: string,
  ctx: EntityValueContext,
) {
  const record = ctx.getRecord(entity.id, recordId);
  if (!record) return "Удалённая запись";
  return (
    resolveRelationRecordLabel(entity, recordId, ctx.entities, ctx) ??
    "Без названия"
  );
}

function enrichOptions(
  base: RelationRecordOption[],
  fieldIds: readonly string[],
  resolveExtras: (recordId: string, fieldIds: readonly string[]) => string,
): RelationRecordOption[] {
  if (fieldIds.length === 0) return base;
  return base.map((option) => {
    const extras = resolveExtras(option.id, fieldIds);
    return extras
      ? { ...option, label: `${option.label} · ${extras}` }
      : option;
  });
}

/** Keep already-selected ids visible as chips even when a catalog filter hides them. */
function withSelectedOptions(
  entity: Entity,
  options: readonly RelationRecordOption[],
  selectedIds: readonly string[],
  entities: readonly Entity[],
): RelationRecordOption[] {
  if (selectedIds.length === 0) return [...options];
  const known = new Set(options.map((option) => option.id));
  const extra: RelationRecordOption[] = [];
  for (const id of selectedIds) {
    if (!id || known.has(id)) continue;
    const label =
      resolveRelationRecordLabel(entity, id, entities)?.trim() ||
      "Удалённая запись";
    extra.push({ id, label });
    known.add(id);
  }
  return extra.length > 0 ? [...options, ...extra] : [...options];
}

function ItemMeta({ title, extras }: { title: string; extras: string }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium leading-snug" title={title}>
        {title}
      </p>
      {extras ? (
        <p
          className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground"
          title={extras}
        >
          {extras}
        </p>
      ) : null}
    </div>
  );
}

function LevelLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] font-medium leading-none text-muted-foreground">
      {children}
    </p>
  );
}

function NodesGrid({
  layout,
  children,
}: {
  layout: "row" | "column";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        layout === "row"
          ? "grid grid-cols-1 gap-2 sm:grid-cols-2"
          : "flex flex-col gap-2",
      )}
    >
      {children}
    </div>
  );
}

/**
 * Optional whitelist of selectable child ids from the parent record.
 *
 * - `entity` + `limitFieldId` — ids linked on the parent; empty link → no
 *   restriction (same as «Все записи»), otherwise the picker stays unusable.
 * - `field` — the field only defines the catalog (list options / relation
 *   target). Do **not** whitelist from the parent's current value: that value
 *   is what this picker edits, so an empty parent would make the list unusable.
 */
function allowedIdsFromParent(
  ctx: EntityValueContext,
  parentEntity: Entity | null,
  parentId: string,
  level: EntityRelationGroupsLevel,
): Set<string> | null {
  if (level.source.kind === "entity") {
    if (!level.source.limitFieldId || !parentEntity) return null;
    const record = ctx.getRecord(parentEntity.id, parentId);
    if (!record) return null;
    const ids = parseEntityRelationIds(
      record.values[level.source.limitFieldId],
    );
    return ids.length > 0 ? new Set(ids) : null;
  }
  // Field source: catalog comes from the field itself (list options or the
  // relation target entity resolved via `levelEntityAt`).
  return null;
}

function levelCatalogFilter(
  level: EntityRelationGroupsLevel,
): EntityRelationFilter | null {
  return level.source.kind === "entity" ? (level.source.filter ?? null) : null;
}

function passesLevelCatalogFilter(
  ctx: EntityValueContext,
  levelEntity: Entity,
  recordId: string,
  filter: EntityRelationFilter | null,
  parentEntity: Entity | null,
  parentId: string,
): boolean {
  if (!filter) return true;
  const record = ctx.getRecord(levelEntity.id, recordId);
  if (!record) return false;
  const parentRecord =
    parentEntity && parentId
      ? (ctx.getRecord(parentEntity.id, parentId) ?? null)
      : null;
  return recordMatchesRelationGroupsFilter(
    ctx,
    levelEntity,
    record,
    filter,
    parentEntity && parentRecord
      ? { entity: parentEntity, record: parentRecord }
      : null,
  );
}

function seedChildren(
  defaults: readonly string[],
  deeperDefaults: readonly (readonly string[])[],
  isValidId?: (id: string, depth: number) => boolean,
  depth = 1,
): EntityRelationGroupNode[] {
  if (defaults.length === 0) return [];
  return defaults
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && (isValidId ? isValidId(id, depth) : true))
    .map((id) => ({
      id,
      children: seedChildren(
        deeperDefaults[0] ?? [],
        deeperDefaults.slice(1),
        isValidId,
        depth + 1,
      ),
    }));
}

function findNode(
  nodes: readonly EntityRelationGroupNode[],
  path: readonly string[],
): EntityRelationGroupNode | null {
  if (path.length === 0) return null;
  const [head, ...rest] = path;
  const node = nodes.find((item) => item.id === head);
  if (!node) return null;
  if (rest.length === 0) return node;
  return findNode(node.children, rest);
}

export function RelationGroupsFieldControl({
  id,
  ctx,
  field,
  value,
  onChange,
  mode = "full",
  hiddenNestedRecordIds,
  catalogFilterSource = null,
  resolveRecordExtras,
  allowedRecordIds,
}: RelationGroupsFieldControlProps) {
  const hiddenNested = hiddenNestedRecordIds ?? EMPTY_HIDDEN_NESTED;
  const recordAllowed = (entityId: string, recordId: string) => {
    if (!allowedRecordIds) return true;
    return allowedRecordIds.get(entityId)?.has(recordId) ?? false;
  };
  function extrasFor(
    entity: Entity,
    recordId: string,
    depth: number,
    fieldIds: readonly string[],
  ) {
    const defaultExtras = formatRecordExtras(ctx, entity, recordId, fieldIds);
    if (!resolveRecordExtras) return defaultExtras;
    return (
      resolveRecordExtras({
        entity,
        recordId,
        depth,
        fieldIds,
        defaultExtras,
      }) ?? defaultExtras
    );
  }
  const config = field.relationGroups;
  const levels = config?.levels ?? [];
  const modeDepth = resolveRelationGroupsModeDepth(mode);
  const editableThrough =
    modeDepth == null
      ? levels.length - 1
      : Math.min(modeDepth, levels.length - 1);
  // «Только строки» — edit roots only; «Только вложенные» — roots read-only,
  // edit nested under existing stages; «Всё сразу» — both.
  const canEditRoot = mode !== "nested" && editableThrough >= 0;
  const showDeeper = editableThrough >= 1;

  function resolveFieldTarget(entityId: string, fieldId: string) {
    const entity = ctx.entityById.get(entityId);
    const source = entity?.fields.find((item) => item.id === fieldId);
    return source ? getEntityRelationTargetId(source) : null;
  }

  function levelEntityAt(index: number): Entity | null {
    let previous: string | null = null;
    for (let i = 0; i <= index; i += 1) {
      const level = levels[i];
      if (!level) return null;
      const entityId = getRelationGroupsLevelEntityId(
        level,
        previous,
        resolveFieldTarget,
      );
      if (!entityId) return null;
      if (i === index) return ctx.entityById.get(entityId) ?? null;
      previous = entityId;
    }
    return null;
  }

  function isValidGroupId(itemId: string, depth: number): boolean {
    const level = levels[depth];
    if (!level) return false;
    if (depth > 0) {
      const parentEntity = levelEntityAt(depth - 1);
      const sourceFieldId =
        level.source.kind === "field" ? level.source.fieldId : null;
      const sourceField =
        sourceFieldId && parentEntity
          ? (parentEntity.fields.find((item) => item.id === sourceFieldId) ??
            null)
          : null;
      if (sourceField?.type === "list") {
        return isSelectableListOption(sourceField, itemId);
      }
    }
    return isKeptStoredGroupRecord(levelEntityAt(depth), itemId, ctx);
  }

  const parsedGroups = parseEntityRelationGroups(value);
  const groups = pruneEntityRelationGroupsNodes(parsedGroups, isValidGroupId);
  const prunedValue = serializeEntityRelationGroups(groups);
  const lastSentPruneRef = useRef<string | null>(null);

  // Push a cleaned value once per dirty snapshot. Parent paths
  // (`applyEntityFieldValue` / sanitize) also strip ghosts on write.
  useEffect(() => {
    if (prunedValue === value) {
      lastSentPruneRef.current = null;
      return;
    }
    if (lastSentPruneRef.current === `${value}→${prunedValue}`) return;
    lastSentPruneRef.current = `${value}→${prunedValue}`;
    onChange(prunedValue);
  }, [onChange, prunedValue, value]);

  function commit(next: EntityRelationGroupNode[]) {
    lastSentPruneRef.current = null;
    onChange(
      serializeEntityRelationGroups(
        pruneEntityRelationGroupsNodes(next, isValidGroupId),
      ),
    );
  }

  function setRootIds(nextIds: string[]) {
    const byId = new Map(groups.map((node) => [node.id, node]));
    const defaultsFrom = levels.slice(1).map((level) => level.defaultIds);
    commit(
      nextIds
        .map((itemId) => itemId.trim())
        .filter((itemId) => isValidGroupId(itemId, 0))
        .map((itemId) => {
          const existing = byId.get(itemId);
          if (existing) return existing;
          return {
            id: itemId,
            children: seedChildren(
              defaultsFrom[0] ?? [],
              defaultsFrom.slice(1),
              isValidGroupId,
              1,
            ),
          };
        }),
    );
  }

  function setNodeChildren(path: string[], childIds: string[]) {
    const childLevelIndex = path.length;
    const defaultsFrom = levels
      .slice(childLevelIndex + 1)
      .map((level) => level.defaultIds);
    const existingBranch = findNode(groups, path);
    const byId = new Map(
      (existingBranch?.children ?? []).map((node) => [node.id, node]),
    );
    const nextChildren = childIds
      .map((childId) => childId.trim())
      .filter((childId) => isValidGroupId(childId, childLevelIndex))
      .map((childId) => {
        const existing = byId.get(childId);
        if (existing) return existing;
        return {
          id: childId,
          children: seedChildren(
            defaultsFrom[0] ?? [],
            defaultsFrom.slice(1),
            isValidGroupId,
            childLevelIndex + 1,
          ),
        };
      });
    commit(updateRelationGroupsNodeChildren(groups, path, nextChildren));
  }

  const rootEntity = levelEntityAt(0);
  const rootLevel = levels[0];

  if (!config || levels.length < 2 || !rootEntity || !rootLevel) {
    return (
      <p className="rounded-md border border-dashed border-border/70 px-2.5 py-2 text-xs text-muted-foreground">
        Настройте уровни поля «Наборы связей»
      </p>
    );
  }

  const rootFilter = withDepartmentProductionCatalogFilter(
    ctx.entities,
    rootEntity,
    levelCatalogFilter(rootLevel),
  );
  const rootFilterParent = catalogFilterSource?.entity ?? null;
  const rootFilterParentId = catalogFilterSource?.record.id ?? "";
  const rootOptions = enrichOptions(
    getRelationRecordOptions(rootEntity, ctx.entities, ctx).filter(
      (option) =>
        recordAllowed(rootEntity.id, option.id) &&
        isSelectableRecord(rootEntity, option.id, ctx) &&
        passesLevelCatalogFilter(
          ctx,
          rootEntity,
          option.id,
          rootFilter,
          rootFilterParent,
          rootFilterParentId,
        ),
    ),
    rootLevel.displayFieldIds,
    (recordId, fieldIds) => extrasFor(rootEntity, recordId, 0, fieldIds),
  );
  const rootLayout = rootLevel.layout === "row" ? "row" : "column";
  const rootEntityLabel = getEntityDisplayName(rootEntity);
  const rootSelectedIds = groups.map((node) => node.id);

  function renderLevel(
    node: EntityRelationGroupNode,
    path: string[],
    depth: number,
  ): React.ReactNode {
    if (depth > editableThrough) return null;
    const level = levels[depth];
    if (!level) return null;

    const parentEntity = levelEntityAt(depth - 1);
    const parentId = path[path.length - 1] ?? "";
    const parentSourceFieldId =
      level.source.kind === "field" ? level.source.fieldId : null;
    const parentSourceField =
      parentSourceFieldId && parentEntity
        ? parentEntity.fields.find((item) => item.id === parentSourceFieldId)
        : null;
    const isListSource = parentSourceField?.type === "list";
    const entity = levelEntityAt(depth);
    if (!isListSource && !entity) return null;

    const allowed = allowedIdsFromParent(ctx, parentEntity, parentId, level);
    const catalogFilter = withDepartmentProductionCatalogFilter(
      ctx.entities,
      entity,
      levelCatalogFilter(level),
    );
    const filterParentEntity = catalogFilterSource?.entity ?? parentEntity;
    const filterParentId = catalogFilterSource?.record.id ?? parentId;
    const selectedIds = node.children
      .map((child) => child.id)
      .filter((itemId) => !hiddenNested.has(itemId));
    const options =
      entity != null
        ? withSelectedOptions(
            entity,
            enrichOptions(
              getRelationRecordOptions(entity, ctx.entities, ctx).filter(
                (option) =>
                  !hiddenNested.has(option.id) &&
                  recordAllowed(entity.id, option.id) &&
                  isSelectableRecord(entity, option.id, ctx) &&
                  (allowed ? allowed.has(option.id) : true) &&
                  passesLevelCatalogFilter(
                    ctx,
                    entity,
                    option.id,
                    catalogFilter,
                    filterParentEntity,
                    filterParentId,
                  ),
              ),
              level.displayFieldIds,
              (recordId, fieldIds) =>
                extrasFor(entity, recordId, depth, fieldIds),
            ),
            selectedIds,
            ctx.entities,
          )
        : [];

    const label = isListSource
      ? getEntityFieldDisplayName(parentSourceField)
      : entity
        ? getEntityDisplayName(entity)
        : "Уровень";

    // Inside root row-columns, nested cards must stack — side-by-side is unreadable.
    const childLayout =
      rootLayout === "row"
        ? "column"
        : level.layout === "row"
          ? "row"
          : "column";

    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1.5">
          <LevelLabel>{label}</LevelLabel>
          {isListSource && parentSourceField ? (
            <ListSelect
              value={serializeEntityListValueIds(selectedIds)}
              options={
                allowed
                  ? parentSourceField.listOptions.filter((option) =>
                      allowed.has(option.id),
                    )
                  : parentSourceField.listOptions
              }
              multiple
              size="sm"
              showColors={parentSourceField.listUseColors}
              emptyLabel="Выберите…"
              className="min-h-8 w-full rounded-md border-input font-normal"
              onChange={(next) => {
                const ids = parseEntityListValueIds(next).filter(
                  (itemId) =>
                    !hiddenNested.has(itemId) &&
                    (allowed ? allowed.has(itemId) : true),
                );
                // Keep hidden nested ids that were already on the node.
                const keptHidden = node.children
                  .map((child) => child.id)
                  .filter((itemId) => hiddenNested.has(itemId));
                setNodeChildren(path, [...ids, ...keptHidden]);
              }}
            />
          ) : (
            <RelationSelect
              id={`${id}-${path.join("-")}-d${depth}`}
              value={serializeEntityRelationIds(selectedIds)}
              options={options}
              multiple
              placeholder="Выберите…"
              className="h-8 min-h-8 bg-background hover:bg-background aria-expanded:bg-background"
              onChange={(next) => {
                const ids = parseEntityRelationIds(next).filter(
                  (itemId) =>
                    !hiddenNested.has(itemId) &&
                    (allowed ? allowed.has(itemId) : true),
                );
                const keptHidden = node.children
                  .map((child) => child.id)
                  .filter((itemId) => hiddenNested.has(itemId));
                setNodeChildren(path, [...ids, ...keptHidden]);
              }}
            />
          )}
        </div>

        {depth < editableThrough && node.children.length > 0 ? (
          <NodesGrid layout={childLayout}>
            {node.children
              .filter((child) => !hiddenNested.has(child.id))
              .map((child) => {
                const title = isListSource
                  ? (parentSourceField.listOptions.find(
                      (option) => option.id === child.id,
                    )?.name ?? child.id)
                  : entity
                    ? recordTitle(entity, child.id, ctx)
                    : child.id;
                const extras =
                  !isListSource && entity
                    ? extrasFor(entity, child.id, depth, level.displayFieldIds)
                    : "";
                return (
                  <div
                    key={child.id}
                    className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/80 p-2.5"
                  >
                    <ItemMeta title={title} extras={extras} />
                    {renderLevel(child, [...path, child.id], depth + 1)}
                  </div>
                );
              })}
          </NodesGrid>
        ) : null}
      </div>
    );
  }

  // «Только строки»: one compact multi-select (chips), no empty cards.
  if (!showDeeper) {
    if (!canEditRoot) {
      return groups.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Стадии ещё не перенесены из протокола запуска — сначала заполните
          стадии на шаге выбора ведущего отдела.
        </p>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {groups.map((node) => {
            const title = recordTitle(rootEntity, node.id, ctx);
            return (
              <span
                key={node.id}
                className="inline-flex h-6 max-w-full items-center rounded-md bg-primary/10 px-2 text-xs font-medium text-primary"
              >
                <span className="truncate">{title}</span>
              </span>
            );
          })}
        </div>
      );
    }
    return (
      <RelationSelect
        id={id}
        value={serializeEntityRelationIds(rootSelectedIds)}
        options={rootOptions}
        multiple
        placeholder={`Выберите «${rootEntityLabel}»`}
        className="h-9 min-h-9 w-full bg-background hover:bg-background aria-expanded:bg-background"
        onChange={(next) => {
          setRootIds(parseEntityRelationIds(next));
        }}
      />
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-2.5">
      {canEditRoot ? (
        <RelationSelect
          id={id}
          value={serializeEntityRelationIds(rootSelectedIds)}
          options={rootOptions}
          multiple
          placeholder={`Выберите «${rootEntityLabel}»`}
          className="h-9 min-h-9 w-full bg-background hover:bg-background aria-expanded:bg-background"
          onChange={(next) => {
            setRootIds(parseEntityRelationIds(next));
          }}
        />
      ) : null}

      {groups.length > 0 ? (
        <div
          className={cn(
            rootLayout === "row"
              ? "grid grid-cols-1 gap-2 md:grid-cols-[repeat(auto-fit,minmax(15.5rem,1fr))]"
              : "flex flex-col gap-2",
          )}
        >
          {groups.map((node) => {
            const title = recordTitle(rootEntity, node.id, ctx);
            const extras = extrasFor(
              rootEntity,
              node.id,
              0,
              rootLevel.displayFieldIds,
            );
            return (
              <section
                key={node.id}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-muted/15 p-2.5"
              >
                <header className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-6 max-w-full min-w-0 items-center rounded-md bg-primary/10 px-2 text-xs font-medium text-primary">
                    <span className="truncate">{title}</span>
                  </span>
                  {extras ? (
                    <span
                      className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground"
                      title={extras}
                    >
                      {extras}
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1" />
                  )}
                  {canEditRoot ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`Убрать «${title}»`}
                      onClick={() =>
                        setRootIds(
                          groups
                            .filter((item) => item.id !== node.id)
                            .map((item) => item.id),
                        )
                      }
                    >
                      <X className="size-3.5" />
                    </Button>
                  ) : null}
                </header>
                {renderLevel(node, [node.id], 1)}
              </section>
            );
          })}
        </div>
      ) : canEditRoot ? (
        <p className="text-xs text-muted-foreground">
          Выберите строки выше — для каждой откроются вложенные поля
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Нет стадий из протокола запуска — сначала заполните стадии на шаге
          выбора ведущего отдела, затем снова откройте задание.
        </p>
      )}
    </div>
  );
}
