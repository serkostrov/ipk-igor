import {
  canEntity,
  canInviteUsers,
  isMenuPromotedEntity,
  type Role,
} from "@/entities/access";
import {
  getEntityDisplayName,
  isDeptCalculationsEntity,
  isEntitySubEntity,
  SYSTEM_ENTITY_KEY_USERS,
  type Entity,
} from "@/entities/entity";
import {
  DEFAULT_MENU_ITEM_ICON,
  getEntityLinkedMenuItemIds,
  type MenuEntry,
  type MenuIconName,
} from "@/entities/menu";
import { isDeptCalculationsHardReadOnly } from "@/features/hardcode/dept-calculations/lib/dept-calc-tab-edit-grant";
import type { CrmActionGroup, CrmCreateEntityAction } from "../model/types";

const OTHER_GROUP_ID = "crm-actions-other";
const OTHER_GROUP_TITLE = "Другие";
const ROOT_GROUP_ID = "crm-actions-root";
const ROOT_GROUP_TITLE = "Разделы";

export function collectTimeJournalEntityIds(
  entities: readonly Entity[],
): Set<string> {
  const ids = new Set<string>();
  for (const entity of entities) {
    const entryId = entity.timeTracking?.entryEntityId?.trim();
    if (entryId) ids.add(entryId);
  }
  return ids;
}

export function canCreateEntityFromActions(options: {
  role: Role | null | undefined;
  entity: Entity;
  entities: readonly Entity[];
  journalIds: ReadonlySet<string>;
  menuEntityIds: ReadonlySet<string>;
}): boolean {
  const { role, entity, entities, journalIds, menuEntityIds } = options;
  if (!role) return false;
  if (entity.fields.length === 0) return false;
  if (journalIds.has(entity.id)) return false;
  if (
    isEntitySubEntity(entity) &&
    !isMenuPromotedEntity(entity.id, menuEntityIds)
  ) {
    return false;
  }
  if (
    isDeptCalculationsEntity(entity) &&
    isDeptCalculationsHardReadOnly(role, entity.id)
  ) {
    return false;
  }
  if (!canEntity(role, entity.id, "create", entities)) return false;
  if (entity.systemKey === SYSTEM_ENTITY_KEY_USERS && !canInviteUsers(role)) {
    return false;
  }
  return true;
}

function createActionTitle(entity: Entity, listLabel: string): string {
  if (entity.systemKey === SYSTEM_ENTITY_KEY_USERS) return "Создать аккаунт";
  return `Создать ${listLabel}`;
}

function createListLabel(entity: Entity, menuLabel?: string): string {
  if (entity.systemKey === SYSTEM_ENTITY_KEY_USERS) return "Создать аккаунт";
  const fromMenu = menuLabel?.trim();
  if (fromMenu) return fromMenu;
  return getEntityDisplayName(entity);
}

type MenuPlacement = {
  groupId: string;
  groupTitle: string;
};

type MenuItemMeta = MenuPlacement & {
  icon: MenuIconName;
  label: string;
};

function collectMenuPlacements(
  entries: readonly MenuEntry[],
  parent: MenuPlacement,
  into: Map<string, MenuItemMeta>,
) {
  for (const entry of entries) {
    if (entry.type === "group") {
      collectMenuPlacements(
        entry.entries,
        {
          groupId: entry.id,
          groupTitle: entry.title.trim() || parent.groupTitle,
        },
        into,
      );
      continue;
    }
    if (!into.has(entry.id)) {
      into.set(entry.id, {
        ...parent,
        icon: entry.icon || DEFAULT_MENU_ITEM_ICON,
        label: entry.label.trim(),
      });
    }
    if (entry.entries?.length) {
      collectMenuPlacements(entry.entries, parent, into);
    }
  }
}

