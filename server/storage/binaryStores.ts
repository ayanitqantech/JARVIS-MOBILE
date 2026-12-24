import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FileBinaryStorageProvider } from "./repositories";
import { getFirebaseAdminStorageBucket } from "./firebaseAdmin";

function sanitizeSafeSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
}

/**
 * Spark-compatible local sandbox binary store preserving all Phase 1
 * security audit fixes: symlink rejection, realpath confinement, O_NOFOLLOW,
 * restrictive 0o600 permissions, and exact byte-size checks on read.
 */
export class LocalSandboxBinaryStore implements FileBinaryStorageProvider {
  readonly backendName = "local_sandbox" as const;
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(
      rootDir ||
        process.env.UPLOAD_STORAGE_DIR ||
        path.join(os.tmpdir(), "jarvis-uploads-sandbox")
    );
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
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw err;
    }
  }

  private resolveSafePath(ownerUid: string, fileId: string, ext: string): string {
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
    if (userStat && !fs.realpathSync(userDir).startsWith(realRoot + path.sep)) {
      throw new Error("User storage directory escaped sandbox boundary.");
    }
    this.assertNotSymlinkIfExists(fullPath);
    return fullPath;
  }

  async putObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    content: Buffer;
  }): Promise<{ ok: true } | { ok: false; statusCode: number; error: string }> {
    try {
      const targetPath = this.resolveSafePath(params.ownerUid, params.fileId, params.ext);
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
      return { ok: true };
    } catch {
      return { ok: false, statusCode: 500, error: "Unable to safely store uploaded file." };
    }
  }

  async getObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    expectedSizeBytes: number;
  }): Promise<{ ok: true; buffer: Buffer } | { ok: false; statusCode: number; error: string }> {
    let targetPath: string;
    try {
      targetPath = this.resolveSafePath(params.ownerUid, params.fileId, params.ext);
    } catch {
      return { ok: false, statusCode: 403, error: "Access denied." };
    }
    const stat = this.assertNotSymlinkIfExists(targetPath);
    if (!stat || !stat.isFile() || stat.size !== params.expectedSizeBytes) {
      return { ok: false, statusCode: 404, error: "Stored file is no longer available." };
    }
    const noFollow = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW || 0;
    const fd = fs.openSync(targetPath, fs.constants.O_RDONLY | noFollow);
    try {
      return { ok: true, buffer: fs.readFileSync(fd) };
    } finally {
      fs.closeSync(fd);
    }
  }

  async deleteObject(params: { ownerUid: string; fileId: string; ext: string }): Promise<boolean> {
    try {
      const targetPath = this.resolveSafePath(params.ownerUid, params.fileId, params.ext);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}

export interface FirebaseStorageBucketLike {
  file(objectPath: string): {
    save(
      data: Buffer,
      options: {
        resumable?: boolean;
        contentType?: string;
        metadata?: { cacheControl?: string; metadata?: Record<string, string> };
      }
    ): Promise<unknown>;
    download(): Promise<[Buffer]>;
    delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
  };
}

/**
 * Durable Firebase Cloud Storage binary provider.
 *
 * COST & BILLING NOTICE:
 * Cloud Storage for Firebase requires the Blaze (pay-as-you-go) plan for
 * `*.firebasestorage.app` buckets (Spark plan returns 402/403). No-cost usage
 * quotas (5 GB storage, 50K downloads/day, 20K uploads/day) apply only in
 * `us-central1`, `us-west1`, or `us-east1`.
 */
export class FirebaseStorageBinaryStore implements FileBinaryStorageProvider {
  readonly backendName = "firebase_storage" as const;
  private readonly getBucket: () => FirebaseStorageBucketLike;

  constructor(customBucketProvider?: () => FirebaseStorageBucketLike) {
    this.getBucket = customBucketProvider || (() => getFirebaseAdminStorageBucket() as unknown as FirebaseStorageBucketLike);
  }

  private buildObjectPath(ownerUid: string, fileId: string, ext: string): string {
    const safeUid = sanitizeSafeSegment(ownerUid);
    const safeId = sanitizeSafeSegment(fileId);
    const safeExt = ext.replace(/[^a-z0-9.]/gi, "");
    if (!safeUid || !safeId) {
      throw new Error("Invalid storage object identifier.");
    }
    return `users/${safeUid}/uploads/${safeId}${safeExt}`;
  }

  async putObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    content: Buffer;
    mimeType: string;
    sha256: string;
  }): Promise<{ ok: true } | { ok: false; statusCode: number; error: string }> {
    try {
      const bucket = this.getBucket();
      const objectPath = this.buildObjectPath(params.ownerUid, params.fileId, params.ext);
      await bucket.file(objectPath).save(params.content, {
        resumable: false,
        contentType: params.mimeType,
        metadata: {
          cacheControl: "private, max-age=60",
          metadata: {
            ownerUid: params.ownerUid,
            sha256: params.sha256,
          },
        },
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("402") || msg.toLowerCase().includes("billing")) {
        return {
          ok: false,
          statusCode: 503,
          error:
            "Firebase Cloud Storage requires the Blaze plan. Upload remains disabled until billing is configured.",
        };
      }
      return {
        ok: false,
        statusCode: 502,
        error: "Unable to store uploaded file in Firebase Storage.",
      };
    }
  }

  async getObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    expectedSizeBytes: number;
  }): Promise<{ ok: true; buffer: Buffer } | { ok: false; statusCode: number; error: string }> {
    try {
      const bucket = this.getBucket();
      const objectPath = this.buildObjectPath(params.ownerUid, params.fileId, params.ext);
      const [buffer] = await bucket.file(objectPath).download();
      if (!buffer || buffer.length !== params.expectedSizeBytes) {
        return { ok: false, statusCode: 404, error: "Stored file failed integrity verification." };
      }
      return { ok: true, buffer };
    } catch {
      return { ok: false, statusCode: 404, error: "Stored file is no longer available." };
    }
  }

  async deleteObject(params: { ownerUid: string; fileId: string; ext: string }): Promise<boolean> {
    try {
      const bucket = this.getBucket();
      const objectPath = this.buildObjectPath(params.ownerUid, params.fileId, params.ext);
      await bucket.file(objectPath).delete({ ignoreNotFound: true });
      return true;
    } catch {
      return false;
    }
  }
}

