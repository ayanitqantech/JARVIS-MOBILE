import { Router, type Response } from "express";
import {
  isAdminFirebaseCaller,
  requireAdminFirebaseUser,
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { ServerQuotaService, sharedQuotaService } from "./quotaService";

export function createQuotaRouter(
  quotaService: ServerQuotaService = sharedQuotaService
): Router {
  const router = Router();

  router.get(
    "/status",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUser!.uid;
      const tier = isAdminFirebaseCaller(req.authUser) ? "admin" : "user";
      const status = await quotaService.getStatus(uid, tier);
      res.setHeader("Cache-Control", "no-store");
      res.json(status);
    }
  );

  router.get(
    "/history",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUser!.uid;
      const limit = Number(req.query.limit || 50);
      const history = await quotaService.getHistory(uid, Number.isFinite(limit) ? limit : 50);
      res.setHeader("Cache-Control", "no-store");
      res.json({ uid, history });
    }
  );

  /** Future Milestone 8 Central Admin contract — read any user's quota & history. */
  router.get(
    "/admin/users/:uid",
    requireAdminFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const targetUid = String(req.params.uid || "").trim();
      if (!targetUid || targetUid.length > 128) {
        res.status(400).json({ error: "Invalid target UID.", errorType: "unsupported" });
        return;
      }
      const status = await quotaService.getStatus(targetUid, "user");
      const history = await quotaService.getHistory(targetUid, 50);
      res.setHeader("Cache-Control", "no-store");
      res.json({ status, history });
    }
  );

  return router;
}
