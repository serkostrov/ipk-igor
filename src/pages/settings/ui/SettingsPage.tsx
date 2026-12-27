import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MenuSettings } from "@/features/customize-menu";
import { EntitySettings } from "@/features/manage-entities";
import { PaymentCalendarSettings } from "@/features/hardcode/payment-calendar";
import { RelatedLeadsSettings } from "@/features/hardcode/related-leads";
import { StagePaymentSettingsButton } from "@/features/hardcode/payment-calendar/ui/StagePaymentSettingsButton";
import { AutomationSettings } from "@/features/manage-automations";
import { NotificationSettings } from "@/features/manage-notifications";
import { RoleSettings } from "@/features/manage-roles";
import { TimesheetSettings } from "@/features/hardcode/project-timesheet";
import { ScheduleSettings } from "@/features/hardcode/project-schedule";
import { DdsSettings } from "@/features/hardcode/finance-dashboards/ui/DdsSettings";
import { WorkCalendarSettings } from "@/features/manage-work-calendar";
import { PayrollSettings } from "@/features/hardcode/payroll";
import { CodexSettings, fetchCodexStatus } from "@/features/connect-codex";
import {
  SETTINGS_TAB_IDS,
  isSettingsTabId,
  useCanAccessSettings,
  useCanSettingsTab,
  useCurrentRole,
  type SettingsTabId,
} from "@/entities/access";
import { useSessionUser } from "@/entities/session";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { cn } from "@/shared/lib/cn";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  settingsLocation,
  useAppLocation,
  useAppNavigate,
  type SettingsPathTab,
} from "@/shared/lib/navigation";

const SETTINGS_TAB_KEY = "settings.selectedTab";
const SETTINGS_ENTITY_ID_KEY = "settings.entities.selectedEntityId";
const SETTINGS_ENTITY_TAB_ID_KEY = "settings.entities.selectedEntityTabId";

type SettingsTab = SettingsTabId | "codex";

const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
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
  codex: "Codex",
};

const SETTINGS_NAV_GROUPS: Array<{
  title: string;
  tabs: SettingsTab[];
}> = [
  {
    title: "Система",
    tabs: ["menu", "entities", "automations", "notifications", "roles"],
  },
  { title: "Проекты", tabs: ["timesheet", "schedule", "calendar"] },
  { title: "Финансы", tabs: ["finance", "payment-calendar"] },
  { title: "Кадры", tabs: ["payroll"] },
  { title: "Прочее", tabs: ["related-leads", "codex"] },
];

const FILL_TABS = new Set<SettingsTab>([
  "automations",
  "notifications",
  "roles",
  "timesheet",
  "schedule",
  "finance",
  "payment-calendar",
  "related-leads",
  "calendar",
  "payroll",
]);

function parseStoredId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseStoredSettingsTab(value: unknown): SettingsTab | null {
  if (value === "codex") return value;
  return typeof value === "string" && isSettingsTabId(value) ? value : null;
}

function SettingsSectionPanel({
  fill,
  children,
}: {
  fill: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mt-0 flex min-h-0 min-w-0 flex-1 flex-col outline-none",
        fill ? "overflow-hidden" : "overflow-x-hidden overflow-y-auto",
      )}
    >
      {children}
    </div>
  );
}

type SettingsPageProps = {
  onOpenEntity?: (entityId: string) => void;
};

