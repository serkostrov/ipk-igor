import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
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

function parseStoredId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseStoredSettingsTab(value: unknown): SettingsTab | null {
  if (value === "codex") return value;
  return typeof value === "string" && isSettingsTabId(value) ? value : null;
}

function SettingsTabsList({ tabs }: { tabs: SettingsTab[] }) {
  return (
    <div className="min-w-0 shrink-0 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <TabsList variant="line" className="w-max max-w-none">
        {tabs.includes("menu") ? (
          <TabsTrigger value="menu">Меню</TabsTrigger>
        ) : null}
        {tabs.includes("entities") ? (
          <TabsTrigger value="entities">Сущности</TabsTrigger>
        ) : null}
        {tabs.includes("automations") ? (
          <TabsTrigger value="automations">Автоматизации</TabsTrigger>
        ) : null}
        {tabs.includes("notifications") ? (
          <TabsTrigger value="notifications">Уведомления</TabsTrigger>
        ) : null}
        {tabs.includes("roles") ? (
          <TabsTrigger value="roles">Роли</TabsTrigger>
        ) : null}
        {tabs.includes("timesheet") ? (
          <TabsTrigger value="timesheet">Табель</TabsTrigger>
        ) : null}
        {tabs.includes("schedule") ? (
          <TabsTrigger value="schedule">График</TabsTrigger>
        ) : null}
        {tabs.includes("finance") ? (
          <TabsTrigger value="finance">ДДС</TabsTrigger>
        ) : null}
        {tabs.includes("payment-calendar") ? (
          <TabsTrigger value="payment-calendar">
            Платёжный календарь
          </TabsTrigger>
        ) : null}
        {tabs.includes("related-leads") ? (
          <TabsTrigger value="related-leads">Связанные лиды</TabsTrigger>
        ) : null}
        {tabs.includes("calendar") ? (
          <TabsTrigger value="calendar">Календарь</TabsTrigger>
        ) : null}
        {tabs.includes("codex") ? (
          <TabsTrigger value="codex">Codex</TabsTrigger>
        ) : null}
      </TabsList>
    </div>
  );
}

/** Sticky tabs strip for tabs that render the list above content (e.g. Меню). */
function SettingsTabsSticky({ tabs }: { tabs: SettingsTab[] }) {
  return (
    <div className="sticky top-0 z-20 -mx-1 bg-background px-1 pb-3">
      <SettingsTabsList tabs={tabs} />
    </div>
  );
}

function SettingsTabPanel({ children }: { children: ReactNode }) {
  return (
    <div className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col outline-none">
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden p-8">
      <div className="flex shrink-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Настройки</h1>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          const tab = tabs.find((item) => item === value);
          if (tab) selectTab(tab);
        }}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {canMenu ? (
          <TabsContent
            value="menu"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <SettingsTabsSticky tabs={tabs} />
              <div className="mt-2">
                <MenuSettings />
              </div>
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canEntities ? (
          <TabsContent
            value="entities"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <EntitySettings
                renderEntityActions={(entity) => (
                  <StagePaymentSettingsButton entity={entity} />
                )}
                leading={<SettingsTabsList tabs={tabs} />}
                onOpenEntity={onOpenEntity}
                selectedEntityId={selectedEntityId}
                selectedEntityTabId={selectedEntityTabId}
                onSelectedEntityIdChange={handleSelectedEntityIdChange}
                onSelectedEntityTabIdChange={handleSelectedEntityTabIdChange}
              />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canAutomations ? (
          <TabsContent
            value="automations"
            className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <SettingsTabPanel>
              <AutomationSettings leading={<SettingsTabsList tabs={tabs} />} />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canNotifications ? (
          <TabsContent
            value="notifications"
            className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <SettingsTabPanel>
              <NotificationSettings
                leading={<SettingsTabsList tabs={tabs} />}
              />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canRoles ? (
          <TabsContent
            value="roles"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <RoleSettings leading={<SettingsTabsList tabs={tabs} />} />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canTimesheet ? (
          <TabsContent
            value="timesheet"
            className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <SettingsTabPanel>
              <TimesheetSettings leading={<SettingsTabsList tabs={tabs} />} />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canSchedule ? (
          <TabsContent
            value="schedule"
            className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <SettingsTabPanel>
              <ScheduleSettings leading={<SettingsTabsList tabs={tabs} />} />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canFinance ? (
          <TabsContent
            value="finance"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <DdsSettings leading={<SettingsTabsList tabs={tabs} />} />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canPaymentCalendar ? (
          <TabsContent
            value="payment-calendar"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <PaymentCalendarSettings
                leading={<SettingsTabsList tabs={tabs} />}
              />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canRelatedLeads ? (
          <TabsContent
            value="related-leads"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <RelatedLeadsSettings
                leading={<SettingsTabsList tabs={tabs} />}
              />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canCalendar ? (
          <TabsContent
            value="calendar"
            className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <SettingsTabPanel>
              <WorkCalendarSettings
                leading={<SettingsTabsList tabs={tabs} />}
              />
            </SettingsTabPanel>
          </TabsContent>
        ) : null}

        {canCodex && currentCodexStatus ? (
          <TabsContent
            value="codex"
            className="mt-0 min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsTabPanel>
              <SettingsTabsSticky tabs={tabs} />
              {activeTab === "codex" ? (
                <CodexSettings key={userId} status={currentCodexStatus} />
              ) : null}
            </SettingsTabPanel>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
