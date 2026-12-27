import { isSupabaseConfigured } from "@/shared/api/supabase";
import { withTimeout } from "@/shared/lib/with-timeout";
import {
  fetchWorkCalendarConfig,
  saveWorkCalendarConfig,
} from "../api/work-calendar-config-api";
import { normalizeWorkCalendarConfig } from "../lib/parse-work-calendar-config";
import {
  createDefaultWorkCalendarConfig,
  createWorkCalendarSpecialDay,
  type WorkCalendarConfig,
  type WorkCalendarSpecialDay,
  type WorkCalendarWeekday,
} from "../model/types";

export type WorkCalendarStatus = "idle" | "loading" | "ready" | "error";

type Listener = () => void;

let config: WorkCalendarConfig = createDefaultWorkCalendarConfig();
let status: WorkCalendarStatus = "loading";
let errorMessage: string | null = null;
let initPromise: Promise<void> | null = null;
let allowRemotePersist = false;
let persistGeneration = 0;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((listener) => listener());
}

function setStatus(next: WorkCalendarStatus, message: string | null = null) {
  status = next;
  errorMessage = message;
  notify();
}

function applyLocalConfig(next: WorkCalendarConfig) {
  config = normalizeWorkCalendarConfig(next);
  persistGeneration += 1;
  notify();
  return { config, generation: persistGeneration };
}

function scheduleRemoteSave(snapshot: WorkCalendarConfig, generation: number) {
  if (!isSupabaseConfigured || !allowRemotePersist) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (generation !== persistGeneration) return;
    void saveWorkCalendarConfig(snapshot).catch((error: unknown) => {
      if (generation !== persistGeneration) return;
      const message =
        error instanceof Error
          ? error.message
          : "Не удалось сохранить календарь";
      console.error("[work-calendar] save failed", error);
      setStatus("error", message);
    });
  }, 400);
}

function persistUserEdit(next: WorkCalendarConfig) {
  allowRemotePersist = true;
  const applied = applyLocalConfig(next);
  scheduleRemoteSave(applied.config, applied.generation);
}

export function subscribeWorkCalendarConfig(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorkCalendarConfig() {
  return config;
}

export function getWorkCalendarStatus() {
  return status;
}

export function getWorkCalendarError() {
  return errorMessage;
}

export async function initWorkCalendarConfig() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    setStatus("loading");
    try {
      if (!isSupabaseConfigured) {
        applyLocalConfig(createDefaultWorkCalendarConfig());
        allowRemotePersist = false;
        setStatus("ready");
        return;
      }
      const remote = await withTimeout(fetchWorkCalendarConfig(), 4_000);
      applyLocalConfig(remote ?? createDefaultWorkCalendarConfig());
      allowRemotePersist = true;
      setStatus("ready");
    } catch (error: unknown) {
      console.error("[work-calendar] load failed", error);
      applyLocalConfig(createDefaultWorkCalendarConfig());
      allowRemotePersist = false;
      setStatus(
        "error",
        error instanceof Error
          ? error.message
          : "Не удалось загрузить календарь",
      );
    }
  })();
  return initPromise;
}

export function setWeekendDays(weekendDays: WorkCalendarWeekday[]) {
  persistUserEdit({ ...config, weekendDays });
}

export function toggleWeekendDay(day: WorkCalendarWeekday) {
  const has = config.weekendDays.includes(day);
  const weekendDays = has
    ? config.weekendDays.filter((item) => item !== day)
    : [...config.weekendDays, day];
  // Keep at least one working weekday so the calendar stays usable.
  if (weekendDays.length >= 7) return;
  setWeekendDays(weekendDays);
}

export function addSpecialDay(
  patch?: Partial<Omit<WorkCalendarSpecialDay, "id">>,
) {
  const day = createWorkCalendarSpecialDay(patch);
  persistUserEdit({
    ...config,
    specialDays: [...config.specialDays, day],
  });
  return day.id;
}

export function updateSpecialDay(
  id: string,
  patch: Partial<Omit<WorkCalendarSpecialDay, "id">>,
) {
  persistUserEdit({
    ...config,
    specialDays: config.specialDays.map((day) => {
      if (day.id !== id) return day;
      const next = { ...day, ...patch };
      const date = next.date ?? "";
      const endDate = next.endDate || date;
      return {
        ...next,
        date,
        endDate: date && endDate && endDate < date ? date : endDate,
      };
    }),
  });
}

export function removeSpecialDay(id: string) {
  persistUserEdit({
    ...config,
    specialDays: config.specialDays.filter((day) => day.id !== id),
  });
}

export function setRegionSpecialDays(
  regionId: string,
  days: WorkCalendarSpecialDay[],
) {
  persistUserEdit({
    ...config,
    regions: {
      ...config.regions,
      [regionId]: days,
    },
  });
}

export function setWorkCalendarConfig(next: WorkCalendarConfig) {
  persistUserEdit(next);
}
