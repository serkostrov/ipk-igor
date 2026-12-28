import {
  createElement,
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { queryClient } from "@/shared/api/query-client";
import {
  ChevronDown,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/shared/ui/button";
import { MenuLink } from "@/shared/ui/app-location-link";
import { TreeBranchRow } from "@/shared/ui/tree-branch-guides";
import { cn } from "@/shared/lib/cn";
import { getPersonInitials } from "@/shared/lib/person";
import { RunningTimerCard } from "./RunningTimerCard";
import { AttendanceClockCard } from "@/features/hardcode/payroll";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_EMAIL_ID,
  SYSTEM_USERS_FIELD_NAME_ID,
  getEntityRecords,
  isEntityInternal,
  useCurrentUserBrandLogo,
  useEntityConfig,
  useEntityStatus,
} from "@/entities/entity";
import {
  AUTOMATION_TASKS_ITEM_ID,
  CHATS_ITEM_ID,
  NOTIFICATIONS_ITEM_ID,
  filterVisibleMenuEntries,
  flattenMenuEntriesToItems,
  flattenMenuGroupItems,
  flattenMenuSubtreeItems,
  getMenuIcon,
  useMenuConfig,
  useMenuStatus,
  type MenuEntry,
  type MenuGroupEntry,
  type MenuIconName,
  type MenuItemEntry,
} from "@/entities/menu";
import {
  isMenuItemHidden,
  roleMenuFlat,
  useCurrentRole,
} from "@/entities/access";
import { useErNotificationUnreadCount } from "@/entities/notification";
import { useUnreadMessengerChatCount } from "@/entities/messenger";
import { signOut, useSessionUser } from "@/entities/session";
import { useMyOpenAutomationTaskCount } from "@/features/automation-tasks";
import { NotificationBell } from "@/features/notification-inbox";
import { SidebarNavSkeleton } from "./SidebarNavSkeleton";

type NavBadges = {
  openTasks: number;
  unreadNotifications: number;
  unreadChats: number;
};

const EMPTY_NAV_BADGES: NavBadges = {
  openTasks: 0,
  unreadNotifications: 0,
  unreadChats: 0,
};

function SidebarMenuIcon({
  name,
  className,
}: {
  name: MenuIconName;
  className?: string;
}) {
  return createElement(getMenuIcon(name), {
    className,
    "aria-hidden": true,
  });
}

type SidebarProps = {
  activeId?: string;
  onNavigate?: (id: string) => void;
  /** Opens a record (running entity timer card). */
  onOpenRecord?: (entityId: string, recordId: string) => void;
  /** Opens an automation task (running task timer card). */
  onOpenTask?: (taskId: string) => void;
  className?: string;
};

const groupRevealTransition = {
  duration: 0.22,
  ease: [0.4, 0, 0.2, 1] as const,
};

function navItemClass({
  collapsed,
  isActive,
}: {
  collapsed: boolean;
  isActive: boolean;
}) {
  return cn(
    "h-auto w-full min-w-0 shrink-0 transition-colors duration-150",
    "aria-expanded:bg-transparent aria-expanded:text-sidebar-foreground/70",
    "aria-expanded:hover:bg-sidebar-accent/70 aria-expanded:hover:text-sidebar-foreground",
    collapsed
      ? "flex-col gap-1 overflow-hidden px-1 py-2"
      : "justify-start gap-2.5 px-3 py-2",
    isActive
      ? "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
      : "bg-transparent text-sidebar-foreground/70 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground",
  );
}

function NavLabel({
  collapsed,
  children,
}: {
  collapsed: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "min-w-0 truncate",
        collapsed
          ? "w-full max-w-full text-center text-[8px] leading-tight"
          : "flex-1 text-left text-sm",
      )}
    >
      {children}
    </span>
  );
}

/** Open-task count chip: inline when expanded, absolute pill when collapsed. */
function NavCountBadge({
  count,
  collapsed,
}: {
  count: number;
  collapsed: boolean;
}) {
  if (count <= 0) return null;
  const label = count > 99 ? "99+" : String(count);
  return (
    <span
      className={cn(
        "flex items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground",
        collapsed
          ? "absolute -top-0.5 -right-0.5 h-4 min-w-4 px-1 text-[9px]"
          : "ml-auto h-5 min-w-5 shrink-0 px-1.5 text-[10px]",
      )}
    >
      {label}
    </span>
  );
}

