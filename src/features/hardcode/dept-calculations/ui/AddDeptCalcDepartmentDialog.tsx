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
import { addDepartmentToTkpStages } from "../lib/add-department-to-stages";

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
  const stageCount = collectTkpStageRootIds(groupsValue).length;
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
  const [saving, setSaving] = useState(false);

  async function submit() {
    const departmentId = parseEntityRelationIds(value)[0] ?? "";
    if (!departmentId) {
      toast.error("Выберите отдел");
      return;
    }
    setSaving(true);
    try {
      const result = await addDepartmentToTkpStages({
        parentEntity,
        parentRecord,
        departmentId,
        entities,
      });
      if (result.alreadyPresent) {
        toast.success("Этот отдел уже есть на всех стадиях");
      } else {
        toast.success("Отдел добавлен к каждой выбранной стадии");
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
            {stageCount > 0
              ? `Отдел появится в расчёте по каждой выбранной стадии (${stageCount}).`
              : "Сначала выберите стадии расчёта."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="add-dept-calc-department">Отдел</Label>
          <RelationSelect
            id="add-dept-calc-department"
            value={value}
            onChange={(next) =>
              setValue(
                serializeEntityRelationIds(parseEntityRelationIds(next)),
              )
            }
            loadOptions={loadOptions}
            placeholder="Выберите отдел"
            disabled={saving || stageCount === 0 || !departmentEntity}
            aria-label="Отдел"
          />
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
            disabled={saving || stageCount === 0}
            onClick={() => void submit()}
          >
            {saving ? "Добавление…" : "Добавить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
