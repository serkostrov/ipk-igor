/**
 * Extension points for product hardcode that lives in `features/` (FSD).
 * Features register handlers; automation core invokes them without importing
 * the feature layer.
 *
 * Pass a stable `id` so Vite HMR can replace the previous handler instead of
 * stacking stale closures (those keep deleted helpers and throw at runtime).
 */

export type BeforeAutomationTaskCompleteHook = (args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskId?: string | null;
  taskName?: string | null;
  taskDescription?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}) => void | Promise<void>;

export type AfterAutomationTaskCompleteHook = (args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  /** Completed task template option — may be «На заполнении ГИПа» before stage moves. */
  triggerOptionId?: string | null;
  taskId?: string | null;
  taskName?: string | null;
  outcomeId?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}) => void | Promise<void>;

/**
 * Runs before SQL complete changes the process stage (and therefore before
 * fieldEnter spawn). Use it to persist child rows the next stage assigns from.
 * Throw to keep the task open.
 */
export type BeforeAutomationStageSpawnHook = (args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  destinationStageId: string;
}) => void | Promise<void>;

type HookEntry<T> = { id: string; hook: T };

const beforeTaskCompleteHooks: Array<
  HookEntry<BeforeAutomationTaskCompleteHook>
> = [];
const afterTaskCompleteHooks: Array<
  HookEntry<AfterAutomationTaskCompleteHook>
> = [];
const beforeStageSpawnHooks: Array<HookEntry<BeforeAutomationStageSpawnHook>> =
  [];

function upsertHook<T>(
  list: Array<HookEntry<T>>,
  hook: T | null,
  id: string,
): void {
  if (hook == null) {
    if (id === "*") {
      list.length = 0;
      return;
    }
    const index = list.findIndex((entry) => entry.id === id);
    if (index >= 0) list.splice(index, 1);
    return;
  }
  const index = list.findIndex((entry) => entry.id === id);
  if (index >= 0) {
    list[index] = { id, hook };
    return;
  }
  list.push({ id, hook });
}

export function registerBeforeAutomationTaskCompleteHook(
  hook: BeforeAutomationTaskCompleteHook | null,
  id = "default",
) {
  upsertHook(beforeTaskCompleteHooks, hook, hook == null ? "*" : id);
}

/**
 * Register an after-complete hardcode handler.
 * Multiple features may register; all run in registration order.
 * Passing `null` clears every after-hook (tests).
 */
export function registerAfterAutomationTaskCompleteHook(
  hook: AfterAutomationTaskCompleteHook | null,
  id = "default",
) {
  upsertHook(afterTaskCompleteHooks, hook, hook == null ? "*" : id);
}

export function registerBeforeAutomationStageSpawnHook(
  hook: BeforeAutomationStageSpawnHook | null,
  id = "default",
) {
  upsertHook(beforeStageSpawnHooks, hook, hook == null ? "*" : id);
}

/** Await child rows before the stage write that spawns the next tasks. */
export async function runBeforeAutomationStageSpawnHook(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  destinationStageId: string;
}): Promise<void> {
  for (const entry of beforeStageSpawnHooks) {
    await entry.hook(args);
  }
}

/** Throws when hardcode blocks complete (e.g. missing GIP duration). */
export async function runBeforeAutomationTaskCompleteHook(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskId?: string | null;
  taskName?: string | null;
  taskDescription?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}): Promise<void> {
  for (const entry of beforeTaskCompleteHooks) {
    await entry.hook(args);
  }
}

export async function runAfterAutomationTaskCompleteHook(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskId?: string | null;
  taskName?: string | null;
  outcomeId?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}): Promise<void> {
  for (const entry of afterTaskCompleteHooks) {
    try {
      await entry.hook(args);
    } catch (error: unknown) {
      console.error("[automation] after-complete hardcode hook failed", error);
    }
  }
}
