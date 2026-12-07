/**
 * «Перевод между кошельками»: creates or changes two linked operations
 * (withdrawal + receipt) in one server call. The dialog collects the details
 * both operations share; their field values are prepared the way the record
 * form would save them, and the stored records land in the local store.
 * The wallets, the articles and the safes of its pickers are read on the
 * server as the user searches — no catalog is passed in. A wallet that keeps
 * safes asks its leg of the transfer for the safe the money sits in.
 */

import { useCallback, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import {
  appendEntityRecord,
  getCurrentUserRecordId,
  getEntityValueContext,
  isEntityNameField,
  RelationSelect,
  useEntityConfig,
  type Entity,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { toProjectIsoDate } from "@/shared/lib/datetime";
import { getErrorMessage } from "@/shared/lib/error-message";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Loader } from "@/shared/ui/loader";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import type { DdsOperationsConfig } from "../../finance-dashboards/model/dds-settings";
import {
  fetchDdsArticleOptions,
  fetchDdsSafeOptions,
  fetchDdsTransfer,
  fetchDdsWalletOptions,
  saveDdsTransfer,
} from "../api/registry-api";
import { ddsOperationFields } from "../model/operation-values";
import {
  buildTransferLegs,
  transferDefaultName,
  transferDraftFromStored,
  transferDraftIssue,
  type DdsTransferDraft,
  type TransferDraftIssue,
} from "../model/transfer";
import type {
  DdsPickerWalletOption,
  DdsRegistryArticleOption,
  DdsTransferRecord,
} from "../model/types";
import { DialogField } from "./DialogField";

const ISSUE_MESSAGE: Record<TransferDraftIssue, string> = {
  wallets: "Выберите два разных кошелька",
  amount: "Укажите сумму перевода больше нуля",
  date: "Укажите дату перевода",
  article: "Выберите статью перевода",
  safe: "У одного из кошельков есть сейфы — выберите сейф перевода",
};

/** A new transfer: today, the first two wallets, the first transfer article. */
function newTransferDraft(
  wallets: readonly DdsPickerWalletOption[],
  articles: readonly DdsRegistryArticleOption[],
): DdsTransferDraft {
  const from = wallets[0];
  const to = wallets.find((wallet) => wallet.id !== from?.id);
  return {
    date: toProjectIsoDate(),
    amount: "",
    fromWalletId: from?.id ?? "",
    toWalletId: to?.id ?? "",
    fromSafeId: "",
    toSafeId: "",
    articleId: articles[0]?.id ?? "",
    name: "",
    purpose: "",
  };
}

/** The wallets known so far with the ones just read: the latest title of each. */
function withLatest<T extends { id: string }>(
  known: readonly T[],
  read: readonly T[],
): T[] {
  const fresh = new Set(read.map((option) => option.id));
  return [...known.filter((option) => !fresh.has(option.id)), ...read];
}

/** The safe of one leg: its picker reads the safes of the leg's wallet. */
function LegSafeField({
  label,
  walletId,
  value,
  onChange,
  loadSafes,
}: {
  label: string;
  walletId: string;
  value: string;
  onChange: (safeId: string) => void;
  loadSafes: (
    walletId: string,
  ) => (
    search: string,
    ids: readonly string[],
  ) => Promise<Array<{ id: string; label: string }>>;
}) {
  // Stable for a wallet: a new loader would read the list again.
  const loadOptions = useMemo(() => loadSafes(walletId), [loadSafes, walletId]);
  return (
    <DialogField label={label}>
      <RelationSelect
        loadOptions={loadOptions}
        value={value}
        onChange={onChange}
        placeholder="Не выбран"
        aria-label={label}
      />
    </DialogField>
  );
}

function TransferFormBody({
  entity,
  operations,
  linkId,
  stored,
  wallets: firstWallets,
  transferArticles,
  onOpenChange,
  onSaved,
}: {
  entity: Entity;
  operations: DdsOperationsConfig;
  linkId: string | null;
  stored: DdsTransferRecord | null;
  /** The first wallets by name — a new transfer starts from them. */
  wallets: readonly DdsPickerWalletOption[];
  /** The transfer articles by name. */
  transferArticles: readonly DdsRegistryArticleOption[];
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const { entities } = useEntityConfig();
  const fields = useMemo(() => ddsOperationFields(operations), [operations]);
  const ctx = useMemo(
    () => getEntityValueContext(entities, getCurrentUserRecordId()),
    [entities],
  );
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const [draft, setDraft] = useState<DdsTransferDraft>(() =>
    stored
      ? transferDraftFromStored({
          record: stored,
          fields,
          nameFieldId: nameField?.id ?? null,
        })
      : newTransferDraft(firstWallets, transferArticles),
  );
  /** False until the user types a title — until then it follows the wallets. */
  const [nameTyped, setNameTyped] = useState(Boolean(stored));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The pickers read on the server as the user searches. The wallets read
  // stay here too: a leg goes together with its wallet's legal entity.
  const viewer = useMemo(() => ({ userId: getCurrentUserRecordId() }), []);
  const [wallets, setWallets] = useState(firstWallets);
  const walletLoader = useCallback(
    async (search: string, ids: readonly string[]) => {
      const options = await fetchDdsWalletOptions(viewer, { search, ids });
      setWallets((known) => withLatest(known, options));
      return options.map((wallet) => ({ id: wallet.id, label: wallet.name }));
    },
    [viewer],
  );
  // The safes of one wallet — the picker of that leg's safe reads them.
  const loadSafes = useCallback(
    (walletId: string) => async (search: string, ids: readonly string[]) => {
      const safes = await fetchDdsSafeOptions(viewer, {
        search,
        ids,
        walletId,
      });
      return safes.map((safe) => ({ id: safe.id, label: safe.name }));
    },
    [viewer],
  );
  const keepsSafes = (walletId: string) =>
    wallets.some((wallet) => wallet.id === walletId && wallet.keepsSafes);
  const fromKeepsSafes = keepsSafes(draft.fromWalletId);
  const toKeepsSafes = keepsSafes(draft.toWalletId);
  const articleLoader = useCallback(
    async (search: string, ids: readonly string[]) => {
      const articles = await fetchDdsArticleOptions(viewer, {
        search,
        ids,
        transfersOnly: true,
      });
      return articles.map((article) => ({
        id: article.id,
        label: article.name,
      }));
    },
    [viewer],
  );

  const patch = (next: Partial<DdsTransferDraft>) =>
    setDraft((prev) => ({ ...prev, ...next }));
  const walletName = (walletId: string) =>
    wallets.find((wallet) => wallet.id === walletId)?.name ?? "";
  const name = nameTyped
    ? draft.name
    : transferDefaultName(
        walletName(draft.fromWalletId),
        walletName(draft.toWalletId),
      );
  const hasPair = firstWallets.some(
    (wallet) => wallet.id !== firstWallets[0]?.id && wallet.id,
  );

  async function handleSave() {
    const issue = transferDraftIssue(draft, keepsSafes);
    if (issue) {
      setError(ISSUE_MESSAGE[issue]);
      return;
    }
    const legs = buildTransferLegs({
      entity,
      ctx,
      fields,
      wallets,
      movementOptions: operations,
      draft: { ...draft, name },
      stored,
      currentUserRecordId: getCurrentUserRecordId(),
    });
    setSaving(true);
    setError(null);
    try {
      const result = await saveDdsTransfer(
        { userId: getCurrentUserRecordId() },
        { linkId, expense: legs.expense, income: legs.income },
      );
      // The server stored both operations — reflect them before anything else.
      for (const record of result.records) {
        appendEntityRecord(entity.id, record);
      }
      toast.success(linkId ? "Перевод изменён" : "Перевод создан");
      onSaved?.();
      onOpenChange(false);
    } catch (saveError) {
      setError(getErrorMessage(saveError, "Не удалось сохранить перевод"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {stored ? "Изменить перевод" : "Перевод между кошельками"}
        </DialogTitle>
        <DialogDescription>
          Две операции — списание с одного кошелька и зачисление на другой.
          Перевод виден тем, у кого есть доступ к обоим кошелькам.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
          <DialogField label="С кошелька">
            <RelationSelect
              loadOptions={walletLoader}
              value={draft.fromWalletId}
              // Another wallet keeps other safes, or none.
              onChange={(fromWalletId) =>
                patch({ fromWalletId, fromSafeId: "" })
              }
              placeholder="Не выбран"
              aria-label="Кошелёк списания"
            />
          </DialogField>
          <ArrowRight
            className="mb-2.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <DialogField label="На кошелёк">
            <RelationSelect
              loadOptions={walletLoader}
              value={draft.toWalletId}
              onChange={(toWalletId) => patch({ toWalletId, toSafeId: "" })}
              placeholder="Не выбран"
              aria-label="Кошелёк зачисления"
            />
          </DialogField>
        </div>
        {fields.safe && (fromKeepsSafes || toKeepsSafes) ? (
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2">
            {fromKeepsSafes ? (
              <LegSafeField
                label="Сейф списания"
                walletId={draft.fromWalletId}
                value={draft.fromSafeId}
                onChange={(fromSafeId) => patch({ fromSafeId })}
                loadSafes={loadSafes}
              />
            ) : (
              <div />
            )}
            {/* The place of the arrow: the safes stay under their wallets. */}
            <span className="size-4" aria-hidden />
            {toKeepsSafes ? (
              <LegSafeField
                label="Сейф зачисления"
                walletId={draft.toWalletId}
                value={draft.toSafeId}
                onChange={(toSafeId) => patch({ toSafeId })}
                loadSafes={loadSafes}
              />
            ) : (
              <div />
            )}
          </div>
        ) : null}
        {!hasPair ? (
          <p className="text-xs text-muted-foreground">
            Для перевода нужны два кошелька, доступных вам.
          </p>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <DialogField label="Дата" htmlFor="dds-transfer-date">
            <DatePicker
              id="dds-transfer-date"
              value={draft.date}
              onChange={(date) => patch({ date })}
              aria-label="Дата перевода"
            />
          </DialogField>
          <DialogField label="Сумма" htmlFor="dds-transfer-amount">
            <Input
              id="dds-transfer-amount"
              inputMode="decimal"
              value={draft.amount}
              placeholder="0,00"
              onChange={(event) => patch({ amount: event.target.value })}
              autoFocus
            />
          </DialogField>
        </div>

        {transferArticles.length > 0 ? (
          <DialogField label="Статья">
            <RelationSelect
              loadOptions={articleLoader}
              value={draft.articleId}
              onChange={(articleId) => patch({ articleId })}
              placeholder="Не выбрана"
              aria-label="Статья перевода"
            />
          </DialogField>
        ) : null}

        {nameField ? (
          <DialogField label="Название" htmlFor="dds-transfer-name">
            <Input
              id="dds-transfer-name"
              value={name}
              placeholder="Название операции"
              onChange={(event) => {
                setNameTyped(event.target.value.trim().length > 0);
                patch({ name: event.target.value });
              }}
            />
          </DialogField>
        ) : null}

        {fields.purpose ? (
          <DialogField
            label="Назначение платежа"
            htmlFor="dds-transfer-purpose"
          >
            <Input
              id="dds-transfer-purpose"
              value={draft.purpose}
              onChange={(event) => patch({ purpose: event.target.value })}
            />
          </DialogField>
        ) : null}
      </div>

      {error ? <p className="text-xs text-destructive">{error}</p> : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() => onOpenChange(false)}
        >
          Отмена
        </Button>
        <Button
          type="button"
          disabled={saving || !hasPair}
          onClick={() => void handleSave()}
        >
          {saving ? "Сохранение…" : stored ? "Сохранить" : "Перевести"}
        </Button>
      </DialogFooter>
    </>
  );
}

export type TransferDialogProps = {
  entity: Entity;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The transfer to change; null — a new one. */
  linkId: string | null;
  onSaved?: () => void;
};

export function TransferDialog({
  entity,
  open,
  onOpenChange,
  linkId,
  onSaved,
}: TransferDialogProps) {
  const settingsQuery = useAsyncValue(loadDdsSettings, []);
  const storedQuery = useAsyncValue(
    () =>
      linkId
        ? fetchDdsTransfer({ userId: getCurrentUserRecordId() }, linkId)
        : Promise.resolve(null),
    [linkId],
  );
  // The first wallets and transfer articles by name: a new transfer starts
  // from them. The rest come as the user searches.
  const optionsQuery = useAsyncValue(async () => {
    const viewer = { userId: getCurrentUserRecordId() };
    const input = { search: null, ids: [] as string[] };
    const [wallets, articles] = await Promise.all([
      fetchDdsWalletOptions(viewer, input),
      fetchDdsArticleOptions(viewer, { ...input, transfersOnly: true }),
    ]);
    return { wallets, articles };
  }, []);
  if (settingsQuery.status === "error") throw settingsQuery.error;
  if (storedQuery.status === "error") throw storedQuery.error;
  if (optionsQuery.status === "error") throw optionsQuery.error;

  const settings =
    settingsQuery.status === "ready" ? settingsQuery.value : null;
  const stored = storedQuery.status === "ready" ? storedQuery.value : null;
  const ready =
    settings != null &&
    storedQuery.status === "ready" &&
    optionsQuery.status === "ready" &&
    (!linkId || stored != null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {ready && optionsQuery.status === "ready" ? (
          <TransferFormBody
            key={linkId ?? "new"}
            entity={entity}
            operations={settings.operations}
            linkId={linkId}
            stored={stored}
            wallets={optionsQuery.value.wallets}
            transferArticles={optionsQuery.value.articles}
            onOpenChange={onOpenChange}
            onSaved={onSaved}
          />
        ) : (
          <Loader block label="Загрузка…" />
        )}
      </DialogContent>
    </Dialog>
  );
}
