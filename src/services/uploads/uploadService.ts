import type {
  StoredUploadMetadata,
  UserUploadStorageSummary,
} from "../../types/platformMilestones";
import { apiFetch, parseApiErrorResponse } from "../apiClient";

export interface UploadProgressEvent {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Client-side Milestone 5 upload service supporting progress callbacks,
 * AbortSignal cancellation, and server-side magic-byte validation.
 */
export async function uploadValidatedFile(params: {
  file: File;
  kind?: "image" | "document" | "temp_upload";
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgressEvent) => void;
}): Promise<
  | { ok: true; file: StoredUploadMetadata; downloadUrl: string; summary: UserUploadStorageSummary }
  | { ok: false; error: string; cancelled?: boolean }
> {
  if (params.signal?.aborted) {
    return { ok: false, error: "Upload cancelled.", cancelled: true };
  }

  try {
    params.onProgress?.({ loadedBytes: 0, totalBytes: params.file.size, percent: 5 });
    const rawBuffer = await params.file.arrayBuffer();
    if (params.signal?.aborted) {
      return { ok: false, error: "Upload cancelled.", cancelled: true };
    }
    params.onProgress?.({
      loadedBytes: Math.floor(params.file.size * 0.4),
      totalBytes: params.file.size,
      percent: 40,
    });

    const base64Data = arrayBufferToBase64(rawBuffer);
    const res = await apiFetch("/api/uploads", {
      method: "POST",
      signal: params.signal,
      body: JSON.stringify({
        fileName: params.file.name,
        mimeType: params.file.type || "application/octet-stream",
        base64Data,
        kind: params.kind,
      }),
    });

    if (!res.ok) {
      const parsed = await parseApiErrorResponse(res, "File upload failed.");
      return { ok: false, error: parsed.message };
    }

    const data = (await res.json()) as {
      file: StoredUploadMetadata;
      downloadUrl: string;
      summary: UserUploadStorageSummary;
    };
    params.onProgress?.({
      loadedBytes: params.file.size,
      totalBytes: params.file.size,
      percent: 100,
    });
    return { ok: true, ...data };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, error: "Upload cancelled.", cancelled: true };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Upload failed due to a network error.",
    };
  }
}

export async function listMyUploads(): Promise<{
  files: StoredUploadMetadata[];
  summary: UserUploadStorageSummary | null;
}> {
  const res = await apiFetch("/api/uploads", { method: "GET" });
  if (!res.ok) return { files: [], summary: null };
  const data = (await res.json()) as {
    files?: StoredUploadMetadata[];
    summary?: UserUploadStorageSummary;
  };
  return {
    files: Array.isArray(data.files) ? data.files : [],
    summary: data.summary || null,
  };
}

export async function deleteMyUpload(fileId: string): Promise<boolean> {
  const res = await apiFetch(`/api/uploads/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
  });
  return res.ok;
}
