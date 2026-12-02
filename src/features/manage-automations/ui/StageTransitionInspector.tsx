import { useState } from "react";
import { ArrowRight, CircleCheck, GitBranch, Plus, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  createAutomationStageTransitionBranch,
  createAutomationStageTransitionId,
  emptyAutomationConditions,
  getStageTransitionPrimaryToOptionId,
  type AutomationStageTransition,
  type AutomationStageTransitionBranch,
} from "@/entities/automation";
import type { Entity } from "@/entities/entity";
import { pluralRu } from "@/shared/lib/plural";
import { ConditionGroupBuilder } from "./ConditionGroupBuilder";

type StageOption = {
  id: string;
  name: string;
  color?: string;
  final?: boolean;
};

type StageTransitionInspectorProps = {
  fromStage: StageOption;
  /** Initial «тогда» target (defaults to next stage when opening a blank rule). */
  toStage: StageOption;
  stages: StageOption[];
  entity: Entity;
  value: AutomationStageTransition | null;
  onSave: (transition: AutomationStageTransition) => void;
  onClear: () => void;
  onClose: () => void;
};

function StageSelectValue({
  stage,
  fallback,
}: {
  stage?: StageOption;
  fallback: string;
}) {
  if (!stage) return fallback;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: stage.color || "var(--muted-foreground)" }}
      />
      <span className="truncate">{stage.name}</span>
    </span>
  );
}

function normalizeTransition(
  draft: AutomationStageTransition,
  fromOptionId: string,
): AutomationStageTransition | null {
  const primaryTo = getStageTransitionPrimaryToOptionId(draft);
  if (!primaryTo || primaryTo === fromOptionId) return null;

  const seen = new Set<string>();
  const branches: AutomationStageTransitionBranch[] = [];
  for (const branch of draft.branches) {
    const toOptionId = branch.toOptionId.trim();
    if (!toOptionId || toOptionId === fromOptionId) continue;
    if (seen.has(toOptionId)) continue;
    seen.add(toOptionId);
    branches.push({
      ...branch,
      toOptionId,
      label: branch.label.trim() || "Если",
      conditions: branch.conditions,
    });
  }
  if (branches.length === 0) return null;

  const primaryHasConditions = branches[0].conditions.rules.length > 0;
  const hasExtraBranches = branches.length > 1;
  let elseOptionId = draft.elseOptionId.trim();
  if (
    (!primaryHasConditions && !hasExtraBranches) ||
    elseOptionId === fromOptionId ||
    seen.has(elseOptionId)
  ) {
    elseOptionId = "";
  }

  return {
    ...draft,
    fromOptionId,
    branches,
    elseOptionId,
  };
}

