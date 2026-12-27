import {
  ENTITY_CONDITION_OPERATOR_LABELS,
  getEntityDisplayName,
  getEntityFieldDisplayName,
  resolveEntityFieldSource,
  resolveEntityListFieldOptions,
  type Entity,
  type EntityCondition,
  type EntitySchemaChangeItem,
} from "@/entities/entity";
import { flattenMenuEntriesToItems, type MenuEntry } from "@/entities/menu";
import { parseRolesConfig } from "./parse-roles-config";
import {
  AUTOMATION_TASKS_SCOPE_LABELS,
  DATA_SCOPE_LABELS,
  DDS_LEVEL_LABELS,
  type EntityAccess,
  type FieldAccess,
  type Role,
  type SettingsTabId,
} from "../model/types";

export type RoleChangesContext = {
  entities: readonly Entity[];
  menuEntries: readonly MenuEntry[];
  roles?: readonly Role[];
};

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

const SYSTEM_MENU_LABELS: Record<string, string> = {
  settings: "Настройки",
  history: "История изменений",
  "automation-tasks": "Задания",
  notifications: "Уведомления",
  feed: "Лента",
  chats: "Чаты",
  "payment-calendar": "Платёжный календарь",
  "project-timesheet": "Табель",
  payroll: "Табель учёта рабочего времени",
  "project-gantt": "График проектов",
  opiu: "ОПиУ",
};

function boolLabel(value: boolean): string {
  return value ? "Да" : "Нет";
}

function fieldAccessLabel(access: FieldAccess | undefined): string {
  if (!access || (!access.view && !access.edit)) return "Скрыто";
  if (access.edit) return "Редактирование";
  return "Просмотр";
}

function crudLabel(access: EntityAccess): string {
  const parts: string[] = [];
  if (access.read) parts.push("Просмотр");
  if (access.create) parts.push("Создание");
  if (access.update) parts.push("Редактирование");
  if (access.delete) parts.push("Удаление");
  return parts.length > 0 ? parts.join(", ") : "Нет доступа";
}

function hasAnyCrud(access: EntityAccess | undefined): boolean {
  return Boolean(
    access && (access.read || access.create || access.update || access.delete),
  );
}

function ddsLabel(level: Role["permissions"]["ddsLevel"]): string {
  if (level == null) return "Без уровня (видит всё)";
  return DDS_LEVEL_LABELS[level] ?? String(level);
}

function legalEntitiesLabel(ids: readonly string[]): string {
  if (ids.length === 0) return "Без ограничений";
  return `Ограничено (${ids.length} юрл.)`;
}