function toAction(
  entity: Entity,
  placement: MenuPlacement,
  icon: MenuIconName,
  menuLabel?: string,
): CrmCreateEntityAction {
  const listLabel = createListLabel(entity, menuLabel);
  return {
    kind: "createEntity",
    id: `create:${entity.id}`,
    entityId: entity.id,
    title: createActionTitle(entity, listLabel),
    entityName: getEntityDisplayName(entity),
    listLabel,
    groupId: placement.groupId,
    groupTitle: placement.groupTitle,
    icon,
  };
}

/** Dynamic create catalog: schema + current role. Process actions stay empty. */
export function buildCrmCreateCatalog(options: {
  role: Role | null | undefined;
  entities: readonly Entity[];
  menuEntries: readonly MenuEntry[];
}): CrmActionGroup[] {
  const { role, entities, menuEntries } = options;
  const journalIds = collectTimeJournalEntityIds(entities);
  const menuEntityIds = new Set(
    getEntityLinkedMenuItemIds({ entries: [...menuEntries] }),
  );
  const placements = new Map<string, MenuItemMeta>();
  collectMenuPlacements(
    menuEntries,
    { groupId: ROOT_GROUP_ID, groupTitle: ROOT_GROUP_TITLE },
    placements,
  );

  const groups = new Map<string, CrmActionGroup>();
  const ensureGroup = (id: string, title: string) => {
    const existing = groups.get(id);
    if (existing) return existing;
    const created = { id, title, actions: [] as CrmCreateEntityAction[] };
    groups.set(id, created);
    return created;
  };

  for (const entity of entities) {
    if (
      !canCreateEntityFromActions({
        role,
        entity,
        entities,
        journalIds,
        menuEntityIds,
      })
    ) {
      continue;
    }
    const placement = placements.get(entity.id);
    const groupId = placement?.groupId ?? OTHER_GROUP_ID;
    const groupTitle = placement?.groupTitle ?? OTHER_GROUP_TITLE;
    ensureGroup(groupId, groupTitle).actions.push(
      toAction(
        entity,
        { groupId, groupTitle },
        placement?.icon ?? DEFAULT_MENU_ITEM_ICON,
        placement?.label,
      ),
    );
  }

  const menuOrder = getEntityLinkedMenuItemIds({
    entries: [...menuEntries],
  });
  const orderIndex = new Map(menuOrder.map((id, index) => [id, index]));
  for (const group of groups.values()) {
    group.actions.sort((left, right) => {
      const leftIndex =
        orderIndex.get(left.entityId) ?? Number.MAX_SAFE_INTEGER;
      const rightIndex =
        orderIndex.get(right.entityId) ?? Number.MAX_SAFE_INTEGER;
      if (leftIndex !== rightIndex) return leftIndex - rightIndex;
      return left.entityName.localeCompare(right.entityName, "ru");
    });
  }

  const ordered: CrmActionGroup[] = [];
  const seen = new Set<string>();
  const walk = (entries: readonly MenuEntry[]) => {
    for (const entry of entries) {
      if (entry.type === "group") {
        const group = groups.get(entry.id);
        if (group && group.actions.length > 0 && !seen.has(group.id)) {
          ordered.push(group);
          seen.add(group.id);
        }
        walk(entry.entries);
        continue;
      }
      if (entry.entries?.length) walk(entry.entries);
    }
  };
  walk(menuEntries);

  const root = groups.get(ROOT_GROUP_ID);
  if (root && root.actions.length > 0) ordered.unshift(root);
  const other = groups.get(OTHER_GROUP_ID);
  if (other && other.actions.length > 0) ordered.push(other);
  return ordered;
}

export function filterCrmActionGroups(
  groups: readonly CrmActionGroup[],
  query: string,
): CrmActionGroup[] {
  const needle = query.trim().toLocaleLowerCase("ru");
  if (!needle) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      actions: group.actions.filter((action) => {
        const haystack =
          `${action.title} ${action.listLabel} ${action.entityName} ${action.groupTitle}`.toLocaleLowerCase(
            "ru",
          );
        return haystack.includes(needle);
      }),
    }))
    .filter((group) => group.actions.length > 0);
}
