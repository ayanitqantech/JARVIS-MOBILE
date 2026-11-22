import type { ChatAttachment } from "../types/jarvis";

const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024; // 8 MB input before client-side downscale
const MAX_PDF_BYTES = 4 * 1024 * 1024; // 4 MB inline PDF cap
const MAX_TEXT_DOC_BYTES = 256 * 1024; // 256 KB raw text read
const MAX_TEXT_CHARS = 18000;
const MAX_IMAGE_DIMENSION = 1280;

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
): Promise<{ base64Data: string; mimeType: string; previewDataUrl: string }> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    const commaIdx = dataUrl.indexOf(",");
    return {
      base64Data: commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl,
      mimeType: fallbackMime || "image/jpeg",
      previewDataUrl: dataUrl,
    };
  }

  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
          const scale = Math.min(
            MAX_IMAGE_DIMENSION / width,
            MAX_IMAGE_DIMENSION / height
          );
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          const commaIdx = dataUrl.indexOf(",");
          resolve({
            base64Data: commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl,
            mimeType: fallbackMime || "image/jpeg",
            previewDataUrl: dataUrl,
          });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outputMime =
          fallbackMime === "image/png" ? "image/png" : "image/jpeg";
        const compressedUrl = canvas.toDataURL(outputMime, 0.84);
        const commaIdx = compressedUrl.indexOf(",");
        resolve({
          base64Data:
            commaIdx !== -1 ? compressedUrl.slice(commaIdx + 1) : compressedUrl,
          mimeType: outputMime,
          previewDataUrl: compressedUrl,
        });
      } catch {
        const commaIdx = dataUrl.indexOf(",");
        resolve({
          base64Data: commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl,
          mimeType: fallbackMime || "image/jpeg",
          previewDataUrl: dataUrl,
        });
      }
    };
    img.onerror = () => {
      const commaIdx = dataUrl.indexOf(",");
      resolve({
        base64Data: commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl,
        mimeType: fallbackMime || "image/jpeg",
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

  if (file.type.startsWith("image/")) {
    if (file.size > MAX_IMAGE_FILE_BYTES) {
      throw new Error(
        `Image "${file.name}" exceeds the 8 MB limit. Choose a smaller image.`
      );
    }
    const rawUrl = await readFileAsDataUrl(file);
    const optimized = await downscaleImageDataUrl(rawUrl, file.type);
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
    const commaIdx = dataUrl.indexOf(",");
    return {
      id,
      kind: "document",
      name: file.name,
      mimeType: "application/pdf",
      sizeBytes: file.size,
      base64Data: commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl,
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
