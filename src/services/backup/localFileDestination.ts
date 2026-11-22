import type { EncryptedBackupEnvelope } from "./types";

export function triggerLocalEncryptedDownload(
  fileName: string,
  envelope: EncryptedBackupEnvelope
): number {
  const json = JSON.stringify(envelope, null, 2);
  const byteSize = new TextEncoder().encode(json).length;

  if (typeof document !== "undefined" && typeof URL !== "undefined") {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return byteSize;
}

export async function parseEncryptedEnvelopeFile(
  file: File
): Promise<EncryptedBackupEnvelope> {
  const text = await file.text();
  try {
    return JSON.parse(text) as EncryptedBackupEnvelope;
  } catch {
    throw new Error("Selected file is not valid JSON.");
  }
}
