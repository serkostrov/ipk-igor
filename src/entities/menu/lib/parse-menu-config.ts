import { defaultMenuConfig } from "../model/defaults";
import { menuIconMap } from "../model/icons";
import type {
  MenuConfig,
  MenuEntry,
  MenuGroup,
  MenuGroupEntry,
  MenuIconName,
  MenuItem,
  MenuItemEntry,
} from "../model/types";
import {
  DEFAULT_MENU_GROUP_ICON,
  DEFAULT_MENU_ITEM_ICON,
  AUTOMATION_TASKS_ITEM_ID,
  CHATS_ITEM_ID,
  MAIL_ITEM_ID,
  FEED_ITEM_ID,
  HISTORY_ITEM_ID,
  OPIU_ITEM_ID,
  FINANCE_DASHBOARDS_ITEM_ID,
  PROJECT_TIMESHEET_ITEM_ID,
  PAYMENT_CALENDAR_ITEM_ID,
  PAYMENT_CALENDAR_LABEL,
  PAYROLL_ITEM_ID,
  PAYROLL_LABEL,
  ACTIONS_ITEM_ID,
  ACTIONS_LABEL,
  NOTIFICATIONS_ITEM_ID,
  SETTINGS_ITEM_ID,
  walkMenuGroups,
} from "../model/types";

function isMenuIconName(value: unknown): value is MenuIconName {
  return typeof value === "string" && value in menuIconMap;
}

function coerceMenuIcon(value: unknown, fallback: MenuIconName): MenuIconName {
  return isMenuIconName(value) ? value : fallback;
}

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord | null {
  if (!value || typeof value !== "object") return null;
  return value as RawRecord;
}

/** Minimal recoverable item: id + label. Icon and children are coerced. */
function isRecoverableItem(value: unknown): value is RawRecord {
  const item = asRecord(value);
  if (!item) return false;
  return typeof item.id === "string" && typeof item.label === "string";
}

/** Minimal recoverable group: id + title. Children are coerced. */
function isRecoverableGroup(value: unknown): value is RawRecord {
  const group = asRecord(value);
  if (!group) return false;
  return typeof group.id === "string" && typeof group.title === "string";
}

function normalizeChildEntries(entries: MenuEntry[] | undefined): MenuEntry[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  return entries.map((entry) =>
    entry.type === "group"
      ? normalizeGroupEntry(entry)
      : normalizeItemEntry(entry),
  );
}

export function normalizeItemEntry(item: MenuItem): MenuItemEntry {
  const nested = normalizeChildEntries(item.entries);
  const label = item.label.trim();
  return {
    type: "item",
    id: item.id,
    label:
      item.id === PAYMENT_CALENDAR_ITEM_ID && label === "Платёжный календарь"
        ? PAYMENT_CALENDAR_LABEL
        : label || "Новый пункт",
    icon: coerceMenuIcon(item.icon, DEFAULT_MENU_ITEM_ICON),
    ...(nested.length > 0 ? { entries: nested } : {}),
  };
}

export function normalizeGroup(group: {
  id: string;
  title: string;
  icon?: unknown;
  internal?: unknown;
  items?: MenuItem[];
  entries?: MenuEntry[];
}): MenuGroup {
  const entries = Array.isArray(group.entries)
    ? normalizeChildEntries(group.entries)
    : (group.items ?? []).map((item) => normalizeItemEntry(item));

  return {
    id: group.id,
    title: group.title.trim() || "Новая группа",
    icon: coerceMenuIcon(group.icon, DEFAULT_MENU_GROUP_ICON),
    ...(group.internal === true ? { internal: true } : {}),
    entries,
  };
}

export function normalizeGroupEntry(group: {
  id: string;
  title: string;
  icon?: unknown;
  internal?: unknown;
  items?: MenuItem[];
  entries?: MenuEntry[];
}): MenuGroupEntry {
  return { type: "group", ...normalizeGroup(group) };
}

const SYSTEM_PAGE_ITEMS: MenuItem[] = [
  { id: SETTINGS_ITEM_ID, label: "Настройки", icon: "settings" },
  { id: HISTORY_ITEM_ID, label: "История изменений", icon: "clock" },
  {
    id: AUTOMATION_TASKS_ITEM_ID,
    label: "Задачи автоматизаций",
    icon: "kanban",
  },
  { id: NOTIFICATIONS_ITEM_ID, label: "Уведомления", icon: "bell" },
  { id: CHATS_ITEM_ID, label: "Чаты", icon: "message-circle" },
  { id: MAIL_ITEM_ID, label: "Почта", icon: "mail" },
  { id: FEED_ITEM_ID, label: "Лента", icon: "newspaper" },
  { id: OPIU_ITEM_ID, label: "ОПиУ", icon: "calculator" },
  { id: FINANCE_DASHBOARDS_ITEM_ID, label: "Дашборды", icon: "layout" },
  { id: PROJECT_TIMESHEET_ITEM_ID, label: "Табель времени", icon: "calendar" },
  {
    id: PAYMENT_CALENDAR_ITEM_ID,
    label: PAYMENT_CALENDAR_LABEL,
    icon: "banknote",
  },
  { id: PAYROLL_ITEM_ID, label: PAYROLL_LABEL, icon: "clipboard" },
  { id: ACTIONS_ITEM_ID, label: ACTIONS_LABEL, icon: "zap" },
];

