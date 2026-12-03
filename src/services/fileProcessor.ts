import type { ChatAttachment } from "../types/jarvis";

const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024; // 8 MB raw file input cap
const MAX_IMAGE_BASE64_BYTES = 2_200_000; // ~2.2 MB safe encoded base64 cap per image
const MAX_PDF_BYTES = 4 * 1024 * 1024; // 4 MB inline PDF cap
const MAX_TEXT_DOC_BYTES = 256 * 1024; // 256 KB raw text read
const MAX_TEXT_CHARS = 18000;
const MAX_IMAGE_DIMENSION = 1280;

export const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "ts",
  "tsx",
  "js",
  "jsx",
  "py",
  "kt",
  "java",
  "xml",
  "yaml",
  "yml",
  "html",
  "css",
  "log",
]);

export function normalizeImageMimeType(rawMime?: string): "image/png" | "image/jpeg" | "image/webp" | null {
  const lower = (rawMime || "").trim().toLowerCase().split(";")[0].trim();
  if (lower === "image/png") return "image/png";
  if (lower === "image/jpeg" || lower === "image/jpg") return "image/jpeg";
  if (lower === "image/webp") return "image/webp";
  return null;
}

export function extractDataUrlParts(dataUrl: string): {
  mimeType: string | null;
  base64Data: string;
} {
  const trimmed = dataUrl.trim();
  if (!trimmed.startsWith("data:")) {
    return { mimeType: null, base64Data: trimmed };
  }
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx === -1) {
    return { mimeType: null, base64Data: "" };
  }
  const header = trimmed.slice(5, commaIdx);
  const mimeType = header.split(";")[0].trim().toLowerCase() || null;
  return {
    mimeType,
    base64Data: trimmed.slice(commaIdx + 1).trim(),
  };
}

