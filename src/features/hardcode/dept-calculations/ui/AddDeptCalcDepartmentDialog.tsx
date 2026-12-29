import { useMemo, useState } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Label } from "@/shared/ui/label";
import {
  collectTkpStageDepartmentPairs,
  collectTkpStageRootIds,
  erOptionsLoader,
  findDeptCalculationsGroupsField,
  RelationSelect,
  resolveDepartmentEntity,
  serializeEntityRelationIds,
  parseEntityRelationIds,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { toast } from "sonner";
import { getErrorMessage } from "@/shared/lib/error-message";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { cn } from "@/shared/lib/cn";
import { addDepartmentToTkpStages } from "../lib/add-department-to-stages";
import {
  resolveTkpStageLabels,
  resolveTkpStageLabelsSync,
} from "../lib/stage-labels";

type AddDeptCalcDepartmentDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deptEntity: Entity;
  parentEntity: Entity;
  parentRecord: EntityRecord;
  entities: readonly Entity[];
  onAdded?: () => void;
};

function departmentsAlreadyOnEveryStage(
  groupsValue: string | undefined,
): Set<string> {
  const stages = collectTkpStageRootIds(groupsValue);
  if (stages.length === 0) return new Set();
  const counts = new Map<string, number>();
  for (const pair of collectTkpStageDepartmentPairs(groupsValue)) {
    counts.set(pair.departmentId, (counts.get(pair.departmentId) ?? 0) + 1);
  }
  const full = new Set<string>();
  for (const [departmentId, count] of counts) {
    if (count >= stages.length) full.add(departmentId);
  }
  return full;
}

function stagesWithDepartment(
  groupsValue: string | undefined,
  departmentId: string,
): Set<string> {
  const found = new Set<string>();
  if (!departmentId) return found;
  for (const pair of collectTkpStageDepartmentPairs(groupsValue)) {
    if (pair.departmentId === departmentId) found.add(pair.stageId);
  }
  return found;
}

function selectableStagesForDepartment(
  stageIds: readonly string[],
  groupsValue: string | undefined,
  departmentId: string,
): string[] {
  const occupied = stagesWithDepartment(groupsValue, departmentId);
  return stageIds.filter((id) => !occupied.has(id));
}

