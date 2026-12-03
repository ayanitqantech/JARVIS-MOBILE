import type {
  CapabilityDefaultsMap,
  CustomInstructionsProfile,
  ImageFileSettings,
  LocalMemoryItem,
  MemoryLimitsConfig,
  NeuralSettings,
  ProviderId,
  UniversalProviderInstance,
  VoiceApiSettings,
} from "../../types/jarvis";

export const BACKUP_FORMAT_VERSION = 2;

export type BackupDestinationId = "google_drive" | "personal_pc" | "local_file";

export interface JarvisBackupPayload {
  formatVersion: number;
  ownerUid: string;
  createdAtMs: number;
  contentHash: string;
  data: {
    memories: LocalMemoryItem[];
    customInstructions: CustomInstructionsProfile;
    preferences: {
      activeProvider?: ProviderId;
      neuralSettings: NeuralSettings;
      memoryLimits: MemoryLimitsConfig;
      voiceApiSettings: VoiceApiSettings;
      imageFileSettings: ImageFileSettings;
      universalProviders?: UniversalProviderInstance[];
      capabilityDefaults?: CapabilityDefaultsMap;
    };
  };
}

export interface EncryptedBackupEnvelope {
  app: "jarvis-mobile";
  formatVersion: number;
  backupId: string;
  ownerUid: string;
  createdAtMs: number;
  contentHash: string;
  memoryCount: number;
  kdf: {
    algorithm: "PBKDF2";
    hash: "SHA-256";
    iterations: number;
    saltBase64: string;
  };
  cipher: {
    algorithm: "AES-GCM";
    ivBase64: string;
    ciphertextBase64: string;
  };
}

export interface DriveBackupEntry {
  fileId: string;
  name: string;
  createdTime: string;
  sizeBytes: number;
  ownerUid: string;
  contentHash: string;
  formatVersion: number;
}
