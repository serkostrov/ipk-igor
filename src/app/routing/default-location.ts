import {
  canAccessAutomationTasks,
  canAccessNewsFeed,
  canEntity,
  canMenuItem,
  isMenuItemHidden,
  type Role,
} from "@/entities/access";
import {
  isEntityInternal,
  type Entity,
  type EntityStatus,
} from "@/entities/entity";
import {
  AUTOMATION_TASKS_ITEM_ID,
  CHATS_ITEM_ID,
  MAIL_ITEM_ID,
  FEED_ITEM_ID,
  FINANCE_DASHBOARDS_ITEM_ID,
  filterVisibleMenuEntries,
  flattenMenuEntriesToItems,
  HISTORY_ITEM_ID,
  NOTIFICATIONS_ITEM_ID,
  OPIU_ITEM_ID,
  PAYMENT_CALENDAR_ITEM_ID,
  PAYROLL_ITEM_ID,
  ACTIONS_ITEM_ID,
  PROJECT_TIMESHEET_ITEM_ID,
  SETTINGS_ITEM_ID,
  type MenuEntry,
} from "@/entities/menu";
import { menuIdToLocation, type AppLocation } from "@/shared/lib/navigation";

const ENTITIES_KNOWN: ReadonlySet<EntityStatus> = new Set(["ready", "error"]);

/** Whether this role may open the page. No role yet — do not block navigation. */
export function isLocationAllowed(
  location: AppLocation,
  role: Role | null | undefined,
  internalEntityIds?: ReadonlySet<string>,
): boolean {
  if (location.type === "home") return false;
  if (!role) return true;
  if (location.type === "settings") return canMenuItem(role, SETTINGS_ITEM_ID);
  if (location.type === "history") return canMenuItem(role, HISTORY_ITEM_ID);
  // Section pages stay behind the sidebar checklist. A direct link to one
  // publication or task opens when the role still has access to that section.
  if (location.type === "tasks") {
    return canMenuItem(role, AUTOMATION_TASKS_ITEM_ID);
  }
  if (location.type === "task") {
    return canAccessAutomationTasks(role);
  }
  if (location.type === "notifications") {
    return canMenuItem(role, NOTIFICATIONS_ITEM_ID);
  }
  if (location.type === "feed") {
    return canMenuItem(role, FEED_ITEM_ID);
  }
  if (location.type === "feed-post") {
    return canAccessNewsFeed(role);
  }
  if (location.type === "chats") return canMenuItem(role, CHATS_ITEM_ID);
  if (location.type === "mail") return canMenuItem(role, MAIL_ITEM_ID);
  if (location.type === "opiu") return canMenuItem(role, OPIU_ITEM_ID);
  if (location.type === "finance-dashboards") {
    return canMenuItem(role, FINANCE_DASHBOARDS_ITEM_ID);
  }
  if (location.type === "project-timesheet") {
    return canMenuItem(role, PROJECT_TIMESHEET_ITEM_ID);
  }
  if (location.type === "payment-calendar") {
    return canMenuItem(role, PAYMENT_CALENDAR_ITEM_ID);
  }
  if (location.type === "payroll") {
    return canMenuItem(role, PAYROLL_ITEM_ID);
  }
  if (location.type === "actions") {
    return canMenuItem(role, ACTIONS_ITEM_ID);
  }
  // Entity list pages stay behind the role menu checklist (sidebar sections).
  // Internal entities are not sidebar pages: a hyperlink opens their record
  // dialog on the list URL, so entity read is enough.
  if (location.type === "entity") {
    if (internalEntityIds?.has(location.entityId)) {
      return canEntity(role, location.entityId, "read");
    }
    return (
      canMenuItem(role, location.entityId, location.entityId) &&
      canEntity(role, location.entityId, "read")
    );
  }
  // Record deep-links (automation, relations, task tabs) need entity read only.
  // Requiring a menu tick redirected allowed users to the first sidebar page
  // (often Лента) even when the entity ACL already granted access.
  if (location.type === "record") {
    return canEntity(role, location.entityId, "read");
  }
  return true;
}

/**
 * First page in sidebar order that this role can open.
 * Groups are skipped. Internal entities are skipped and their visible
 * children take their place — the same tree the sidebar renders.
 * Settings is never the landing page when any other page is available
 * (even if «Настройки» is first in the menu).
 * Falls back to settings only when the menu has nothing else to open.
 */
export function firstVisibleMenuLocation(options: {
  role: Role | null | undefined;
  entries: MenuEntry[];
  entities: Pick<Entity, "id" | "views">[];
  entityStatus: EntityStatus;
}): AppLocation {
  const { role, entries, entities, entityStatus } = options;
  const internalIds = new Set(
    entities.filter(isEntityInternal).map((entity) => entity.id),
  );
  const knownIds = new Set(entities.map((entity) => entity.id));
  const entitiesKnown = ENTITIES_KNOWN.has(entityStatus);
  const visible = filterVisibleMenuEntries(entries, (itemId) =>
    isMenuItemHidden(role, itemId, internalIds),
  );

  let settingsFallback: AppLocation | null = null;

  for (const item of flattenMenuEntriesToItems(visible)) {
    const location = menuIdToLocation(item.id);
    if (
      entitiesKnown &&
      location.type === "entity" &&
      !knownIds.has(location.entityId)
    ) {
      continue;
    }
    if (!isLocationAllowed(location, role)) continue;
    if (location.type === "settings" || item.id === SETTINGS_ITEM_ID) {
      settingsFallback ??= { type: "settings" };
      continue;
    }
    return location;
  }

  return settingsFallback ?? { type: "settings" };
}
