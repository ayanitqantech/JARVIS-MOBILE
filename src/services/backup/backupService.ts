import type { BackupMetadataRecord } from "../../types/jarvis";
import {
  getCustomInstructions,
  saveCustomInstructions,
} from "../customInstructionsService";
import {
  appendBackupHistory,
  getBackupHistory,
  getImageFileSettings,
  getMemoryLimitsConfig,
  getNeuralSettings,
  getVoiceApiSettings,
  saveImageFileSettings,
  saveMemoryLimitsConfig,
  saveNeuralSettings,
  saveVoiceApiSettings,
} from "../localAccountStore";
import {
  listMemories,
  replaceAllMemoriesForRestore,
} from "../memoryService";
import {
  getLocalActiveProvider,
  setLocalActiveProvider,
} from "../secureKeyStorage";
import {
  computeCanonicalContentHash,
  decryptBackupEnvelope,
  encryptBackupPayload,
} from "./backupCrypto";
import { getValidGoogleDriveToken } from "./googleDriveAuth";
import {
  deleteDriveBackup,
  downloadDriveBackup,
  listDriveBackups,
  uploadDriveBackup,
} from "./googleDriveDestination";
import { triggerLocalEncryptedDownload } from "./localFileDestination";
import type {
  BackupDestinationId,
  DriveBackupEntry,
  EncryptedBackupEnvelope,
  JarvisBackupPayload,
} from "./types";
import { BACKUP_FORMAT_VERSION } from "./types";

export async function buildBackupPayloadForUid(
  uid: string
): Promise<JarvisBackupPayload> {
  const memories = listMemories(uid).map((m) => ({ ...m, uid }));
  const customInstructions = getCustomInstructions(uid);
  const neuralSettings = getNeuralSettings(uid);
  const memoryLimits = getMemoryLimitsConfig(uid);
  const voiceApiSettings = getVoiceApiSettings(uid);
  const imageFileSettings = getImageFileSettings(uid);
  const activeProvider = getLocalActiveProvider(uid) ?? undefined;

  // Strictly exclude API keys, OAuth tokens, passwords, and temporary media
  const core: Omit<JarvisBackupPayload, "createdAtMs" | "contentHash"> = {
    formatVersion: BACKUP_FORMAT_VERSION,
    ownerUid: uid,
    data: {
      memories,
      customInstructions,
      preferences: {
        activeProvider,
        neuralSettings,
        memoryLimits,
        voiceApiSettings,
        imageFileSettings,
      },
    },
  };

  const contentHash = await computeCanonicalContentHash(core);
  return {
    ...core,
    createdAtMs: Date.now(),
    contentHash,
  };
}

function makeBackupFileName(createdAtMs: number): string {
  const iso = new Date(createdAtMs).toISOString().replace(/[:.]/g, "-");
  return `jarvis-backup-${iso}.jarvis-backup.json`;
}

export async function createEncryptedBackupEnvelope(
  uid: string,
  passphrase: string,
  destination: BackupDestinationId,
  options?: { allowDuplicate?: boolean }
): Promise<{
  envelope: EncryptedBackupEnvelope;
  fileName: string;
  isDuplicate: boolean;
}> {
  const payload = await buildBackupPayloadForUid(uid);
  const recentHistory = getBackupHistory(uid);
  const existingDuplicate = recentHistory.some(
    (rec) =>
      rec.destination === destination && rec.contentHash === payload.contentHash
  );

  if (existingDuplicate && !options?.allowDuplicate) {
    return {
      envelope: await encryptBackupPayload(payload, passphrase),
      fileName: makeBackupFileName(payload.createdAtMs),
      isDuplicate: true,
    };
  }

  const envelope = await encryptBackupPayload(payload, passphrase);
  return {
    envelope,
    fileName: makeBackupFileName(payload.createdAtMs),
    isDuplicate: false,
  };
}

export async function exportLocalEncryptedBackup(params: {
  uid: string;
  passphrase: string;
  destination: "local_file" | "personal_pc";
  forceDuplicate?: boolean;
}): Promise<{
  skippedDuplicate: boolean;
  record?: BackupMetadataRecord;
  fileName: string;
}> {
  const { envelope, fileName, isDuplicate } = await createEncryptedBackupEnvelope(
    params.uid,
    params.passphrase,
    params.destination,
    { allowDuplicate: params.forceDuplicate }
  );

  if (isDuplicate && !params.forceDuplicate) {
    return { skippedDuplicate: true, fileName };
  }

  const sizeBytes = triggerLocalEncryptedDownload(fileName, envelope);
  const record: BackupMetadataRecord = {
    backupId: envelope.backupId,
    destination: params.destination,
    fileName,
    createdAtMs: envelope.createdAtMs,
    formatVersion: envelope.formatVersion,
    ownerUid: params.uid,
    contentHash: envelope.contentHash,
    sizeBytes,
    memoryCount: envelope.memoryCount,
  };
  appendBackupHistory(params.uid, record);
  return { skippedDuplicate: false, record, fileName };
}

