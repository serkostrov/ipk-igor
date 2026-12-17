import { useCallback, useEffect, useState } from "react";
import {
  fetchMailAccounts,
  fetchMailThread,
  fetchMailThreads,
} from "../api/mail-api";
import type {
  MailAccount,
  MailAttachment,
  MailCrmLink,
  MailFolder,
  MailMessage,
  MailThread,
} from "../model/types";

type LoadStatus = "loading" | "ready" | "error";

export function useMailAccounts() {
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    fetchMailAccounts()
      .then((rows) => {
        if (cancelled) return;
        setAccounts(rows);
        setStatus("ready");
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setStatus("error");
        setError(
          reason instanceof Error
            ? reason.message
            : "Не удалось загрузить ящики",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  return { accounts, status, error, reload };
}

export function useMailThreads(
  accountId: string | null,
  folder: MailFolder,
  reloadKey: number,
) {
  const [state, setState] = useState<{
    key: string;
    threads: MailThread[];
    status: "ready" | "error";
    error: string | null;
  } | null>(null);
  const key = accountId ? `${accountId}:${folder}:${reloadKey}` : "";

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const requestKey = `${accountId}:${folder}:${reloadKey}`;
    fetchMailThreads(accountId, folder)
      .then((threads) => {
        if (cancelled) return;
        setState({ key: requestKey, threads, status: "ready", error: null });
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setState({
          key: requestKey,
          threads: [],
          status: "error",
          error:
            reason instanceof Error
              ? reason.message
              : "Не удалось загрузить письма",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, folder, reloadKey]);

  if (!accountId || !state || state.key !== key) {
    return {
      threads: [] as MailThread[],
      status: (accountId ? "loading" : "ready") as LoadStatus,
      error: null,
    };
  }
  return { threads: state.threads, status: state.status, error: state.error };
}

export function useMailThread(threadId: string | null, reloadKey: number) {
  const [state, setState] = useState<{
    key: string;
    messages: MailMessage[];
    attachments: MailAttachment[];
    links: MailCrmLink[];
    status: "ready" | "error";
    error: string | null;
  } | null>(null);
  const key = threadId ? `${threadId}:${reloadKey}` : "";

  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    const requestKey = `${threadId}:${reloadKey}`;
    fetchMailThread(threadId)
      .then((bundle) => {
        if (cancelled) return;
        setState({
          key: requestKey,
          messages: bundle.messages,
          attachments: bundle.attachments,
          links: bundle.links,
          status: "ready",
          error: null,
        });
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setState({
          key: requestKey,
          messages: [],
          attachments: [],
          links: [],
          status: "error",
          error:
            reason instanceof Error
              ? reason.message
              : "Не удалось открыть письмо",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [threadId, reloadKey]);

  if (!threadId || !state || state.key !== key) {
    return {
      messages: [] as MailMessage[],
      attachments: [] as MailAttachment[],
      links: [] as MailCrmLink[],
      status: (threadId ? "loading" : "ready") as LoadStatus,
      error: null,
    };
  }
  return {
    messages: state.messages,
    attachments: state.attachments,
    links: state.links,
    status: state.status,
    error: state.error,
  };
}
