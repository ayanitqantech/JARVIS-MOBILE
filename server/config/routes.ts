import { Router, type Response } from "express";
import {
  attachOptionalFirebaseUser,
  isAdminFirebaseCaller,
  requireAdminFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { sharedProviderCircuitBreaker } from "../reliability/providerReliability";
import { CentralConfigStore, sharedCentralConfigStore } from "./configStore";

export function createCentralConfigRouter(
  configStore: CentralConfigStore = sharedCentralConfigStore
): Router {
  const router = Router();

  /** Public, secret-free centralized platform configuration (v2). */
  router.get(
    "/",
    attachOptionalFirebaseUser,
    (req: AuthenticatedRequest, res: Response) => {
      const isAdmin = isAdminFirebaseCaller(req.authUser);
      res.setHeader("Cache-Control", "no-store");
      res.json(configStore.getPublicPayload({ isAdmin }));
    }
  );

  /** Public provider health overview (non-secret circuit states only). */
  router.get("/providers/health", (_req: AuthenticatedRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      providers: sharedProviderCircuitBreaker.getAllSnapshots(),
    });
  });

  /** Admin-only config update endpoint (Milestone 8 Central Admin contract). */
  router.put(
    "/",
    requireAdminFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const result = await configStore.applyAdminPatchAsync(
        (req.body || {}) as Record<string, unknown>,
        req.authUser?.uid || "unknown"
      );
      if (!result.ok) {
        res.status(400).json({ error: result.error, errorType: "unsupported" });
        return;
      }
      res.json({
        ok: true,
        configVersion: result.config.configVersion,
        updatedAt: result.config.updatedAt,
        config: configStore.getPublicPayload({ isAdmin: true }),
      });
    }
  );

  return router;
}