/** Terminal list option — no further stage-map (BPMN end). */
export function FinalStageInspector({
  stage,
  orphanCount,
  onClearOrphans,
  onClose,
}: {
  stage: StageOption;
  orphanCount: number;
  onClearOrphans: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  async function handleClear() {
    if (busy || orphanCount === 0) return;
    setBusy(true);
    try {
      await onClearOrphans();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-400">
              <CircleCheck className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">Завершающая стадия</h3>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {stage.name}
              </p>
            </div>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={onClose}
        >
          Закрыть
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto pt-4">
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2.5">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Вариант списка помечен как «Завершающий» — это конец процесса.
            Исходящие переходы на другие стадии не нужны и не настраиваются. На
            эту стадию по-прежнему можно приходить.
          </p>
        </div>

        {orphanCount > 0 ? (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2.5">
            <p className="text-[11px] leading-relaxed text-amber-900/90 dark:text-amber-200/90">
              Осталось {orphanCount}{" "}
              {pluralRu(
                orphanCount,
                "исходящее правило",
                "исходящих правила",
                "исходящих правил",
              )}
              , настроенных до включения «Завершающий». Их можно убрать — на
              карте они уже не отображаются.
            </p>
          </div>
        ) : (
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Исходящих переходов нет. Чтобы снова вести запись дальше, снимите
            «Завершающий» в настройках поля списка.
          </p>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border pt-3">
        {orphanCount > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive"
            disabled={busy}
            onClick={() => void handleClear()}
          >
            <Trash2 className="size-3.5" />
            Убрать исходящие
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </div>
  );
}

export function StageTransitionInspector({
  fromStage,
  toStage,
  stages,
  entity,
  value,
  onSave,
  onClear,
  onClose,
}: StageTransitionInspectorProps) {
  const [draft, setDraft] = useState<AutomationStageTransition>(
    () =>
      value ?? {
        id: createAutomationStageTransitionId(),
        fromOptionId: fromStage.id,
        branches: [createAutomationStageTransitionBranch(toStage.id)],
        elseOptionId: "",
      },
  );

  const primaryTo = getStageTransitionPrimaryToOptionId(draft);
  const thenStage = stages.find((stage) => stage.id === primaryTo) ?? toStage;
  const hasBranchConditions = draft.branches.some(
    (branch) => branch.conditions.rules.length > 0,
  );
  const hasExtraBranches = draft.branches.length > 1;
  const showElse = hasBranchConditions || hasExtraBranches;
  const takenTargets = new Set(
    draft.branches
      .map((branch) => branch.toOptionId.trim())
      .filter((id) => id.length > 0),
  );

  function commitDraft(
    updater: (prev: AutomationStageTransition) => AutomationStageTransition,
  ) {
    setDraft((prev) => {
      const next = updater(prev);
      const normalized = normalizeTransition(next, fromStage.id);
      if (normalized) {
        queueMicrotask(() => onSave(normalized));
      }
      return next;
    });
  }

  function patchBranch(
    index: number,
    patch: Partial<AutomationStageTransitionBranch>,
  ) {
    commitDraft((prev) => ({
      ...prev,
      branches: prev.branches.map((branch, i) =>
        i === index ? { ...branch, ...patch } : branch,
      ),
    }));
  }

  function addElseIfBranch() {
    const candidates = stages.filter(
      (stage) => stage.id !== fromStage.id && !takenTargets.has(stage.id),
    );
    const fallback =
      candidates.find((stage) => stage.id !== draft.elseOptionId)?.id ??
      candidates[0]?.id ??
      "";
    if (!fallback) return;
    commitDraft((prev) => ({
      ...prev,
      branches: [
        ...prev.branches,
        createAutomationStageTransitionBranch(
          fallback,
          emptyAutomationConditions(),
          "Если",
        ),
      ],
    }));
  }

  function stageOptionsForBranch(index: number) {
    const current = draft.branches[index]?.toOptionId;
    return stages.filter((stage) => {
      if (stage.id === fromStage.id) return false;
      if (stage.id === current) return true;
      if (takenTargets.has(stage.id)) return false;
      if (stage.id === draft.elseOptionId) return false;
      return true;
    });
  }

  const elseStages = stages.filter(
    (stage) => stage.id !== fromStage.id && !takenTargets.has(stage.id),
  );
  const elseStage = stages.find((stage) => stage.id === draft.elseOptionId);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <GitBranch className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">Переход дальше</h3>
              <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground/80">
                  {fromStage.name}
                </span>
                <ArrowRight className="size-3 shrink-0 opacity-60" />
                <span className="truncate font-medium text-foreground/80">
                  {thenStage.name}
                </span>
              </p>
            </div>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={onClose}
        >
          Закрыть
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto pt-4">
        <div className="rounded-lg border border-border/70 bg-muted/15 px-3 py-2.5">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {showElse
              ? `Ветки проверяются сверху вниз. Первая подходящая ведёт запись дальше; если ничего не подошло — «иначе» или запрет.`
              : `Переход с «${fromStage.name}» на «${thenStage.name}» без проверки условий — всегда разрешён.`}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">Ветки</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7"
            onClick={addElseIfBranch}
            disabled={
              stages.filter(
                (stage) =>
                  stage.id !== fromStage.id &&
                  !takenTargets.has(stage.id) &&
                  stage.id !== draft.elseOptionId,
              ).length === 0
            }
          >
            <Plus className="size-3.5" />
            Иначе если
          </Button>
        </div>

        <ul className="flex flex-col gap-2.5">
          {draft.branches.map((branch, index) => {
            const branchStage = stages.find(
              (stage) => stage.id === branch.toOptionId,
            );
            const hasRules = branch.conditions.rules.length > 0;
            const options = stageOptionsForBranch(index);

            return (
              <li
                key={branch.id}
                className="rounded-lg border border-border/60 bg-muted/10 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="inline-flex h-6 shrink-0 items-center rounded-md bg-emerald-500/12 px-2 text-[11px] font-semibold tracking-wide text-emerald-700 uppercase dark:text-emerald-400">
                      {index === 0 ? "Если" : `Иначе если ${index}`}
                    </span>
                    {index > 0 ? (
                      <Input
                        value={branch.label === "Если" ? "" : branch.label}
                        placeholder="Название ветки"
                        className="h-7 max-w-[10rem] text-xs"
                        onChange={(event) =>
                          patchBranch(index, {
                            label: event.target.value.trim() || "Если",
                          })
                        }
                      />
                    ) : null}
                  </div>
                  {index > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      aria-label="Удалить ветку"
                      onClick={() =>
                        commitDraft((prev) => ({
                          ...prev,
                          branches: prev.branches.filter((_, i) => i !== index),
                        }))
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>

                <div className="mt-3 flex flex-col gap-1.5">
                  <Label className="text-xs font-medium text-muted-foreground">
                    Условие
                  </Label>
                  <ConditionGroupBuilder
                    entity={entity}
                    allowNone={index === 0 && draft.branches.length === 1}
                    value={branch.conditions}
                    onChange={(conditions) =>
                      patchBranch(index, {
                        conditions,
                      })
                    }
                  />
                  {!hasRules ? (
                    <p className="text-[11px] text-amber-700 dark:text-amber-400">
                      {index === 0 && draft.branches.length === 1
                        ? "Без условий переход всегда разрешён"
                        : "Без условия ветка сработает всегда"}
                    </p>
                  ) : null}
                </div>

                <div className="mt-3 flex flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="size-1.5 rounded-full bg-emerald-500"
                      aria-hidden
                    />
                    <Label className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      Тогда
                    </Label>
                  </div>
                  <Select
                    value={branch.toOptionId}
                    onValueChange={(next) => {
                      if (next == null) return;
                      const value = String(next);
                      commitDraft((prev) => ({
                        ...prev,
                        branches: prev.branches.map((item, i) =>
                          i === index ? { ...item, toOptionId: value } : item,
                        ),
                        elseOptionId:
                          prev.elseOptionId === value ? "" : prev.elseOptionId,
                      }));
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue>
                        <StageSelectValue
                          stage={branchStage}
                          fallback="Выберите стадию"
                        />
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {options.map((stage) => (
                        <SelectItem key={stage.id} value={stage.id}>
                          <StageSelectValue
                            stage={stage}
                            fallback={stage.name}
                          />
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </li>
            );
          })}

          {showElse ? (
            <li className="rounded-lg border border-border/70 bg-muted/10 p-3">
              <div className="flex items-center gap-1.5">
                <span
                  className="size-1.5 rounded-full bg-amber-500"
                  aria-hidden
                />
                <span className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  Иначе
                </span>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                Если ничего выше не подошло
              </p>
              <div className="mt-3 flex flex-col gap-1.5">
                <Select
                  value={draft.elseOptionId || "__block__"}
                  onValueChange={(next) => {
                    if (next == null) return;
                    const value = String(next);
                    commitDraft((prev) => ({
                      ...prev,
                      elseOptionId: value === "__block__" ? "" : value,
                    }));
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue>
                      {draft.elseOptionId ? (
                        <StageSelectValue
                          stage={elseStage}
                          fallback="Другая стадия"
                        />
                      ) : (
                        "Запретить переход"
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__block__">Запретить переход</SelectItem>
                    {elseStages.map((stage) => (
                      <SelectItem key={stage.id} value={stage.id}>
                        <StageSelectValue stage={stage} fallback={stage.name} />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[10px] leading-snug text-muted-foreground">
                  {draft.elseOptionId
                    ? "Запись будет перенаправлена на выбранную стадию"
                    : "Пользователь останется на текущей стадии"}
                </p>
              </div>
            </li>
          ) : null}
        </ul>
      </div>

      {value ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            onClick={onClear}
          >
            <Trash2 className="size-3.5" />
            Убрать правило
          </Button>
        </div>
      ) : null}
    </div>
  );
}
