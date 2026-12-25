import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  StoredUploadMetadata,
  UserUploadStorageSummary,
} from "../../src/types/platformMilestones";
import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import type { FileBinaryStorageProvider, UploadRepository } from "../storage/repositories";

/**
 * Inspects leading magic bytes so we never trust a client-claimed MIME type or extension.
 */
export function sniffFileMimeType(buffer: Buffer, claimedMime: string): string | null {
  if (buffer.length === 0) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: RIFF .... WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  // PDF: %PDF-
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "application/pdf";
  }

  // Explicit binary executables / archives rejected even if disguised as text
  if (
    (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) || // MZ (PE/EXE)
    (buffer.length >= 4 && buffer[0] === 0x7f && buffer.subarray(1, 4).toString("ascii") === "ELF") || // ELF
    (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) // ZIP
  ) {
    return null;
  }

  const normalizedClaim = claimedMime.trim().toLowerCase();
  if (
    normalizedClaim === "text/plain" ||
    normalizedClaim === "text/markdown" ||
    normalizedClaim === "application/json"
  ) {
    // Reject NUL bytes and invalid UTF-8 sequences to prevent binary smuggling disguised as text.
    if (buffer.includes(0x00)) return null;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      return null;
    }
    if (normalizedClaim === "application/json") {
      try {
        JSON.parse(text);
        return "application/json";
      } catch {
        return null;
      }
    }
    return normalizedClaim;
  }

  return null;
}

const MIME_TO_EXTENSIONS: Record<string, string[]> = {
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"],
  "application/pdf": [".pdf"],
  "text/plain": [".txt"],
  "text/markdown": [".md", ".txt"],
  "application/json": [".json"],
};

function sanitizeDisplayFileName(raw: string): string {
  const base = path.basename(raw || "upload");
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return cleaned || "upload";
}

function sanitizeSafeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "");
  return cleaned.slice(0, 128);
}

/**
 * Milestone 5 — Secure Image & File Upload Management Service.
 * Uses Spark-compatible sandboxed local storage with strict UID isolation,
 * magic-byte validation, extension/MIME matching, size & per-user quotas,
 * path-traversal & symlink confinement, SHA-256 checksums, and HMAC-signed temporary download URLs.
 */
export class SecureUploadService {
  private readonly rootDir: string;
  private readonly metadata = new Map<string, StoredUploadMetadata>();
  private readonly configStore: CentralConfigStore;
  private readonly signingSecretProvider?: () => string;
  private readonly fallbackEphemeralSecret: string;
  private readonly uploadRepo?: UploadRepository;
  private readonly binaryStore?: FileBinaryStorageProvider;

  private static readonly MIN_SIGNING_SECRET_LENGTH = 32;

  constructor(options?: {
    rootDir?: string;
    configStore?: CentralConfigStore;
    signingSecretProvider?: () => string;
    uploadRepo?: UploadRepository;
    binaryStore?: FileBinaryStorageProvider;
  }) {
    this.configStore = options?.configStore || sharedCentralConfigStore;
    this.signingSecretProvider = options?.signingSecretProvider;
    this.uploadRepo = options?.uploadRepo;
    this.binaryStore = options?.binaryStore;
    this.rootDir = path.resolve(
      options?.rootDir ||
        process.env.UPLOAD_STORAGE_DIR ||
        path.join(os.tmpdir(), "jarvis-uploads-sandbox")
    );
    this.fallbackEphemeralSecret = crypto.randomBytes(32).toString("hex");
  }

  getBinaryBackendName(): "local_sandbox" | "firebase_storage" {
    return this.binaryStore?.backendName || "local_sandbox";
  }

  assertSigningSecretConfigured(): void {
    const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production";
    if (!isProd) return;
    const configured = (
      this.signingSecretProvider?.() ||
      (process.env.UPLOAD_SIGNING_SECRET || "")
    ).trim();
    if (!configured || configured.length < SecureUploadService.MIN_SIGNING_SECRET_LENGTH) {
      throw new Error(
        `Production startup refused: UPLOAD_SIGNING_SECRET must be set and at least ${SecureUploadService.MIN_SIGNING_SECRET_LENGTH} characters long.`
      );
    }
  }

