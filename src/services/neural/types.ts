import type {
  AiExecutionMode,
  AssistantSettings,
  ChatAttachment,
  ChatMessage,
  CustomInstructionsProfile,
  GeneratedMediaItem,
  ImageProviderId,
  ImageQualityTier,
  LocalMemoryItem,
  NeuralSettings,
  ProviderId,
  RequestCapability,
  RequestClassificationType,
} from "../../types/jarvis";
import type { AgentMetaJsonPayload } from "../agents/resultFormatter";
import type { AgentResult } from "../agents/types";
import type { ProviderChatMessage } from "../providers/types";

export interface NeuralAgentExecutionHint {
  agentId?: string;
  capability?: string;
  input: Record<string, unknown>;
  userConfirmed?: boolean;
  timeoutMs?: number;
  skipCache?: boolean;
}

export interface RequestClassification {
  type: RequestClassificationType;
  requiredCapability: RequestCapability;
  hasImages: boolean;
  hasBinaryPdf: boolean;
  hasTextDocuments: boolean;
  requiresPermissionGate: boolean;
  isImageEdit?: boolean;
  usesThreadImageContext?: boolean;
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

export interface NeuralAgentStatusUpdate {
  readonly state: "searching" | "summarizing" | "done" | "error";
  readonly agentId: string;
  readonly query?: string;
}

export interface NeuralExecuteInput {
  uid: string;
  threadId?: string;
  messages: ChatMessage[];
  settings: AssistantSettings;
  pendingAttachments?: ChatAttachment[];
  allowImplicitImageGen?: boolean;
  explicitImageGen?: boolean;
  aspectRatio?: "1:1" | "3:4" | "4:3" | "9:16" | "16:9";
  imageProviderId?: ImageProviderId;
  imageInstanceId?: string;
  imageModelId?: string;
  imageQuality?: ImageQualityTier;
  numberOfImages?: number;
  reasoningMode?: boolean;
  executionMode?: AiExecutionMode;
  overrideProviderInstanceId?: string;
  overrideModelId?: string;
  voiceMode?: boolean;
  signal?: AbortSignal;
  onStreamText?: (accumulatedText: string, deltaText: string) => void;
  agentRequest?: NeuralAgentExecutionHint;
  enableAutoWebSearch?: boolean;
  forceWebSearch?: boolean;
  onAgentStatus?: (status: NeuralAgentStatusUpdate) => void;
}

export interface NeuralExecuteOutput {
  reply: string;
  providerId: string;
  modelId: string;
  executionMode?: AiExecutionMode;
  classification: RequestClassificationType;
  requiredCapability: RequestCapability;
  fallbackUsed: boolean;
  slotUsed?: string;
  generatedMedia?: GeneratedMediaItem;
  generatedMediaList?: GeneratedMediaItem[];
  autoSavedMemory?: LocalMemoryItem | null;
  disclosure: OutboundDisclosureSummary;
  blocked?: boolean;
  agentResult?: AgentResult;
  agentMeta?: AgentMetaJsonPayload;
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