export function AddDeptCalcDepartmentDialog({
  open,
  onOpenChange,
  deptEntity,
  parentEntity,
  parentRecord,
  entities,
  onAdded,
}: AddDeptCalcDepartmentDialogProps) {
  const departmentEntity = resolveDepartmentEntity(deptEntity, entities);
  const groupsField = findDeptCalculationsGroupsField(parentEntity);
  const groupsValue = groupsField
    ? parentRecord.values[groupsField.id]
    : undefined;
  const stageIds = useMemo(
    () => collectTkpStageRootIds(groupsValue),
    [groupsValue],
  );
  const excludeIds = useMemo(
    () => [...departmentsAlreadyOnEveryStage(groupsValue)],
    [groupsValue],
  );
  const loadOptions = useMemo(
    () =>
      erOptionsLoader(departmentEntity?.id ?? null, {
        excludeIds,
      }),
    [departmentEntity?.id, excludeIds],
  );
  const [value, setValue] = useState("");
  const [selectedStageIds, setSelectedStageIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setValue("");
      setSelectedStageIds(stageIds);
    }
  }
  const departmentId = parseEntityRelationIds(value)[0] ?? "";
  const occupiedStages = useMemo(
    () => stagesWithDepartment(groupsValue, departmentId),
    [groupsValue, departmentId],
  );
  const selectableStageIds = useMemo(
    () => selectableStagesForDepartment(stageIds, groupsValue, departmentId),
    [stageIds, groupsValue, departmentId],
  );
  const syncStageLabels = useMemo(
    () =>
      resolveTkpStageLabelsSync({
        parentEntity,
        stageIds,
        entities,
      }),
    [parentEntity, stageIds, entities],
  );
  const stageLabelsValue = useAsyncValue(async () => {
    if (!open) return new Map<string, string>();
    return resolveTkpStageLabels({
      parentEntity,
      stageIds,
      entities,
    });
  }, [open, parentEntity, stageIds, entities]);
  const stageLabels = useMemo(() => {
    const labels = new Map(syncStageLabels);
    if (stageLabelsValue.status === "ready") {
      for (const [id, name] of stageLabelsValue.value) {
        if (name.trim()) labels.set(id, name);
      }
    }
    return labels;
  }, [syncStageLabels, stageLabelsValue]);

  const allSelectableChecked =
    selectableStageIds.length > 0 &&
    selectableStageIds.every((id) => selectedStageIds.includes(id));

  function toggleStage(stageId: string, checked: boolean) {
    setSelectedStageIds((current) => {
      if (checked) {
        return current.includes(stageId) ? current : [...current, stageId];
      }
      return current.filter((id) => id !== stageId);
    });
  }

  function changeDepartment(next: string) {
    const nextValue = serializeEntityRelationIds(parseEntityRelationIds(next));
    const nextDepartmentId = parseEntityRelationIds(nextValue)[0] ?? "";
    setValue(nextValue);
    setSelectedStageIds(
      selectableStagesForDepartment(stageIds, groupsValue, nextDepartmentId),
    );
  }

  async function submit() {
    if (!departmentId) {
      toast.error("Выберите отдел");
      return;
    }
    const stagesToAdd = selectedStageIds.filter(
      (id) => !occupiedStages.has(id),
    );
    if (stagesToAdd.length === 0) {
      toast.error("Выберите стадии");
      return;
    }
    setSaving(true);
    try {
      const result = await addDepartmentToTkpStages({
        parentEntity,
        parentRecord,
        departmentId,
        stageIds: stagesToAdd,
        entities,
      });
      if (result.alreadyPresent) {
        toast.success("Этот отдел уже есть на выбранных стадиях");
      } else if (result.addedStageIds.length === 1) {
        toast.success("Отдел добавлен к выбранной стадии");
      } else {
        toast.success("Отдел добавлен к выбранным стадиям");
      }
      setValue("");
      onOpenChange(false);
      onAdded?.();
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "Не удалось добавить отдел"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (!next) setValue("");
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Добавить отдел</DialogTitle>
          <DialogDescription>
            {stageIds.length > 0
              ? "Выберите отдел и стадии, куда его добавить."
              : "Сначала выберите стадии расчёта."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="add-dept-calc-department">Отдел</Label>
            <RelationSelect
              id="add-dept-calc-department"
              value={value}
              onChange={changeDepartment}
              loadOptions={loadOptions}
              placeholder="Выберите отдел"
              disabled={saving || stageIds.length === 0 || !departmentEntity}
              aria-label="Отдел"
            />
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label>Стадии</Label>
              {selectableStageIds.length > 1 ? (
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground"
                  disabled={saving}
                  onClick={() =>
                    setSelectedStageIds(
                      allSelectableChecked ? [] : [...selectableStageIds],
                    )
                  }
                >
                  {allSelectableChecked ? "Снять все" : "Выбрать все"}
                </button>
              ) : null}
            </div>
            <div className="max-h-52 overflow-y-auto rounded-lg border border-border">
              {stageIds.length === 0 ? (
                <p className="px-3 py-2 text-sm text-muted-foreground">
                  Нет выбранных стадий
                </p>
              ) : (
                stageIds.map((stageId) => {
                  const occupied = occupiedStages.has(stageId);
                  const checked =
                    occupied || selectedStageIds.includes(stageId);
                  const label = stageLabels.get(stageId)?.trim() || "Стадия";
                  return (
                    <label
                      key={stageId}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 border-b border-border/70 px-3 py-2 text-sm last:border-b-0",
                        occupied
                          ? "cursor-default text-muted-foreground"
                          : "hover:bg-muted/40",
                      )}
                    >
                      <input
                        type="checkbox"
                        className="size-3.5 accent-primary"
                        checked={checked}
                        disabled={saving || occupied}
                        onChange={(event) =>
                          toggleStage(stageId, event.target.checked)
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      {occupied ? (
                        <span className="shrink-0 text-xs">уже есть</span>
                      ) : null}
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            Отмена
          </Button>
          <Button
            type="button"
            disabled={
              saving ||
              stageIds.length === 0 ||
              selectedStageIds.filter((id) => !occupiedStages.has(id))
                .length === 0
            }
            onClick={() => void submit()}
          >
            {saving ? "Добавление…" : "Добавить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
