import { Upload, type DetailedError } from "tus-js-client";
import {
  isSupabaseConfigured,
  supabase,
  supabaseAnonKey,
  supabaseUrl,
} from "@/shared/api/supabase";
import { createAbortError, throwIfAborted } from "@/shared/lib/abort";

/** Supabase Storage requires 6 MB TUS chunks. */
const TUS_CHUNK_SIZE = 6 * 1024 * 1024;

export type StorageUploadProgress = {
  loadedBytes: number;
  totalBytes: number;
};

function readStorageError(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as {
      message?: string;
      error?: string;
    };
    const message = parsed.message || parsed.error;
    if (message) return message;
  } catch {
    // Storage may return a plain-text error.
  }
  return status > 0
    ? `Не удалось загрузить файл (HTTP ${status})`
    : "Не удалось загрузить файл";
}

function isDetailedError(error: unknown): error is DetailedError {
  return (
    error instanceof Error &&
    "originalResponse" in error &&
    "originalRequest" in error
  );
}

function toUploadError(error: unknown): Error {
  if (isDetailedError(error)) {
    const response = error.originalResponse;
    if (response) {
      return new Error(
        readStorageError(response.getBody(), response.getStatus()),
      );
    }
  }
  if (error instanceof Error && error.message.trim()) return error;
  return new Error("Не удалось загрузить файл");
}

async function getAccessToken(): Promise<string> {
  if (!supabase) throw new Error("Supabase is not configured");
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  let session = data.session;
  if (!session?.access_token) throw new Error("Нужна авторизация");

  const expiresAtMs = (session.expires_at ?? 0) * 1000;
  if (expiresAtMs - Date.now() < 60_000) {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.data.session?.access_token) {
      session = refreshed.data.session;
    }
  }
  return session.access_token;
}

/**
 * Upload a Storage object in 6 MB chunks.
 * A single POST of a large file is cut off by the proxy after 60 seconds.
 */
export async function uploadStorageObjectResumable(params: {
  bucket: string;
  objectName: string;
  file: Blob;
  contentType: string;
  upsert?: boolean;
  onProgress?: (progress: StorageUploadProgress) => void;
  signal?: AbortSignal;
}): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  throwIfAborted(params.signal);

  const totalBytes = params.file.size;
  params.onProgress?.({ loadedBytes: 0, totalBytes });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      params.signal?.removeEventListener("abort", onAbort);
      callback();
    };

    const upload = new Upload(params.file, {
      endpoint: `${supabaseUrl}/storage/v1/upload/resumable`,
      retryDelays: [0, 3000, 5000, 10000, 20000],
      headers: {
        apikey: supabaseAnonKey,
        "x-upsert": params.upsert ? "true" : "false",
      },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      chunkSize: TUS_CHUNK_SIZE,
      metadata: {
        bucketName: params.bucket,
        objectName: params.objectName,
        contentType: params.contentType || "application/octet-stream",
        cacheControl: "3600",
      },
      fingerprint: async () =>
        `ipk-storage:${params.bucket}:${params.objectName}:${totalBytes}`,
      onBeforeRequest: async (request) => {
        const accessToken = await getAccessToken();
        request.setHeader("Authorization", `Bearer ${accessToken}`);
        request.setHeader("apikey", supabaseAnonKey);
      },
      onProgress: (loadedBytes, bytesTotal) => {
        params.onProgress?.({
          loadedBytes,
          totalBytes: bytesTotal || totalBytes,
        });
      },
      onError: (error) => settle(() => reject(toUploadError(error))),
      onSuccess: () => {
        params.onProgress?.({ loadedBytes: totalBytes, totalBytes });
        settle(() => resolve());
      },
    });

    const onAbort = () => {
      // tus.abort() does not invoke onError. Unlock the caller immediately and
      // terminate the incomplete upload in the background.
      void upload.abort(true).catch(() => undefined);
      settle(() => reject(createAbortError()));
    };

    if (params.signal?.aborted) {
      onAbort();
      return;
    }
    params.signal?.addEventListener("abort", onAbort, { once: true });

    void upload
      .findPreviousUploads()
      .then((previousUploads) => {
        if (settled || params.signal?.aborted) {
          onAbort();
          return;
        }
        if (previousUploads[0]) {
          upload.resumeFromPreviousUpload(previousUploads[0]);
        }
        upload.start();
      })
      .catch((error: unknown) => settle(() => reject(toUploadError(error))));
  });
}
