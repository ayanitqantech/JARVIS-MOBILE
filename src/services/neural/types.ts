import type {
  AssistantSettings,
  ChatAttachment,
  ChatMessage,
  CustomInstructionsProfile,
  GeneratedMediaItem,
  LocalMemoryItem,
  NeuralSettings,
  ProviderId,
  RequestCapability,
  RequestClassificationType,
} from "../../types/jarvis";
import type { ProviderChatMessage } from "../providers/types";

export interface RequestClassification {
  type: RequestClassificationType;
  requiredCapability: RequestCapability;
  hasImages: boolean;
  hasBinaryPdf: boolean;
  hasTextDocuments: boolean;
  requiresPermissionGate: boolean;
  blockedReason?: string;
}

export interface OutboundDisclosureSummary {
  historyTurnsSent: number;
  memoriesInjected: number;
  customInstructionsApplied: boolean;
  attachmentsIncluded: number;
  redactionCount: number;
  redactedFieldTypes: string[];
}

export interface PrivacyFilteredPayload {
  providerMessages: ProviderChatMessage[];
  systemInstruction: string;
  disclosure: OutboundDisclosureSummary;
}

export interface NeuralExecuteInput {
  uid: string;
  messages: ChatMessage[];
  settings: AssistantSettings;
  pendingAttachments?: ChatAttachment[];
  explicitImageGen?: boolean;
  voiceMode?: boolean;
  signal?: AbortSignal;
}

export interface NeuralExecuteOutput {
  reply: string;
  providerId: string;
  modelId: string;
  classification: RequestClassificationType;
  requiredCapability: RequestCapability;
  fallbackUsed: boolean;
  slotUsed?: string;
  generatedMedia?: GeneratedMediaItem;
  autoSavedMemory?: LocalMemoryItem | null;
  disclosure: OutboundDisclosureSummary;
  blocked?: boolean;
}

export interface RetrievedNeuralContext {
  customInstructions: CustomInstructionsProfile;
  memories: LocalMemoryItem[];
  neuralSettings: NeuralSettings;
}

export type FallbackCandidate = {
  providerId: ProviderId;
  reason: string;
};