export function validateBase64ImageIntegrity(
  rawBase64: string,
  declaredMime?: string
): {
  valid: boolean;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  base64Data: string;
  byteSize: number;
  reason?: string;
} {
  const cleanBase64 = rawBase64.replace(/\s+/g, "");
  if (!cleanBase64 || cleanBase64.length < 16) {
    return {
      valid: false,
      mimeType: "image/png",
      base64Data: "",
      byteSize: 0,
      reason: "Image payload is empty or truncated.",
    };
  }

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
    return {
      valid: false,
      mimeType: "image/png",
      base64Data: "",
      byteSize: 0,
      reason: "Image payload contains invalid base64 characters.",
    };
  }

  const normalizedDeclared = normalizeImageMimeType(declaredMime);
  if (declaredMime && !normalizedDeclared) {
    return {
      valid: false,
      mimeType: "image/png",
      base64Data: "",
      byteSize: 0,
      reason: `Unsupported image MIME type "${declaredMime}". Supported formats are PNG, JPEG, and WebP.`,
    };
  }

  // Decode first 16 bytes cleanly to verify image magic header & estimate size
  let headerBytes: Uint8Array;
  try {
    const sample = cleanBase64.slice(0, 24);
    const padLen = (4 - (sample.length % 4)) % 4;
    const padded = sample + "=".repeat(padLen);
    if (typeof atob === "function") {
      const bin = atob(padded);
      headerBytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        headerBytes[i] = bin.charCodeAt(i);
      }
    } else {
      const buf = Buffer.from(cleanBase64.slice(0, 32), "base64");
      headerBytes = new Uint8Array(buf);
    }
  } catch {
    return {
      valid: false,
      mimeType: normalizedDeclared || "image/png",
      base64Data: "",
      byteSize: 0,
      reason: "Image payload could not be decoded as valid base64.",
    };
  }

  let detectedMime: "image/png" | "image/jpeg" | "image/webp" | null = null;
  if (
    headerBytes.length >= 8 &&
    headerBytes[0] === 0x89 &&
    headerBytes[1] === 0x50 &&
    headerBytes[2] === 0x4e &&
    headerBytes[3] === 0x47
  ) {
    detectedMime = "image/png";
  } else if (
    headerBytes.length >= 3 &&
    headerBytes[0] === 0xff &&
    headerBytes[1] === 0xd8 &&
    headerBytes[2] === 0xff
  ) {
    detectedMime = "image/jpeg";
  } else if (
    headerBytes.length >= 12 &&
    headerBytes[0] === 0x52 &&
    headerBytes[1] === 0x49 &&
    headerBytes[2] === 0x46 &&
    headerBytes[3] === 0x46 &&
    headerBytes[8] === 0x57 &&
    headerBytes[9] === 0x45 &&
    headerBytes[10] === 0x42 &&
    headerBytes[11] === 0x50
  ) {
    detectedMime = "image/webp";
  }

  const padding = cleanBase64.endsWith("==")
    ? 2
    : cleanBase64.endsWith("=")
      ? 1
      : 0;
  const byteSize = Math.max(0, Math.floor((cleanBase64.length * 3) / 4) - padding);

  if (!detectedMime) {
    return {
      valid: false,
      mimeType: normalizedDeclared || "image/png",
      base64Data: "",
      byteSize,
      reason: "Decoded bytes do not match a valid PNG, JPEG, or WebP image signature.",
    };
  }

  return {
    valid: true,
    mimeType: detectedMime || normalizedDeclared || "image/png",
    base64Data: cleanBase64,
    byteSize,
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}.`));
    reader.readAsText(file);
  });
}

async function downscaleImageDataUrl(
  dataUrl: string,
  fallbackMime: string
): Promise<{
  base64Data: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  previewDataUrl: string;
}> {
  const preferredMime = normalizeImageMimeType(fallbackMime) || "image/jpeg";

  if (typeof document === "undefined" || typeof Image === "undefined") {
    const { base64Data } = extractDataUrlParts(dataUrl);
    return {
      base64Data,
      mimeType: preferredMime,
      previewDataUrl: dataUrl,
    };
  }

  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      try {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
          const scale = Math.min(
            MAX_IMAGE_DIMENSION / width,
            MAX_IMAGE_DIMENSION / height
          );
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          const { base64Data } = extractDataUrlParts(dataUrl);
          resolve({
            base64Data,
            mimeType: preferredMime,
            previewDataUrl: dataUrl,
          });
          return;
        }

        const encodeAttempt = (
          w: number,
          h: number,
          targetMime: "image/png" | "image/jpeg" | "image/webp",
          quality: number
        ) => {
          canvas.width = w;
          canvas.height = h;
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const outUrl = canvas.toDataURL(targetMime, quality);
          const parsed = extractDataUrlParts(outUrl);
          const outMime =
            normalizeImageMimeType(parsed.mimeType || undefined) || "image/jpeg";
          return {
            outUrl,
            base64Data: parsed.base64Data,
            mimeType: outMime,
          };
        };

        let attempt = encodeAttempt(width, height, preferredMime, 0.86);

        // If PNG or WebP exceeds safe budget for mobile WebView/API requests, step down cleanly
        if (attempt.base64Data.length > MAX_IMAGE_BASE64_BYTES) {
          const fallbackCompressMime: "image/jpeg" | "image/webp" =
            preferredMime === "image/webp" ? "image/webp" : "image/jpeg";
          attempt = encodeAttempt(width, height, fallbackCompressMime, 0.78);
        }
        if (attempt.base64Data.length > MAX_IMAGE_BASE64_BYTES) {
          const smallerW = Math.max(1, Math.round(width * 0.75));
          const smallerH = Math.max(1, Math.round(height * 0.75));
          attempt = encodeAttempt(smallerW, smallerH, "image/jpeg", 0.72);
        }

        resolve({
          base64Data: attempt.base64Data,
          mimeType: attempt.mimeType,
          previewDataUrl: attempt.outUrl,
        });
      } catch {
        const { base64Data } = extractDataUrlParts(dataUrl);
        resolve({
          base64Data,
          mimeType: preferredMime,
          previewDataUrl: dataUrl,
        });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        img.src = "";
      }
    };
    img.onerror = () => {
      const { base64Data } = extractDataUrlParts(dataUrl);
      resolve({
        base64Data,
        mimeType: preferredMime,
        previewDataUrl: dataUrl,
      });
    };
    img.src = dataUrl;
  });
}

export async function processAttachmentFile(file: File): Promise<ChatAttachment> {
  const lowerName = file.name.toLowerCase();
  const ext = lowerName.includes(".") ? lowerName.split(".").pop() || "" : "";
  const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const imageMimeFromExt =
    ext === "png"
      ? "image/png"
      : ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "webp"
          ? "image/webp"
          : null;

  const detectedMime = normalizeImageMimeType(file.type) || imageMimeFromExt;

  if (file.type.startsWith("image/") || imageMimeFromExt) {
    if (!detectedMime) {
      throw new Error(
        `Unsupported image format for "${file.name}". Please choose a PNG, JPEG, or WebP image.`
      );
    }
    if (file.size > MAX_IMAGE_FILE_BYTES) {
      throw new Error(
        `Image "${file.name}" exceeds the 8 MB limit. Choose a smaller image.`
      );
    }
    const rawUrl = await readFileAsDataUrl(file);
    const optimized = await downscaleImageDataUrl(rawUrl, detectedMime);
    if (!optimized.base64Data) {
      throw new Error(`Image "${file.name}" appears empty or corrupt.`);
    }
    return {
      id,
      kind: "image",
      name: file.name,
      mimeType: optimized.mimeType,
      sizeBytes: file.size,
      base64Data: optimized.base64Data,
      previewDataUrl: optimized.previewDataUrl,
    };
  }

  if (file.type === "application/pdf" || ext === "pdf") {
    if (file.size > MAX_PDF_BYTES) {
      throw new Error(
        `PDF "${file.name}" exceeds the 4 MB local processing limit.`
      );
    }
    const dataUrl = await readFileAsDataUrl(file);
    const { base64Data } = extractDataUrlParts(dataUrl);
    return {
      id,
      kind: "document",
      name: file.name,
      mimeType: "application/pdf",
      sizeBytes: file.size,
      base64Data,
    };
  }

  if (file.type.startsWith("text/") || TEXT_EXTENSIONS.has(ext)) {
    if (file.size > MAX_TEXT_DOC_BYTES) {
      throw new Error(
        `Text document "${file.name}" exceeds the 256 KB local reader limit.`
      );
    }
    const text = (await readFileAsText(file)).slice(0, MAX_TEXT_CHARS);
    return {
      id,
      kind: "document",
      name: file.name,
      mimeType: file.type || "text/plain",
      sizeBytes: file.size,
      extractedText: text,
    };
  }

  throw new Error(
    `Unsupported file "${file.name}". Supported formats: images (PNG/JPG/WEBP), PDF, and plain text/code/JSON/CSV/Markdown files.`
  );
}

export function attachmentFromDataUrl(params: {
  id?: string;
  name: string;
  dataUrl: string;
}): ChatAttachment {
  const parsed = extractDataUrlParts(params.dataUrl);
  const check = validateBase64ImageIntegrity(
    parsed.base64Data,
    parsed.mimeType || undefined
  );
  if (!check.valid) {
    throw new Error(check.reason || "Invalid image data.");
  }
  const ext =
    check.mimeType === "image/jpeg"
      ? "jpg"
      : check.mimeType === "image/webp"
        ? "webp"
        : "png";
  const safeName = params.name.trim() || `jarvis-image.${ext}`;
  return {
    id:
      params.id ||
      `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "image",
    name: safeName.includes(".") ? safeName : `${safeName}.${ext}`,
    mimeType: check.mimeType,
    sizeBytes: check.byteSize,
    base64Data: check.base64Data,
    previewDataUrl: `data:${check.mimeType};base64,${check.base64Data}`,
  };
}
