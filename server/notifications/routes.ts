import { Router, type Response } from "express";
import {
  requireAdminFirebaseUser,
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import type {
  AdminNotificationDispatchRequest,
  NotificationCategory,
} from "../../src/types/platformMilestones";
import {
  ALL_NOTIFICATION_CATEGORIES,
  maskPushToken,
  NotificationInfrastructureService,
  sharedNotificationService,
} from "./notificationService";

export function createNotificationsRouter(
  notificationService: NotificationInfrastructureService = sharedNotificationService
): Router {
  const router = Router();

  router.post(
    "/devices",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = (req.body || {}) as {
        deviceId?: string;
        token?: string;
        platform?: "android" | "ios" | "web";
        appVersion?: string;
      };
      if (typeof body.deviceId !== "string" || typeof body.token !== "string") {
        res.status(400).json({
          error: "deviceId and token must be strings.",
          errorType: "unsupported",
        });
        return;
      }
      const platform =
        body.platform === "android" || body.platform === "ios" || body.platform === "web"
          ? body.platform
          : "android";
      const result = await notificationService.registerDeviceTokenAsync({
        uid: req.authUser!.uid,
        deviceId: body.deviceId,
        token: body.token,
        platform,
        appVersion: typeof body.appVersion === "string" ? body.appVersion : undefined,
      });
      if (!result.ok) {
        res.status(result.statusCode).json({ error: result.error, errorType: "unsupported" });
        return;
      }
      res.status(201).json({
        ok: true,
        device: {
          ...result.device,
          token: maskPushToken(result.device.token),
        },
      });
    }
  );

  router.get(
    "/devices",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      res.json({ devices: await notificationService.listUserDevicesAsync(req.authUser!.uid) });
    }
  );

  router.delete(
    "/devices/:deviceId",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const removed = await notificationService.removeDeviceTokenAsync(
        req.authUser!.uid,
        String(req.params.deviceId || "")
      );
      res.json({ ok: removed });
    }
  );

  router.get(
    "/preferences",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      res.json(await notificationService.getPreferencesAsync(req.authUser!.uid));
    }
  );

  router.put(
    "/preferences",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = (req.body || {}) as {
        categories?: Partial<Record<NotificationCategory, boolean>>;
      };
      if (
        body.categories !== undefined &&
        (!body.categories || typeof body.categories !== "object" || Array.isArray(body.categories))
      ) {
        res.status(400).json({
          error: "categories must be a JSON object.",
          errorType: "unsupported",
        });
        return;
      }
      const updated = await notificationService.updatePreferencesAsync(
        req.authUser!.uid,
        body.categories || {}
      );
      res.json(updated);
    }
  );

  router.get(
    "/history",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const limit = Number(req.query.limit || 50);
      res.json({
        history: await notificationService.getHistoryAsync(
          req.authUser!.uid,
          Number.isFinite(limit) ? limit : 50
        ),
      });
    }
  );

  router.post(
    "/history/:notificationId/read",
    requireAuthorizedFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const ok = await notificationService.markReadAsync(
        req.authUser!.uid,
        String(req.params.notificationId || "")
      );
      if (!ok) {
        res.status(404).json({ error: "Notification not found.", errorType: "other" });
        return;
      }
      res.json({ ok: true });
    }
  );

  /** Future Milestone 8 Central Admin contract — verified admin-only dispatch API. */
  router.post(
    "/admin/dispatch",
    requireAdminFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = (req.body || {}) as Partial<AdminNotificationDispatchRequest>;
      if (!body.category || !ALL_NOTIFICATION_CATEGORIES.includes(body.category)) {
        res.status(400).json({
          error: `category must be one of: ${ALL_NOTIFICATION_CATEGORIES.join(", ")}`,
          errorType: "unsupported",
        });
        return;
      }
      if (
        !body.target ||
        typeof body.target !== "object" ||
        (body.target.mode !== "user" && body.target.mode !== "broadcast_active_devices")
      ) {
        res.status(400).json({ error: "Invalid dispatch target.", errorType: "unsupported" });
        return;
      }
      if (
        body.target.mode === "user" &&
        (typeof body.target.uid !== "string" || !body.target.uid.trim())
      ) {
        res.status(400).json({
          error: "target.uid must be a non-empty string.",
          errorType: "unsupported",
        });
        return;
      }
      if (typeof body.title !== "string" || typeof body.body !== "string") {
        res.status(400).json({
          error: "title and body must be strings.",
          errorType: "unsupported",
        });
        return;
      }
      if (
        body.metadata !== undefined &&
        (!body.metadata || typeof body.metadata !== "object" || Array.isArray(body.metadata))
      ) {
        res.status(400).json({
          error: "metadata must be a plain object.",
          errorType: "unsupported",
        });
        return;
      }
      const result = await notificationService.dispatch({
        target: body.target,
        category: body.category,
        title: body.title,
        body: body.body,
        deepLink: typeof body.deepLink === "string" ? body.deepLink : undefined,
        metadata: body.metadata,
      });
      res.status(result.ok ? 200 : 400).json(result);
    }
  );

  return router;
}
