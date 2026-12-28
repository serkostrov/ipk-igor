import { uploadStorageObjectResumable } from "@/shared/api/storage-resumable-upload";

export type FeedObjectUploadProgress = {
  loadedBytes: number;
  totalBytes: number;
};

/** Upload a feed object and report byte progress. */
export async function uploadFeedObject(
  objectName: string,
  file: File,
  contentType: string,
  onProgress?: (progress: FeedObjectUploadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  await uploadStorageObjectResumable({
    bucket: "feed-files",
    objectName,
    file,
    contentType,
    upsert: false,
    onProgress,
    signal,
  });
}
