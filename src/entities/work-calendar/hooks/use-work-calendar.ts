import { useSyncExternalStore } from "react";
import {
  getWorkCalendarConfig,
  getWorkCalendarError,
  getWorkCalendarStatus,
  subscribeWorkCalendarConfig,
} from "../store/work-calendar-store";

export function useWorkCalendarConfig() {
  return useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarConfig,
    getWorkCalendarConfig,
  );
}

export function useWorkCalendarStatus() {
  return useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarStatus,
    getWorkCalendarStatus,
  );
}

export function useWorkCalendarError() {
  return useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarError,
    getWorkCalendarError,
  );
}
