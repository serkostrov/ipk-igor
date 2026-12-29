import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { GitBranch, Plus, Search, Workflow } from "lucide-react";
import { getMenuIcon } from "@/entities/menu";
import { FilterPill } from "@/shared/ui/filter-pill";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/cn";
import type { CrmActionGroup, CrmCreateEntityAction } from "../model/types";

type CatalogCategory = "create" | "process";

export function CrmActionCatalog({
  groups,
  catalogGroups,
  query,
  onQueryChange,
  onSelect,
  emptyCatalog,
}: {
  groups: CrmActionGroup[];
  catalogGroups: CrmActionGroup[];
  query: string;
  onQueryChange: (value: string) => void;
  onSelect: (action: CrmCreateEntityAction) => void;
  emptyCatalog: boolean;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<CatalogCategory>("create");
  const [groupId, setGroupId] = useState<string | null>(null);

  const actionCount = useMemo(
    () => catalogGroups.reduce((sum, group) => sum + group.actions.length, 0),
    [catalogGroups],
  );
  const selectedGroupId =
    groupId && groups.some((group) => group.id === groupId) ? groupId : null;
  const visibleGroups = useMemo(() => {
    if (!selectedGroupId) return groups;
    return groups.filter((group) => group.id === selectedGroupId);
  }, [groups, selectedGroupId]);
  const visibleCount = visibleGroups.reduce(
    (sum, group) => sum + group.actions.length,
    0,
  );
  const firstAction = visibleGroups[0]?.actions[0];
  const searching = query.trim().length > 0;

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      setCategory("create");
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && firstAction && category === "create") {
      event.preventDefault();
      onSelect(firstAction);
      return;
    }
    if (event.key === "Escape" && query) {
      event.preventDefault();
      onQueryChange("");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          aria-pressed={category === "create"}
          onClick={() => setCategory("create")}
          className={cn(
            "flex items-start gap-3 rounded-xl border bg-card p-3.5 text-left shadow-xs transition-colors",
            "hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
            category === "create"
              ? "border-primary/35 bg-primary/5 ring-1 ring-primary/20"
              : "border-border",
          )}
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Plus className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold">Создать</span>
            <span className="mt-0.5 block text-sm text-muted-foreground">
              Создание новых элементов CRM
              {actionCount > 0 ? ` · ${actionCount}` : ""}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-pressed={category === "process"}
          onClick={() => setCategory("process")}
          className={cn(
            "flex items-start gap-3 rounded-xl border bg-card p-3.5 text-left shadow-xs transition-colors",
            "hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
            category === "process"
              ? "border-primary/35 bg-primary/5 ring-1 ring-primary/20"
              : "border-border",
          )}
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
            <Workflow className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="text-sm font-semibold">Запустить процесс</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                Скоро
              </span>
            </span>
            <span className="mt-0.5 block text-sm text-muted-foreground">
              Инициирование бизнес-процессов
            </span>
          </span>
        </button>
      </div>

      {category === "process" ? (
        <div className="rounded-xl border border-dashed p-8 text-center">
          <span className="mx-auto flex size-10 items-center justify-center rounded-full bg-muted">
            <GitBranch className="size-4 text-muted-foreground" />
          </span>
          <p className="mt-3 text-sm font-medium">
            Запуск процессов пока недоступен
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Сейчас вкладка создаёт записи сущностей. Инициирование
            бизнес-процессов появится следующим этапом.
          </p>
        </div>
      ) : (
        <>
          <div className="sticky top-0 z-10 flex flex-col gap-3 bg-background/95 pb-1 backdrop-blur-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Поиск действия…"
                aria-label="Поиск действия"
                className="h-11 pl-9 text-base md:text-sm"
              />
            </div>
            {catalogGroups.length > 1 ? (
              <div className="flex flex-wrap gap-1.5">
                <FilterPill
                  label="Все"
                  count={groups.reduce(
                    (sum, group) => sum + group.actions.length,
                    0,
                  )}
                  active={selectedGroupId == null}
                  onClick={() => setGroupId(null)}
                />
                {groups.map((group) => (
                  <FilterPill
                    key={group.id}
                    label={group.title}
                    count={group.actions.length}
                    active={selectedGroupId === group.id}
                    onClick={() =>
                      setGroupId((current) =>
                        current === group.id ? null : group.id,
                      )
                    }
                  />
                ))}
              </div>
            ) : null}
          </div>

          {emptyCatalog ? (
            <EmptyState
              title="Нет доступных действий"
              description="Создавать записи можно только для сущностей, на которые у роли есть право «Создавать»."
            />
          ) : visibleGroups.length === 0 ? (
            <EmptyState
              title="Ничего не найдено"
              description="Измените запрос, выберите другой раздел или очистите поиск."
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto pb-4">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-sm font-medium">Доступные действия</h2>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {visibleCount}
                </p>
              </div>
              {visibleGroups.map((group) => (
                <section key={group.id} className="grid gap-1">
                  {visibleGroups.length > 1 || searching ? (
                    <h3 className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                      {group.title}
                    </h3>
                  ) : null}
                  <div className="grid gap-0.5 lg:grid-cols-2">
                    {group.actions.map((action) => {
                      const Icon = getMenuIcon(action.icon);
                      return (
                        <button
                          key={action.id}
                          type="button"
                          onClick={() => onSelect(action)}
                          className={cn(
                            "flex h-11 items-center gap-3 rounded-lg px-3 text-left transition-colors",
                            "hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                          )}
                        >
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                            <Icon className="size-4" />
                          </span>
                          <span className="min-w-0 truncate text-sm font-medium">
                            {action.listLabel}
                          </span>
                          {searching && selectedGroupId == null ? (
                            <span className="truncate text-xs text-muted-foreground">
                              {action.groupTitle}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-xl border border-dashed p-8 text-center">
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
