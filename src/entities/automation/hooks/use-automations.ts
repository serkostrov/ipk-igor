import { useEffect, useRef, useSyncExternalStore } from "react";
import type { RunningAutomationTaskTimer } from "../api/automation-tasks-api";
import { useRunningTimers, type RunningTimerRow } from "@/entities/entity";
import {
  getAutomationConfig,
  getAutomationError,
  getAutomationStatus,
  initAutomationConfig,
  subscribeAutomationConfig,
} from "../store/automation-store";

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
 * Open automation-task timers for the signed-in user (sidebar floating
 * cards). A view over the shared running-timers query (B-02): the task rows
 * of `timer_my_running`, reloaded on start/stop and realtime events.
 */
export function useRunningAutomationTimers(): RunningAutomationTaskTimer[] {
  const timers = useRunningTimers();
  return timers.rows.flatMap((row: RunningTimerRow) =>
    row.kind === "task"
      ? [
          {
            sessionId: row.sessionId,
            taskId: row.taskId,
            taskName: row.taskName,
            startedAt: new Date(row.startedAt),
          },
        ]
      : [],
  );
}
