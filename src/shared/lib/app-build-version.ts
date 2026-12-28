/**
 * Detects a new Docker/Dokploy image while a tab is still open so stale JS
 * cannot overwrite DB configs. UI shows a reload banner; config saves assert.
 */

const VERSION_URL = "/version.json";
const POLL_MS = 60_000;

type VersionPayload = {
  buildId?: unknown;
};

type Listener = () => void;

function readBundledBuildId(): string | null {
  const value = import.meta.env.VITE_APP_BUILD_ID;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "dev") return null;
  return trimmed;
}

/** Build id baked into this JS bundle. Never adopt a newer server id as our own. */
let knownBuildId: string | null = readBundledBuildId();
let outdated = false;
let started = false;
let checkInFlight: Promise<boolean> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((listener) => listener());
}

function parseBuildId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const buildId = (payload as VersionPayload).buildId;
  if (typeof buildId !== "string") return null;
  const trimmed = buildId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function fetchBuildId(): Promise<string | null> {
  try {
    const response = await fetch(VERSION_URL, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    return parseBuildId(await response.json());
  } catch {
    // Offline / missing file in some local setups — treat as unknown, not outdated.
    return null;
  }
}

function markOutdated() {
  if (outdated) return;
  outdated = true;
  notify();
}

/**
 * Returns true when the running client matches the server build (or version
 * could not be read — fail open for local/dev).
 */
export async function checkAppBuildVersion(): Promise<boolean> {
  if (outdated) return false;
  if (checkInFlight) return checkInFlight;

  checkInFlight = (async () => {
    const remoteBuildId = await fetchBuildId();
    if (!remoteBuildId) return !outdated;

    if (knownBuildId == null) {
      knownBuildId = remoteBuildId;
      return true;
    }

    if (remoteBuildId === knownBuildId) return true;

    markOutdated();
    return false;
  })();

  try {
    return await checkInFlight;
  } finally {
    checkInFlight = null;
  }
}

export function isAppBuildOutdated(): boolean {
  return outdated;
}

export function reloadApp(): void {
  if (typeof window === "undefined") return;
  window.location.reload();
}

/**
 * Call before persisting app configs. Throws when the deploy changed so the
 * stale snapshot is not written.
 */
export async function assertClientCurrent(): Promise<void> {
  if (outdated) {
    throw new Error("Вышла новая версия приложения. Обновите страницу.");
  }

  const current = await checkAppBuildVersion();
  if (!current || outdated) {
    throw new Error("Вышла новая версия приложения. Обновите страницу.");
  }
}

export function subscribeAppBuildVersion(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Start polling + check when the tab becomes visible again. Idempotent. */
export function startAppBuildVersionWatcher(): void {
  if (started || typeof window === "undefined") return;
  started = true;

  void checkAppBuildVersion();

  pollTimer = window.setInterval(() => {
    void checkAppBuildVersion();
  }, POLL_MS);

  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void checkAppBuildVersion();
    }
  });

  window.addEventListener("focus", () => {
    void checkAppBuildVersion();
  });
}

/** Test / rare teardown helper. */
export function stopAppBuildVersionWatcher(): void {
  if (pollTimer != null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  started = false;
}
