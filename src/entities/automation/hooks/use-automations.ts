import { useEffect, useRef, useSyncExternalStore } from "react";
import { useSessionUser } from "@/entities/session";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  fetchOpenAutomationTaskTimeSessionsForUser,
  type RunningAutomationTaskTimer,
} from "../api/automation-tasks-api";
import {
  getRunningAutomationTimersVersion,
  subscribeRunningAutomationTimers,
} from "../model/running-automation-timers-store";
import {
  getAutomationConfig,
  getAutomationError,
  getAutomationStatus,
  initAutomationConfig,
  subscribeAutomationConfig,
} from "../store/automation-store";

const EMPTY_RUNNING_TIMERS: RunningAutomationTaskTimer[] = [];

export function useAutomationConfig() {
  return useSyncExternalStore(
    subscribeAutomationConfig,
    getAutomationConfig,
    getAutomationConfig,
  );
}

export function useAutomationStatus() {
  const status = useSyncExternalStore(
    subscribeAutomationConfig,
    getAutomationStatus,
    getAutomationStatus,
  );
  const requestedIdleInitRef = useRef(false);
  // After HMR the store resets to `idle` while AppShell does not re-run init.
  useEffect(() => {
    if (status !== "idle") {
      requestedIdleInitRef.current = false;
      return;
    }
    if (requestedIdleInitRef.current) return;
    requestedIdleInitRef.current = true;
    void initAutomationConfig();
  }, [status]);
  return status;
}

export function useAutomationError() {
  return useSyncExternalStore(
    subscribeAutomationConfig,
    getAutomationError,
    getAutomationError,
  );
}

/**
 * Open automation-task timers for the signed-in user (sidebar floating cards).
 * Reloads on start/stop via `notifyRunningAutomationTimersChanged`.
 */
export function useRunningAutomationTimers(): RunningAutomationTaskTimer[] {
  const sessionUser = useSessionUser();
  const userId = sessionUser?.id ?? null;
  const version = useSyncExternalStore(
    subscribeRunningAutomationTimers,
    getRunningAutomationTimersVersion,
    getRunningAutomationTimersVersion,
  );
  const result = useAsyncValue(async () => {
    if (!userId) return EMPTY_RUNNING_TIMERS;
    try {
      return await fetchOpenAutomationTaskTimeSessionsForUser(userId);
    } catch {
      return EMPTY_RUNNING_TIMERS;
    }
  }, [userId, version]);

  return result.status === "ready" ? result.value : EMPTY_RUNNING_TIMERS;
}