function menuItemBadgeCount(itemId: string, badges: NavBadges) {
  if (itemId === AUTOMATION_TASKS_ITEM_ID) return badges.openTasks;
  if (itemId === NOTIFICATIONS_ITEM_ID) return badges.unreadNotifications;
  if (itemId === CHATS_ITEM_ID) return badges.unreadChats;
  return 0;
}

function menuItemBadgeAriaLabel(
  itemId: string,
  label: string,
  count: number,
): string | undefined {
  if (count <= 0) return undefined;
  if (itemId === NOTIFICATIONS_ITEM_ID) {
    return `${label}, непрочитанных: ${count}`;
  }
  if (itemId === AUTOMATION_TASKS_ITEM_ID) {
    return `${label}, невыполненных: ${count}`;
  }
  if (itemId === CHATS_ITEM_ID) {
    return `${label}, чатов с непрочитанными: ${count}`;
  }
  return `${label}, ${count}`;
}

function SidebarNavLink({
  menuId,
  collapsed,
  isActive,
  onNavigate,
  className,
  children,
  ...rest
}: {
  menuId: string;
  collapsed: boolean;
  isActive: boolean;
  onNavigate?: (id: string) => void;
  className?: string;
  children: ReactNode;
  title?: string;
  "aria-label"?: string;
}) {
  return (
    <MenuLink
      menuId={menuId}
      onNavigate={onNavigate ? () => onNavigate(menuId) : undefined}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "inline-flex items-center rounded-md border border-transparent text-sm font-medium outline-none select-none",
        "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        navItemClass({ collapsed, isActive }),
        className,
      )}
      {...rest}
    >
      {children}
    </MenuLink>
  );
}

function SidebarTreeRow({
  isFirst = false,
  isLast = false,
  children,
}: {
  isFirst?: boolean;
  isLast?: boolean;
  children: ReactNode;
}) {
  return (
    <TreeBranchRow
      isFirst={isFirst}
      isLast={isLast}
      tone="sidebar"
      insetClassName="ml-4"
      contentClassName="pl-3.5"
    >
      {children}
    </TreeBranchRow>
  );
}

type SidebarTreeProps = {
  collapsed: boolean;
  activeId: string;
  collapsedGroupIds: Set<string>;
  onToggleGroup: (groupId: string) => void;
  onNavigate?: (id: string) => void;
  pathLabel?: string;
  nested?: boolean;
  badges?: NavBadges;
};

function renderNestedEntries({
  entries,
  activeId,
  collapsedGroupIds,
  onToggleGroup,
  onNavigate,
  pathLabel,
  badges = EMPTY_NAV_BADGES,
}: {
  entries: MenuEntry[];
  activeId: string;
  collapsedGroupIds: Set<string>;
  onToggleGroup: (groupId: string) => void;
  onNavigate?: (id: string) => void;
  pathLabel?: string;
  badges?: NavBadges;
}) {
  return entries.map((entry, entryIndex) => {
    const isFirst = entryIndex === 0;
    const isLast = entryIndex === entries.length - 1;
    const badge = menuItemBadgeCount(entry.id, badges);
    return (
      <SidebarTreeRow key={entry.id} isFirst={isFirst} isLast={isLast}>
        <div className="min-w-0 flex-1">
          {entry.type === "item" ? (
            entry.entries?.length ? (
              <SidebarItemFolder
                item={entry}
                collapsed={false}
                activeId={activeId}
                collapsedGroupIds={collapsedGroupIds}
                onToggleGroup={onToggleGroup}
                onNavigate={onNavigate}
                pathLabel={pathLabel}
                nested
                badges={badges}
              />
            ) : (
              <SidebarNavLink
                menuId={entry.id}
                collapsed={false}
                isActive={entry.id === activeId}
                onNavigate={onNavigate}
                aria-label={menuItemBadgeAriaLabel(
                  entry.id,
                  entry.label,
                  badge,
                )}
                className="relative h-9 min-w-0 w-full px-2 py-0"
              >
                <SidebarMenuIcon
                  name={entry.icon}
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate text-left text-sm">
                  {entry.label}
                </span>
                <NavCountBadge count={badge} collapsed={false} />
              </SidebarNavLink>
            )
          ) : (
            <SidebarGroupTree
              group={entry}
              collapsed={false}
              activeId={activeId}
              collapsedGroupIds={collapsedGroupIds}
              onToggleGroup={onToggleGroup}
              onNavigate={onNavigate}
              pathLabel={pathLabel}
              nested
              badges={badges}
            />
          )}
        </div>
      </SidebarTreeRow>
    );
  });
}

