import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ensureCurrentUserProfile,
  initEntityConfig,
  isEntityInternal,
  setCurrentAuthUserId,
  subscribeEntityConfig,
  syncUsersRoleOptions,
  useEntityConfig,
  useEntityStatus,
  type Entity,
  type EntityStatus,
} from "@/entities/entity";
import { queryClient } from "@/shared/api/query-client";
import { useErViewer, useRecordChanges } from "@/entities/entity";
import {
  initMenuConfig,
  refreshMenuConfig,
  useMenuConfig,
  useMenuStatus,
} from "@/entities/menu";
import { initAutomationConfig } from "@/entities/automation";
import { initNotificationConfig } from "@/entities/notification";
import { initWorkCalendarConfig } from "@/entities/work-calendar";
import {
  canEntity,
  getRolesConfig,
  initAccessConfig,
  refreshCurrentRole,
  setAccessAuthUserId,
  useAccessStatus,
  useCurrentRole,
} from "@/entities/access";
import { getSessionUser, useSessionUser } from "@/entities/session";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import {
  isAppBuildOutdated,
  reloadApp,
  startAppBuildVersionWatcher,
  subscribeAppBuildVersion,
} from "@/shared/lib/app-build-version";
import {
  locationToMenuId,
  locationsEqual,
  menuIdToLocation,
  parsePath,
  useAppLocation,
  useAppNavigate,
  type AppLocation,
} from "@/shared/lib/navigation";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  AutomationTasksHost,
  AutomationTasksPage,
} from "@/pages/automation-tasks";
import { EntityPage } from "@/pages/entity";
import {
  PaymentSendToPayDialogHost,
  TkpRecalcStartDialogHost,
} from "@/features/hardcode";
import { HistoryPage } from "@/pages/history";
import { NotificationsPage } from "@/pages/notifications";
import { NewsFeedPage, NewsFeedPostPage } from "@/pages/news-feed";
import { MessengerPage } from "@/pages/messenger";
import { MailPage } from "@/pages/mail";
import { OpiuPage } from "@/pages/opiu";
import { FinanceDashboardsPage } from "@/pages/finance-dashboards";
import { ProjectTimesheetPage } from "@/pages/project-timesheet";
import { PaymentCalendarPage } from "@/pages/payment-calendar";
import { PayrollPage } from "@/pages/payroll";
import { ActionsPage } from "@/pages/actions";
import { SettingsPage } from "@/pages/settings";
import { NotificationsHost } from "@/widgets/notifications";
import { MessengerHost } from "@/widgets/messenger";
import { Sidebar } from "@/widgets/sidebar";
import { useLocation } from "react-router-dom";
import {
  firstVisibleMenuLocation,
  isLocationAllowed,
} from "./default-location";

function resolveLocation(
  location: AppLocation,
  entities: Entity[],
  entityStatus: EntityStatus,
): AppLocation {
  if (location.type === "entity" || location.type === "record") {
    if (entityStatus !== "ready" && entityStatus !== "error") return location;
    if (entities.some((entity) => entity.id === location.entityId)) {
      return location;
    }
    return { type: "settings" };
  }
  return location;
}

function isCatalogReady(
  menuStatus: ReturnType<typeof useMenuStatus>,
  entityStatus: EntityStatus,
  accessStatus: ReturnType<typeof useAccessStatus>,
): boolean {
  return (
    (menuStatus === "ready" || menuStatus === "error") &&
    (entityStatus === "ready" || entityStatus === "error") &&
    (accessStatus === "ready" || accessStatus === "error")
  );
}

function useAppBuildOutdated() {
  return useSyncExternalStore(
    subscribeAppBuildVersion,
    isAppBuildOutdated,
    () => false,
  );
}