export async function uploadEncryptedBackupToDrive(params: {
  uid: string;
  passphrase: string;
  forceDuplicate?: boolean;
}): Promise<{
  skippedDuplicate: boolean;
  entry?: DriveBackupEntry;
  record?: BackupMetadataRecord;
}> {
  const token = getValidGoogleDriveToken(params.uid);
  if (!token) {
    throw new Error("Connect Google Drive first to upload an encrypted backup.");
  }

  const payload = await buildBackupPayloadForUid(params.uid);
  const existingDrive = await listDriveBackups(token, params.uid);
  const hasSameHashOnDrive = existingDrive.some(
    (entry) => entry.contentHash && entry.contentHash === payload.contentHash
  );

  if (hasSameHashOnDrive && !params.forceDuplicate) {
    return { skippedDuplicate: true };
  }

  const envelope = await encryptBackupPayload(payload, params.passphrase);
  const fileName = makeBackupFileName(envelope.createdAtMs);
  const entry = await uploadDriveBackup({
    accessToken: token,
    fileName,
    envelope,
  });

  const record: BackupMetadataRecord = {
    backupId: envelope.backupId,
    destination: "google_drive",
    fileName: entry.name,
    createdAtMs: envelope.createdAtMs,
    formatVersion: envelope.formatVersion,
    ownerUid: params.uid,
    contentHash: envelope.contentHash,
    sizeBytes: entry.sizeBytes,
    memoryCount: envelope.memoryCount,
  };
  appendBackupHistory(params.uid, record);

  return { skippedDuplicate: false, entry, record };
}

export async function fetchDriveBackupList(
  uid: string
): Promise<DriveBackupEntry[]> {
  const token = getValidGoogleDriveToken(uid);
  if (!token) {
    throw new Error("Google Drive is not connected.");
  }
  return listDriveBackups(token, uid);
}

export async function removeDriveBackup(
  uid: string,
  fileId: string
): Promise<void> {
  const token = getValidGoogleDriveToken(uid);
  if (!token) {
    throw new Error("Google Drive is not connected.");
  }
  await deleteDriveBackup(token, fileId);
}

export async function restoreFromDriveBackup(params: {
  uid: string;
  fileId: string;
  passphrase: string;
}): Promise<{ restoredMemories: number; restoredAtMs: number }> {
  const token = getValidGoogleDriveToken(params.uid);
  if (!token) {
    throw new Error("Google Drive is not connected.");
  }
  const envelope = await downloadDriveBackup(token, params.fileId);
  return restoreFromEncryptedEnvelope({
    uid: params.uid,
    envelope,
    passphrase: params.passphrase,
  });
}

/**
 * Validates UID ownership, AES-GCM decryption, and SHA-256 integrity BEFORE writing state,
 * keeping a pre-restore rollback snapshot in memory in case any step throws.
 */
export async function restoreFromEncryptedEnvelope(params: {
  uid: string;
  envelope: EncryptedBackupEnvelope;
  passphrase: string;
}): Promise<{ restoredMemories: number; restoredAtMs: number }> {
  const { uid, envelope, passphrase } = params;
  const payload = await decryptBackupEnvelope(envelope, passphrase, uid);

  // Snapshot current state for atomic rollback if any restore step rejects (e.g. secret found inside data)
  const snapshot = {
    memories: listMemories(uid),
    customInstructions: getCustomInstructions(uid),
    neuralSettings: getNeuralSettings(uid),
    memoryLimits: getMemoryLimitsConfig(uid),
    voiceApiSettings: getVoiceApiSettings(uid),
    imageFileSettings: getImageFileSettings(uid),
    activeProvider: getLocalActiveProvider(uid),
  };

  try {
    const restoredMemories = replaceAllMemoriesForRestore(
      uid,
      payload.data.memories || []
    );

    if (payload.data.customInstructions) {
      saveCustomInstructions(uid, payload.data.customInstructions);
    }

    const prefs = payload.data.preferences;
    if (prefs) {
      if (prefs.neuralSettings) saveNeuralSettings(uid, prefs.neuralSettings);
      if (prefs.memoryLimits) saveMemoryLimitsConfig(uid, prefs.memoryLimits);
      if (prefs.voiceApiSettings) saveVoiceApiSettings(uid, prefs.voiceApiSettings);
      if (prefs.imageFileSettings) {
        saveImageFileSettings(uid, prefs.imageFileSettings);
      }
      if (prefs.activeProvider) {
        setLocalActiveProvider(uid, prefs.activeProvider);
      }
    }

    return {
      restoredMemories: restoredMemories.length,
      restoredAtMs: Date.now(),
    };
  } catch (err) {
    // Rollback atomically to pre-restore snapshot
    replaceAllMemoriesForRestore(uid, snapshot.memories);
    saveCustomInstructions(uid, snapshot.customInstructions);
    saveNeuralSettings(uid, snapshot.neuralSettings);
    saveMemoryLimitsConfig(uid, snapshot.memoryLimits);
    saveVoiceApiSettings(uid, snapshot.voiceApiSettings);
    saveImageFileSettings(uid, snapshot.imageFileSettings);
    if (snapshot.activeProvider) {
      setLocalActiveProvider(uid, snapshot.activeProvider);
    }
    throw err;
  }
}