  private getSigningSecret(): string {
    const configured = (
      this.signingSecretProvider?.() ||
      (process.env.UPLOAD_SIGNING_SECRET || "")
    ).trim();
    if (configured) {
      const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production";
      if (isProd && configured.length < SecureUploadService.MIN_SIGNING_SECRET_LENGTH) {
        throw new Error(
          `UPLOAD_SIGNING_SECRET must be at least ${SecureUploadService.MIN_SIGNING_SECRET_LENGTH} characters in production.`
        );
      }
      return configured;
    }
    const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production";
    if (isProd) {
      throw new Error(
        `UPLOAD_SIGNING_SECRET is required in production (minimum ${SecureUploadService.MIN_SIGNING_SECRET_LENGTH} characters).`
      );
    }
    return this.fallbackEphemeralSecret;
  }

  private ensureRootDir(): string {
    fs.mkdirSync(this.rootDir, { recursive: true });
    const rootStat = fs.lstatSync(this.rootDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error("Upload root directory must not be a symbolic link.");
    }
    return fs.realpathSync(this.rootDir);
  }

  private assertNotSymlinkIfExists(targetPath: string): fs.Stats | null {
    try {
      const stat = fs.lstatSync(targetPath);
      if (stat.isSymbolicLink()) {
        throw new Error("Symbolic links are not permitted inside upload storage.");
      }
      return stat;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }

  private resolveSafeFilePath(ownerUid: string, fileId: string, ext: string): string {
    const safeUid = sanitizeSafeSegment(ownerUid);
    const safeId = sanitizeSafeSegment(fileId);
    const safeExt = ext.replace(/[^a-z0-9.]/gi, "");
    if (!safeUid || !safeId) {
      throw new Error("Invalid storage identifier.");
    }
    const realRoot = this.ensureRootDir();
    const userDir = path.resolve(realRoot, safeUid);
    const fullPath = path.resolve(userDir, `${safeId}${safeExt}`);
    if (!userDir.startsWith(realRoot + path.sep) || !fullPath.startsWith(userDir + path.sep)) {
      throw new Error("Storage path escaped sandbox boundary.");
    }
    const userStat = this.assertNotSymlinkIfExists(userDir);
    if (userStat && !userStat.isDirectory()) {
      throw new Error("User upload directory is invalid.");
    }
    if (userStat) {
      const realUserDir = fs.realpathSync(userDir);
      if (!realUserDir.startsWith(realRoot + path.sep)) {
        throw new Error("User storage directory escaped sandbox boundary.");
      }
    }
    this.assertNotSymlinkIfExists(fullPath);
    return fullPath;
  }

  getStorageSummary(uid: string): UserUploadStorageSummary {
    const nowMs = Date.now();
    const cfg = this.configStore.getConfig().uploads;
    const active = Array.from(this.metadata.values()).filter(
      (m) => m.ownerUid === uid && m.status === "active" && Date.parse(m.expiresAt) > nowMs
    );
    const usedBytes = active.reduce((sum, item) => sum + item.sizeBytes, 0);
    return {
      uid,
      fileCount: active.length,
      usedBytes,
      maxBytes: cfg.maxUserStorageBytes,
      remainingBytes: Math.max(0, cfg.maxUserStorageBytes - usedBytes),
      maxFiles: cfg.maxFilesPerUser,
    };
  }

  storeUpload(params: {
    ownerUid: string;
    fileName: string;
    claimedMimeType: string;
    content: Buffer;
    kind?: "image" | "document" | "temp_upload";
    nowMs?: number;
  }):
    | { ok: true; metadata: StoredUploadMetadata; downloadUrl: string }
    | { ok: false; statusCode: number; error: string } {
    const nowMs = params.nowMs ?? Date.now();
    const cfg = this.configStore.getConfig();
    if (!cfg.featureFlags.uploadsEnabled || !cfg.uploads.enabled) {
      return { ok: false, statusCode: 503, error: "File uploads are currently disabled." };
    }

    if (!params.content || params.content.length === 0) {
      return { ok: false, statusCode: 400, error: "Uploaded file is empty." };
    }
    if (params.content.length > cfg.uploads.maxFileSizeBytes) {
      return {
        ok: false,
        statusCode: 413,
        error: `File exceeds the maximum allowed size of ${Math.round(cfg.uploads.maxFileSizeBytes / (1024 * 1024))} MB.`,
      };
    }

    const sanitizedName = sanitizeDisplayFileName(params.fileName);
    const ext = path.extname(sanitizedName).toLowerCase();
    if (!cfg.uploads.allowedExtensions.includes(ext)) {
      return {
        ok: false,
        statusCode: 415,
        error: `File extension "${ext || "(none)"}" is not permitted.`,
      };
    }

    const claimedMime = (params.claimedMimeType || "").trim().toLowerCase().split(";")[0];
    if (!cfg.uploads.allowedMimeTypes.includes(claimedMime)) {
      return {
        ok: false,
        statusCode: 415,
        error: `MIME type "${claimedMime || "(none)"}" is not permitted.`,
      };
    }

    const detectedMime = sniffFileMimeType(params.content, claimedMime);
    if (!detectedMime) {
      return {
        ok: false,
        statusCode: 415,
        error: "File content failed binary signature (magic-byte) validation.",
      };
    }

    const allowedExtsForMime = MIME_TO_EXTENSIONS[detectedMime] || [];
    if (!allowedExtsForMime.includes(ext)) {
      return {
        ok: false,
        statusCode: 415,
        error: `File extension "${ext}" does not match detected content type "${detectedMime}".`,
      };
    }

    const summary = this.getStorageSummary(params.ownerUid);
    if (summary.fileCount >= cfg.uploads.maxFilesPerUser) {
      return {
        ok: false,
        statusCode: 403,
        error: `Maximum file count reached (${cfg.uploads.maxFilesPerUser} files). Delete old files first.`,
      };
    }
    if (summary.usedBytes + params.content.length > cfg.uploads.maxUserStorageBytes) {
      return {
        ok: false,
        statusCode: 413,
        error: "Storage quota exceeded. Please delete unused uploads first.",
      };
    }

    const fileId = `upl_${crypto.randomBytes(10).toString("hex")}`;
    const sha256 = crypto.createHash("sha256").update(params.content).digest("hex");
    const kind =
      params.kind ||
      (detectedMime.startsWith("image/") ? "image" : "document");
    const ttlMs =
      kind === "temp_upload"
        ? cfg.uploads.tempTtlSeconds * 1000
        : cfg.retention.attachmentsDays * 86_400_000;

    let targetPath: string;
    try {
      targetPath = this.resolveSafeFilePath(params.ownerUid, fileId, ext);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      const dirStat = fs.lstatSync(path.dirname(targetPath));
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        throw new Error("Invalid upload directory.");
      }
      const noFollow = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW || 0;
      const fd = fs.openSync(
        targetPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
        0o600
      );
      try {
        fs.writeFileSync(fd, params.content);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return {
        ok: false,
        statusCode: 500,
        error: "Unable to safely store uploaded file.",
      };
    }

    const record: StoredUploadMetadata = {
      fileId,
      ownerUid: params.ownerUid,
      originalName: (params.fileName || sanitizedName).slice(0, 160),
      sanitizedName,
      extension: ext,
      mimeType: detectedMime,
      detectedMimeType: detectedMime,
      sizeBytes: params.content.length,
      sha256,
      kind,
      storageBackend: "local_sandbox",
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      status: "active",
    };
    this.metadata.set(fileId, record);

    const downloadUrl = this.createSignedDownloadUrl(fileId, params.ownerUid, nowMs);
    return { ok: true, metadata: { ...record }, downloadUrl };
  }

  listUserUploads(uid: string, nowMs = Date.now()): StoredUploadMetadata[] {
    return Array.from(this.metadata.values())
      .filter(
        (m) => m.ownerUid === uid && m.status === "active" && Date.parse(m.expiresAt) > nowMs
      )
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((m) => ({ ...m }));
  }

  getMetadataForOwner(fileId: string, uid: string, nowMs = Date.now()): StoredUploadMetadata | null {
    const rec = this.metadata.get(fileId);
    if (
      !rec ||
      rec.ownerUid !== uid ||
      rec.status !== "active" ||
      Date.parse(rec.expiresAt) <= nowMs
    ) {
      return null;
    }
    return { ...rec };
  }

  private signDownloadPayload(fileId: string, ownerUid: string, exp: number): string {
    // JSON tuple encoding avoids delimiter-collision attacks when IDs contain ":"
    const payload = JSON.stringify([fileId, ownerUid, exp]);
    return crypto
      .createHmac("sha256", this.getSigningSecret())
      .update(payload)
      .digest("hex");
  }

  createSignedDownloadUrl(fileId: string, ownerUid: string, nowMs = Date.now()): string {
    const ttlSec = this.configStore.getConfig().uploads.signedUrlTtlSeconds;
    const exp = Math.floor(nowMs / 1000) + ttlSec;
    const sig = this.signDownloadPayload(fileId, ownerUid, exp);
    return `/api/uploads/${encodeURIComponent(fileId)}/download?uid=${encodeURIComponent(
      ownerUid
    )}&exp=${exp}&sig=${sig}`;
  }

  verifySignedDownload(params: {
    fileId: string;
    uid: string;
    exp: number;
    sig: string;
    nowMs?: number;
  }):
    | { ok: true; metadata: StoredUploadMetadata; buffer: Buffer }
    | { ok: false; statusCode: number; error: string } {
    const nowMs = params.nowMs ?? Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isInteger(params.exp) || params.exp < nowSec) {
      return { ok: false, statusCode: 403, error: "Download link has expired." };
    }
    const expected = this.signDownloadPayload(params.fileId, params.uid, params.exp);

    const provided = (params.sig || "").trim();
    if (
      !/^[0-9a-f]+$/i.test(provided) ||
      provided.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(provided, "hex"))
    ) {
      return { ok: false, statusCode: 403, error: "Invalid download link signature." };
    }

