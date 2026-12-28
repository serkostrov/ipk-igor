import {
  isSupabaseConfigured,
  supabase,
  supabaseAnonKey,
  supabaseUrl,
} from "@/shared/api/supabase";

export type FeedObjectUploadProgress = {
  loadedBytes: number;
  totalBytes: number;
};

function encodeStoragePath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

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
  return `Не удалось загрузить файл (HTTP ${status})`;
}

/** Upload a feed object and report byte progress. Fetch upload has no progress events. */
export async function uploadFeedObject(
  objectName: string,
  file: File,
  contentType: string,
  onProgress?: (progress: FeedObjectUploadProgress) => void,
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  const { data } = await supabase.auth.getSession();
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new Error("Нужна авторизация");

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `${supabaseUrl}/storage/v1/object/feed-files/${encodeStoragePath(objectName)}`,
    );
    xhr.setRequestHeader("Authorization", `Bearer ${accessToken}`);
    xhr.setRequestHeader("apikey", supabaseAnonKey);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (event) => {
      const totalBytes = event.lengthComputable ? event.total : file.size;
      onProgress?.({
        loadedBytes: event.loaded,
        totalBytes: totalBytes || file.size,
      });
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.({ loadedBytes: file.size, totalBytes: file.size });
        resolve();
        return;
      }
      reject(new Error(readStorageError(xhr.responseText, xhr.status)));
    };
    xhr.onerror = () => reject(new Error("Не удалось загрузить файл"));
    xhr.onabort = () => reject(new Error("Загрузка файла прервана"));
    xhr.send(file);
  });
}