function hasMenuItem(entries: MenuEntry[], itemId: string): boolean {
  for (const entry of entries) {
    if (entry.type === "item") {
      if (entry.id === itemId) return true;
      if (entry.entries?.length && hasMenuItem(entry.entries, itemId)) {
        return true;
      }
      continue;
    }
    if (hasMenuItem(entry.entries, itemId)) return true;
  }
  return false;
}

/** Ensures system pages exist; missing ones are added to the root. */
export function ensureSystemMenuItems(config: MenuConfig): MenuConfig {
  const missing = SYSTEM_PAGE_ITEMS.filter(
    (item) => !hasMenuItem(config.entries, item.id),
  );
  if (missing.length === 0) return config;
  return {
    entries: [...config.entries, ...missing.map(normalizeItemEntry)],
  };
}

/** Drop leftover report menu stubs after the reports feature was removed. */
export function stripLegacyReportMenuEntries(config: MenuConfig): {
  config: MenuConfig;
  changed: boolean;
} {
  function strip(entries: MenuEntry[]): {
    entries: MenuEntry[];
    changed: boolean;
  } {
    let changed = false;
    const next: MenuEntry[] = [];
    for (const entry of entries) {
      if (entry.type === "item") {
        if (entry.id.startsWith("report-")) {
          changed = true;
          if (entry.entries?.length) {
            const nested = strip(entry.entries);
            if (nested.changed) changed = true;
            next.push(...nested.entries);
          }
          continue;
        }
        if (!entry.entries?.length) {
          next.push(entry);
          continue;
        }
        const nested = strip(entry.entries);
        if (nested.changed) changed = true;
        next.push(
          nested.changed
            ? normalizeItemEntry({ ...entry, entries: nested.entries })
            : entry,
        );
        continue;
      }
      const children = strip(entry.entries);
      if (children.changed) changed = true;
      next.push(
        children.changed ? { ...entry, entries: children.entries } : entry,
      );
    }
    return { entries: next, changed };
  }

  const stripped = strip(config.entries);
  if (!stripped.changed) return { config, changed: false };
  return { config: { entries: stripped.entries }, changed: true };
}

function salvageChildList(raw: unknown): MenuEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: MenuEntry[] = [];
  for (const child of raw) {
    const parsed = salvageEntry(child);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

function salvageItem(raw: RawRecord): MenuItemEntry {
  const nested = salvageChildList(raw.entries);
  return normalizeItemEntry({
    id: String(raw.id),
    label: String(raw.label),
    icon: coerceMenuIcon(raw.icon, DEFAULT_MENU_ITEM_ICON),
    ...(nested.length > 0 ? { entries: nested } : {}),
  });
}

function salvageGroup(raw: RawRecord): MenuGroupEntry {
  const fromEntries = Array.isArray(raw.entries)
    ? salvageChildList(raw.entries)
    : null;
  const fromItems = Array.isArray(raw.items)
    ? salvageChildList(
        (raw.items as unknown[]).map((item) => {
          const record = asRecord(item);
          if (!record) return item;
          return record.type === "group" ? record : { ...record, type: "item" };
        }),
      )
    : [];

  return normalizeGroupEntry({
    id: String(raw.id),
    title: String(raw.title),
    icon: coerceMenuIcon(raw.icon, DEFAULT_MENU_GROUP_ICON),
    internal: raw.internal === true,
    entries: fromEntries ?? fromItems,
  });
}

/**
 * Recover one menu entry. Unknown icons are coerced; broken children are
 * skipped. Returns null only when the entry cannot be identified at all.
 */
function salvageEntry(value: unknown): MenuEntry | null {
  const raw = asRecord(value);
  if (!raw) return null;

  if (raw.type === "group") {
    return isRecoverableGroup(raw) ? salvageGroup(raw) : null;
  }

  if (raw.type === "item") {
    return isRecoverableItem(raw) ? salvageItem(raw) : null;
  }

  // Legacy group without `type` (from `{ groups: [...] }`).
  if (isRecoverableGroup(raw) && !isRecoverableItem(raw)) {
    return salvageGroup(raw);
  }

  if (isRecoverableItem(raw)) {
    return salvageItem(raw);
  }

  if (isRecoverableGroup(raw)) {
    return salvageGroup(raw);
  }

  return null;
}

/**
 * Parse stored menu JSON. Tolerant: bad icons/children are repaired or
 * skipped so one broken entry never wipes the whole configured menu.
 */
export function parseMenuConfig(value: unknown): MenuConfig | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;

  if (Array.isArray(data.entries)) {
    const entries: MenuEntry[] = [];
    for (const entry of data.entries) {
      const parsed = salvageEntry(entry);
      if (parsed) entries.push(parsed);
    }
    return ensureSystemMenuItems({ entries });
  }

  // Legacy shape: { groups: MenuGroup[] }
  if (!Array.isArray(data.groups)) return null;

  const entries: MenuEntry[] = [];
  for (const group of data.groups) {
    if (!isRecoverableGroup(group)) continue;
    entries.push(salvageGroup(group));
  }
  return ensureSystemMenuItems({ entries });
}

export function cloneDefaultMenuConfig(): MenuConfig {
  return structuredClone(defaultMenuConfig);
}

/** All groups depth-first (for pickers). */
export function getMenuGroups(config: MenuConfig): MenuGroup[] {
  const groups: MenuGroup[] = [];
  walkMenuGroups(config.entries, (group) => {
    groups.push(group);
  });
  return groups;
}
