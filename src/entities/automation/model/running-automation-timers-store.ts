/**
 * Open automation-task timer sessions for the signed-in user.
 * Sidebar badge listens here; mutations notify after start/stop.
 */

const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeRunningAutomationTimers(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getRunningAutomationTimersVersion(): number {
  return version;
}

/** Call after start / stop / manual add so the sidebar reloads open sessions. */
export function notifyRunningAutomationTimersChanged() {
  notify();
}