export class InMemoryBinaryStore implements FileBinaryStorageProvider {
  readonly backendName = "local_sandbox" as const;
  private readonly objects = new Map<string, { buffer: Buffer; sha256: string }>();

  private key(ownerUid: string, fileId: string, ext: string): string {
    return `${sanitizeSafeSegment(ownerUid)}/${sanitizeSafeSegment(fileId)}${ext.replace(/[^a-z0-9.]/gi, "")}`;
  }

  async putObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    content: Buffer;
    sha256: string;
  }): Promise<{ ok: true } | { ok: false; statusCode: number; error: string }> {
    const digest = crypto.createHash("sha256").update(params.content).digest("hex");
    if (params.sha256 && digest !== params.sha256) {
      return { ok: false, statusCode: 400, error: "Checksum mismatch." };
    }
    this.objects.set(this.key(params.ownerUid, params.fileId, params.ext), {
      buffer: Buffer.from(params.content),
      sha256: digest,
    });
    return { ok: true };
  }

  async getObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    expectedSizeBytes: number;
  }): Promise<{ ok: true; buffer: Buffer } | { ok: false; statusCode: number; error: string }> {
    const found = this.objects.get(this.key(params.ownerUid, params.fileId, params.ext));
    if (!found || found.buffer.length !== params.expectedSizeBytes) {
      return { ok: false, statusCode: 404, error: "Stored file is no longer available." };
    }
    return { ok: true, buffer: Buffer.from(found.buffer) };
  }

  async deleteObject(params: { ownerUid: string; fileId: string; ext: string }): Promise<boolean> {
    return this.objects.delete(this.key(params.ownerUid, params.fileId, params.ext));
  }
}