function AppBuildUpdateBanner() {
  return (
    <div className="shrink-0 border-b border-border bg-background px-4 py-2">
      <Alert
        variant="warning"
        title="Вышла новая версия приложения"
        className="items-center"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Обновите страницу, чтобы продолжить работу с актуальными
            настройками.
          </span>
          <Button type="button" size="sm" onClick={reloadApp}>
            Обновить
          </Button>
        </div>
      </Alert>
    </div>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  const location = useAppLocation();
  const { replace, goMenu, openRecord, openTask } = useAppNavigate();
  const { entities } = useEntityConfig();
  const entityStatus = useEntityStatus();
  const menuConfig = useMenuConfig();
  const menuStatus = useMenuStatus();
  const sessionUser = useSessionUser();
  const authUserId = sessionUser?.id ?? null;
  const role = useCurrentRole();
  const accessStatus = useAccessStatus();
  const bootstrapGenRef = useRef(0);
  // Always start closed: menu/entity stores default to `loading` and must be
  // initialized (including offline defaults when Supabase env is missing).
  const [bootstrapped, setBootstrapped] = useState(false);
  const [entityConfigError, setEntityConfigError] = useState(false);
  const buildOutdated = useAppBuildOutdated();
  const viewer = useErViewer();

  /** Повторная загрузка структур сущностей после ошибки (экран с кнопкой). */
  const retryEntityConfig = useCallback(() => {
    setEntityConfigError(false);
    setBootstrapped(false);
    const gen = ++bootstrapGenRef.current;
    void (async () => {
      try {
        await initEntityConfig();
        if (bootstrapGenRef.current === gen) setBootstrapped(true);
      } catch (error: unknown) {
        console.error("[app] entity bootstrap retry failed", error);
        if (bootstrapGenRef.current === gen) setEntityConfigError(true);
        if (bootstrapGenRef.current === gen) setBootstrapped(true);
      }
    })();
  }, []);

  useEffect(() => {
    startAppBuildVersionWatcher();
  }, []);

  const resolved = useMemo(
    () => resolveLocation(location, entities, entityStatus),
    [location, entities, entityStatus],
  );

  const catalogReady = isCatalogReady(menuStatus, entityStatus, accessStatus);
  // Profile can land after the roles catalog. Stay on `/` until the role is
  // known, unless bootstrap already finished and there is still no role.
  const waitingForRole = authUserId != null && role == null;

  // Смена роли/юрлиц зрителя — полный сброс кэша серверных данных (B-03, E1).
  useEffect(() => {
    void queryClient.invalidateQueries();
  }, [role?.id]);

  // Системный документ (роли и настройки) изменён — серверные данные устарели.
  useRecordChanges(
    useMemo(() => [{ kind: "table", table: "app_documents" } as const], []),
    () => {
      void queryClient.invalidateQueries({ queryKey: ["er"] });
      void refreshMenuConfig();
    },
  );

  const accessResolved = useMemo((): AppLocation => {
    if (location.type === "home") {
      // Wait for the role before picking a landing page — otherwise
      // `firstVisibleMenuLocation(null)` falls through to settings (and the
      // settings page may restore the last tab, often Codex).
      if (!catalogReady || waitingForRole) {
        return location;
      }
      return firstVisibleMenuLocation({
        role,
        entries: menuConfig.entries,
        entities,
        entityStatus,
      });
    }
    if (!catalogReady || waitingForRole) return resolved;
    const internalEntityIds = new Set(
      entities.filter(isEntityInternal).map((entity) => entity.id),
    );
    if (isLocationAllowed(resolved, role, internalEntityIds)) return resolved;
    return firstVisibleMenuLocation({
      role,
      entries: menuConfig.entries,
      entities,
      entityStatus,
    });
  }, [
    catalogReady,
    waitingForRole,
    location,
    resolved,
    role,
    menuConfig.entries,
    entities,
    entityStatus,
  ]);

  useEffect(() => {
    if (location.type === "home") {
      if (accessResolved.type === "home") return;
      replace(accessResolved);
      return;
    }
    if (parsePath(pathname) == null) {
      replace(
        accessResolved.type === "home" || accessResolved.type === "settings"
          ? { type: "settings" }
          : accessResolved,
      );
      return;
    }
    if (locationsEqual(accessResolved, location)) return;
    replace(accessResolved);
  }, [pathname, accessResolved, location, replace]);

  useEffect(() => {
    setCurrentAuthUserId(authUserId);
    setAccessAuthUserId(authUserId);
  }, [authUserId]);

  useEffect(() => {
    const unsubscribe = subscribeEntityConfig(() => {
      refreshCurrentRole();
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const gen = ++bootstrapGenRef.current;

    const withTimeout = (promise: Promise<unknown>, ms: number) =>
      Promise.race([
        promise,
        new Promise<void>((resolve) => {
          window.setTimeout(resolve, ms);
        }),
      ]);

    // Hard cap so CORS / hung fetches cannot leave the shell on «Загрузка…».
    const forceOpenTimer = window.setTimeout(() => {
      if (bootstrapGenRef.current === gen) setBootstrapped(true);
    }, 6_000);

    // Defer reset so we don't call setState synchronously in the effect body
    // (react-hooks/set-state-in-effect). Re-run on auth user change.
    const resetTimer = window.setTimeout(() => {
      if (bootstrapGenRef.current === gen) setBootstrapped(false);
    }, 0);

    void (async () => {
      try {
        // Always init — when Supabase is off, stores load local defaults and
        // leave `loading` (otherwise sidebar/settings stay on skeletons forever).
        await withTimeout(initMenuConfig(), 4_000);

        // Non-critical: never block the shell on CORS / missing tables.
        if (isSupabaseConfigured) {
          void initAutomationConfig();
          void initNotificationConfig();
          void initWorkCalendarConfig();
        } else {
          void initWorkCalendarConfig();
        }

        // Без таймаута: ошибка структур — явный экран с повтором (B-03),
        // а не вход с пустой конфигурацией.
        await initEntityConfig().catch((error: unknown) => {
          console.error("[app] entity bootstrap failed", error);
          if (bootstrapGenRef.current === gen) setEntityConfigError(true);
        });

        // Профиль создаётся на сервере при первом входе; записи в стор больше
        // нет — профиль приходит из useErViewer (B-03, I0).
        if (isSupabaseConfigured && authUserId) {
          const user = getSessionUser();
          try {
            await ensureCurrentUserProfile({
              authUserId,
              email: user?.email ?? null,
              fullName:
                typeof user?.user_metadata?.full_name === "string"
                  ? user.user_metadata.full_name
                  : null,
            });
          } catch (error: unknown) {
            console.error("[session] ensure user profile failed", error);
          }
        }

        await withTimeout(initAccessConfig(authUserId), 3_000);
        // Entity structure may land after the first roles sync — align
        // Users «Роль» option labels with the roles catalog once more.
        syncUsersRoleOptions(
          getRolesConfig().roles.map((role) => ({
            id: role.id,
            name: role.name,
          })),
        );
      } catch (error: unknown) {
        console.error("[app] bootstrap failed", error);
        try {
          await withTimeout(initAccessConfig(authUserId), 2_000);
          syncUsersRoleOptions(
            getRolesConfig().roles.map((role) => ({
              id: role.id,
              name: role.name,
            })),
          );
        } catch (accessError: unknown) {
          console.error("[app] access bootstrap failed", accessError);
        }
      } finally {
        window.clearTimeout(forceOpenTimer);
        if (bootstrapGenRef.current === gen) setBootstrapped(true);
      }
    })();

    return () => {
      window.clearTimeout(resetTimer);
      window.clearTimeout(forceOpenTimer);
    };
  }, [authUserId]);

  const handleOpenRecord = useCallback(
    (entityId: string, recordId: string) => {
      if (role && !canEntity(role, entityId, "read")) return;
      const entity = entities.find((item) => item.id === entityId);
      if (entity && isEntityInternal(entity)) {
        openRecord(entityId, recordId, { edit: true });
        return;
      }
      openRecord(entityId, recordId);
    },
    [entities, openRecord, role],
  );

  const handleNavigate = useCallback(
    (menuId: string) => {
      const next = menuIdToLocation(menuId);
      const internalEntityIds = new Set(
        entities.filter(isEntityInternal).map((entity) => entity.id),
      );
      if (!isLocationAllowed(next, role, internalEntityIds)) return;
      goMenu(menuId);
    },
    [entities, goMenu, role],
  );

  const activeId = locationToMenuId(accessResolved);

  // Профиль/роль приходит из `er_viewer_context` (react-query): без ответа —
  // загрузка; ошибка зрителя — «Нет доступа» вместо вечного спиннера (B-03).
  const viewerLoading =
    isSupabaseConfigured && authUserId != null && viewer.isPending;
  const viewerError =
    isSupabaseConfigured && authUserId != null && viewer.isError;

  // `/` stays on the loading screen until the address is the chosen page,
  // so child pages never read the entry route as their own URL.
  if (
    !bootstrapped ||
    entityConfigError ||
    viewerLoading ||
    viewerError ||
    location.type === "home"
  ) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-4 bg-background">
        {entityConfigError ? (
          <>
            <p className="text-sm font-medium text-foreground">
              Не удалось загрузить конфигурацию
            </p>
            <Button type="button" variant="outline" onClick={retryEntityConfig}>
              Повторить
            </Button>
          </>
        ) : viewerError ? (
          <p className="text-sm text-muted-foreground">
            Нет доступа. Обратитесь к администратору.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">Загрузка…</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-svh overflow-hidden bg-background">
      <NotificationsHost />
      <MessengerHost />
      <AutomationTasksHost />
      <TkpRecalcStartDialogHost />
      <PaymentSendToPayDialogHost />
      <Sidebar
        activeId={activeId}
        onNavigate={handleNavigate}
        onOpenRecord={handleOpenRecord}
        onOpenTask={openTask}
      />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {buildOutdated ? <AppBuildUpdateBanner /> : null}
        {accessResolved.type === "settings" ? (
          <SettingsPage onOpenEntity={goMenu} />
        ) : accessResolved.type === "entity" ||
          accessResolved.type === "record" ? (
          <EntityPage
            key={accessResolved.entityId}
            entityId={accessResolved.entityId}
            recordId={
              accessResolved.type === "record" ? accessResolved.recordId : null
            }
            onOpenRelation={handleOpenRecord}
          />
        ) : accessResolved.type === "history" ? (
          <HistoryPage
            tab={accessResolved.tab}
            onSelectTab={(tab) =>
              replace({
                type: "history",
                ...(tab === "entity" || tab === "role" ? { tab } : {}),
              })
            }
            onOpenRecord={handleOpenRecord}
          />
        ) : accessResolved.type === "tasks" ||
          accessResolved.type === "task" ? (
          <AutomationTasksPage
            taskId={
              accessResolved.type === "task" ? accessResolved.taskId : null
            }
            onOpenRecord={handleOpenRecord}
          />
        ) : accessResolved.type === "notifications" ? (
          <NotificationsPage
            onOpenRecord={handleOpenRecord}
            onOpenTasks={() => goMenu("automation-tasks")}
          />
        ) : accessResolved.type === "feed" ? (
          <NewsFeedPage />
        ) : accessResolved.type === "feed-post" ? (
          <NewsFeedPostPage postId={accessResolved.postId} />
        ) : accessResolved.type === "chats" ? (
          <MessengerPage onOpenRecord={handleOpenRecord} />
        ) : accessResolved.type === "mail" ? (
          <MailPage onOpenRecord={handleOpenRecord} />
        ) : accessResolved.type === "opiu" ? (
          <OpiuPage />
        ) : accessResolved.type === "finance-dashboards" ? (
          <FinanceDashboardsPage />
        ) : accessResolved.type === "project-timesheet" ? (
          <ProjectTimesheetPage />
        ) : accessResolved.type === "payment-calendar" ? (
          <PaymentCalendarPage onOpenRecord={handleOpenRecord} />
        ) : accessResolved.type === "payroll" ? (
          <PayrollPage />
        ) : accessResolved.type === "actions" ? (
          <ActionsPage onOpenRecord={handleOpenRecord} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
            <h1 className="text-2xl font-semibold tracking-tight">Раздел</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Страница этого пункта меню пока не настроена.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
