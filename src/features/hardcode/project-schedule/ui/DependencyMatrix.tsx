import { useMemo, useState } from "react";
import { Link2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import type {
  ProjectGanttSnapshot,
  ProjectGanttWorkItem,
  ProjectWorkItemDependency,
} from "../../project-gantt/model/contracts";
import {
  WORK_ITEM_DEPENDENCY_TYPE_LABELS,
  type WorkItemDependencyType,
} from "../../project-gantt/model/contracts";
import { scheduleLinkRuleLabel } from "../model/catalog";
import { setProjectScheduleDependency } from "../api/schedule-api";

function taskLabel(item: ProjectGanttWorkItem): string {
  const dept = item.departmentName || item.departmentId || "—";
  return `${item.name} · ${dept}`;
}

export function DependencyMatrix({
  projectEntityId,
  projectRecordId,
  snapshot,
  canEdit,
  onChanged,
}: {
  projectEntityId: string;
  projectRecordId: string;
  snapshot: ProjectGanttSnapshot;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [departmentFilter, setDepartmentFilter] = useState<string>("all");
  const [predId, setPredId] = useState("");
  const [succId, setSuccId] = useState("");
  const [depType, setDepType] =
    useState<WorkItemDependencyType>("finish_to_start");
  const [busy, setBusy] = useState(false);

  const departments = useMemo(() => {
    const set = new Map<string, string>();
    for (const item of snapshot.workItems) {
      const id = item.departmentId || item.departmentName || "";
      if (!id) continue;
      set.set(id, item.departmentName || id);
    }
    return [...set.entries()].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  }, [snapshot.workItems]);

  const items = useMemo(() => {
    const list = [...snapshot.workItems].sort(
      (a, b) =>
        (a.departmentName ?? "").localeCompare(b.departmentName ?? "", "ru") ||
        a.rowOrder - b.rowOrder,
    );
    if (departmentFilter === "all") return list;
    return list.filter(
      (item) =>
        item.departmentId === departmentFilter ||
        item.departmentName === departmentFilter,
    );
  }, [snapshot.workItems, departmentFilter]);

  const byId = useMemo(
    () => new Map(snapshot.workItems.map((item) => [item.id, item] as const)),
    [snapshot.workItems],
  );

  const incoming = useMemo(() => {
    const map = new Map<string, ProjectWorkItemDependency[]>();
    for (const dep of snapshot.dependencies) {
      const list = map.get(dep.successorWorkItemId) ?? [];
      list.push(dep);
      map.set(dep.successorWorkItemId, list);
    }
    return map;
  }, [snapshot.dependencies]);

  const outgoing = useMemo(() => {
    const map = new Map<string, ProjectWorkItemDependency[]>();
    for (const dep of snapshot.dependencies) {
      const list = map.get(dep.predecessorWorkItemId) ?? [];
      list.push(dep);
      map.set(dep.predecessorWorkItemId, list);
    }
    return map;
  }, [snapshot.dependencies]);

  const removeDep = async (dep: ProjectWorkItemDependency) => {
    if (!canEdit) return;
    setBusy(true);
    try {
      await setProjectScheduleDependency({
        projectEntityId,
        projectRecordId,
        predecessorWorkItemId: dep.predecessorWorkItemId,
        successorWorkItemId: dep.successorWorkItemId,
        dependencyType: dep.dependencyType,
        enabled: false,
      });
      onChanged();
    } catch (error) {
      console.error(error);
      toast.error("Не удалось удалить связь");
    } finally {
      setBusy(false);
    }
  };

  const addDep = async () => {
    if (!canEdit || !predId || !succId || predId === succId) return;
    setBusy(true);
    try {
      await setProjectScheduleDependency({
        projectEntityId,
        projectRecordId,
        predecessorWorkItemId: predId,
        successorWorkItemId: succId,
        dependencyType: depType,
        enabled: true,
      });
      setPredId("");
      setSuccId("");
      setDepType("finish_to_start");
      onChanged();
      toast.success("Связь добавлена");
    } catch (error) {
      console.error(error);
      toast.error(
        error instanceof Error ? error.message : "Не удалось добавить связь",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={departmentFilter}
          onValueChange={(value) => setDepartmentFilter(value ?? "all")}
        >
          <SelectTrigger className="h-8 w-48">
            <SelectValue>
              {departmentFilter === "all"
                ? "Все отделы"
                : (departments.find(([id]) => id === departmentFilter)?.[1] ??
                  departmentFilter)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" label="Все отделы">
              Все отделы
            </SelectItem>
            {departments.map(([id, name]) => (
              <SelectItem key={id} value={id} label={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">
          Связей: {snapshot.dependencies.length}
        </span>
      </div>

      {canEdit ? (
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              Предшественник
            </span>
            <Select
              value={predId || undefined}
              onValueChange={(value) => setPredId(value ?? "")}
            >
              <SelectTrigger className="h-8 w-64">
                <SelectValue placeholder="Задача" />
              </SelectTrigger>
              <SelectContent>
                {snapshot.workItems.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {taskLabel(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Тип связи</span>
            <Select
              value={depType}
              onValueChange={(value) =>
                setDepType(
                  (value as WorkItemDependencyType) ?? "finish_to_start",
                )
              }
            >
              <SelectTrigger className="h-8 w-56">
                <SelectValue>
                  {WORK_ITEM_DEPENDENCY_TYPE_LABELS[depType]}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(
                  Object.keys(
                    WORK_ITEM_DEPENDENCY_TYPE_LABELS,
                  ) as WorkItemDependencyType[]
                ).map((type) => (
                  <SelectItem
                    key={type}
                    value={type}
                    label={WORK_ITEM_DEPENDENCY_TYPE_LABELS[type]}
                  >
                    {WORK_ITEM_DEPENDENCY_TYPE_LABELS[type]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Последователь</span>
            <Select
              value={succId || undefined}
              onValueChange={(value) => setSuccId(value ?? "")}
            >
              <SelectTrigger className="h-8 w-64">
                <SelectValue placeholder="Задача" />
              </SelectTrigger>
              <SelectContent>
                {snapshot.workItems.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {taskLabel(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={busy || !predId || !succId}
            onClick={() => void addDep()}
          >
            <Plus className="mr-1 h-4 w-4" />
            Добавить связь
          </Button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
        <table className="w-full min-w-[800px] border-collapse text-left text-sm">
          <thead className="sticky top-0 bg-muted/80 backdrop-blur">
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">Задача</th>
              <th className="px-3 py-2 font-medium">Предшественники</th>
              <th className="px-3 py-2 font-medium">Последователи</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const preds = incoming.get(item.id) ?? [];
              const succs = outgoing.get(item.id) ?? [];
              return (
                <tr
                  key={item.id}
                  className="border-b border-border/70 align-top"
                >
                  <td className="px-3 py-2">
                    <div className="font-medium text-foreground">
                      {item.name}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {item.departmentName || item.departmentId || "—"}
                      {item.isCritical ? " · КП" : ""}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    {preds.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <ul className="space-y-1">
                        {preds.map((dep) => {
                          const pred = byId.get(dep.predecessorWorkItemId);
                          return (
                            <li
                              key={dep.id}
                              className="flex items-center gap-2 text-xs"
                            >
                              <Link2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                              <span>
                                {pred
                                  ? taskLabel(pred)
                                  : dep.predecessorWorkItemId}{" "}
                                (
                                {
                                  WORK_ITEM_DEPENDENCY_TYPE_LABELS[
                                    dep.dependencyType
                                  ]
                                }
                                {dep.source === "auto_rule"
                                  ? ` · ${scheduleLinkRuleLabel(dep.ruleCode)}`
                                  : " · вручную"}
                                )
                              </span>
                              {canEdit ? (
                                <button
                                  type="button"
                                  className="text-muted-foreground hover:text-destructive"
                                  disabled={busy}
                                  onClick={() => void removeDep(dep)}
                                  aria-label="Удалить связь"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {succs.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <ul className="space-y-1">
                        {succs.map((dep) => {
                          const succ = byId.get(dep.successorWorkItemId);
                          return (
                            <li key={dep.id} className="text-xs">
                              {succ ? taskLabel(succ) : dep.successorWorkItemId}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
