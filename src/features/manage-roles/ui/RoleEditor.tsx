import {
  createElement,
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { Textarea } from "@/shared/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { cn } from "@/shared/lib/cn";
import {
  DATA_SCOPE_DESCRIPTIONS,
  AUTOMATION_TASKS_SCOPE_LABELS,
  DATA_SCOPE_LABELS,
  DDS_LEVELS,
  DDS_LEVEL_LABELS,
  SETTINGS_TAB_IDS,
  createEmptyEntityAccess,
  createFullEntityAccess,
  isDataScope,
  isMenuPromotedEntity,
  normalizeEntityAccess,
  isAdminRole,
  isDdsLevel,
  systemMenuItemAllowed,
  type DataScope,
  type EntityAccess,
  type FieldAccess,
  type Role,
  type SettingsTabId,
} from "@/entities/access";
import {
  ConditionBuilder,
  fieldParticipatesInOwnScope,
  findLegalEntitiesEntity,
  findParentVisibilityLinks,
  getEntityFieldDisplayName,
  getEntityTabKindLabel,
  erOptionsLoader,
  entitySupportsDepartmentScope,
  getRoleConfigurableTabs,
  isEntitySubEntity,
  isRoleConfigurableTab,
  isSystemEntity,
  SYSTEM_ENTITY_KEY_USERS,
  parseEntityRelationIds,
  RelationSelect,
  serializeEntityRelationIds,
  useEntityConfig,
  type Entity,
  type EntityCondition,
} from "@/entities/entity";
import { hardcodeRoleTabs } from "@/features/hardcode/role-tabs";
import { isProjectGanttHardcodeTab } from "@/features/hardcode/project-gantt";
import {
  AUTOMATION_TASKS_ITEM_ID,
  CHATS_ITEM_ID,
  MAIL_ITEM_ID,
  FEED_ITEM_ID,
  HISTORY_ITEM_ID,
  NOTIFICATIONS_ITEM_ID,
  SETTINGS_ITEM_ID,
  flattenMenuGroupItems,
  flattenMenuSubtreeItems,
  getEntityLinkedMenuItemIds,
  getMenuEntityTree,
  getMenuIcon,
  useMenuConfig,
  type MenuEntityTreeNode,
  type MenuEntry,
  type MenuIconName,
  type MenuItem,
} from "@/entities/menu";

const SETTINGS_TAB_LABELS: Record<SettingsTabId, string> = {
  menu: "Меню",
  entities: "Сущности",
  automations: "Автоматизации",
  notifications: "Уведомления",
  roles: "Роли",
  timesheet: "Табель",
  schedule: "График",
  finance: "ДДС",
  "payment-calendar": "Платёжный календарь",
  "related-leads": "Связанные лиды",
  calendar: "Календарь",
  payroll: "Зарплата",
};

/** Select value of a role without a DDS level (an empty value is not allowed). */
const DDS_LEVEL_NONE = "none";
const DDS_LEVEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: DDS_LEVEL_NONE, label: "Без уровня — видит как уровень 1" },
  ...DDS_LEVELS.map((level) => ({
    value: String(level),
    label: DDS_LEVEL_LABELS[level],
  })),
];

/** Automations are configured in the Entities table, not here. */
const SETTINGS_TABS_IN_UI = SETTINGS_TAB_IDS.filter(
  (tab) => tab !== "automations",
);

type RoleEditorProps = {
  role: Role;
  onChange: (role: Role) => void;
};

function PermissionCell({ children }: { children: ReactNode }) {
  return <td className="px-3 py-2">{children}</td>;
}

function PermissionDash() {
  return (
    <span className="text-xs text-muted-foreground/60" aria-hidden>
      —
    </span>
  );
}

function hasSettingsTab(role: Role, tab: SettingsTabId): boolean {
  const tabs = role.permissions.settingsTabs;
  return tabs === "*" || tabs.includes(tab);
}

function withSettingsTab(
  role: Role,
  tab: SettingsTabId,
  enabled: boolean,
): Role {
  if (role.permissions.settingsTabs === "*") {
    if (enabled) return role;
    return patchPermissions(role, {
      settingsTabs: SETTINGS_TAB_IDS.filter((item) => item !== tab),
    });
  }
  const current = role.permissions.settingsTabs;
  return patchPermissions(role, {
    settingsTabs: enabled
      ? [...new Set([...current, tab])]
      : current.filter((item) => item !== tab),
  });
}