    const rec = this.metadata.get(params.fileId);
    if (!rec || rec.ownerUid !== params.uid || rec.status !== "active") {
      return { ok: false, statusCode: 404, error: "File not found." };
    }
    if (Date.parse(rec.expiresAt) <= nowMs) {
      rec.status = "expired";
      return { ok: false, statusCode: 410, error: "Stored file has expired." };
    }

    let filePath: string;
    try {
      filePath = this.resolveSafeFilePath(rec.ownerUid, rec.fileId, rec.extension);
    } catch {
      return { ok: false, statusCode: 403, error: "Access denied." };
    }

    const stat = this.assertNotSymlinkIfExists(filePath);
    if (!stat || !stat.isFile() || stat.size !== rec.sizeBytes) {
      return { ok: false, statusCode: 404, error: "Stored file is no longer available." };
    }

    const noFollow = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW || 0;
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return {
      ok: true,
      metadata: { ...rec },
      buffer,
    };
  }

  deleteUpload(fileId: string, ownerUid: string): boolean {
    const rec = this.metadata.get(fileId);
    if (!rec || rec.ownerUid !== ownerUid || rec.status !== "active") {
      return false;
    }
    rec.status = "deleted";
    try {
      const filePath = this.resolveSafeFilePath(rec.ownerUid, rec.fileId, rec.extension);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore unlink error if file already cleaned up
    }
    return true;
  }

  cleanupExpiredUploads(nowMs = Date.now()): number {
    let removed = 0;
    for (const rec of this.metadata.values()) {
      if (rec.status === "active" && Date.parse(rec.expiresAt) <= nowMs) {
        rec.status = "expired";
        removed += 1;
        try {
          const filePath = this.resolveSafeFilePath(rec.ownerUid, rec.fileId, rec.extension);
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
          }
        } catch {
          // Non-fatal cleanup error
        }
      }
    }
    return removed;
  }

  async getStorageSummaryAsync(uid: string, nowMs = Date.now()): Promise<UserUploadStorageSummary> {
    if (!this.uploadRepo) {
      return this.getStorageSummary(uid);
    }
    const cfg = this.configStore.getConfig().uploads;
    return this.uploadRepo.getStorageSummary(uid, cfg.maxUserStorageBytes, cfg.maxFilesPerUser, nowMs);
  }

  async listUserUploadsAsync(uid: string, nowMs = Date.now()): Promise<StoredUploadMetadata[]> {
    if (!this.uploadRepo) {
      return this.listUserUploads(uid, nowMs);
    }
    if (this.binaryStore) {
      await this.cleanupExpiredForOwnerAsync(uid, nowMs, 10).catch(() => 0);
    }
    return this.uploadRepo.listActiveForOwner(uid, nowMs);
  }

  async cleanupExpiredForOwnerAsync(
    ownerUid: string,
    nowMs = Date.now(),
    limit = 20
  ): Promise<number> {
    if (!this.uploadRepo || !this.binaryStore || !this.uploadRepo.listExpiredForOwner) {
      return 0;
    }
    const expired = await this.uploadRepo.listExpiredForOwner(ownerUid, nowMs, limit);
    let removed = 0;
    for (const rec of expired) {
      const marked = await this.uploadRepo.markStatus(rec.fileId, rec.ownerUid, "expired");
      if (marked) {
        removed += 1;
        await this.binaryStore
          .deleteObject({ ownerUid: rec.ownerUid, fileId: rec.fileId, ext: rec.extension })
          .catch(() => false);
      }
    }
    return removed;
  }

  async getMetadataForOwnerAsync(
    fileId: string,
    uid: string,
    nowMs = Date.now()
  ): Promise<StoredUploadMetadata | null> {
    if (!this.uploadRepo) {
      return this.getMetadataForOwner(fileId, uid, nowMs);
    }
    return this.uploadRepo.getMetadataForOwner(fileId, uid, nowMs);
  }

  async storeUploadAsync(params: {
    ownerUid: string;
    fileName: string;
    claimedMimeType: string;
    content: Buffer;
    kind?: "image" | "document" | "temp_upload";
    nowMs?: number;
  }): Promise<
    | { ok: true; metadata: StoredUploadMetadata; downloadUrl: string }
    | { ok: false; statusCode: number; error: string }
  > {
    if (!this.uploadRepo || !this.binaryStore) {
      return this.storeUpload(params);
    }
    const nowMs = params.nowMs ?? Date.now();
    const cfg = this.configStore.getConfig();
    if (!cfg.featureFlags.uploadsEnabled || !cfg.uploads.enabled) {
      return { ok: false, statusCode: 503, error: "File uploads are currently disabled." };
    }
    if (!params.content || params.content.length === 0) {
      return { ok: false, statusCode: 400, error: "Uploaded file is empty." };
    }
    if (params.content.length > cfg.uploads.maxFileSizeBytes) {
      return {
        ok: false,
        statusCode: 413,
        error: `File exceeds the maximum allowed size of ${Math.round(cfg.uploads.maxFileSizeBytes / (1024 * 1024))} MB.`,
      };
    }

    const sanitizedName = sanitizeDisplayFileName(params.fileName);
    const ext = path.extname(sanitizedName).toLowerCase();
    if (!cfg.uploads.allowedExtensions.includes(ext)) {
      return {
        ok: false,
        statusCode: 415,
        error: `File extension "${ext || "(none)"}" is not permitted.`,
      };
    }

    const claimedMime = (params.claimedMimeType || "").trim().toLowerCase().split(";")[0];
    if (!cfg.uploads.allowedMimeTypes.includes(claimedMime)) {
      return {
        ok: false,
        statusCode: 415,
        error: `MIME type "${claimedMime || "(none)"}" is not permitted.`,
      };
    }

    const detectedMime = sniffFileMimeType(params.content, claimedMime);
    if (!detectedMime) {
      return {
        ok: false,
        statusCode: 415,
        error: "File content failed binary signature (magic-byte) validation.",
      };
    }

    const allowedExtsForMime = MIME_TO_EXTENSIONS[detectedMime] || [];
    if (!allowedExtsForMime.includes(ext)) {
      return {
        ok: false,
        statusCode: 415,
        error: `File extension "${ext}" does not match detected content type "${detectedMime}".`,
      };
    }

    const fileId = `upl_${crypto.randomBytes(10).toString("hex")}`;
    const reservationId = `upr_${crypto.randomBytes(16).toString("hex")}`;
    await this.cleanupExpiredForOwnerAsync(params.ownerUid, nowMs, 100).catch(() => 0);
    const initialSummary = await this.getStorageSummaryAsync(params.ownerUid, nowMs);
    const reservation = await this.uploadRepo.reserveStorageQuota({
      ownerUid: params.ownerUid,
      reservationId,
      sizeBytes: params.content.length,
      maxBytes: cfg.uploads.maxUserStorageBytes,
      maxFiles: cfg.uploads.maxFilesPerUser,
      nowMs,
      initialSummary,
    });
    if (reservation === "file_limit") {
      return {
        ok: false,
        statusCode: 403,
        error: `Maximum file count reached (${cfg.uploads.maxFilesPerUser} files). Delete old files first.`,
      };
    }
    if (reservation === "byte_limit") {
      return {
        ok: false,
        statusCode: 413,
        error: "Storage quota exceeded. Please delete unused uploads first.",
      };
    }
    const sha256 = crypto.createHash("sha256").update(params.content).digest("hex");
    const kind =
      params.kind || (detectedMime.startsWith("image/") ? "image" : "document");
    const ttlMs =
      kind === "temp_upload"
        ? cfg.uploads.tempTtlSeconds * 1000
        : cfg.retention.attachmentsDays * 86_400_000;

    let putRes: Awaited<ReturnType<FileBinaryStorageProvider["putObject"]>>;
    try {
      putRes = await this.binaryStore.putObject({
        ownerUid: params.ownerUid,
        fileId,
        ext,
        content: params.content,
        mimeType: detectedMime,
        sha256,
      });
    } catch {
      await this.binaryStore.deleteObject({ ownerUid: params.ownerUid, fileId, ext }).catch(() => false);
      await this.uploadRepo.releaseStorageReservation(params.ownerUid, reservationId).catch(() => {});
      return { ok: false, statusCode: 502, error: "Unable to store uploaded file." };
    }
    if (!putRes.ok) {
      await this.binaryStore
        .deleteObject({ ownerUid: params.ownerUid, fileId, ext })
        .catch(() => false);
      await this.uploadRepo.releaseStorageReservation(params.ownerUid, reservationId).catch(() => {});
      return putRes;
    }

    const record: StoredUploadMetadata = {
      fileId,
      ownerUid: params.ownerUid,
      originalName: (params.fileName || sanitizedName).slice(0, 160),
      sanitizedName,
      extension: ext,
      mimeType: detectedMime,
      detectedMimeType: detectedMime,
      sizeBytes: params.content.length,
      sha256,
      kind,
      storageBackend: this.binaryStore.backendName,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      status: "active",
    };

    try {
      await this.uploadRepo.commitStorageReservation(reservationId, record);
    } catch {
      await this.uploadRepo.releaseStorageReservation(params.ownerUid, reservationId).catch(() => {});
      await this.uploadRepo.markStatus(record.fileId, record.ownerUid, "deleted").catch(() => false);
      await this.binaryStore
        .deleteObject({ ownerUid: params.ownerUid, fileId, ext })
        .catch(() => false);
      return {
        ok: false,
        statusCode: 500,
        error: "Unable to persist upload metadata.",
      };
    }

    const downloadUrl = this.createSignedDownloadUrl(fileId, params.ownerUid, nowMs);
    return { ok: true, metadata: { ...record }, downloadUrl };
  }

  async verifySignedDownloadAsync(params: {
    fileId: string;
    uid: string;
    exp: number;
    sig: string;
    nowMs?: number;
  }): Promise<
    | { ok: true; metadata: StoredUploadMetadata; buffer: Buffer }
    | { ok: false; statusCode: number; error: string }
  > {
    if (!this.uploadRepo || !this.binaryStore) {
      return this.verifySignedDownload(params);
    }
    const nowMs = params.nowMs ?? Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isInteger(params.exp) || params.exp < nowSec) {
      return { ok: false, statusCode: 403, error: "Download link has expired." };
    }
    const expected = this.signDownloadPayload(params.fileId, params.uid, params.exp);
    const provided = (params.sig || "").trim();
    if (
      !/^[0-9a-f]+$/i.test(provided) ||
      provided.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(provided, "hex"))
    ) {
      return { ok: false, statusCode: 403, error: "Invalid download link signature." };
    }

    // Pass nowMs = 0 so expired-but-still-active records are returned and yield HTTP 410.
    const rec = await this.uploadRepo.getMetadataForOwner(params.fileId, params.uid, 0);
    if (!rec || rec.ownerUid !== params.uid || rec.status !== "active") {
      return { ok: false, statusCode: 404, error: "File not found." };
    }
    if (Date.parse(rec.expiresAt) <= nowMs) {
      await this.uploadRepo.markStatus(rec.fileId, rec.ownerUid, "expired");
      return { ok: false, statusCode: 410, error: "Stored file has expired." };
    }

    const fetched = await this.binaryStore.getObject({
      ownerUid: rec.ownerUid,
      fileId: rec.fileId,
      ext: rec.extension,
      expectedSizeBytes: rec.sizeBytes,
    });
    if (!fetched.ok) {
      return fetched;
    }
    return {
      ok: true,
      metadata: { ...rec },
      buffer: fetched.buffer,
    };
  }

  async deleteUploadAsync(fileId: string, ownerUid: string): Promise<boolean> {
    if (!this.uploadRepo || !this.binaryStore) {
      return this.deleteUpload(fileId, ownerUid);
    }
    const rec = await this.uploadRepo.getMetadataForOwner(fileId, ownerUid, 0);
    if (!rec || rec.ownerUid !== ownerUid || rec.status !== "active") {
      return false;
    }
    const marked = await this.uploadRepo.markStatus(fileId, ownerUid, "deleted");
    if (!marked) return false;
    await this.binaryStore
      .deleteObject({ ownerUid: rec.ownerUid, fileId: rec.fileId, ext: rec.extension })
      .catch(() => false);
    return true;
  }

  async cleanupExpiredUploadsAsync(nowMs = Date.now()): Promise<number> {
    if (!this.uploadRepo || !this.binaryStore) {
      return this.cleanupExpiredUploads(nowMs);
    }
    const expired = await this.uploadRepo.listExpiredActive(nowMs, 50);
    let removed = 0;
    for (const rec of expired) {
      const marked = await this.uploadRepo.markStatus(rec.fileId, rec.ownerUid, "expired");
      if (marked) {
        removed += 1;
        await this.binaryStore
          .deleteObject({ ownerUid: rec.ownerUid, fileId: rec.fileId, ext: rec.extension })
          .catch(() => false);
      }
    }
    return removed;
  }

  resetForTests(): void {
    this.metadata.clear();
    if (fs.existsSync(this.rootDir)) {
      fs.rmSync(this.rootDir, { recursive: true, force: true });
    }
  }
}

export const sharedUploadService = new SecureUploadService();