function formatListBrief(labels: readonly string[], limit = 6): string {
  if (labels.length === 0) return "Нет";
  if (labels.length <= limit) return labels.join(", ");
  return `${labels.slice(0, limit).join(", ")} и ещё ${labels.length - limit}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function formatConditions(
  conditions: readonly EntityCondition[] | undefined,
  entity: Entity | undefined,
  entities: readonly Entity[],
  roles: readonly Role[],
): string {
  if (!conditions || conditions.length === 0) return "Не задан";
  return conditions
    .map((cond) => {
      const field = entity?.fields.find((f) => f.id === cond.fieldId);
      const fieldName = field ? getEntityFieldDisplayName(field) : cond.fieldId;
      const opLabel =
        ENTITY_CONDITION_OPERATOR_LABELS[cond.operator] ?? cond.operator;

      if (cond.operator === "userRoleIn" || cond.operator === "userRoleNotIn") {
        const names = (cond.values ?? []).map(
          (rid) => roles.find((r) => r.id === rid)?.name ?? rid,
        );
        return `${fieldName} ${opLabel} [${names.join(", ")}]`;
      }

      if (cond.values && cond.values.length > 0) {
        const listField =
          field?.type === "list"
            ? field
            : field?.type === "lookup" && entity
              ? (() => {
                  const src = resolveEntityFieldSource(entity, field, entities);
                  return src?.field.type === "list" ? src.field : null;
                })()
              : null;
        const options = listField
          ? resolveEntityListFieldOptions(listField, entities)
          : [];
        const vals = cond.values.map(
          (v) => options.find((o) => o.id === v)?.name ?? v,
        );
        return `${fieldName} ${opLabel} [${vals.join(", ")}]`;
      }

      if (cond.value) {
        return `${fieldName} ${opLabel} «${cond.value}»`;
      }

      return `${fieldName} ${opLabel}`;
    })
    .join("; ");
}

/** Parse a raw JSONB role snapshot (`before_role` / `after_role`) into a normalized Role. */
export function parseRoleSnapshot(raw: unknown): Role | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id) return null;
  const parsed = parseRolesConfig({ roles: [obj] });
  return parsed.roles.find((item) => item.id === id) ?? null;
}

/**
 * Describe human-readable changes between two snapshots of a role.
 * Output shape matches `EntitySchemaChangeItem` so it renders directly in `SchemaChangeList`.
 */
export function describeRoleChanges(
  before: Role,
  after: Role,
  ctx: RoleChangesContext,
): EntitySchemaChangeItem[] {
  const items: EntitySchemaChangeItem[] = [];
  const entityById = new Map(ctx.entities.map((e) => [e.id, e]));
  const flatMenu = flattenMenuEntriesToItems([...ctx.menuEntries]);
  const menuLabelById = new Map<string, string>(
    flatMenu.map((item) => [item.id, item.label]),
  );
  const roles = ctx.roles ?? [];

  const getEntityName = (entityId: string): string => {
    const ent = entityById.get(entityId);
    return ent ? getEntityDisplayName(ent) : entityId;
  };

  const getMenuLabel = (itemId: string): string =>
    menuLabelById.get(itemId) ??
    (entityById.has(itemId) ? getEntityName(itemId) : undefined) ??
    SYSTEM_MENU_LABELS[itemId] ??
    itemId;

  const pushDiff = (
    key: string,
    label: string,
    prev: string | null,
    next: string | null,
  ) => {
    if (prev === next) return;
    items.push({ key, label, before: prev, after: next });
  };

  // 1) Basic fields
  pushDiff("name", "Название", before.name, after.name);
  pushDiff(
    "description",
    "Описание",
    before.description || null,
    after.description || null,
  );

  const bp = before.permissions;
  const ap = after.permissions;

  // 2) Menu items
  if (canonicalJson(bp.menuItemIds) !== canonicalJson(ap.menuItemIds)) {
    if (bp.menuItemIds === "*" || ap.menuItemIds === "*") {
      pushDiff(
        "menu",
        "Разделы меню",
        bp.menuItemIds === "*"
          ? "Все разделы"
          : formatListBrief(bp.menuItemIds.map(getMenuLabel)),
        ap.menuItemIds === "*"
          ? "Все разделы"
          : formatListBrief(ap.menuItemIds.map(getMenuLabel)),
      );
    } else {
      const beforeSet = new Set(bp.menuItemIds);
      const afterSet = new Set(ap.menuItemIds);
      const added = ap.menuItemIds
        .filter((id) => !beforeSet.has(id))
        .map(getMenuLabel);
      const removed = bp.menuItemIds
        .filter((id) => !afterSet.has(id))
        .map(getMenuLabel);
      if (added.length > 0) {
        pushDiff(
          "menu:added",
          "Меню (добавлено)",
          null,
          formatListBrief(added),
        );
      }
      if (removed.length > 0) {
        pushDiff(
          "menu:removed",
          "Меню (убрано)",
          formatListBrief(removed),
          null,
        );
      }
    }
  }

  if (bp.menuFlat !== ap.menuFlat) {
    pushDiff(
      "menuFlat",
      "Отображение меню",
      bp.menuFlat ? "Без папок" : "Как в меню",
      ap.menuFlat ? "Без папок" : "Как в меню",
    );
  }

  // 3) Settings tabs
  if (canonicalJson(bp.settingsTabs) !== canonicalJson(ap.settingsTabs)) {
    const tabName = (id: SettingsTabId) => SETTINGS_TAB_LABELS[id] ?? id;
    if (bp.settingsTabs === "*" || ap.settingsTabs === "*") {
      pushDiff(
        "settingsTabs",
        "Вкладки настроек",
        bp.settingsTabs === "*"
          ? "Все вкладки"
          : formatListBrief(bp.settingsTabs.map(tabName)),
        ap.settingsTabs === "*"
          ? "Все вкладки"
          : formatListBrief(ap.settingsTabs.map(tabName)),
      );
    } else {
      const beforeSet = new Set(bp.settingsTabs);
      const afterSet = new Set(ap.settingsTabs);
      const added = ap.settingsTabs
        .filter((id) => !beforeSet.has(id))
        .map(tabName);
      const removed = bp.settingsTabs
        .filter((id) => !afterSet.has(id))
        .map(tabName);
      if (added.length > 0) {
        pushDiff(
          "settingsTabs:added",
          "Настройки (добавлены вкладки)",
          null,
          formatListBrief(added),
        );
      }
      if (removed.length > 0) {
        pushDiff(
          "settingsTabs:removed",
          "Настройки (убраны вкладки)",
          formatListBrief(removed),
          null,
        );
      }
    }
  }

  // 4) General switches
  const flagDefs: Array<{
    key: keyof Role["permissions"];
    label: string;
  }> = [
    { key: "canInviteUsers", label: "Приглашение пользователей" },
    { key: "canExportUsers", label: "Выгрузка пользователей в Excel" },
    { key: "canAccessHistory", label: "История изменений" },
    { key: "canAccessAutomationTasks", label: "Задания автоматизации" },
    {
      key: "canDeleteAutomationTasks",
      label: "Удаление заданий автоматизации",
    },
    { key: "canAccessNotifications", label: "Уведомления" },
    { key: "canAccessMessenger", label: "Чаты" },
    { key: "canAccessMail", label: "Почта" },
    { key: "canAccessNewsFeed", label: "Лента" },
    { key: "canCreateNewsPosts", label: "Публикации в ленте" },
  ];
  for (const { key, label } of flagDefs) {
    const prev = Boolean(bp[key]);
    const next = Boolean(ap[key]);
    if (prev !== next) {
      pushDiff(`flag:${String(key)}`, label, boolLabel(prev), boolLabel(next));
    }
  }

  // 5) Automation tasks scope & filter
  if (bp.automationTasksScope !== ap.automationTasksScope) {
    pushDiff(
      "automationTasksScope",
      "Область заданий",
      AUTOMATION_TASKS_SCOPE_LABELS[bp.automationTasksScope],
      AUTOMATION_TASKS_SCOPE_LABELS[ap.automationTasksScope],
    );
  }
  if (
    (bp.automationTasksScopeEntityId ?? "") !==
    (ap.automationTasksScopeEntityId ?? "")
  ) {
    pushDiff(
      "automationTasksScopeEntityId",
      "Сущность фильтра заданий",
      bp.automationTasksScopeEntityId
        ? getEntityName(bp.automationTasksScopeEntityId)
        : null,
      ap.automationTasksScopeEntityId
        ? getEntityName(ap.automationTasksScopeEntityId)
        : null,
    );
  }
  if (
    canonicalJson(bp.automationTasksScopeFilter ?? []) !==
    canonicalJson(ap.automationTasksScopeFilter ?? [])
  ) {
    const prevEnt = bp.automationTasksScopeEntityId
      ? entityById.get(bp.automationTasksScopeEntityId)
      : undefined;
    const nextEnt = ap.automationTasksScopeEntityId
      ? entityById.get(ap.automationTasksScopeEntityId)
      : undefined;
    pushDiff(
      "automationTasksScopeFilter",
      "Фильтр заданий",
      formatConditions(
        bp.automationTasksScopeFilter,
        prevEnt,
        ctx.entities,
        roles,
      ),
      formatConditions(
        ap.automationTasksScopeFilter,
        nextEnt,
        ctx.entities,
        roles,
      ),
    );
  }

  // 6) DDS level & Legal entities
  if ((bp.ddsLevel ?? null) !== (ap.ddsLevel ?? null)) {
    pushDiff(
      "ddsLevel",
      "Уровень ДДС",
      ddsLabel(bp.ddsLevel),
      ddsLabel(ap.ddsLevel),
    );
  }
  const prevLe = [...new Set(bp.legalEntityIds)].sort();
  const nextLe = [...new Set(ap.legalEntityIds)].sort();
  if (canonicalJson(prevLe) !== canonicalJson(nextLe)) {
    const sameCount = prevLe.length === nextLe.length && prevLe.length > 0;
    pushDiff(
      "legalEntityIds",
      "Ограничение по юрлицам",
      legalEntitiesLabel(prevLe),
      sameCount
        ? `Изменён состав (${nextLe.length} юрл.)`
        : legalEntitiesLabel(nextLe),
    );
  }

  // 7) Entities access matrix
  if (canonicalJson(bp.entities) !== canonicalJson(ap.entities)) {
    if (bp.entities === "*" || ap.entities === "*") {
      pushDiff(
        "entities:mode",
        "Доступ к сущностям",
        bp.entities === "*"
          ? "Полный доступ ко всем сущностям"
          : `Настроено сущностей: ${bp.entities.filter(hasAnyCrud).length}`,
        ap.entities === "*"
          ? "Полный доступ ко всем сущностям"
          : `Настроено сущностей: ${ap.entities.filter(hasAnyCrud).length}`,
      );
    } else {
      const beforeMap = new Map(bp.entities.map((e) => [e.entityId, e]));
      const afterMap = new Map(ap.entities.map((e) => [e.entityId, e]));
      const allEntityIds = [
        ...new Set([...beforeMap.keys(), ...afterMap.keys()]),
      ].sort((a, b) => getEntityName(a).localeCompare(getEntityName(b), "ru"));

      for (const entityId of allEntityIds) {
        const prev = beforeMap.get(entityId);
        const next = afterMap.get(entityId);
        if (canonicalJson(prev ?? null) === canonicalJson(next ?? null)) {
          continue;
        }
        const entName = getEntityName(entityId);
        const ent = entityById.get(entityId);

        if (!prev && next) {
          if (hasAnyCrud(next)) {
            pushDiff(
              `ent:${entityId}:added`,
              `Сущность «${entName}»`,
              null,
              `${crudLabel(next)} (${DATA_SCOPE_LABELS[next.scope]})`,
            );
          }
          continue;
        }
        if (prev && !next) {
          if (hasAnyCrud(prev)) {
            pushDiff(
              `ent:${entityId}:removed`,
              `Сущность «${entName}»`,
              `${crudLabel(prev)} (${DATA_SCOPE_LABELS[prev.scope]})`,
              null,
            );
          }
          continue;
        }
        if (!prev || !next) continue;

        // CRUD
        const prevCrud = crudLabel(prev);
        const nextCrud = crudLabel(next);
        if (prevCrud !== nextCrud) {
          pushDiff(
            `ent:${entityId}:crud`,
            `«${entName}» — права`,
            prevCrud,
            nextCrud,
          );
        }

        // Scope
        if (prev.scope !== next.scope) {
          pushDiff(
            `ent:${entityId}:scope`,
            `«${entName}» — область записей`,
            DATA_SCOPE_LABELS[prev.scope],
            DATA_SCOPE_LABELS[next.scope],
          );
        }

        // Scope filter
        if (
          canonicalJson(prev.scopeFilter ?? []) !==
          canonicalJson(next.scopeFilter ?? [])
        ) {
          pushDiff(
            `ent:${entityId}:scopeFilter`,
            `«${entName}» — фильтр записей`,
            formatConditions(prev.scopeFilter, ent, ctx.entities, roles),
            formatConditions(next.scopeFilter, ent, ctx.entities, roles),
          );
        }

        // Fields matrix
        if (canonicalJson(prev.fields) !== canonicalJson(next.fields)) {
          if (prev.fields === "*" || next.fields === "*") {
            pushDiff(
              `ent:${entityId}:fields`,
              `«${entName}» — поля`,
              prev.fields === "*" ? "Все поля" : "Выборочные права",
              next.fields === "*" ? "Все поля" : "Выборочные права",
            );
          } else {
            const fieldIds = [
              ...new Set([
                ...Object.keys(prev.fields),
                ...Object.keys(next.fields),
              ]),
            ];
            const changedFields: Array<{
              id: string;
              name: string;
              before: string;
              after: string;
            }> = [];
            for (const fid of fieldIds) {
              const pLabel = fieldAccessLabel(prev.fields[fid]);
              const nLabel = fieldAccessLabel(next.fields[fid]);
              if (pLabel !== nLabel) {
                const f = ent?.fields.find((item) => item.id === fid);
                changedFields.push({
                  id: fid,
                  name: f ? getEntityFieldDisplayName(f) : fid,
                  before: pLabel,
                  after: nLabel,
                });
              }
            }
            if (changedFields.length <= 8) {
              for (const cf of changedFields) {
                pushDiff(
                  `ent:${entityId}:field:${cf.id}`,
                  `«${entName}» → поле «${cf.name}»`,
                  cf.before,
                  cf.after,
                );
              }
            } else {
              pushDiff(
                `ent:${entityId}:fields:many`,
                `«${entName}» — права на поля`,
                `${changedFields.length} изм.`,
                formatListBrief(
                  changedFields.map((cf) => `${cf.name} (${cf.after})`),
                  5,
                ),
              );
            }
          }
        }

        // Tabs matrix
        const prevTabs = prev.tabs ?? "*";
        const nextTabs = next.tabs ?? "*";
        if (canonicalJson(prevTabs) !== canonicalJson(nextTabs)) {
          if (prevTabs === "*" || nextTabs === "*") {
            pushDiff(
              `ent:${entityId}:tabs`,
              `«${entName}» — вкладки`,
              prevTabs === "*" ? "Все вкладки" : "Выборочные права",
              nextTabs === "*" ? "Все вкладки" : "Выборочные права",
            );
          } else {
            const tabIds = [
              ...new Set([...Object.keys(prevTabs), ...Object.keys(nextTabs)]),
            ];
            for (const tid of tabIds) {
              const pLabel = fieldAccessLabel(prevTabs[tid]);
              const nLabel = fieldAccessLabel(nextTabs[tid]);
              if (pLabel !== nLabel) {
                const t = ent?.tabs.find((item) => item.id === tid);
                pushDiff(
                  `ent:${entityId}:tab:${tid}`,
                  `«${entName}» → вкладка «${t?.name ?? tid}»`,
                  pLabel,
                  nLabel,
                );
              }
            }
          }
        }
      }
    }
  }

  return items;
}