function ToggleRow({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{label}</p>
        {description ? (
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function collectMenuItems(entries: MenuEntry[]): MenuItem[] {
  // Includes nested items under entity-as-folder parents (e.g. Задачи → Подзадачи).
  return flattenMenuSubtreeItems(entries);
}

type MenuAccessViewMode = "tree" | "flat";

type MenuAccessRow =
  | {
      type: "group";
      id: string;
      title: string;
      icon: MenuIconName;
      depth: number;
      internal: boolean;
      itemIds: string[];
    }
  | {
      type: "item";
      item: MenuItem;
      depth: number;
    };

function buildMenuAccessRows(
  entries: MenuEntry[],
  depth: number,
  mode: MenuAccessViewMode,
): MenuAccessRow[] {
  if (mode === "flat") {
    return collectMenuItems(entries).map((item) => ({
      type: "item" as const,
      item,
      depth: 0,
    }));
  }

  const rows: MenuAccessRow[] = [];
  for (const entry of entries) {
    if (entry.type === "item") {
      rows.push({
        type: "item",
        item: {
          id: entry.id,
          label: entry.label,
          icon: entry.icon,
        },
        depth,
      });
      // Entity-as-folder: same nesting as MenuSettings / sidebar.
      if (entry.entries?.length) {
        rows.push(...buildMenuAccessRows(entry.entries, depth + 1, "tree"));
      }
      continue;
    }
    const itemIds = flattenMenuGroupItems(entry).map((item) => item.id);
    rows.push({
      type: "group",
      id: entry.id,
      title: entry.title,
      icon: entry.icon,
      depth,
      internal: entry.internal === true,
      itemIds,
    });
    rows.push(...buildMenuAccessRows(entry.entries, depth + 1, "tree"));
  }
  return rows;
}

function MenuAccessIcon({
  name,
  className,
}: {
  name: MenuIconName;
  className?: string;
}) {
  return createElement(getMenuIcon(name), {
    className: cn("size-3.5 shrink-0", className),
    "aria-hidden": true,
  });
}

function MenuAccessList({
  entries,
  menuAll,
  menuFlat,
  selectedIds,
  locked = false,
  onToggleAll,
  onMenuFlatChange,
  onToggleItem,
  onToggleItems,
}: {
  entries: MenuEntry[];
  menuAll: boolean;
  menuFlat: boolean;
  selectedIds: string[];
  locked?: boolean;
  onToggleAll: (checked: boolean) => void;
  onMenuFlatChange: (flat: boolean) => void;
  onToggleItem: (itemId: string, checked: boolean) => void;
  onToggleItems: (itemIds: string[], checked: boolean) => void;
}) {
  const viewMode: MenuAccessViewMode = menuFlat ? "flat" : "tree";
  const rows = useMemo(
    () => buildMenuAccessRows(entries, 0, viewMode),
    [entries, viewMode],
  );
  const allItems = useMemo(() => collectMenuItems(entries), [entries]);

  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-2">
        <p className="text-[11px] text-muted-foreground">
          {viewMode === "tree"
            ? "В боковом меню — папки и пункты"
            : "В боковом меню — плоский список без папок"}
        </p>
        <div
          className="inline-flex rounded-lg border border-border/80 bg-background p-0.5"
          role="group"
          aria-label="Отображение меню для роли"
        >
          <button
            type="button"
            className={cn(
              "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
              viewMode === "tree"
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            aria-pressed={viewMode === "tree"}
            onClick={() => onMenuFlatChange(false)}
          >
            Как в меню
          </button>
          <button
            type="button"
            className={cn(
              "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
              viewMode === "flat"
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            aria-pressed={viewMode === "flat"}
            onClick={() => onMenuFlatChange(true)}
          >
            Без папок
          </button>
        </div>
      </div>

      <div className="divide-y divide-border px-3.5">
        <ToggleRow
          label="Все пункты меню"
          description={
            locked
              ? "Администратор всегда видит полное настроенное меню"
              : "Иначе отметьте пункты ниже"
          }
          checked={menuAll}
          disabled={locked}
          onCheckedChange={onToggleAll}
        />

        {!menuAll && !locked
          ? rows.map((row) => {
              if (row.type === "group") {
                const enabledCount = row.itemIds.filter((id) =>
                  selectedIds.includes(id),
                ).length;
                const allOn =
                  row.itemIds.length > 0 && enabledCount === row.itemIds.length;
                const someOn = enabledCount > 0 && !allOn;
                return (
                  <div
                    key={`group-${row.id}`}
                    className="flex items-center justify-between gap-3 py-2"
                    style={{
                      paddingLeft: 4 + Math.min(row.depth, 4) * 14,
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "flex size-7 shrink-0 items-center justify-center rounded-md border",
                          row.internal
                            ? "border-dashed border-border/70 bg-muted/30 text-muted-foreground"
                            : "border-border/70 bg-muted/40 text-muted-foreground",
                        )}
                      >
                        <MenuAccessIcon name={row.icon} />
                      </span>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <p className="truncate text-sm font-medium text-foreground">
                            {row.title}
                          </p>
                          {row.internal ? (
                            <span className="rounded px-1 py-px text-[9px] font-medium tracking-wide text-muted-foreground uppercase">
                              служ.
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Папка · {row.itemIds.length}{" "}
                          {row.itemIds.length === 1
                            ? "пункт"
                            : row.itemIds.length < 5
                              ? "пункта"
                              : "пунктов"}
                          {someOn ? ` · выбрано ${enabledCount}` : ""}
                        </p>
                      </div>
                    </div>
                    <Switch
                      checked={allOn}
                      disabled={row.itemIds.length === 0}
                      onCheckedChange={(checked) =>
                        onToggleItems(row.itemIds, checked)
                      }
                    />
                  </div>
                );
              }

              const checked = selectedIds.includes(row.item.id);
              return (
                <div
                  key={row.item.id}
                  className="flex items-center justify-between gap-3 py-2"
                  style={{
                    paddingLeft: 4 + Math.min(row.depth, 4) * 14,
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/60 bg-card text-muted-foreground">
                      <MenuAccessIcon name={row.item.icon} />
                    </span>
                    <p className="truncate text-sm font-medium text-foreground">
                      {row.item.label}
                    </p>
                  </div>
                  <Switch
                    checked={checked}
                    onCheckedChange={(next) => onToggleItem(row.item.id, next)}
                  />
                </div>
              );
            })
          : null}

        {menuAll ? (
          <p className="py-3 text-xs text-muted-foreground">
            Доступны все {allItems.length} пунктов меню
            {viewMode === "tree" ? " (включая вложенные в папки)" : ""}.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function patchPermissions(
  role: Role,
  patch: Partial<Role["permissions"]>,
): Role {
  return {
    ...role,
    permissions: { ...role.permissions, ...patch },
  };
}

function menuListsItem(role: Role, itemId: string): boolean {
  if (isAdminRole(role)) return true;
  const ids = role.permissions.menuItemIds;
  return ids === "*" || ids.includes(itemId);
}

function systemSectionOn(role: Role, itemId: string): boolean {
  return (
    systemMenuItemAllowed(role, itemId) === true && menuListsItem(role, itemId)
  );
}

/**
 * Menu checklist and the built-in page switches describe the same visibility.
 * Turning a system item off drops it from the menu and closes its switch;
 * turning it on puts it back and opens the switch.
 */
function menuSelectionPatch(
  role: Role,
  itemIds: readonly string[],
  checked: boolean,
): Partial<Role["permissions"]> {
  const patch: Partial<Role["permissions"]> = {};
  if (role.permissions.menuItemIds !== "*") {
    const next = new Set(role.permissions.menuItemIds);
    for (const id of itemIds) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    patch.menuItemIds = [...next];
  }
  for (const id of itemIds) {
    if (id === FEED_ITEM_ID) patch.canAccessNewsFeed = checked;
    else if (id === NOTIFICATIONS_ITEM_ID) {
      patch.canAccessNotifications = checked;
    } else if (id === CHATS_ITEM_ID) patch.canAccessMessenger = checked;
    else if (id === MAIL_ITEM_ID) patch.canAccessMail = checked;
    else if (id === HISTORY_ITEM_ID) patch.canAccessHistory = checked;
    else if (id === AUTOMATION_TASKS_ITEM_ID) {
      patch.canAccessAutomationTasks = checked;
      if (!checked) patch.canDeleteAutomationTasks = false;
    } else if (
      id === SETTINGS_ITEM_ID &&
      checked &&
      role.permissions.settingsTabs !== "*" &&
      role.permissions.settingsTabs.length === 0
    ) {
      patch.settingsTabs = "*";
    }
  }

  return patch;
}

function getEntityAccessList(
  role: Role,
  entities: Entity[],
  menuEntityIds: ReadonlySet<string>,
): EntityAccess[] {
  if (role.permissions.entities === "*") {
    return entities.map((entity) => createFullEntityAccess(entity.id));
  }
  const stored = new Map(
    role.permissions.entities.map((item) => [item.entityId, item]),
  );
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const cache = new Map<string, EntityAccess>();

  function resolve(entityId: string, stack: Set<string>): EntityAccess {
    const cached = cache.get(entityId);
    if (cached) return cached;
    const entity = byId.get(entityId);
    const parentId = entity?.parentEntityId?.trim() || "";
    // Menu-linked children (e.g. Подзадачи under Задачи) are ordinary entities.
    if (
      parentId &&
      entity &&
      isEntitySubEntity(entity) &&
      !isMenuPromotedEntity(entityId, menuEntityIds)
    ) {
      if (stack.has(entityId)) {
        const empty = createEmptyEntityAccess(entityId);
        cache.set(entityId, empty);
        return empty;
      }
      stack.add(entityId);
      const parentAccess = resolve(parentId, stack);
      const childDirect = stored.get(entityId);
      const access = normalizeEntityAccess({
        ...parentAccess,
        entityId,
        fields: childDirect?.fields ?? "*",
        tabs: childDirect?.tabs ?? "*",
        scope: parentAccess.scope,
        scopeFilter: parentAccess.scopeFilter,
        ownFieldIds: parentAccess.ownFieldIds,
      });
      cache.set(entityId, access);
      return access;
    }
    const access = normalizeEntityAccess(
      stored.get(entityId) ?? createEmptyEntityAccess(entityId),
    );
    cache.set(entityId, access);
    return access;
  }

  return entities.map((entity) => resolve(entity.id, new Set()));
}

/** Same grouping as EntityMenuSelect: menu tree + leftovers «Вне меню». */
type EntityAccessTableRow =
  | {
      type: "group";
      id: string;
      title: string;
      depth: number;
      description?: string;
    }
  | { type: "entity"; entity: Entity; depth: number };

function leftoverEntitySortRank(entity: Entity): number {
  if (isSystemEntity(entity)) return 2;
  if (isEntitySubEntity(entity)) return 1;
  return 0;
}

function ownedChildEntities(
  parentId: string,
  entities: readonly Entity[],
): Entity[] {
  return entities
    .filter((entity) => entity.parentEntityId === parentId)
    .slice()
    .sort((left, right) =>
      (left.name.trim() || left.id).localeCompare(
        right.name.trim() || right.id,
        "ru",
      ),
    );
}

/** Nest owned tab children under the parent so «Подзадачи» sit with «Задачи». */
function appendOwnedEntityRows(
  parent: Entity,
  entities: readonly Entity[],
  seen: Set<string>,
  depth: number,
): EntityAccessTableRow[] {
  const rows: EntityAccessTableRow[] = [];
  for (const child of ownedChildEntities(parent.id, entities)) {
    if (seen.has(child.id)) continue;
    seen.add(child.id);
    rows.push({ type: "entity", entity: child, depth });
    rows.push(...appendOwnedEntityRows(child, entities, seen, depth + 1));
  }
  return rows;
}

function resolveMenuEntityRows(
  nodes: MenuEntityTreeNode[],
  byId: Map<string, Entity>,
  entities: readonly Entity[],
  seen: Set<string>,
  depth: number,
): EntityAccessTableRow[] {
  const rows: EntityAccessTableRow[] = [];
  for (const node of nodes) {
    if (node.type === "entity") {
      const entity = byId.get(node.entityId);
      if (!entity || seen.has(entity.id)) {
        rows.push(
          ...resolveMenuEntityRows(node.children, byId, entities, seen, depth),
        );
        continue;
      }
      seen.add(entity.id);
      rows.push({ type: "entity", entity, depth });
      rows.push(...appendOwnedEntityRows(entity, entities, seen, depth + 1));
      rows.push(
        ...resolveMenuEntityRows(
          node.children,
          byId,
          entities,
          seen,
          depth + 1,
        ),
      );
      continue;
    }
    const children = resolveMenuEntityRows(
      node.children,
      byId,
      entities,
      seen,
      depth + 1,
    );
    if (children.length === 0) continue;
    rows.push({ type: "group", id: node.id, title: node.title, depth });
    rows.push(...children);
  }
  return rows;
}

function buildEntityAccessTableRows(
  entities: Entity[],
  menuEntries: MenuEntry[],
): EntityAccessTableRow[] {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const seen = new Set<string>();
  const rows = resolveMenuEntityRows(
    getMenuEntityTree(menuEntries),
    byId,
    entities,
    seen,
    0,
  );
  const leftovers = entities
    .filter((entity) => !seen.has(entity.id))
    .slice()
    .sort((left, right) => {
      const rank = leftoverEntitySortRank(left) - leftoverEntitySortRank(right);
      if (rank !== 0) return rank;
      return (left.name.trim() || left.id).localeCompare(
        right.name.trim() || right.id,
        "ru",
      );
    });
  if (leftovers.length > 0) {
    rows.push({
      type: "group",
      id: "outside-menu",
      title: "Без пункта меню",
      description:
        "Сущности без пункта в боковом меню: системные и служебные (в том числе учёт времени). Вложенные во вкладку сущности показываются под родителем в списке выше — их CRUD совпадает с родителем.",
      depth: 0,
    });
    for (const entity of leftovers) {
      if (seen.has(entity.id)) continue;
      // Skip owned children here — they are nested under a leftover parent below.
      if (
        entity.parentEntityId &&
        leftovers.some((item) => item.id === entity.parentEntityId)
      ) {
        continue;
      }
      seen.add(entity.id);
      rows.push({ type: "entity", entity, depth: 1 });
      rows.push(...appendOwnedEntityRows(entity, entities, seen, 2));
    }
  }
  return rows;
}

function roleMatrixTabs(entity: Entity) {
  const schema = getRoleConfigurableTabs(entity.tabs);
  const extra = hardcodeRoleTabs(entity).filter(
    (tab) => !schema.some((item) => item.id === tab.id),
  );
  return [...schema, ...extra];
}

function rowIndent(depth: number) {
  if (depth <= 0) return undefined;
  return { paddingLeft: Math.min(depth, 4) * 12 };
}

function OwnScopeHint({
  entity,
  entities,
}: {
  entity: Entity;
  entities: Entity[];
}) {
  const hasUserFields = entity.fields.some((field) =>
    fieldParticipatesInOwnScope(entity, field, entities),
  );
  return (
    <p className="text-[11px] leading-snug text-muted-foreground">
      {hasUserFields
        ? "Запись видна, если вас указали в любом поле-связи с пользователем (ГИП, менеджер и т.п.) или вы её создали."
        : `${DATA_SCOPE_DESCRIPTIONS.own} Нет полей-связей с пользователем — видны только записи, которые вы создали.`}
    </p>
  );
}

function withScope(
  access: EntityAccess,
  scope: DataScope,
): Partial<EntityAccess> {
  if (scope === "filter") {
    return {
      scope,
      scopeFilter: access.scopeFilter ?? [],
    };
  }
  return {
    scope,
    scopeFilter: undefined,
  };
}

function ScopeFilterPanel({
  entity,
  entities,
  conditions,
  onChange,
  title = "Условия видимости записей",
  description = "Роль видит только записи, у которых все условия выполнены. Для полей-связей с пользователями доступны условия «роль — один из / не из». Без условий записи не показываются.",
}: {
  entity: Entity;
  entities: Entity[];
  conditions: EntityCondition[];
  onChange: (conditions: EntityCondition[]) => void;
  title?: string;
  description?: string;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-border/70 bg-muted/15 p-3">
      <div>
        <p className="text-xs font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
          {description}
        </p>
      </div>
      <ConditionBuilder
        entity={entity}
        entities={entities}
        conditions={conditions}
        onChange={onChange}
      />
      {conditions.length === 0 ? (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">
          Добавьте хотя бы одно условие
        </p>
      ) : null}
    </div>
  );
}

export function RoleEditor({ role, onChange: onChangeProp }: RoleEditorProps) {
  const { entries } = useMenuConfig();
  const { entities } = useEntityConfig();
  const menuItems = useMemo(() => collectMenuItems(entries), [entries]);
  const menuEntityIds = useMemo(
    () => new Set(getEntityLinkedMenuItemIds({ entries })),
    [entries],
  );
  const entityTableRows = useMemo(
    () => buildEntityAccessTableRows(entities, entries),
    [entities, entries],
  );
  const [fieldsEntityId, setFieldsEntityId] = useState<string>(
    entities[0]?.id ?? "",
  );
  const [section, setSection] = useState<
    "general" | "access" | "menu" | "settings" | "entities" | "fields"
  >("general");

  // Keep the latest draft locally so rapid name edits are not overwritten by
  // a stale `role` prop when toggling permissions before the parent re-renders.
  const roleRef = useRef(role);
  useEffect(() => {
    roleRef.current = role;
  }, [role]);
  const onChange = (next: Role) => {
    roleRef.current = next;
    onChangeProp(next);
  };
  const patchRole = (partial: Partial<Role>) => {
    onChange({ ...roleRef.current, ...partial });
  };
  const patchPerms = (partial: Partial<Role["permissions"]>) => {
    const current = roleRef.current;
    onChange({
      ...current,
      permissions: { ...current.permissions, ...partial },
    });
  };

  const entitiesAll = role.permissions.entities === "*";
  const adminMenuLocked = isAdminRole(role);
  const menuAll = adminMenuLocked || role.permissions.menuItemIds === "*";
  const listedMenuIds =
    role.permissions.menuItemIds === "*" || adminMenuLocked
      ? menuItems.map((item) => item.id)
      : role.permissions.menuItemIds;
  const selectedMenuIds = listedMenuIds.filter(
    (id) => systemMenuItemAllowed(role, id) !== false,
  );
  const automationOpen = systemSectionOn(role, AUTOMATION_TASKS_ITEM_ID);
  const automationTasksScopeValue = role.permissions.automationTasksScope;
  const settingsAll = role.permissions.settingsTabs === "*";
  const entityAccessList = getEntityAccessList(role, entities, menuEntityIds);
  const accessByEntityId = useMemo(() => {
    const map = new Map<string, EntityAccess>();
    for (const item of entityAccessList) {
      map.set(item.entityId, item);
    }
    return map;
  }, [entityAccessList]);
  const fieldsEntity =
    entities.find((entity) => entity.id === fieldsEntityId) ?? entities[0];
  const fieldsAccess = fieldsEntity
    ? (accessByEntityId.get(fieldsEntity.id) ?? null)
    : null;
  const legalEntitiesEntity = useMemo(
    () => findLegalEntitiesEntity(entities),
    [entities],
  );
  const legalEntityValue = serializeEntityRelationIds(
    role.permissions.legalEntityIds ?? [],
  );
  const ddsLevelValue = String(role.permissions.ddsLevel ?? DDS_LEVEL_NONE);

  const updateEntityAccess = (
    entityId: string,
    patch: Partial<EntityAccess>,
  ) => {
    const merge = (base: EntityAccess): EntityAccess => {
      const next: EntityAccess = { ...base, ...patch };
      if (patch.scopeFilter === undefined && "scopeFilter" in patch) {
        delete next.scopeFilter;
      }
      if ("ownFieldIds" in patch && patch.ownFieldIds === undefined) {
        delete next.ownFieldIds;
      }
      if (next.scope !== "filter") {
        delete next.scopeFilter;
      }
      if (next.scope !== "own") {
        delete next.ownFieldIds;
      }
      // Turning on CRUD with an empty field map used to blank create forms.
      return normalizeEntityAccess(next);
    };
    if (entitiesAll) {
      const list = entities.map((entity) => {
        const base = createFullEntityAccess(entity.id);
        return entity.id === entityId ? merge(base) : base;
      });
      patchPerms({ entities: list });
      return;
    }
    // Sparse update: do not materialize every entity as an empty deny row —
    // that froze owned children (подзадачи) as unreadable after any role edit.
    const stored =
      role.permissions.entities === "*"
        ? entities.map((entity) => createFullEntityAccess(entity.id))
        : role.permissions.entities.map((item) => ({ ...item }));
    const idx = stored.findIndex((item) => item.entityId === entityId);
    const base =
      idx >= 0
        ? normalizeEntityAccess(stored[idx]!)
        : createEmptyEntityAccess(entityId);
    const next = merge(base);
    if (idx >= 0) stored[idx] = next;
    else stored.push(next);
    patchPerms({ entities: stored });
  };

  const setFieldAccess = (
    entityId: string,
    fieldId: string,
    patch: Partial<FieldAccess>,
  ) => {
    const current =
      entityAccessList.find((item) => item.entityId === entityId) ??
      createEmptyEntityAccess(entityId);
    const entity = entities.find((item) => item.id === entityId);
    let fields: Record<string, FieldAccess>;
    if (current.fields === "*") {
      fields = Object.fromEntries(
        (entity?.fields ?? []).map((field) => [
          field.id,
          { view: true, edit: true },
        ]),
      );
    } else {
      // Backfill ids added after the role was saved — keep explicit denials.
      fields = { ...current.fields };
      for (const field of entity?.fields ?? []) {
        if (!fields[field.id]) {
          fields[field.id] = { view: true, edit: true };
        }
      }
    }
    fields[fieldId] = {
      view: fields[fieldId]?.view ?? false,
      edit: fields[fieldId]?.edit ?? false,
      ...patch,
    };
    updateEntityAccess(entityId, { fields });
  };

  const setTabAccess = (
    entityId: string,
    tabId: string,
    patch: Partial<FieldAccess>,
  ) => {
    const current =
      entityAccessList.find((item) => item.entityId === entityId) ??
      createEmptyEntityAccess(entityId);
    const entity = entities.find((item) => item.id === entityId);
    const configurable = entity ? roleMatrixTabs(entity) : [];
    let tabs: Record<string, FieldAccess>;
    if (current.tabs == null || current.tabs === "*") {
      tabs = Object.fromEntries(
        configurable.map((tab) => [tab.id, { view: true, edit: true }]),
      );
    } else {
      // Explicit matrix: missing configurable tabs stay denied until granted
      // (salary / tariff must not appear as allowed by omission).
      // Exception: hardcode «График» defaults to visible (legacy product default).
      tabs = { ...current.tabs };
      for (const tab of configurable) {
        if (!tabs[tab.id]) {
          tabs[tab.id] = isProjectGanttHardcodeTab(tab)
            ? { view: true, edit: true }
            : { view: false, edit: false };
        }
      }
    }
    tabs[tabId] = {
      view: tabs[tabId]?.view ?? false,
      edit: tabs[tabId]?.edit ?? false,
      ...patch,
    };
    updateEntityAccess(entityId, { tabs });
  };

  const grantAllFields = (entityId: string, enabled: boolean) => {
    const entity = entities.find((item) => item.id === entityId);
    if (!entity) return;
    if (enabled) {
      updateEntityAccess(entityId, { fields: "*", tabs: "*" });
      return;
    }
    // Explicit per-field / per-tab deny — empty fields `{}` means «all fields»
    // once CRUD is on (see normalizeEntityAccess).
    updateEntityAccess(entityId, {
      fields: Object.fromEntries(
        entity.fields.map((field) => [
          field.id,
          { view: false, edit: false } satisfies FieldAccess,
        ]),
      ),
      tabs: Object.fromEntries(
        roleMatrixTabs(entity).map((tab) => [
          tab.id,
          { view: false, edit: false } satisfies FieldAccess,
        ]),
      ),
    });
  };

  const sections = [
    { id: "general", label: "Основное" },
    { id: "access", label: "Доступ" },
    { id: "menu", label: "Меню" },
    { id: "settings", label: "Настройки" },
    { id: "entities", label: "Сущности" },
    { id: "fields", label: "Поля и файлы" },
  ] as const;

  return (
    <Tabs
      value={section}
      onValueChange={(value) => {
        if (
          value === "general" ||
          value === "access" ||
          value === "menu" ||
          value === "settings" ||
          value === "entities" ||
          value === "fields"
        ) {
          setSection(value);
        }
      }}
      className="min-h-0 flex-1 gap-4 overflow-hidden"
    >
      <TabsList
        className="w-full max-w-full shrink-0 justify-start overflow-x-auto"
        aria-label="Разделы роли"
      >
        {sections.map((item) => (
          <TabsTrigger key={item.id} value={item.id} className="flex-none px-3">
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-8 overflow-y-auto">
        <section
          hidden={section !== "general"}
          className="grid gap-3 sm:grid-cols-2"
        >
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="role-name">Название</Label>
            <Input
              id="role-name"
              value={role.name}
              autoComplete="off"
              onChange={(event) => patchRole({ name: event.target.value })}
            />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="role-description">Описание</Label>
            <Textarea
              id="role-description"
              value={role.description}
              onChange={(event) =>
                patchRole({ description: event.target.value })
              }
              rows={2}
            />
          </div>
        </section>

        <section hidden={section !== "access"} className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Видимость по юрлицам
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              «Вижу только» выбранные юрлица. Пустой список — без ограничения.
              Ограничение применяется к записям, у которых юрлицо уже заполнено
              (напрямую или через принадлежность). Без юрлица (например
              черновики лидов) записи остаются видимы.
            </p>
          </div>
          {legalEntitiesEntity ? (
            <div className="space-y-2 rounded-xl border border-border p-4">
              <Label htmlFor="role-legal-entities">Юрлица</Label>
              <RelationSelect
                id="role-legal-entities"
                multiple
                loadOptions={erOptionsLoader(legalEntitiesEntity?.id ?? null)}
                value={legalEntityValue}
                placeholder="Все юрлица"
                aria-label="Юрлица роли"
                onChange={(value) =>
                  onChange(
                    patchPermissions(roleRef.current, {
                      legalEntityIds: parseEntityRelationIds(value),
                    }),
                  )
                }
              />
              {(role.permissions.legalEntityIds ?? []).length > 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  Выбрано: {(role.permissions.legalEntityIds ?? []).length}.
                  Новые юрлица из каталога «
                  {legalEntitiesEntity.namePlural.trim() ||
                    legalEntitiesEntity.name}
                  » появятся в этом списке автоматически.
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Ограничение выключено — роль видит записи всех юрлиц.
                </p>
              )}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
              Создайте сущность «Юрлица», чтобы ограничивать видимость записей
              по компаниям.
            </p>
          )}
        </section>

        <section hidden={section !== "access"} className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Уровень ДДС
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Роль видит операции журнала ДДС своего уровня и ниже. Разбивка и
              исправление подменяют операцию только для уровней не ниже уровня
              замены; править операцию на месте можно только своего уровня.
            </p>
          </div>
          <div className="space-y-2 rounded-xl border border-border p-4">
            <Label htmlFor="role-dds-level">Уровень роли</Label>
            <Select
              value={ddsLevelValue}
              onValueChange={(value) => {
                const level = value === DDS_LEVEL_NONE ? null : Number(value);
                onChange(
                  patchPermissions(roleRef.current, {
                    ddsLevel: isDdsLevel(level) ? level : null,
                  }),
                );
              }}
            >
              <SelectTrigger id="role-dds-level" className="w-full">
                <SelectValue>
                  {
                    DDS_LEVEL_OPTIONS.find(
                      (option) => option.value === ddsLevelValue,
                    )?.label
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {DDS_LEVEL_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              {ddsLevelValue === DDS_LEVEL_NONE
                ? "Без явного уровня роль ограничена уровнем 1 — видит и правит операции 1-го уровня. Полный доступ (сисадмин, права без ограничений) уровней не учитывает."
                : "Свои операции роль правит на месте, операции нижнего уровня — исправлением; новые операции получают этот уровень."}
            </p>
          </div>
        </section>

        <section hidden={section !== "menu"} className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Разделы</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {adminMenuLocked
                ? "Администратор видит все пункты из настроек меню. Видимость для остальных ролей задаётся в их карточках."
                : "Только боковое меню и системные разделы. Снятие пункта скрывает раздел в меню и не отзывает доступ к сущности."}
            </p>
          </div>

          <MenuAccessList
            entries={entries}
            menuAll={menuAll}
            menuFlat={role.permissions.menuFlat === true}
            selectedIds={selectedMenuIds}
            locked={adminMenuLocked}
            onToggleAll={(checked) =>
              onChange(
                patchPermissions(roleRef.current, {
                  menuItemIds: checked ? "*" : menuItems.map((item) => item.id),
                }),
              )
            }
            onMenuFlatChange={(flat) =>
              onChange(patchPermissions(roleRef.current, { menuFlat: flat }))
            }
            onToggleItem={(itemId, checked) =>
              onChange(
                patchPermissions(
                  roleRef.current,
                  menuSelectionPatch(roleRef.current, [itemId], checked),
                ),
              )
            }
            onToggleItems={(itemIds, checked) =>
              onChange(
                patchPermissions(
                  roleRef.current,
                  menuSelectionPatch(roleRef.current, itemIds, checked),
                ),
              )
            }
          />

          <div className="divide-y divide-border rounded-xl border border-border px-4">
            <div className="py-2.5">
              <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                Системные
              </p>
            </div>
            <ToggleRow
              label="История изменений"
              checked={systemSectionOn(role, HISTORY_ITEM_ID)}
              disabled={adminMenuLocked}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(
                    roleRef.current,
                    menuSelectionPatch(
                      roleRef.current,
                      [HISTORY_ITEM_ID],
                      checked,
                    ),
                  ),
                )
              }
            />
            <ToggleRow
              label="Уведомления"
              checked={systemSectionOn(role, NOTIFICATIONS_ITEM_ID)}
              disabled={adminMenuLocked}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(
                    roleRef.current,
                    menuSelectionPatch(
                      roleRef.current,
                      [NOTIFICATIONS_ITEM_ID],
                      checked,
                    ),
                  ),
                )
              }
            />
            <ToggleRow
              label="Чаты"
              checked={systemSectionOn(role, CHATS_ITEM_ID)}
              disabled={adminMenuLocked}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(
                    roleRef.current,
                    menuSelectionPatch(
                      roleRef.current,
                      [CHATS_ITEM_ID],
                      checked,
                    ),
                  ),
                )
              }
            />
            <ToggleRow
              label="Почта"
              description="Раздел «Почта» в меню — личные ящики IMAP/SMTP"
              checked={systemSectionOn(role, MAIL_ITEM_ID)}
              disabled={adminMenuLocked}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(
                    roleRef.current,
                    menuSelectionPatch(
                      roleRef.current,
                      [MAIL_ITEM_ID],
                      checked,
                    ),
                  ),
                )
              }
            />
            <ToggleRow
              label="Лента"
              checked={systemSectionOn(role, FEED_ITEM_ID)}
              disabled={adminMenuLocked}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(
                    roleRef.current,
                    menuSelectionPatch(
                      roleRef.current,
                      [FEED_ITEM_ID],
                      checked,
                    ),
                  ),
                )
              }
            />
            <ToggleRow
              label="Создание публикаций в ленте"
              description="Кнопка «Создать публикацию» и редактирование своих постов"
              checked={role.permissions.canCreateNewsPosts}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(roleRef.current, {
                    canCreateNewsPosts: checked,
                  }),
                )
              }
            />
            <ToggleRow
              label="Приглашать пользователей"
              description="Создание аккаунтов в сущности Пользователи"
              checked={role.permissions.canInviteUsers}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(roleRef.current, {
                    canInviteUsers: checked,
                  }),
                )
              }
            />
          </div>
        </section>

        <section hidden={section !== "settings"} className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Настройки</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Вкладки страницы «Настройки». Пустой список скрывает раздел.
            </p>
          </div>
          <div className="divide-y divide-border rounded-xl border border-border px-4">
            <ToggleRow
              label="Все вкладки настроек"
              checked={settingsAll}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(roleRef.current, {
                    settingsTabs: checked ? "*" : [...SETTINGS_TAB_IDS],
                  }),
                )
              }
            />
            {!settingsAll
              ? SETTINGS_TABS_IN_UI.map((tab) => {
                  const checked = role.permissions.settingsTabs.includes(tab);
                  return (
                    <ToggleRow
                      key={tab}
                      label={SETTINGS_TAB_LABELS[tab]}
                      checked={checked}
                      onCheckedChange={(next) => {
                        const current =
                          role.permissions.settingsTabs === "*"
                            ? [...SETTINGS_TAB_IDS]
                            : [...role.permissions.settingsTabs];
                        const tabs = next
                          ? [...new Set([...current, tab])]
                          : current.filter((item) => item !== tab);
                        onChange(
                          patchPermissions(roleRef.current, {
                            settingsTabs: tabs,
                          }),
                        );
                      }}
                    />
                  );
                })
              : null}
          </div>
        </section>

        <section hidden={section !== "entities"} className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Сущности
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Чтение, создание, изменение и область данных. Пункт меню для
                этого не нужен: запись открывается по ссылке из связанного поля
                или задания, а в форме можно выбрать любую доступную запись.
                Поля и вкладки ограничиваются матрицей этой сущности.
              </p>
            </div>
            <ToggleRow
              label="Все сущности (полный доступ)"
              checked={entitiesAll}
              onCheckedChange={(checked) =>
                onChange(
                  patchPermissions(roleRef.current, {
                    entities: checked
                      ? "*"
                      : entities.map((entity) =>
                          createFullEntityAccess(entity.id),
                        ),
                  }),
                )
              }
            />
          </div>

          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Сущность</th>
                  <th className="px-3 py-2 font-medium">Чтение</th>
                  <th className="px-3 py-2 font-medium">Создание</th>
                  <th className="px-3 py-2 font-medium">Изменение</th>
                  <th className="px-3 py-2 font-medium">Удаление</th>
                  <th className="px-3 py-2 font-medium">Область</th>
                </tr>
              </thead>
              <tbody>
                {entitiesAll ? (
                  <tr className="border-b border-border">
                    <td
                      colSpan={6}
                      className="px-3 py-2.5 text-xs text-muted-foreground"
                    >
                      Полный доступ ко всем сущностям данных
                    </td>
                  </tr>
                ) : null}
                {!entitiesAll
                  ? entityTableRows.map((row) => {
                      if (row.type === "group") {
                        return (
                          <tr
                            key={`group-${row.id}`}
                            className="border-b border-border bg-muted/25"
                          >
                            <td
                              colSpan={6}
                              className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground"
                            >
                              <span
                                className="block"
                                style={rowIndent(row.depth)}
                              >
                                <span className="block truncate uppercase">
                                  {row.title}
                                </span>
                                {row.description ? (
                                  <span className="mt-0.5 block text-[10px] font-normal normal-case tracking-normal leading-snug text-muted-foreground/90">
                                    {row.description}
                                  </span>
                                ) : null}
                              </span>
                            </td>
                          </tr>
                        );
                      }

                      const access = accessByEntityId.get(row.entity.id);
                      if (!access) return null;
                      const filterOpen = access.scope === "filter";
                      const parent = row.entity.parentEntityId
                        ? entities.find(
                            (item) => item.id === row.entity.parentEntityId,
                          )
                        : null;
                      const menuPromoted = isMenuPromotedEntity(
                        row.entity.id,
                        menuEntityIds,
                      );
                      // Tab-only children inherit CRUD; menu-linked ones are ordinary.
                      const ownedChild =
                        isEntitySubEntity(row.entity) && !menuPromoted;
                      const visibilityParentNames = [
                        ...new Set(
                          findParentVisibilityLinks(row.entity, entities)
                            .map((link) => link.parentEntity.name.trim())
                            .filter((name) => name.length > 0),
                        ),
                      ];

                      return (
                        <Fragment key={row.entity.id}>
                          <tr className="border-b border-border">
                            <td className="px-3 py-2 font-medium">
                              <span
                                className="flex flex-col gap-0.5"
                                style={rowIndent(row.depth)}
                              >
                                <span className="truncate">
                                  {row.entity.name.trim() || "Без названия"}
                                </span>
                                {isSystemEntity(row.entity) ||
                                parent ||
                                visibilityParentNames.length > 0 ? (
                                  <span className="flex flex-wrap gap-1 text-[10px] font-normal text-muted-foreground">
                                    {isSystemEntity(row.entity) ? (
                                      <span className="rounded border border-border/80 px-1 py-px">
                                        Системная
                                      </span>
                                    ) : null}
                                    {parent ? (
                                      <span className="rounded border border-border/80 px-1 py-px">
                                        {menuPromoted
                                          ? `Вкладка: ${parent.name.trim() || "родитель"} · пункт меню`
                                          : `Вкладка: ${parent.name.trim() || "родитель"} · CRUD как у родителя`}
                                      </span>
                                    ) : null}
                                    {visibilityParentNames.length > 0 ? (
                                      <span className="rounded border border-border/80 px-1 py-px">
                                        Видимость наследует{" "}
                                        {visibilityParentNames.join(", ")}, если
                                        запись связана
                                      </span>
                                    ) : null}
                                  </span>
                                ) : null}
                              </span>
                            </td>
                            {(
                              ["read", "create", "update", "delete"] as const
                            ).map((action) => (
                              <PermissionCell key={action}>
                                <Switch
                                  checked={access[action]}
                                  disabled={
                                    ownedChild ||
                                    (action !== "read" && !access.read)
                                  }
                                  title={
                                    ownedChild
                                      ? `Права совпадают с «${parent?.name.trim() || "родителем"}»`
                                      : undefined
                                  }
                                  onCheckedChange={(checked) => {
                                    if (ownedChild) return;
                                    if (action === "read" && !checked) {
                                      updateEntityAccess(row.entity.id, {
                                        read: false,
                                        create: false,
                                        update: false,
                                        delete: false,
                                      });
                                      return;
                                    }
                                    updateEntityAccess(row.entity.id, {
                                      [action]: checked,
                                    });
                                  }}
                                />
                              </PermissionCell>
                            ))}
                            <PermissionCell>
                              <Select
                                value={access.scope}
                                disabled={ownedChild}
                                onValueChange={(value) => {
                                  if (ownedChild) return;
                                  if (
                                    value == null ||
                                    !isDataScope(String(value))
                                  ) {
                                    return;
                                  }
                                  updateEntityAccess(
                                    row.entity.id,
                                    withScope(
                                      access,
                                      String(value) as DataScope,
                                    ),
                                  );
                                }}
                              >
                                <SelectTrigger className="h-8 w-[168px]">
                                  <SelectValue>
                                    {DATA_SCOPE_LABELS[access.scope]}
                                  </SelectValue>
                                </SelectTrigger>{" "}
                                <SelectContent>
                                  <SelectItem value="all">
                                    {DATA_SCOPE_LABELS.all}
                                  </SelectItem>
                                  <SelectItem value="own">
                                    {DATA_SCOPE_LABELS.own}
                                  </SelectItem>
                                  <SelectItem value="department">
                                    {DATA_SCOPE_LABELS.department}
                                  </SelectItem>
                                  <SelectItem value="filter">
                                    {DATA_SCOPE_LABELS.filter}
                                  </SelectItem>
                                </SelectContent>
                              </Select>
                            </PermissionCell>
                          </tr>
                          {access.scope === "department" ? (
                            <tr className="border-b border-border bg-muted/10">
                              <td
                                colSpan={6}
                                className="px-3 py-2 text-[11px] text-muted-foreground"
                              >
                                <span
                                  className="block space-y-1"
                                  style={rowIndent(row.depth)}
                                >
                                  <span className="block">
                                    {DATA_SCOPE_DESCRIPTIONS.department}
                                  </span>
                                  {!entitySupportsDepartmentScope(
                                    row.entity,
                                    entities,
                                  ) ? (
                                    <span className="block text-amber-700 dark:text-amber-400">
                                      У сущности нет связи с отделом — при
                                      области «Своего отдела» записи скрыты.
                                    </span>
                                  ) : null}
                                </span>
                              </td>
                            </tr>
                          ) : null}
                          {access.scope === "own" ? (
                            <tr className="border-b border-border bg-muted/10">
                              <td colSpan={6} className="px-3 py-3">
                                <div style={rowIndent(row.depth)}>
                                  <OwnScopeHint
                                    entity={row.entity}
                                    entities={entities}
                                  />
                                </div>
                              </td>
                            </tr>
                          ) : null}
                          {filterOpen ? (
                            <tr className="border-b border-border bg-muted/10">
                              <td colSpan={6} className="px-3 py-3">
                                <div style={rowIndent(row.depth)}>
                                  <ScopeFilterPanel
                                    entity={row.entity}
                                    entities={entities}
                                    conditions={access.scopeFilter ?? []}
                                    description={`${DATA_SCOPE_DESCRIPTIONS.filter}. Для полей-связей с пользователями доступны условия «роль — один из / не из». Без условий записи не показываются.`}
                                    onChange={(conditions) =>
                                      updateEntityAccess(row.entity.id, {
                                        scope: "filter",
                                        scopeFilter: conditions,
                                      })
                                    }
                                  />
                                </div>
                              </td>
                            </tr>
                          ) : null}
                          {row.entity.systemKey === SYSTEM_ENTITY_KEY_USERS ? (
                            <tr className="border-b border-border">
                              <td className="px-3 py-2 font-medium">
                                <span
                                  className="flex flex-col gap-0.5"
                                  style={rowIndent(row.depth + 1)}
                                >
                                  <span className="truncate">
                                    Выгрузка в Excel
                                  </span>
                                  <span className="flex flex-wrap gap-1 text-[10px] font-normal text-muted-foreground">
                                    <span className="rounded border border-border/80 px-1 py-px">
                                      {row.entity.name.trim() || "Пользователь"}
                                    </span>
                                  </span>
                                </span>
                              </td>
                              <PermissionCell>
                                <Switch
                                  checked={role.permissions.canExportUsers}
                                  disabled={!access.read}
                                  aria-label="Выгрузка пользователей в Excel"
                                  onCheckedChange={(checked) =>
                                    onChange(
                                      patchPermissions(roleRef.current, {
                                        canExportUsers: checked,
                                      }),
                                    )
                                  }
                                />
                              </PermissionCell>
                              <PermissionCell>
                                <PermissionDash />
                              </PermissionCell>
                              <PermissionCell>
                                <PermissionDash />
                              </PermissionCell>
                              <PermissionCell>
                                <PermissionDash />
                              </PermissionCell>
                              <PermissionCell>
                                <PermissionDash />
                              </PermissionCell>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })
                  : null}

                <tr className="border-b border-border bg-muted/25">
                  <td
                    colSpan={6}
                    className="px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    Системные разделы
                  </td>
                </tr>

                <tr className="border-b border-border">
                  <td className="px-3 py-2">
                    <p className="font-medium">Автоматизации</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                      Вкладка «Автоматизации» в настройках — сценарии и шаблоны
                    </p>
                  </td>
                  <PermissionCell>
                    <Switch
                      checked={hasSettingsTab(role, "automations")}
                      onCheckedChange={(checked) =>
                        onChange(
                          withSettingsTab(
                            roleRef.current,
                            "automations",
                            checked,
                          ),
                        )
                      }
                    />
                  </PermissionCell>
                  <PermissionCell>
                    <PermissionDash />
                  </PermissionCell>
                  <PermissionCell>
                    <PermissionDash />
                  </PermissionCell>
                  <PermissionCell>
                    <PermissionDash />
                  </PermissionCell>
                  <PermissionCell>
                    <PermissionDash />
                  </PermissionCell>
                </tr>

                <Fragment>
                  <tr
                    className={
                      automationOpen && automationTasksScopeValue === "filter"
                        ? "border-b border-border"
                        : undefined
                    }
                  >
                    <td className="px-3 py-2">
                      <p className="font-medium">Задания автоматизации</p>
                      <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                        Область — для общего списка заданий. На карточке
                        сущности вкладка показывает все задания записи. Удаление
                        — корзина
                      </p>
                    </td>
                    <PermissionCell>
                      <Switch
                        checked={automationOpen}
                        disabled={adminMenuLocked}
                        onCheckedChange={(checked) =>
                          onChange(
                            patchPermissions(
                              roleRef.current,
                              menuSelectionPatch(
                                roleRef.current,
                                [AUTOMATION_TASKS_ITEM_ID],
                                checked,
                              ),
                            ),
                          )
                        }
                      />
                    </PermissionCell>
                    <PermissionCell>
                      <PermissionDash />
                    </PermissionCell>
                    <PermissionCell>
                      <PermissionDash />
                    </PermissionCell>
                    <PermissionCell>
                      <Switch
                        checked={
                          automationOpen &&
                          role.permissions.canDeleteAutomationTasks
                        }
                        disabled={!automationOpen}
                        onCheckedChange={(checked) =>
                          onChange(
                            patchPermissions(roleRef.current, {
                              canDeleteAutomationTasks: checked,
                            }),
                          )
                        }
                      />
                    </PermissionCell>
                    <PermissionCell>
                      {automationOpen ? (
                        <Select
                          value={automationTasksScopeValue}
                          onValueChange={(value) => {
                            if (value == null || !isDataScope(String(value))) {
                              return;
                            }
                            const scope = String(value) as DataScope;
                            if (scope === "filter") {
                              onChange(
                                patchPermissions(roleRef.current, {
                                  automationTasksScope: scope,
                                  automationTasksScopeEntityId:
                                    role.permissions
                                      .automationTasksScopeEntityId ??
                                    entities[0]?.id,
                                  automationTasksScopeFilter:
                                    role.permissions
                                      .automationTasksScopeFilter ?? [],
                                }),
                              );
                              return;
                            }
                            onChange(
                              patchPermissions(roleRef.current, {
                                automationTasksScope: scope,
                                automationTasksScopeEntityId: undefined,
                                automationTasksScopeFilter: undefined,
                              }),
                            );
                          }}
                        >
                          <SelectTrigger className="h-8 w-[220px]">
                            <SelectValue>
                              {
                                AUTOMATION_TASKS_SCOPE_LABELS[
                                  automationTasksScopeValue
                                ]
                              }
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">
                              {AUTOMATION_TASKS_SCOPE_LABELS.all}
                            </SelectItem>
                            <SelectItem value="own">
                              {AUTOMATION_TASKS_SCOPE_LABELS.own}
                            </SelectItem>
                            <SelectItem value="department">
                              {AUTOMATION_TASKS_SCOPE_LABELS.department}
                            </SelectItem>
                            <SelectItem value="filter">
                              {AUTOMATION_TASKS_SCOPE_LABELS.filter}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      ) : (
                        <PermissionDash />
                      )}
                    </PermissionCell>
                  </tr>
                  {automationOpen && automationTasksScopeValue === "filter" ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-3">
                        <div className="space-y-3">
                          <div className="flex flex-col gap-1.5 sm:max-w-sm">
                            <Label className="text-xs text-muted-foreground">
                              Сущность записи задания
                            </Label>
                            <Select
                              value={
                                role.permissions.automationTasksScopeEntityId ??
                                entities[0]?.id ??
                                ""
                              }
                              onValueChange={(value) => {
                                if (typeof value !== "string" || !value) return;
                                onChange(
                                  patchPermissions(roleRef.current, {
                                    automationTasksScopeEntityId: value,
                                    automationTasksScopeFilter: [],
                                  }),
                                );
                              }}
                            >
                              <SelectTrigger className="h-8 w-full bg-background">
                                <SelectValue placeholder="Сущность">
                                  {entities.find(
                                    (entity) =>
                                      entity.id ===
                                      role.permissions
                                        .automationTasksScopeEntityId,
                                  )?.name ?? "Выберите сущность"}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {entities.map((entity) => (
                                  <SelectItem key={entity.id} value={entity.id}>
                                    {entity.name.trim() || "Без названия"}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          {(() => {
                            const filterEntity =
                              entities.find(
                                (entity) =>
                                  entity.id ===
                                  role.permissions.automationTasksScopeEntityId,
                              ) ?? entities[0];
                            if (!filterEntity) {
                              return (
                                <p className="text-xs text-muted-foreground">
                                  Нет сущностей для фильтра
                                </p>
                              );
                            }
                            return (
                              <ScopeFilterPanel
                                entity={filterEntity}
                                entities={entities}
                                conditions={
                                  role.permissions.automationTasksScopeFilter ??
                                  []
                                }
                                title="Условия видимости заданий"
                                description="Роль видит только задания по записям этой сущности, у которых все условия выполнены. Без условий задания не показываются."
                                onChange={(conditions) =>
                                  onChange(
                                    patchPermissions(roleRef.current, {
                                      automationTasksScopeEntityId:
                                        filterEntity.id,
                                      automationTasksScopeFilter: conditions,
                                    }),
                                  )
                                }
                              />
                            );
                          })()}
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              </tbody>
            </table>
          </div>
        </section>

        <section hidden={section !== "fields"} className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Поля и файлы
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Видимость и редактирование полей и вкладок выбранной сущности
              (включая доп. вкладки с полями)
            </p>
          </div>
          {entitiesAll ? (
            <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              Включён режим «Все сущности (полный доступ)» — матрица полей и
              вкладок не ограничивает видимость, пока режим не выключен. Первое
              изменение ниже автоматически переведёт роль на права по сущностям.
            </p>
          ) : null}
          {entities.length === 0 ? (
            <p className="text-sm text-muted-foreground">Нет сущностей</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <Select
                  value={fieldsEntity?.id ?? ""}
                  onValueChange={(value) => {
                    if (typeof value === "string" && value) {
                      setFieldsEntityId(value);
                    }
                  }}
                >
                  <SelectTrigger className="w-[240px]">
                    <SelectValue placeholder="Сущность">
                      {fieldsEntity?.name ?? "Сущность"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {entities.map((entity) => (
                      <SelectItem key={entity.id} value={entity.id}>
                        {entity.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldsEntity ? (
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => grantAllFields(fieldsEntity.id, true)}
                    >
                      Всё разрешить
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => grantAllFields(fieldsEntity.id, false)}
                    >
                      Сбросить
                    </Button>
                  </div>
                ) : null}
              </div>
              {fieldsEntity && fieldsAccess ? (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full min-w-[420px] text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Элемент</th>
                        <th className="px-3 py-2 font-medium">Видеть</th>
                        <th className="px-3 py-2 font-medium">Редактировать</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fieldsEntity.fields.map((field) => {
                        const allFields = fieldsAccess.fields === "*";
                        const fieldMap =
                          fieldsAccess.fields === "*"
                            ? null
                            : fieldsAccess.fields;
                        const access = allFields
                          ? { view: true, edit: true }
                          : (fieldMap?.[field.id] ?? {
                              view: false,
                              edit: false,
                            });
                        return (
                          <tr
                            key={field.id}
                            className="border-b border-border last:border-0"
                          >
                            <td className="px-3 py-2 font-medium">
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                {getEntityFieldDisplayName(field)}
                                {field.id.startsWith("field-system-") ? (
                                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                    Системное
                                  </span>
                                ) : null}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <Switch
                                checked={access.view}
                                onCheckedChange={(checked) =>
                                  setFieldAccess(fieldsEntity.id, field.id, {
                                    view: checked,
                                    edit: checked ? access.edit : false,
                                  })
                                }
                              />
                            </td>
                            <td className="px-3 py-2">
                              <Switch
                                checked={access.edit}
                                onCheckedChange={(checked) =>
                                  setFieldAccess(fieldsEntity.id, field.id, {
                                    view: checked ? true : access.view,
                                    edit: checked,
                                  })
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                      {(() => {
                        const configurableTabs = roleMatrixTabs(fieldsEntity);
                        if (configurableTabs.length === 0) return null;
                        const allTabs =
                          fieldsAccess.tabs == null ||
                          fieldsAccess.tabs === "*";
                        const tabMap =
                          fieldsAccess.tabs == null || fieldsAccess.tabs === "*"
                            ? null
                            : fieldsAccess.tabs;
                        return (
                          <>
                            <tr className="border-b border-border bg-muted/25">
                              <td
                                colSpan={3}
                                className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
                              >
                                Вкладки
                              </td>
                            </tr>
                            {configurableTabs.map((tab) => {
                              const access = allTabs
                                ? { view: true, edit: true }
                                : (tabMap?.[tab.id] ?? {
                                    // Explicit matrix: omitted tab = deny,
                                    // except hardcode «График» (product default on).
                                    view: isProjectGanttHardcodeTab(tab),
                                    edit: isProjectGanttHardcodeTab(tab),
                                  });
                              const kindLabel = getEntityTabKindLabel(tab.kind);
                              const title =
                                tab.name.trim() ||
                                (isRoleConfigurableTab(tab)
                                  ? kindLabel
                                  : "Вкладка");
                              return (
                                <tr
                                  key={tab.id}
                                  className="border-b border-border last:border-0"
                                >
                                  <td className="px-3 py-2">
                                    <span className="font-medium">{title}</span>
                                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                                      {kindLabel}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2">
                                    <Switch
                                      checked={access.view}
                                      onCheckedChange={(checked) =>
                                        setTabAccess(fieldsEntity.id, tab.id, {
                                          view: checked,
                                          edit: checked ? access.edit : false,
                                        })
                                      }
                                    />
                                  </td>
                                  <td className="px-3 py-2">
                                    <Switch
                                      checked={access.edit}
                                      onCheckedChange={(checked) =>
                                        setTabAccess(fieldsEntity.id, tab.id, {
                                          view: checked ? true : access.view,
                                          edit: checked,
                                        })
                                      }
                                    />
                                  </td>
                                </tr>
                              );
                            })}
                          </>
                        );
                      })()}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>
    </Tabs>
  );
}
