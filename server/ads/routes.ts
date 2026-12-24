import { Router, type Response } from "express";
import {
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { RewardedAdService, sharedRewardedAdService } from "./rewardService";

export function createRewardedAdsRouter(
  rewardService: RewardedAdService = sharedRewardedAdService
): Router {
  const router = Router();
  router.use(requireAuthorizedFirebaseUser);

  router.get("/reward/status", async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await rewardService.getStatusForUserAsync(req.authUser!.uid));
  });

  router.post("/reward/session", async (req: AuthenticatedRequest, res: Response) => {
    const result = await rewardService.issueSessionAsync(req.authUser!.uid);
    if (!result.ok) {
      res.status(result.statusCode).json({
        error: result.error,
        errorType: result.statusCode === 429 ? "quota" : "unsupported",
      });
      return;
    }
    res.status(201).json({
      session: {
        sessionId: result.session.sessionId,
        nonce: result.session.nonce,
        provider: result.session.provider,
        rewardAmount: result.session.rewardAmount,
        expiresAt: result.session.expiresAt,
      },
    });
  });

  router.post("/reward/verify", async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as {
      sessionId?: string;
      transactionId?: string;
      signature?: string;
    };
    const result = await rewardService.verifyAndGrantReward({
      uid: req.authUser!.uid,
      sessionId: body.sessionId || "",
      transactionId: body.transactionId || "",
      signature: body.signature || "",
    });
    if (!result.ok) {
      res.status(result.statusCode).json({
        error: result.error,
        transaction: result.transaction,
        errorType: result.statusCode === 429 ? "quota" : "auth",
      });
      return;
    }
    res.json({
      ok: true,
      transaction: result.transaction,
      bonusBalanceToday: result.bonusBalanceToday,
    });
  });

  router.get("/reward/history", async (req: AuthenticatedRequest, res: Response) => {
    const limit = Number(req.query.limit || 50);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      history: await rewardService.getHistoryAsync(
        req.authUser!.uid,
        Number.isFinite(limit) ? limit : 50
      ),
    });
  });

  return router;
}