function SidebarCollapsedLeaves({
  leaves,
  activeId,
  pathLabel,
  onNavigate,
  badges = EMPTY_NAV_BADGES,
}: {
  leaves: Array<{ id: string; label: string; icon: MenuIconName }>;
  activeId: string;
  pathLabel: string;
  onNavigate?: (id: string) => void;
  badges?: NavBadges;
}) {
  return (
    <div className="flex flex-col">
      <span
        aria-hidden
        className="mx-auto block h-2 w-px bg-sidebar-foreground/30"
      />
      {leaves.map((item) => {
        const isActive = item.id === activeId;
        const badge = menuItemBadgeCount(item.id, badges);
        return (
          <SidebarNavLink
            key={item.id}
            menuId={item.id}
            collapsed
            isActive={isActive}
            onNavigate={onNavigate}
            aria-label={menuItemBadgeAriaLabel(item.id, item.label, badge)}
            title={`${pathLabel} → ${item.label}`}
            className="relative rounded-md"
          >
            <SidebarMenuIcon name={item.icon} className="size-4 shrink-0" />
            <NavLabel collapsed>{item.label}</NavLabel>
            <NavCountBadge count={badge} collapsed />
          </SidebarNavLink>
        );
      })}
    </div>
  );
}

function SidebarItemFolder({
  item,
  collapsed,
  activeId,
  collapsedGroupIds,
  onToggleGroup,
  onNavigate,
  pathLabel,
  nested = false,
  badges = EMPTY_NAV_BADGES,
}: SidebarTreeProps & { item: MenuItemEntry }) {
  const childEntries = item.entries ?? [];
  const isExpanded = !collapsedGroupIds.has(item.id);
  const isActive = item.id === activeId;
  const leafItems = flattenMenuSubtreeItems(childEntries);
  const showCollapsedCluster = collapsed && isExpanded && leafItems.length > 0;
  const titlePath = pathLabel ? `${pathLabel} → ${item.label}` : item.label;

  return (
    <div
      className={cn(
        "flex flex-col",
        showCollapsedCluster &&
          "overflow-hidden rounded-md border border-sidebar-border/70 bg-transparent p-0.5",
      )}
    >
      {/* Chevron sits inside the row (like group headers): the link keeps
          navigation, the overlaid button only toggles; hover is shared. */}
      <div
        className={cn(
          "group/folder relative flex min-w-0 items-center",
          nested && !collapsed && "h-9",
        )}
      >
        <SidebarNavLink
          menuId={item.id}
          collapsed={collapsed}
          isActive={isActive}
          onNavigate={onNavigate}
          title={item.label}
          className={cn(
            "min-w-0 flex-1",
            !collapsed && "pr-9",
            !collapsed &&
              !isActive &&
              "group-hover/folder:bg-sidebar-accent/70 group-hover/folder:text-sidebar-foreground",
            nested && !collapsed && "h-9 px-2 py-0 pr-8",
            showCollapsedCluster &&
              "rounded-md py-1.5 hover:bg-sidebar-accent/35",
          )}
        >
          <SidebarMenuIcon name={item.icon} className="size-4 shrink-0" />
          <NavLabel collapsed={collapsed}>{item.label}</NavLabel>
        </SidebarNavLink>
        {!collapsed ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? "Свернуть" : "Развернуть"}
            title={isExpanded ? "Свернуть" : "Развернуть"}
            onClick={() => onToggleGroup(item.id)}
            className={cn(
              "absolute top-1/2 size-7 -translate-y-1/2",
              nested ? "right-0.5" : "right-1.5",
              "bg-transparent hover:bg-transparent aria-expanded:bg-transparent aria-expanded:hover:bg-transparent dark:hover:bg-transparent",
              isActive
                ? "text-sidebar-accent-foreground hover:text-sidebar-accent-foreground aria-expanded:text-sidebar-accent-foreground"
                : "text-sidebar-foreground/70 group-hover/folder:text-sidebar-foreground aria-expanded:text-sidebar-foreground/70 aria-expanded:group-hover/folder:text-sidebar-foreground",
            )}
          >
            <ChevronDown
              className={cn(
                "size-4 transition-transform duration-200",
                isExpanded && "rotate-180",
              )}
              aria-hidden
            />
          </Button>
        ) : null}
      </div>

      <AnimatePresence initial={false}>
        {isExpanded ? (
          <motion.div
            key={`${item.id}-entries`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={groupRevealTransition}
            className="overflow-hidden"
          >
            {collapsed ? (
              <SidebarCollapsedLeaves
                leaves={leafItems}
                activeId={activeId}
                pathLabel={titlePath}
                onNavigate={onNavigate}
                badges={badges}
              />
            ) : (
              <div className="flex flex-col">
                {renderNestedEntries({
                  entries: childEntries,
                  activeId,
                  collapsedGroupIds,
                  onToggleGroup,
                  onNavigate,
                  pathLabel: titlePath,
                  badges,
                })}
              </div>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function SidebarGroupTree({
  group,
  collapsed,
  activeId,
  collapsedGroupIds,
  onToggleGroup,
  onNavigate,
  pathLabel,
  nested = false,
  badges = EMPTY_NAV_BADGES,
}: SidebarTreeProps & { group: MenuGroupEntry }) {
  const isExpanded = !collapsedGroupIds.has(group.id);
  const leafItems = flattenMenuGroupItems(group);
  const showCollapsedCluster = collapsed && isExpanded && leafItems.length > 0;
  const titlePath = pathLabel ? `${pathLabel} → ${group.title}` : group.title;

  return (
    <div
      className={cn(
        "flex flex-col",
        showCollapsedCluster &&
          "overflow-hidden rounded-md border border-sidebar-border/70 bg-transparent p-0.5",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        aria-expanded={isExpanded}
        title={group.title}
        onClick={() => onToggleGroup(group.id)}
        className={cn(
          navItemClass({
            collapsed,
            isActive: false,
          }),
          nested && !collapsed && "h-9 px-2 py-0",
          showCollapsedCluster &&
            "rounded-md py-1.5 text-sidebar-foreground/50 hover:bg-sidebar-accent/35 hover:text-sidebar-foreground/80",
        )}
      >
        <SidebarMenuIcon name={group.icon} className="size-4 shrink-0" />
        <NavLabel collapsed={collapsed}>{group.title}</NavLabel>
        {!collapsed ? (
          <ChevronDown
            className={cn(
              "size-4 shrink-0 transition-transform duration-200",
              isExpanded && "rotate-180",
            )}
            aria-hidden
          />
        ) : null}
      </Button>

      <AnimatePresence initial={false}>
        {isExpanded ? (
          <motion.div
            key={`${group.id}-entries`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={groupRevealTransition}
            className="overflow-hidden"
          >
            {collapsed ? (
              <SidebarCollapsedLeaves
                leaves={leafItems}
                activeId={activeId}
                pathLabel={titlePath}
                onNavigate={onNavigate}
                badges={badges}
              />
            ) : (
              <div className="flex flex-col">
                {renderNestedEntries({
                  entries: group.entries,
                  activeId,
                  collapsedGroupIds,
                  onToggleGroup,
                  onNavigate,
                  pathLabel: titlePath,
                  badges,
                })}
              </div>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function renderSidebarEntries({
  entries,
  collapsed,
  activeId,
  collapsedGroupIds,
  onToggleGroup,
  onNavigate,
  badges = EMPTY_NAV_BADGES,
}: {
  entries: MenuEntry[];
  collapsed: boolean;
  activeId: string;
  collapsedGroupIds: Set<string>;
  onToggleGroup: (groupId: string) => void;
  onNavigate?: (id: string) => void;
  badges?: NavBadges;
}) {
  return entries.map((entry) => {
    if (entry.type === "item") {
      if (entry.entries?.length) {
        return (
          <SidebarItemFolder
            key={entry.id}
            item={entry}
            collapsed={collapsed}
            activeId={activeId}
            collapsedGroupIds={collapsedGroupIds}
            onToggleGroup={onToggleGroup}
            onNavigate={onNavigate}
            badges={badges}
          />
        );
      }
      const isActive = entry.id === activeId;
      const badge = menuItemBadgeCount(entry.id, badges);
      return (
        <SidebarNavLink
          key={entry.id}
          menuId={entry.id}
          collapsed={collapsed}
          isActive={isActive}
          onNavigate={onNavigate}
          aria-label={menuItemBadgeAriaLabel(entry.id, entry.label, badge)}
          title={entry.label}
          className="relative"
        >
          <SidebarMenuIcon name={entry.icon} className="size-4 shrink-0" />
          <NavLabel collapsed={collapsed}>{entry.label}</NavLabel>
          <NavCountBadge count={badge} collapsed={collapsed} />
        </SidebarNavLink>
      );
    }

    return (
      <SidebarGroupTree
        key={entry.id}
        group={entry}
        collapsed={collapsed}
        activeId={activeId}
        collapsedGroupIds={collapsedGroupIds}
        onToggleGroup={onToggleGroup}
        onNavigate={onNavigate}
        badges={badges}
      />
    );
  });
}

function SidebarUserAvatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-[10px] font-semibold tracking-wide text-sidebar-accent-foreground ring-1 ring-sidebar-border/80"
    >
      {getPersonInitials(name)}
    </span>
  );
}

export function Sidebar({
  activeId = "settings",
  onNavigate,
  onOpenRecord,
  onOpenTask,
  className,
}: SidebarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(
    () => new Set(),
  );
  const { entries } = useMenuConfig();
  const status = useMenuStatus();
  const entityStatus = useEntityStatus();
  // Wait for entities so internal (service) items are known before first paint.
  const isNavLoading =
    status === "idle" ||
    status === "loading" ||
    entityStatus === "idle" ||
    entityStatus === "loading";
  const sessionUser = useSessionUser();
  const { entities } = useEntityConfig();
  const role = useCurrentRole();
  const openTaskCount = useMyOpenAutomationTaskCount();
  const unreadNotificationCount = useErNotificationUnreadCount();
  const unreadChatCount = useUnreadMessengerChatCount();
  const navBadges = useMemo<NavBadges>(
    () => ({
      openTasks: openTaskCount,
      unreadNotifications: unreadNotificationCount,
      unreadChats: unreadChatCount,
    }),
    [openTaskCount, unreadNotificationCount, unreadChatCount],
  );
  const effectiveActiveId = activeId;

  const navEntries = useMemo(() => {
    const internalIds = new Set(
      entities.filter(isEntityInternal).map((entity) => entity.id),
    );
    const visible = filterVisibleMenuEntries(entries, (itemId) =>
      isMenuItemHidden(role, itemId, internalIds),
    );
    return roleMenuFlat(role) ? flattenMenuEntriesToItems(visible) : visible;
  }, [entries, entities, role]);

  const deriveUser = useCallback(
    (profile: { values: Record<string, string> } | null) => {
      const profileName = profile?.values[SYSTEM_USERS_FIELD_NAME_ID]?.trim();
      const profileEmail = profile?.values[SYSTEM_USERS_FIELD_EMAIL_ID]?.trim();
      const metaName =
        typeof sessionUser?.user_metadata?.full_name === "string"
          ? sessionUser.user_metadata.full_name.trim()
          : "";
      const email = profileEmail || sessionUser?.email?.trim() || "";
      const name =
        profileName ||
        metaName ||
        (email.includes("@") ? email.split("@")[0]! : email) ||
        "Пользователь";
      return { name, email };
    },
    [sessionUser],
  );
  // Profile record comes from the store/DB asynchronously; fall back to the
  // session identity until it resolves.
  const currentUserValue = useAsyncValue(async () => {
    const usersEntity = entities.find(
      (entity) => entity.id === SYSTEM_USERS_ENTITY_ID,
    );
    const profile =
      sessionUser && usersEntity
        ? ((await getEntityRecords(usersEntity)).find(
            (record) => record.authUserId === sessionUser.id,
          ) ?? null)
        : null;
    return deriveUser(profile);
  }, [entities, sessionUser, deriveUser]);
  const currentUser =
    currentUserValue.status === "ready"
      ? currentUserValue.value
      : deriveUser(null);
  const brandLogo = useCurrentUserBrandLogo(sessionUser?.id ?? null, collapsed);

  function toggleGroup(groupId: string) {
    setCollapsedGroupIds((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  return (
    <aside
      className={cn(
        "flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground transition-[width] duration-200",
        collapsed ? "w-20" : "w-60",
        className,
      )}
    >
      <div
        className={cn(
          "flex shrink-0 overflow-hidden border-b border-sidebar-border p-3",
          collapsed ? "flex-col items-center gap-2" : "items-center gap-2",
        )}
      >
        {brandLogo.compactLabel ? (
          <span
            className="max-w-full truncate px-0.5 text-center text-[11px] font-semibold tracking-wide text-sidebar-foreground"
            title={brandLogo.alt}
          >
            {brandLogo.compactLabel}
          </span>
        ) : (
          <img
            src={brandLogo.src}
            alt={brandLogo.alt}
            className={cn(
              "object-contain",
              collapsed
                ? "h-8 w-auto max-w-full object-center"
                : "h-10 w-auto max-h-10 min-w-0 max-w-full flex-1 object-left",
            )}
          />
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
          title={collapsed ? "Развернуть меню" : "Свернуть меню"}
          className={cn(
            "shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-expanded:bg-transparent aria-expanded:text-sidebar-foreground/70 aria-expanded:hover:bg-sidebar-accent aria-expanded:hover:text-sidebar-accent-foreground",
            !collapsed && "ml-auto",
          )}
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden />
          ) : (
            <PanelLeftClose aria-hidden />
          )}
        </Button>
      </div>

      <nav
        className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2"
        aria-label="Основная навигация"
      >
        {isNavLoading ? (
          <SidebarNavSkeleton collapsed={collapsed} />
        ) : (
          <div className="flex flex-col">
            {renderSidebarEntries({
              entries: navEntries,
              collapsed,
              activeId: effectiveActiveId ?? "",
              collapsedGroupIds,
              onToggleGroup: toggleGroup,
              onNavigate,
              badges: navBadges,
            })}
          </div>
        )}
      </nav>

      <RunningTimerCard
        collapsed={collapsed}
        onOpenRecord={onOpenRecord}
        onOpenTask={onOpenTask}
      />

      <div className="shrink-0 border-t border-sidebar-border p-2">
        {collapsed ? (
          <div className="flex flex-col items-center gap-1">
            <NotificationBell
              onOpenAll={() => onNavigate?.(NOTIFICATIONS_ITEM_ID)}
              onOpenRecord={onOpenRecord}
              onOpenTasks={() => onNavigate?.(AUTOMATION_TASKS_ITEM_ID)}
            />
            <SidebarUserAvatar name={currentUser.name} />
            <AttendanceClockCard collapsed />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                queryClient.clear();
                void signOut();
              }}
              aria-label="Выйти"
              title="Выйти"
              className="size-7 shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            >
              <LogOut className="size-3.5" aria-hidden />
            </Button>
          </div>
        ) : (
          <div className="rounded-xl border border-sidebar-border bg-sidebar-accent/80 px-2 py-2">
            <div className="flex min-h-7 items-center gap-2">
              <SidebarUserAvatar name={currentUser.name} />
              <div className="flex min-w-0 flex-1 flex-col justify-center leading-none">
                <p className="truncate text-xs font-medium text-sidebar-foreground">
                  {currentUser.name}
                </p>
                {role?.name?.trim() ? (
                  <p className="mt-0.5 truncate text-[10px] text-sidebar-foreground/55">
                    {role.name.trim()}
                  </p>
                ) : null}
              </div>
              <NotificationBell
                onOpenAll={() => onNavigate?.(NOTIFICATIONS_ITEM_ID)}
                onOpenRecord={onOpenRecord}
                onOpenTasks={() => onNavigate?.(AUTOMATION_TASKS_ITEM_ID)}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  queryClient.clear();
                  void signOut();
                }}
                aria-label="Выйти"
                title="Выйти"
                className="size-7 shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <LogOut className="size-3.5" aria-hidden />
              </Button>
            </div>
            <AttendanceClockCard collapsed={false} />
          </div>
        )}
      </div>
    </aside>
  );
}
