import { useEffect } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { notifyError } from "@/shared/lib/notify";
import {
  loadDdsSettings,
  readLoadedDdsSettings,
} from "../../finance-dashboards/api/dds-settings-api";

/** Everyone reads the same settings: their failure is reported once. */
let reportedSettingsError: unknown;

/**
 * What the entity page shows for an entity: `register` — it is the operations
 * entity bound in the DDS settings, so the register and the DDS report take
 * the place of the generic table and timeline; `generic` — the usual views.
 * The binding comes from `dds_settings`, never from the entity's name.
 * `unknown` lasts only while the settings are being read for the first time
 * in this app run: the page then shows the reading itself rather than the
 * generic table for a moment. When they cannot be read the generic views stay
 * and the failure is reported.
 */
export function useDdsRegisterBinding(
  entityId: string,
): "register" | "generic" | "unknown" {
  const settings = useAsyncValue(loadDdsSettings, []);

  useEffect(() => {
    if (
      settings.status !== "error" ||
      reportedSettingsError === settings.error
    ) {
      return;
    }
    reportedSettingsError = settings.error;
    notifyError("Не удалось загрузить настройки ДДС", settings.error);
  }, [settings]);

  const binding = (
    config: { operations?: { entityId?: string | null } } | null,
  ) => (config?.operations?.entityId === entityId ? "register" : "generic");
  if (settings.status === "error") return "generic";
  if (settings.status !== "ready") {
    // The first render after a read settled answers it right away.
    const loaded = readLoadedDdsSettings();
    return loaded === undefined ? "unknown" : binding(loaded);
  }
  return binding(settings.value);
}

/** True when `entityId` is the operations entity bound in the DDS settings. */
export function useDdsRegisterBound(entityId: string): boolean {
  return useDdsRegisterBinding(entityId) === "register";
}
