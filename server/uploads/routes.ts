import { Router, type Request, type Response } from "express";
import {
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { SecureUploadService, sharedUploadService } from "./uploadService";

export function createUploadsRouter(
  uploadService: SecureUploadService = sharedUploadService
): Router {
  const router = Router();

  /** Short-lived HMAC-signed download route (no Bearer required when link is valid). */
  router.get("/:fileId/download", async (req: Request, res: Response) => {
    const fileId = String(req.params.fileId || "");
    const uid = String(req.query.uid || "");
    const exp = Number(req.query.exp || 0);
    const sig = String(req.query.sig || "");
    const check = await uploadService.verifySignedDownloadAsync({ fileId, uid, exp, sig });
    if (!check.ok) {
      res.status(check.statusCode).json({ error: check.error, errorType: "auth" });
      return;
    }
    res.setHeader("Content-Type", check.metadata.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${check.metadata.sanitizedName}"`
    );
    res.setHeader("Cache-Control", "private, max-age=60");
    res.send(check.buffer);
  });

  router.use(requireAuthorizedFirebaseUser);

  router.get("/", async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser!.uid;
    res.setHeader("Cache-Control", "no-store");
    const [summary, files] = await Promise.all([
      uploadService.getStorageSummaryAsync(uid),
      uploadService.listUserUploadsAsync(uid),
    ]);
    res.json({
      summary,
      files,
    });
  });

  router.post("/", async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as {
      fileName?: unknown;
      mimeType?: unknown;
      base64Data?: unknown;
      kind?: unknown;
    };

    if (
      typeof body.fileName !== "string" ||
      typeof body.mimeType !== "string" ||
      typeof body.base64Data !== "string" ||
      !body.fileName.trim() ||
      !body.mimeType.trim() ||
      !body.base64Data.trim()
    ) {
      res.status(400).json({
        error: "fileName, mimeType, and base64Data must be non-empty strings.",
        errorType: "unsupported",
      });
      return;
    }

    const stripped = (
      body.base64Data.includes(",")
        ? body.base64Data.split(",").pop() || ""
        : body.base64Data
    ).replace(/\s+/g, "");
    if (!stripped || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped) || stripped.length % 4 !== 0) {
      res.status(400).json({
        error: "Invalid base64 upload payload.",
        errorType: "unsupported",
      });
      return;
    }

    const content = Buffer.from(stripped, "base64");
    const safeKind =
      body.kind === "image" || body.kind === "document" || body.kind === "temp_upload"
        ? body.kind
        : undefined;

    const stored = await uploadService.storeUploadAsync({
      ownerUid: req.authUser!.uid,
      fileName: body.fileName,
      claimedMimeType: body.mimeType,
      content,
      kind: safeKind,
    });
    if (!stored.ok) {
      res.status(stored.statusCode).json({
        error: stored.error,
        errorType: "unsupported",
      });
      return;
    }

    const summary = await uploadService.getStorageSummaryAsync(req.authUser!.uid);
    res.status(201).json({
      ok: true,
      file: stored.metadata,
      downloadUrl: stored.downloadUrl,
      summary,
    });
  });

  router.delete("/:fileId", async (req: AuthenticatedRequest, res: Response) => {
    const fileId = String(req.params.fileId || "");
    const deleted = await uploadService.deleteUploadAsync(fileId, req.authUser!.uid);
    if (!deleted) {
      res.status(404).json({ error: "Upload not found.", errorType: "other" });
      return;
    }
    const summary = await uploadService.getStorageSummaryAsync(req.authUser!.uid);
    res.json({
      ok: true,
      summary,
    });
  });

  return router;
}
