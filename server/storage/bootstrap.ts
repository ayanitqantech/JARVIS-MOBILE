import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import { ServerQuotaService, sharedQuotaService } from "../quota/quotaService";
import { RewardedAdService, sharedRewardedAdService } from "../ads/rewardService";
import { SecureUploadService, sharedUploadService } from "../uploads/uploadService";
import {
  NotificationInfrastructureService,
  sharedNotificationService,
} from "../notifications/notificationService";
import { getConfiguredPlatformRepositories } from "./repositoryFactory";

export interface PlatformServicesBundle {
  readonly mode: "memory" | "firestore";
  readonly configStore: CentralConfigStore;
  readonly quotaService: ServerQuotaService;
  readonly rewardService: RewardedAdService;
  readonly uploadService: SecureUploadService;
  readonly notificationService: NotificationInfrastructureService;
}

/**
 * Returns durable Firestore-backed platform services when `STORAGE_BACKEND=firestore`
 * is configured; otherwise returns the existing in-memory singletons with zero
 * cloud/IAM dependencies (Spark-safe default).
 */
export async function initializePlatformServices(): Promise<PlatformServicesBundle> {
  const repos = getConfiguredPlatformRepositories();
  if (!repos) {
    // Even if metadata runs in explicit memory mode, production still requires
    // an explicit durable upload binary backend (or ALLOW_LOCAL_SANDBOX_UPLOADS=true)
    // and a strong UPLOAD_SIGNING_SECRET.
    sharedUploadService.assertSigningSecretConfigured();
    sharedCentralConfigStore.setFcmDispatchAvailable(
      sharedNotificationService.isFcmConfigured
    );
    console.info(
      `[storage] metadataBackend=memory binaryUploadBackend=${sharedUploadService.getBinaryBackendName()}`
    );
    return {
      mode: "memory",
      configStore: sharedCentralConfigStore,
      quotaService: sharedQuotaService,
      rewardService: sharedRewardedAdService,
      uploadService: sharedUploadService,
      notificationService: sharedNotificationService,
    };
  }

  const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
  try {
    await configStore.hydrateFromRepository();
  } catch (err) {
    const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production";
    const allowFallback =
      (process.env.ALLOW_CONFIG_FALLBACK_ON_STARTUP || "").trim().toLowerCase() === "true";
    const detail = err instanceof Error ? err.message : "unknown";
    if (isProd && !allowFallback) {
      throw new Error(
        `Production startup refused: unable to hydrate platform_config/v2 from Firestore (${detail}).`
      );
    }
    console.warn(
      `[storage] Failed to hydrate platform_config/v2 from Firestore (continuing with defaults): ${detail}`
    );
  }

  const quotaService = new ServerQuotaService(configStore, repos.quota);
  const rewardService = new RewardedAdService({
    configStore,
    quotaService,
    rewardRepo: repos.rewards,
  });
  const uploadService = new SecureUploadService({
    configStore,
    uploadRepo: repos.uploads,
    binaryStore: repos.binaryStore,
  });
  uploadService.assertSigningSecretConfigured();

  const notificationService = new NotificationInfrastructureService({
    configStore,
    notificationRepo: repos.notifications,
  });
  configStore.setFcmDispatchAvailable(notificationService.isFcmConfigured);

  console.info(
    `[storage] metadataBackend=firestore binaryUploadBackend=${uploadService.getBinaryBackendName()}`
  );

  return {
    mode: "firestore",
    configStore,
    quotaService,
    rewardService,
    uploadService,
    notificationService,
  };
}
