import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useErUid, useRecordChanges } from "@/entities/entity";
import {
  AUTOMATION_TASKS_TABLE,
  automationTaskKeys,
  fetchAutomationTasks,
  fetchAutomationTasksPage,
  type AutomationTasksPageQuery,
  type AutomationTasksQuery,
} from "../api/automation-tasks-api";

const TASK_CHANGES = [
  { kind: "table", table: AUTOMATION_TASKS_TABLE },
] as const;

/**
 * While mounted, listen to the tasks table; a change re-reads every task list
 * through the rules of `automation-tasks-api.ts`. `onChange` gets each raw
 * event (the task host syncs on it).
 */
export function useAutomationTasksChanges(onChange?: () => void): void {
  useRecordChanges(TASK_CHANGES, onChange);
}

/**
 * Task list of `query` (`null` — not ready: nothing is read). Re-read when a
 * task changes, here or in another tab.
 */
export function useAutomationTasks(query: AutomationTasksQuery | null) {
  const uid = useErUid();
  useAutomationTasksChanges();
  return useQuery({
    queryKey: automationTaskKeys.list(uid, query ?? {}),
    queryFn: () => fetchAutomationTasks(query ?? {}),
    enabled: uid != null && query != null,
  });
}

/**
 * Task table page from the server (`automation_tasks_page`): the previous
 * page stays on screen while the next one loads. Re-read on task changes.
 */
export function useAutomationTasksPage(query: AutomationTasksPageQuery) {
  const uid = useErUid();
  useAutomationTasksChanges();
  return useQuery({
    queryKey: automationTaskKeys.page(uid, query),
    queryFn: () => fetchAutomationTasksPage(query),
    enabled: uid != null,
    placeholderData: keepPreviousData,
  });
}