export function SettingsPage({ onOpenEntity }: SettingsPageProps) {
  const location = useAppLocation();
  const { replace } = useAppNavigate();
  const canAccess = useCanAccessSettings();
  const canMenu = useCanSettingsTab("menu");
  const canEntities = useCanSettingsTab("entities");
  const canAutomations = useCanSettingsTab("automations");
  const canNotifications = useCanSettingsTab("notifications");
  const canRoles = useCanSettingsTab("roles");
  const canTimesheet = useCanSettingsTab("timesheet");
  const canSchedule = useCanSettingsTab("schedule");
  const canFinance = useCanSettingsTab("finance");
  const canPaymentCalendar = useCanSettingsTab("payment-calendar");
  const canRelatedLeads = useCanSettingsTab("related-leads");
  const canCalendar = useCanSettingsTab("calendar");
  const canPayroll = useCanSettingsTab("payroll");
  const roleId = useCurrentRole()?.id;
  const userId = useSessionUser()?.id;
  const codexStatus = useAsyncValue(
    async () => ({
      userId,
      roleId,
      status: await fetchCodexStatus(),
    }),
    [userId, roleId],
  );
  const currentCodexStatus =
    codexStatus.status === "ready" &&
    codexStatus.value.userId === userId &&
    codexStatus.value.roleId === roleId
      ? codexStatus.value.status
      : null;
  const canCodex = currentCodexStatus?.allowed === true;
  const waitingForCodex = codexStatus.status !== "error" && !currentCodexStatus;
  const [storedTab, setStoredTab] = useLocalStorageState(
    SETTINGS_TAB_KEY,
    parseStoredSettingsTab,
    null,
  );
  const [storedEntityId, setStoredEntityId] = useLocalStorageState(
    SETTINGS_ENTITY_ID_KEY,
    parseStoredId,
    null,
  );
  const [storedEntityTabId, setStoredEntityTabId] = useLocalStorageState(
    SETTINGS_ENTITY_TAB_ID_KEY,
    parseStoredId,
    null,
  );

  const tabs = useMemo(() => {
    const allowedTabs: SettingsTab[] = SETTINGS_TAB_IDS.filter((tab) => {
      if (tab === "menu") return canMenu;
      if (tab === "entities") return canEntities;
      if (tab === "automations") return canAutomations;
      if (tab === "notifications") return canNotifications;
      if (tab === "roles") return canRoles;
      if (tab === "timesheet") return canTimesheet;
      if (tab === "schedule") return canSchedule;
      if (tab === "finance") return canFinance;
      if (tab === "payment-calendar") return canPaymentCalendar;
      if (tab === "related-leads") return canRelatedLeads;
      if (tab === "calendar") return canCalendar;
      if (tab === "payroll") return canPayroll;
      return false;
    });
    if (canCodex) allowedTabs.push("codex");
    return allowedTabs;
  }, [
    canMenu,
    canEntities,
    canAutomations,
    canNotifications,
    canRoles,
    canTimesheet,
    canSchedule,
    canFinance,
    canPaymentCalendar,
    canRelatedLeads,
    canCalendar,
    canPayroll,
    canCodex,
  ]);

  const locationTab =
    location.type === "settings" && location.tab && tabs.includes(location.tab)
      ? location.tab
      : null;
  const restoredTab = storedTab && tabs.includes(storedTab) ? storedTab : null;
  const activeTab = locationTab ?? restoredTab ?? tabs[0] ?? null;

  const urlEntityId =
    location.type === "settings" && location.tab === "entities"
      ? (location.entityId ?? null)
      : null;
  const urlEntityTabId =
    location.type === "settings" && location.tab === "entities"
      ? (location.entityTabId ?? null)
      : null;
  /**
   * Entity id chosen in this visit before the URL catches up.
   * URL wins over storage, so a stale id would otherwise bounce the
   * fallback write until history.replaceState hits the browser limit.
   */
  const [pickedEntityId, setPickedEntityId] = useState<string | null>(null);
  const urlEntityIdRef = useRef(urlEntityId);
  useEffect(() => {
    if (urlEntityIdRef.current === urlEntityId) return;
    urlEntityIdRef.current = urlEntityId;
    setPickedEntityId(null);
  }, [urlEntityId]);
  /** Keep selection across tabs / navigation — URL when present, else storage. */
  const selectedEntityId = pickedEntityId ?? urlEntityId ?? storedEntityId;
  const selectedEntityTabId =
    urlEntityId && urlEntityId === selectedEntityId
      ? (urlEntityTabId ?? storedEntityTabId)
      : selectedEntityId === storedEntityId
        ? storedEntityTabId
        : null;

  useEffect(() => {
    if (location.type !== "settings" || !activeTab) return;
    if (location.tab === "codex" && waitingForCodex) return;
    if (location.tab === activeTab) return;
    if (location.tab && tabs.includes(location.tab)) return;
    replace(
      settingsLocation({
        tab: activeTab as SettingsPathTab,
        entityId:
          activeTab === "entities" ? (storedEntityId ?? undefined) : undefined,
        entityTabId:
          activeTab === "entities"
            ? (storedEntityTabId ?? undefined)
            : undefined,
      }),
    );
  }, [
    location,
    activeTab,
    tabs,
    replace,
    storedEntityId,
    storedEntityTabId,
    waitingForCodex,
  ]);

  // Remember last settings tab / entity for restore after leaving settings.
  useEffect(() => {
    if (location.type !== "settings") return;
    if (location.tab && tabs.includes(location.tab)) {
      setStoredTab(location.tab);
    }
    if (location.tab === "entities") {
      if (location.entityId) setStoredEntityId(location.entityId);
      if (location.entityTabId) setStoredEntityTabId(location.entityTabId);
    }
  }, [location, tabs, setStoredTab, setStoredEntityId, setStoredEntityTabId]);

  const handleSelectedEntityIdChange = useCallback(
    (entityId: string) => {
      setPickedEntityId(entityId);
      setStoredEntityId(entityId);
      setStoredEntityTabId(null);
      // Only sync URL while «Сущности» is active — otherwise a
      // still-mounted panel bounces navigation from Меню/…
      if (location.type !== "settings" || location.tab !== "entities") {
        return;
      }
      replace(
        settingsLocation({
          tab: "entities",
          entityId,
        }),
      );
    },
    [location, replace, setStoredEntityId, setStoredEntityTabId],
  );

  const handleSelectedEntityTabIdChange = useCallback(
    (entityId: string, entityTabId: string) => {
      setPickedEntityId(entityId);
      setStoredEntityId(entityId);
      setStoredEntityTabId(entityTabId);
      if (location.type !== "settings" || location.tab !== "entities") {
        return;
      }
      replace(
        settingsLocation({
          tab: "entities",
          entityId,
          entityTabId,
        }),
      );
    },
    [location, replace, setStoredEntityId, setStoredEntityTabId],
  );

  if ((!canAccess && !canCodex) || tabs.length === 0 || !activeTab) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Настройки</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Недостаточно прав для просмотра настроек.
        </p>
      </div>
    );
  }

  function selectTab(tab: SettingsTab) {
    setStoredTab(tab);
    // Settings tabs are in-page; replace so Back leaves Settings in one step.
    replace(
      settingsLocation({
        tab: tab as SettingsPathTab,
        entityId:
          tab === "entities" ? (selectedEntityId ?? undefined) : undefined,
        entityTabId:
          tab === "entities" ? (selectedEntityTabId ?? undefined) : undefined,
      }),
    );
  }

  const navGroups = SETTINGS_NAV_GROUPS.map((group) => ({
    ...group,
    tabs: group.tabs.filter((tab) => tabs.includes(tab)),
  })).filter((group) => group.tabs.length > 0);

  let panel: ReactNode = null;
  if (activeTab === "menu") {
    panel = <MenuSettings />;
  } else if (activeTab === "entities") {
    panel = (
      <EntitySettings
        renderEntityActions={(entity) => (
          <StagePaymentSettingsButton entity={entity} />
        )}
        onOpenEntity={onOpenEntity}
        selectedEntityId={selectedEntityId}
        selectedEntityTabId={selectedEntityTabId}
        onSelectedEntityIdChange={handleSelectedEntityIdChange}
        onSelectedEntityTabIdChange={handleSelectedEntityTabIdChange}
      />
    );
  } else if (activeTab === "automations") {
    panel = <AutomationSettings />;
  } else if (activeTab === "notifications") {
    panel = <NotificationSettings />;
  } else if (activeTab === "roles") {
    panel = <RoleSettings />;
  } else if (activeTab === "timesheet") {
    panel = <TimesheetSettings />;
  } else if (activeTab === "schedule") {
    panel = <ScheduleSettings />;
  } else if (activeTab === "finance") {
    panel = <DdsSettings />;
  } else if (activeTab === "payment-calendar") {
    panel = <PaymentCalendarSettings />;
  } else if (activeTab === "related-leads") {
    panel = <RelatedLeadsSettings />;
  } else if (activeTab === "calendar") {
    panel = <WorkCalendarSettings />;
  } else if (activeTab === "payroll") {
    panel = <PayrollSettings />;
  } else if (activeTab === "codex" && currentCodexStatus) {
    panel = <CodexSettings key={userId} status={currentCodexStatus} />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-8">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 md:flex-row md:gap-6">
        <aside className="hidden w-52 shrink-0 md:flex md:flex-col">
          <h1 className="shrink-0 px-2 text-2xl font-semibold tracking-tight">
            Настройки
          </h1>
          <nav
            className="mt-5 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto"
            aria-label="Разделы настроек"
          >
            {navGroups.map((group) => (
              <div key={group.title} className="flex flex-col gap-1">
                <p className="px-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  {group.title}
                </p>
                {group.tabs.map((tab) => {
                  const active = tab === activeTab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => selectTab(tab)}
                      className={cn(
                        "rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                        active
                          ? "bg-muted font-medium text-foreground"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      {SETTINGS_TAB_LABELS[tab]}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <h1 className="shrink-0 text-2xl font-semibold tracking-tight md:hidden">
            Настройки
          </h1>
          <div className="md:hidden">
            <Select
              value={activeTab}
              onValueChange={(value) => {
                const tab = tabs.find((item) => item === value);
                if (tab) selectTab(tab);
              }}
            >
              <SelectTrigger className="w-full" aria-label="Раздел настроек">
                <SelectValue>{SETTINGS_TAB_LABELS[activeTab]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {navGroups.map((group) =>
                  group.tabs.map((tab) => (
                    <SelectItem
                      key={tab}
                      value={tab}
                      label={SETTINGS_TAB_LABELS[tab]}
                    >
                      {SETTINGS_TAB_LABELS[tab]}
                    </SelectItem>
                  )),
                )}
              </SelectContent>
            </Select>
          </div>

          <SettingsSectionPanel fill={FILL_TABS.has(activeTab)}>
            {panel}
          </SettingsSectionPanel>
        </div>
      </div>
    </div>
  );
}
