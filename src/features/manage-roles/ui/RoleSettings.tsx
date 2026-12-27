import { useMemo, useRef, useState } from "react";
import { ArrowUpDown, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/cn";
import {
  ROLE_ADMIN_ID,
  createEmployeeRole,
  normalizeRole,
  removeRole,
  upsertRole,
  useAccessStatus,
  useRoles,
  type Role,
} from "@/entities/access";
import { useEntityConfig } from "@/entities/entity";
import { backfillRoleAccessMatrices } from "../lib/backfill-role-access";
import { RoleEditor } from "./RoleEditor";
import { RoleImportExportDialog } from "./RoleImportExportDialog";

type ViewState =
  { mode: "list" } | { mode: "edit"; draft: Role; isNew: boolean };

type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "success" }
  | { status: "error"; message: string };

function matchesRole(role: Role, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase("ru");
  if (!needle) return true;
  return (
    role.name.toLocaleLowerCase("ru").includes(needle) ||
    role.description.toLocaleLowerCase("ru").includes(needle)
  );
}

export function RoleSettings() {
  const roles = useRoles();
  const status = useAccessStatus();
  const { entities } = useEntityConfig();
  const [view, setView] = useState<ViewState>({ mode: "list" });
  const [query, setQuery] = useState("");
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const [pendingDelete, setPendingDelete] = useState<Role | null>(null);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const savingRef = useRef(false);
  const editedDuringSaveRef = useRef(false);

  const visibleRoles = useMemo(
    () => roles.filter((role) => matchesRole(role, query)),
    [roles, query],
  );

  const openCreate = () => {
    const base = createEmployeeRole();
    const role: Role = {
      ...base,
      id: `role-${crypto.randomUUID()}`,
      name: "Новая роль",
      description: "",
      isSystem: false,
    };
    setSaveState({ status: "idle" });
    setView({ mode: "edit", draft: role, isNew: true });
  };

  const openRole = (role: Role) => {
    const fresh = roles.find((item) => item.id === role.id) ?? role;
    setSaveState({ status: "idle" });
    setView({
      mode: "edit",
      draft: structuredClone(fresh),
      isNew: false,
    });
  };

  const handleSave = async () => {
    if (
      view.mode !== "edit" ||
      savingRef.current ||
      saveState.status === "success"
    ) {
      return;
    }
    const draft = view.draft;
    savingRef.current = true;
    editedDuringSaveRef.current = false;
    setSaveState({ status: "saving" });
    try {
      const result = await upsertRole(
        normalizeRole(backfillRoleAccessMatrices(draft, entities)),
      );
      if (!result.ok) {
        setSaveState({ status: "error", message: result.message });
        return;
      }
      setSaveState(
        editedDuringSaveRef.current
          ? { status: "idle" }
          : { status: "success" },
      );
    } finally {
      savingRef.current = false;
    }
  };

  const saveLabel =
    saveState.status === "saving"
      ? "Сохранение…"
      : saveState.status === "success"
        ? "Сохранено"
        : saveState.status === "error"
          ? "Ошибка"
          : "Сохранить";

  const editingId = view.mode === "edit" && !view.isNew ? view.draft.id : null;

  const list = (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Найти роль"
          className="pl-8"
          aria-label="Найти роль"
        />
      </div>

      {status === "idle" || status === "loading" ? (
        <div className="h-32 animate-pulse rounded-xl border border-border bg-muted/30" />
      ) : visibleRoles.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
          {query.trim() ? "Роли не найдены" : "Ролей пока нет"}
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {visibleRoles.map((role) => {
            const locked = role.id === ROLE_ADMIN_ID;
            const active = editingId === role.id;
            return (
              <li key={role.id}>
                <div
                  className={cn(
                    "flex items-start gap-3 px-3 py-2.5",
                    active && "bg-muted/50",
                  )}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => openRole(role)}
                  >
                    <p className="truncate text-sm font-medium text-foreground">
                      {role.name}
                      {role.isSystem ? (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          системная
                        </span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                      {role.description || "Без описания"}
                    </p>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Настроить роль"
                      onClick={() => openRole(role)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="hover:text-destructive"
                      aria-label="Удалить роль"
                      disabled={locked || role.isSystem}
                      onClick={() => setPendingDelete(role)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Роли</h2>
          <p className="text-sm text-muted-foreground">
            Доступ к разделам, сущностям и полям.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Импорт и экспорт ролей"
            title="Импорт / экспорт ролей (JSON)"
            onClick={() => setImportExportOpen(true)}
          >
            <ArrowUpDown className="size-4" aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon"
            aria-label="Добавить роль"
            onClick={openCreate}
          >
            <Plus />
          </Button>
        </div>
      </div>

      {view.mode === "edit" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-base font-semibold tracking-tight">
                  {view.isNew ? "Новая роль" : view.draft.name}
                </h3>
              </div>
              <div className="flex flex-col items-end gap-1">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saveState.status === "saving"}
                    onClick={() => setView({ mode: "list" })}
                  >
                    {saveState.status === "success" ? "К списку" : "Отмена"}
                  </Button>
                  <Button
                    type="button"
                    loading={false}
                    disabled={saveState.status === "saving"}
                    variant={
                      saveState.status === "error" ? "destructive" : "default"
                    }
                    aria-live="polite"
                    onClick={() => void handleSave()}
                  >
                    {saveLabel}
                  </Button>
                </div>
                {saveState.status === "error" ? (
                  <p
                    role="status"
                    className="max-w-xs text-right text-xs break-words text-destructive"
                  >
                    {saveState.message}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
              <RoleEditor
                key={view.draft.id}
                role={view.draft}
                onChange={(draft) => {
                  if (savingRef.current) editedDuringSaveRef.current = true;
                  setSaveState((prev) =>
                    prev.status === "saving" ? prev : { status: "idle" },
                  );
                  setView((prev) =>
                    prev.mode === "edit" ? { ...prev, draft } : prev,
                  );
                }}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">{list}</div>
      )}

      <RoleImportExportDialog
        open={importExportOpen}
        onOpenChange={setImportExportOpen}
      />

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title="Удалить роль?"
        description={`Роль «${pendingDelete?.name ?? ""}» будет удалена. Пользователям с этой ролью нужно назначить другую.`}
        confirmLabel="Удалить"
        onConfirm={() => {
          if (pendingDelete) void removeRole(pendingDelete.id);
          setPendingDelete(null);
        }}
      />
    </div>
  );
}
