import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from "react";
import {
  UNIVERSAL_PROVIDER_TEMPLATES,
  VERIFIED_FREE_IMAGE_DEFAULT,
  VOICE_PROFILES,
} from "../../constants/jarvisDefaults";
import {
  getCapabilityDefaults,
  getImageFileSettings,
  saveImageFileSettings,
} from "../../services/localAccountStore";
import { isGatewayProviderType } from "../../services/providers/officialKeyLinks";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
  isFreeOpenRouterTextOnlyModel,
  searchUniversalCatalog,
} from "../../services/providers/universalModelRegistry";
import { isAutoModelSelection } from "../../services/routing/dynamicModelRouter";
import {
  assertSafeUniversalBaseUrl,
  createUniversalProviderInstance,
  deleteUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  getMigrationDiagnosticsSnapshot,
  normalizeEndpointUrl,
  refreshInstanceModelsAndCredits,
  removeProviderKeySlot,
  resolveCredentialMigrationConflict,
  saveProviderKeySlot,
  setCapabilityDefaultBinding,
  testUniversalProviderInstance,
  updateUniversalProviderInstance,
} from "../../services/providers/universalProviderService";
import { sanitizeSecretString } from "../../services/secureKeyStorage";
import type {
  ApiProtocolId,
  BuiltInProviderId,
  CapabilityDefaultsMap,
  CustomHttpProtocolConfig,
  ImageFileSettings,
  ProviderApiKeySlot,
  ProviderMigrationDiagnostics,
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";

interface UniversalProvidersPanelProps {
  uid: string;
  closeModalRef?: MutableRefObject<(() => boolean) | null>;
  onStateChanged?: () => void;
}

const CAPABILITY_META: Array<{
  key: UniversalCapabilityKey;
  label: string;
  description: string;
  advanced?: boolean;
}> = [
  {
    key: "chat",
    label: "Chat",
    description: "Default everyday conversation & general assistance",
  },
  {
    key: "reasoning",
    label: "Reasoning",
    description: "Deep analysis, coding & multi-step logic when Reasoning mode is on",
  },
  {
    key: "image_generation",
    label: "Image Generation",
    description: "Text-to-image & editing engine (free tier protected by default)",
  },
  {
    key: "vision",
    label: "Vision Analysis",
    description: "Image understanding, OCR & visual Q&A",
  },
  {
    key: "stt",
    label: "Voice Input (STT)",
    description: "Speech-to-text transcription for microphone & Voice Mode",
  },
  {
    key: "tts",
    label: "Voice Output (TTS)",
    description: "Spoken replies & natural neural voices",
  },
  {
    key: "video",
    label: "Video Understanding",
    description: "Video & multimodal media analysis",
    advanced: true,
  },
  {
    key: "embeddings",
    label: "Embeddings",
    description: "Vector embeddings for semantic retrieval",
    advanced: true,
  },
];

const PROTOCOL_LABELS: Record<ApiProtocolId, string> = {
  gemini_direct: "Gemini Direct (BYOK)",
  gemini_server: "Gemini Server",
  openai_chat: "OpenAI Chat",
  openai_responses: "OpenAI Responses",
  openai_images: "OpenAI Images",
  anthropic_messages: "Anthropic Messages",
  openrouter: "OpenRouter API",
  cloudflare_workers_ai: "Workers AI",
  huggingface_inference: "HF Router",
  pollinations: "Pollinations API",
  elevenlabs_tts: "ElevenLabs TTS",
  custom_http: "Custom HTTPS",
};

const TEMPLATE_ORDER: BuiltInProviderId[] = [
  "openai_compatible",
  "custom_http",
  "openrouter",
  "openai",
  "anthropic",
  "cloudflare",
  "groq",
  "deepseek",
  "mistral",
  "together",
  "fireworks",
  "huggingface",
  "pollinations",
  "elevenlabs",
  "gemini",
];

function formatInstanceStatus(inst: UniversalProviderInstance): {
  label: string;
  toneClass: string;
} {
  if (!inst.enabled) {
    return { label: "Disabled", toneClass: "text-zinc-400" };
  }
  switch (inst.connectionStatus) {
    case "connected":
      return { label: "Connected", toneClass: "text-emerald-300" };
    case "server_ready":
      return { label: "Server Ready", toneClass: "text-[var(--jarvis-accent-text)]" };
    case "configured":
      return { label: "Configured", toneClass: "text-[var(--jarvis-accent-text)]" };
    case "error":
      return { label: "Needs Attention", toneClass: "text-rose-300" };
    case "missing_key":
    default:
      return { label: "Missing Key", toneClass: "text-amber-300" };
  }
}

export function UniversalProvidersPanel({
  uid,
  closeModalRef,
  onStateChanged,
}: UniversalProvidersPanelProps) {
  const [instances, setInstances] = useState<UniversalProviderInstance[]>([]);
  const [capDefaults, setCapDefaults] = useState<CapabilityDefaultsMap>(() =>
    getCapabilityDefaults(uid)
  );
  const [imageSettings, setImageSettings] = useState<ImageFileSettings>(() =>
    getImageFileSettings(uid)
  );
  const [migrationDiag, setMigrationDiag] =
    useState<ProviderMigrationDiagnostics | null>(null);
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [showAdvancedCaps, setShowAdvancedCaps] = useState(false);

  // Catalog Explorer state
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogCap, setCatalogCap] = useState<UniversalCapabilityKey | "all">(
    "all"
  );
  const [catalogFreeOnly, setCatalogFreeOnly] = useState(false);

  // Configure Instance Modal state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftDisplayName, setDraftDisplayName] = useState("");
  const [draftBaseUrl, setDraftBaseUrl] = useState("");
  const [draftProtocol, setDraftProtocol] = useState<ApiProtocolId>("openai_chat");
  const [draftAccountId, setDraftAccountId] = useState("");
  const [draftCustomHttp, setDraftCustomHttp] = useState<CustomHttpProtocolConfig>({
    endpointUrl: "",
    method: "POST",
    authType: "bearer",
    authHeaderName: "Authorization",
    authQueryParam: "api_key",
    requestTemplateJson:
      '{\n  "model": "{{model}}",\n  "messages": [{ "role": "user", "content": "{{prompt}}" }]\n}',
    responseKind: "text_json",
    responseTextPath: "choices[0].message.content",
    responseImagePath: "data[0].b64_json",
    modelsEndpointUrl: "",
  });
  const [newSlotLabel, setNewSlotLabel] = useState("Primary Key");
  const [newSlotKey, setNewSlotKey] = useState("");
  const [newSlotId, setNewSlotId] = useState<string | undefined>("primary");
  const [modalFeedback, setModalFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [modalSaving, setModalSaving] = useState(false);

  // Add Provider Wizard state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addTemplateType, setAddTemplateType] =
    useState<BuiltInProviderId>("openai_compatible");
  const [addDisplayName, setAddDisplayName] = useState(
    UNIVERSAL_PROVIDER_TEMPLATES.openai_compatible.displayName
  );
  const [addBaseUrl, setAddBaseUrl] = useState(
    UNIVERSAL_PROVIDER_TEMPLATES.openai_compatible.defaultBaseUrl
  );
  const [addProtocol, setAddProtocol] = useState<ApiProtocolId>(
    UNIVERSAL_PROVIDER_TEMPLATES.openai_compatible.defaultProtocol
  );
  const [addAccountId, setAddAccountId] = useState("");
  const [addApiKey, setAddApiKey] = useState("");
  const [addEndpointCustom, setAddEndpointCustom] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [addSaving, setAddSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const list = await ensureUniversalProvidersInitialized(uid);
      const deduped = Array.from(
        new Map(list.map((p) => [p.instanceId, p])).values()
      );
      setInstances(deduped);
      setCapDefaults(getCapabilityDefaults(uid));
      setImageSettings(getImageFileSettings(uid));
      setMigrationDiag(getMigrationDiagnosticsSnapshot(uid));
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const editingInstance = useMemo(
    () => instances.find((p) => p.instanceId === editingId) || null,
    [instances, editingId]
  );

  useEffect(() => {
    if (!closeModalRef) return;
    closeModalRef.current = () => {
      if (editingId) {
        setEditingId(null);
        setModalFeedback(null);
        setNewSlotKey("");
        return true;
      }
      if (addModalOpen) {
        setAddModalOpen(false);
        setAddError(null);
        setAddApiKey("");
        return true;
      }
      return false;
    };
    return () => {
      closeModalRef.current = null;
    };
  }, [closeModalRef, editingId, addModalOpen]);

  const notifyParent = () => {
    setCapDefaults(getCapabilityDefaults(uid));
    setImageSettings(getImageFileSettings(uid));
    setMigrationDiag(getMigrationDiagnosticsSnapshot(uid));
    onStateChanged?.();
  };

  const handleResolveConflict = async (
    conflictId: string,
    resolution: "keep_canonical" | "import_secondary" | "replace_primary"
  ) => {
    setResolvingConflictId(conflictId);
    setFeedback(null);
    try {
      const res = await resolveCredentialMigrationConflict(
        uid,
        conflictId,
        resolution
      );
      setMigrationDiag(res.diagnostics);
      setInstances(
        Array.from(
          new Map(res.providers.map((p) => [p.instanceId, p])).values()
        )
      );
      setFeedback({
        ok: true,
        text:
          resolution === "import_secondary"
            ? "Imported legacy credential into an additional failover key slot without overwriting the primary slot."
            : resolution === "replace_primary"
              ? "Promoted legacy credential to Primary Key and preserved the previous key in a backup slot."
              : "Confirmed canonical Primary Key without deleting existing stored credentials.",
      });
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? sanitizeSecretString(err.message)
            : "Unable to resolve credential conflict.",
      });
    } finally {
      setResolvingConflictId(null);
    }
  };

  const openConfigureModal = (inst: UniversalProviderInstance) => {
    setEditingId(inst.instanceId);
    setDraftDisplayName(inst.displayName);
    setDraftBaseUrl(inst.baseUrl);
    setDraftProtocol(inst.protocol);
    setDraftAccountId(inst.accountId || "");
    if (inst.customHttp) {
      setDraftCustomHttp({ ...inst.customHttp });
    } else {
      setDraftCustomHttp({
        endpointUrl: inst.baseUrl || "",
        method: "POST",
        authType: "bearer",
        authHeaderName: "Authorization",
        authQueryParam: "api_key",
        requestTemplateJson:
          '{\n  "model": "{{model}}",\n  "messages": [{ "role": "user", "content": "{{prompt}}" }]\n}',
        responseKind: "text_json",
        responseTextPath: "choices[0].message.content",
        responseImagePath: "data[0].b64_json",
        modelsEndpointUrl: "",
      });
    }
    const primary = inst.keySlots.find((s) => s.slotId === "primary");
    if (primary && !primary.hasKey) {
      setNewSlotId("primary");
      setNewSlotLabel("Primary Key");
    } else {
      setNewSlotId(undefined);
      setNewSlotLabel(`Key Slot ${inst.keySlots.length + 1}`);
    }
    setNewSlotKey("");
    setModalFeedback(null);
  };

  const handleCapabilityProviderChange = async (
    cap: UniversalCapabilityKey,
    nextInstanceId: string
  ) => {
    setFeedback(null);
    const current = capDefaults[cap];
    let nextModelId = "";
    if (nextInstanceId === "device") {
      nextModelId =
        cap === "stt" ? "device_speech_recognition" : VOICE_PROFILES[2].id;
    } else {
      // Direct providers and gateways default to Auto ("") — dynamic discovery selects internally.
      nextModelId = "";
    }

    try {
      const updated = await setCapabilityDefaultBinding(uid, cap, {
        ...current,
        providerInstanceId: nextInstanceId,
        modelId: nextModelId,
        strictFreeOnly:
          cap === "image_generation"
            ? nextInstanceId === "cloudflare"
              ? true
              : false
            : current.strictFreeOnly,
      });
      setCapDefaults(updated);
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Unable to update capability default.",
      });
    }
  };

  const handleCapabilityModelChange = async (
    cap: UniversalCapabilityKey,
    nextModelId: string
  ) => {
    setFeedback(null);
    const current = capDefaults[cap];
    try {
      const updated = await setCapabilityDefaultBinding(uid, cap, {
        ...current,
        modelId: nextModelId,
      });
      setCapDefaults(updated);
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Unable to set default model.",
      });
    }
  };

  const handleCapabilityFallbackToggle = async (
    cap: UniversalCapabilityKey,
    allowFallback: boolean
  ) => {
    const current = capDefaults[cap];
    const updated = await setCapabilityDefaultBinding(uid, cap, {
      ...current,
      allowFallback,
    });
    setCapDefaults(updated);
    notifyParent();
  };

  const handleRestoreFreeImageDefault = async () => {
    setFeedback(null);
    const updated = await setCapabilityDefaultBinding(uid, "image_generation", {
      providerInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
      modelId: "",
      protocol: "cloudflare_workers_ai",
      allowFallback: false,
      strictFreeOnly: true,
    });
    saveImageFileSettings(uid, {
      imageGenProvider: "cloudflare",
      imageGenInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
      imageGenModelId: "",
      allowExplicitImageFallback: false,
      strictFreeImageProtection: true,
      userCustomizedImageDefault: false,
    });
    setCapDefaults(updated);
    setImageSettings(getImageFileSettings(uid));
    setFeedback({
      ok: true,
      text: "Restored free-tier Auto image routing (Cloudflare Workers AI).",
    });
    notifyParent();
  };

  const handleToggleStrictFreeImageGuard = async (enabled: boolean) => {
    const current = capDefaults.image_generation;
    const updated = await setCapabilityDefaultBinding(uid, "image_generation", {
      ...current,
      strictFreeOnly: enabled,
    });
    saveImageFileSettings(uid, { strictFreeImageProtection: enabled });
    setCapDefaults(updated);
    setImageSettings(getImageFileSettings(uid));
    notifyParent();
  };

  const handleToggleInstanceEnabled = async (
    inst: UniversalProviderInstance
  ) => {
    setBusyId(inst.instanceId);
    try {
      await updateUniversalProviderInstance(uid, inst.instanceId, {
        enabled: !inst.enabled,
      });
      await loadAll();
      notifyParent();
    } finally {
      setBusyId(null);
    }
  };

  const handleTestInstance = async (instanceId: string) => {
    setBusyId(instanceId);
    setFeedback(null);
    try {
      const res = await testUniversalProviderInstance(uid, instanceId);
      setFeedback({
        ok: res.ok,
        text: res.ok ? `${res.message} (${res.latencyMs} ms)` : res.message,
      });
      await loadAll();
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? sanitizeSecretString(err.message)
            : "Connection test failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncModels = async (instanceId: string) => {
    setBusyId(instanceId);
    setFeedback(null);
    try {
      const res = await refreshInstanceModelsAndCredits(uid, instanceId, {
        forceRefresh: true,
      });
      setFeedback({
        ok: true,
        text: `Synced ${res.models.length} models${
          res.creditsSummary?.label ? ` · ${res.creditsSummary.label}` : ""
        }.`,
      });
      await loadAll();
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? sanitizeSecretString(err.message)
            : "Model sync failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCustomInstance = async (instanceId: string) => {
    setBusyId(instanceId);
    setFeedback(null);
    try {
      await deleteUniversalProviderInstance(uid, instanceId);
      setFeedback({ ok: true, text: "Custom provider removed." });
      await loadAll();
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Unable to remove provider.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveInstanceModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingInstance || modalSaving) return;
    setModalSaving(true);
    setModalFeedback(null);

    try {
      await updateUniversalProviderInstance(uid, editingInstance.instanceId, {
        displayName: draftDisplayName,
        protocol: draftProtocol,
        baseUrl:
          editingInstance.protocol === "custom_http"
            ? draftCustomHttp.endpointUrl
            : draftBaseUrl,
        accountId:
          editingInstance.providerType === "cloudflare"
            ? draftAccountId
            : undefined,
        customHttp:
          editingInstance.protocol === "custom_http" ? draftCustomHttp : undefined,
      });

      if (editingInstance.providerType === "cloudflare" && draftAccountId.trim()) {
        saveImageFileSettings(uid, { cloudflareAccountId: draftAccountId.trim() });
      }

      if (newSlotKey.trim()) {
        await saveProviderKeySlot(uid, editingInstance.instanceId, {
          slotId: newSlotId,
          label: newSlotLabel || "Primary Key",
          apiKey: newSlotKey.trim(),
          makePrimary: !newSlotId || newSlotId === "primary",
        });
        setNewSlotKey("");
      }

      const testRes = await testUniversalProviderInstance(
        uid,
        editingInstance.instanceId
      );
      setModalFeedback({
        ok: testRes.ok,
        text: testRes.ok
          ? `Saved & verified: ${testRes.message}`
          : `Saved locally (${testRes.message})`,
      });
      await loadAll();
      notifyParent();
    } catch (err) {
      setModalFeedback({
        ok: false,
        text:
          err instanceof Error
            ? sanitizeSecretString(err.message)
            : "Unable to save provider settings.",
      });
    } finally {
      setModalSaving(false);
    }
  };

  const handleSlotAction = async (
    action: "make_primary" | "toggle" | "remove",
    slot: ProviderApiKeySlot
  ) => {
    if (!editingInstance || modalSaving) return;
    setModalSaving(true);
    setModalFeedback(null);
    try {
      if (action === "remove") {
        await removeProviderKeySlot(uid, editingInstance.instanceId, slot.slotId);
      } else if (action === "make_primary") {
        await saveProviderKeySlot(uid, editingInstance.instanceId, {
          slotId: slot.slotId,
          label: slot.label,
          makePrimary: true,
        });
      } else {
        await saveProviderKeySlot(uid, editingInstance.instanceId, {
          slotId: slot.slotId,
          label: slot.label,
          enabled: !slot.enabled,
        });
      }
      await loadAll();
      notifyParent();
    } catch (err) {
      setModalFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Slot update failed.",
      });
    } finally {
      setModalSaving(false);
    }
  };

  const handleSelectTemplateInWizard = (type: BuiltInProviderId) => {
    setAddTemplateType(type);
    const tpl = UNIVERSAL_PROVIDER_TEMPLATES[type];
    setAddDisplayName(tpl.displayName);
    setAddBaseUrl(tpl.defaultBaseUrl);
    setAddProtocol(tpl.defaultProtocol);
    setAddError(null);
  };

  const handleCreateInstance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addSaving) return;
    setAddSaving(true);
    setAddError(null);
    try {
      if (addTemplateType === "custom_http") {
        assertSafeUniversalBaseUrl(addEndpointCustom);
      } else {
        assertSafeUniversalBaseUrl(addBaseUrl, addTemplateType === "gemini");
      }

      const created = await createUniversalProviderInstance(uid, {
        providerType: addTemplateType,
        displayName: addDisplayName,
        baseUrl: addTemplateType === "custom_http" ? addEndpointCustom : addBaseUrl,
        protocol: addProtocol,
        accountId: addAccountId || undefined,
        initialApiKey: addApiKey.trim() || undefined,
        customHttp:
          addTemplateType === "custom_http"
            ? {
                ...draftCustomHttp,
                endpointUrl: addEndpointCustom,
              }
            : undefined,
      });

      if (addApiKey.trim()) {
        await testUniversalProviderInstance(uid, created.instanceId);
      }

      setAddModalOpen(false);
      setAddApiKey("");
      setAddEndpointCustom("");
      setFeedback({
        ok: true,
        text: `Added ${created.displayName} to your local provider registry.`,
      });
      await loadAll();
      notifyParent();
    } catch (err) {
      setAddError(
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Unable to add AI provider."
      );
    } finally {
      setAddSaving(false);
    }
  };

  const handleAssignCatalogModel = async (
    instance: UniversalProviderInstance,
    model: UniversalModelRecord
  ) => {
    const capToAssign: UniversalCapabilityKey =
      catalogCap !== "all"
        ? catalogCap
        : model.capabilities.image_generation
          ? "image_generation"
          : model.capabilities.reasoning && !model.capabilities.chat
            ? "reasoning"
            : model.capabilities.vision && !model.capabilities.chat
              ? "vision"
              : model.capabilities.embeddings
                ? "embeddings"
                : model.capabilities.stt
                  ? "stt"
                  : model.capabilities.tts
                    ? "tts"
                    : "chat";

    try {
      const current = capDefaults[capToAssign];
      const updated = await setCapabilityDefaultBinding(uid, capToAssign, {
        ...current,
        providerInstanceId: instance.instanceId,
        modelId: model.id,
        strictFreeOnly:
          capToAssign === "image_generation"
            ? instance.providerType === "cloudflare"
            : current.strictFreeOnly,
      });
      setCapDefaults(updated);
      setFeedback({
        ok: true,
        text: `Set ${instance.displayName} · ${model.displayName} as default for ${
          CAPABILITY_META.find((c) => c.key === capToAssign)?.label || capToAssign
        }.`,
      });
      notifyParent();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Unable to assign model.",
      });
    }
  };

  const catalogMatches = useMemo(() => {
    if (!catalogOpen) return [];
    const gatewayOnly = instances.filter((i) =>
      isGatewayProviderType(i.providerType)
    );
    return searchUniversalCatalog({
      uid,
      instances: gatewayOnly,
      query: catalogQuery,
      capability: catalogCap,
      freeOnly: catalogFreeOnly,
    });
  }, [uid, instances, catalogOpen, catalogQuery, catalogCap, catalogFreeOnly]);

  const imageBinding = capDefaults.image_generation;
  const isVerifiedFreeImageActive =
    imageBinding.providerInstanceId === VERIFIED_FREE_IMAGE_DEFAULT.instanceId &&
    Boolean(imageBinding.strictFreeOnly ?? true);

  const activeImageInstance = instances.find(
    (p) => p.instanceId === imageBinding.providerInstanceId
  );

  const unresolvedConflicts = useMemo(
    () => (migrationDiag?.conflicts || []).filter((c) => !c.resolved),
    [migrationDiag]
  );

  const existingDuplicateBuiltIn = useMemo(() => {
    if (
      addTemplateType === "openai_compatible" ||
      addTemplateType === "custom_http"
    ) {
      return null;
    }
    const tpl = UNIVERSAL_PROVIDER_TEMPLATES[addTemplateType];
    const normNew = normalizeEndpointUrl(addBaseUrl);
    const normTpl = normalizeEndpointUrl(tpl.defaultBaseUrl);
    return (
      instances.find(
        (p) =>
          p.providerType === addTemplateType &&
          (normalizeEndpointUrl(p.baseUrl) === normNew ||
            normNew === normTpl ||
            !normNew)
      ) || null
    );
  }, [addTemplateType, addBaseUrl, instances]);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 px-1">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-white">
            AI Providers &amp; Models
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Single source of truth for all provider credentials, key rotation slots, and capability defaults.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAddModalOpen(true)}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[var(--jarvis-accent)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          <span>Add Provider</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
            feedback.ok
              ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
              : "border-rose-400/30 bg-rose-500/10 text-rose-200"
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span className="break-words">{feedback.text}</span>
        </div>
      )}

      {unresolvedConflicts.length > 0 && (
        <div className="space-y-2.5 rounded-2xl border border-amber-400/35 bg-amber-500/10 p-4">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-amber-100">
                Credential Migration Review ({unresolvedConflicts.length})
              </p>
              <p className="mt-0.5 text-[11px] text-amber-200/90 leading-relaxed">
                Both a legacy credential and a different canonical key exist on this device. Neither key was overwritten or deleted. Choose how to keep them:
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {unresolvedConflicts.map((conflict) => {
              const busyConflict = resolvingConflictId === conflict.id;
              return (
                <div
                  key={conflict.id}
                  className="rounded-xl border border-amber-400/25 bg-[#0F1115] p-3 space-y-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">
                      {conflict.targetInstanceId} (from {conflict.sourceSlot})
                    </span>
                    <span className="font-mono text-amber-200">
                      Canonical {conflict.maskedCanonicalKey} vs Legacy{" "}
                      {conflict.maskedLegacyKey}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={busyConflict}
                      onClick={() =>
                        void handleResolveConflict(
                          conflict.id,
                          "import_secondary"
                        )
                      }
                      className="rounded-lg border border-[var(--jarvis-accent)]/35 bg-[var(--jarvis-accent-soft)] px-2.5 py-1.5 font-medium text-[var(--jarvis-accent-text)] hover:bg-[var(--jarvis-accent-soft)] disabled:opacity-50"
                    >
                      Add Legacy as Backup Slot
                    </button>
                    <button
                      type="button"
                      disabled={busyConflict}
                      onClick={() =>
                        void handleResolveConflict(conflict.id, "keep_canonical")
                      }
                      className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50"
                    >
                      Keep Canonical Primary
                    </button>
                    <button
                      type="button"
                      disabled={busyConflict}
                      onClick={() =>
                        void handleResolveConflict(
                          conflict.id,
                          "replace_primary"
                        )
                      }
                      className="rounded-lg border border-amber-400/35 bg-amber-500/20 px-2.5 py-1.5 font-medium text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
                    >
                      Use Legacy as Primary
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Verified Free Image Generation Default + Strict Guard */}
      <div className="rounded-2xl border border-[var(--jarvis-accent)]/25 bg-[#171a22] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[var(--jarvis-accent-text)]" />
              <p className="text-sm font-semibold text-white">
                {isVerifiedFreeImageActive
                  ? "Verified Free Image Default Active"
                  : "Custom Image Engine Active"}
              </p>
            </div>
            <p className="mt-1 text-xs text-zinc-300 break-words">
              {isVerifiedFreeImageActive
                ? "Cloudflare Workers AI · Auto (free-tier dynamic selection)"
                : `${activeImageInstance?.displayName || imageBinding.providerInstanceId} · ${
                    activeImageInstance && isGatewayProviderType(activeImageInstance.providerType)
                      ? isAutoModelSelection(imageBinding.modelId)
                        ? "Auto (Recommended)"
                        : imageBinding.modelId
                      : "Automatic model handling"
                  }`}
            </p>
          </div>
          {!isVerifiedFreeImageActive && (
            <button
              type="button"
              onClick={() => void handleRestoreFreeImageDefault()}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-[var(--jarvis-accent)]/30 bg-[var(--jarvis-accent-soft)] px-3 text-xs font-semibold text-[var(--jarvis-accent-text)] hover:bg-[var(--jarvis-accent-soft)] whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restore Free</span>
            </button>
          )}
        </div>

        <label className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#0F1115] px-3 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-zinc-200">
              Strict Free-Tier Image Guard
            </span>
            <span className="block text-[11px] text-zinc-400">
              Blocks silent fallback to paid models when daily free quota (429) is reached.
            </span>
          </div>
          <input
            type="checkbox"
            checked={Boolean(
              imageBinding.strictFreeOnly ?? imageSettings.strictFreeImageProtection ?? true
            )}
            onChange={(e) =>
              void handleToggleStrictFreeImageGuard(e.target.checked)
            }
            className="h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>
      </div>

      {/* Default Models by Capability */}
      <div className="rounded-2xl border border-white/10 bg-[#171a22] p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-white">
              Default Models by Capability
            </h3>
            <p className="text-[11px] text-zinc-400">
              Each capability routes independently and lists compatible models only.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {CAPABILITY_META.filter((c) => !c.advanced || showAdvancedCaps).map(
            (capMeta) => {
              const cap = capMeta.key;
              const binding = capDefaults[cap];
              const compatibleProviders = instances.filter((inst) => {
                if (!inst.enabled) return false;
                if (inst.providerType === "elevenlabs" && cap !== "tts") {
                  return false;
                }
                if (inst.capabilities[cap]) return true;
                return (
                  filterModelsByCapability(
                    getMergedModelsForInstance(uid, inst),
                    cap
                  ).length > 0
                );
              });

              const selectedInst = instances.find(
                (p) => p.instanceId === binding.providerInstanceId
              );
              const modelsForProvider = selectedInst
                ? filterModelsByCapability(
                    getMergedModelsForInstance(uid, selectedInst),
                    cap
                  )
                : [];
              const strictImgOpenRouterReject =
                cap === "image_generation" &&
                selectedInst?.providerType === "openrouter" &&
                isFreeOpenRouterTextOnlyModel(binding.modelId);

              return (
                <div
                  key={cap}
                  className="rounded-xl border border-white/8 bg-[#0F1115] p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white">
                        {capMeta.label}
                      </p>
                      <p className="text-[11px] text-zinc-400 truncate">
                        {capMeta.description}
                      </p>
                    </div>
                    <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(binding.allowFallback)}
                        onChange={(e) =>
                          void handleCapabilityFallbackToggle(cap, e.target.checked)
                        }
                        className="h-3.5 w-3.5 accent-[var(--jarvis-accent)]"
                      />
                      <span className="whitespace-nowrap">Fallback</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label={`${capMeta.label} provider`}
                      value={binding.providerInstanceId}
                      onChange={(e) =>
                        void handleCapabilityProviderChange(cap, e.target.value)
                      }
                      className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#171a22] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
                    >
                      {(cap === "stt" || cap === "tts") && (
                        <option value="device">Android / Device Speech (Built-in)</option>
                      )}
                      {compatibleProviders.map((inst) => {
                        const hasKey =
                          inst.serverManaged ||
                          !inst.requiresApiKey ||
                          inst.keySlots.some((s) => s.enabled && s.hasKey);
                        return (
                          <option key={inst.instanceId} value={inst.instanceId}>
                            {inst.displayName}
                            {hasKey ? "" : " (Needs Key)"}
                          </option>
                        );
                      })}
                    </select>

                    {binding.providerInstanceId === "device" ? (
                      <select
                        aria-label={`${capMeta.label} voice or engine`}
                        value={binding.modelId}
                        onChange={(e) =>
                          void handleCapabilityModelChange(cap, e.target.value)
                        }
                        className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#171a22] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
                      >
                        {cap === "stt" ? (
                          <option value="device_speech_recognition">
                            On-Device Speech Recognition
                          </option>
                        ) : (
                          VOICE_PROFILES.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} ({v.tone})
                            </option>
                          ))
                        )}
                      </select>
                    ) : selectedInst && isGatewayProviderType(selectedInst.providerType) ? (
                      modelsForProvider.length > 0 ? (
                        <select
                          aria-label={`${capMeta.label} model`}
                          value={isAutoModelSelection(binding.modelId) ? "" : binding.modelId}
                          onChange={(e) =>
                            void handleCapabilityModelChange(cap, e.target.value)
                          }
                          className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#171a22] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
                        >
                          <option value="">Auto (Recommended)</option>
                          {modelsForProvider.map((m) => (
                            <option
                              key={m.id}
                              value={m.id}
                              disabled={m.isAvailable === false}
                            >
                              {m.displayName}
                              {m.isAvailable === false
                                ? " (Unavailable)"
                                : m.pricingTier === "free"
                                  ? " (Free)"
                                  : ""}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="flex min-h-[44px] items-center rounded-xl border border-white/10 bg-[#171a22] px-3 text-[11px] text-zinc-400">
                          Auto (Sync gateway to fetch models)
                        </div>
                      )
                    ) : (
                      <div className="flex min-h-[44px] items-center rounded-xl border border-white/10 bg-[#171a22] px-3 text-[11px] text-zinc-400">
                        Automatic model handling
                      </div>
                    )}
                  </div>

                  {strictImgOpenRouterReject && (
                    <p className="text-[11px] text-amber-300">
                      Text-only OpenRouter `:free` models cannot generate images. Choose another image model.
                    </p>
                  )}
                </div>
              );
            }
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowAdvancedCaps((v) => !v)}
          className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#0F1115] text-xs font-medium text-zinc-300 hover:bg-white/5"
        >
          {showAdvancedCaps ? (
            <>
              <ChevronUp className="h-4 w-4" />
              <span>Hide Advanced Capabilities</span>
            </>
          ) : (
            <>
              <ChevronDown className="h-4 w-4" />
              <span>Show Video &amp; Embeddings Defaults</span>
            </>
          )}
        </button>
      </div>

      {/* Model Catalog Explorer */}
      <div className="rounded-2xl border border-white/10 bg-[#171a22] overflow-hidden">
        <button
          type="button"
          onClick={() => setCatalogOpen((v) => !v)}
          className="flex min-h-[52px] w-full items-center justify-between px-4 text-left hover:bg-white/[0.03]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Search className="h-4 w-4 text-[var(--jarvis-accent-text)] shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">
                Gateway Model Catalog Explorer
              </p>
              <p className="text-[11px] text-zinc-400 truncate">
                Search fetched models across enabled AI gateways (direct providers manage models automatically)
              </p>
            </div>
          </div>
          {catalogOpen ? (
            <ChevronUp className="h-4 w-4 text-zinc-400 shrink-0" />
          ) : (
            <ChevronDown className="h-4 w-4 text-zinc-400 shrink-0" />
          )}
        </button>

        {catalogOpen && (
          <div className="border-t border-white/8 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="search"
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
                placeholder="Search models (e.g. llama, claude, flux, free)..."
                className="min-h-[44px] flex-1 rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white placeholder:text-zinc-500 focus:border-[var(--jarvis-accent)] focus:outline-none"
              />
              <select
                aria-label="Filter catalog by capability"
                value={catalogCap}
                onChange={(e) =>
                  setCatalogCap(e.target.value as UniversalCapabilityKey | "all")
                }
                className="min-h-[44px] rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
              >
                <option value="all">All Capabilities</option>
                {CAPABILITY_META.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={catalogFreeOnly}
                onChange={(e) => setCatalogFreeOnly(e.target.checked)}
                className="h-4 w-4 accent-[var(--jarvis-accent)]"
              />
              <span>Free-tier models only</span>
            </label>

            <div className="max-h-72 overflow-y-auto space-y-2 pr-0.5">
              {catalogMatches.length === 0 ? (
                <p className="py-4 text-center text-xs text-zinc-400">
                  No models matched your filter. Sync a provider below to discover live models.
                </p>
              ) : (
                catalogMatches.slice(0, 40).map(({ instance, model }) => (
                  <div
                    key={`${instance.instanceId}:${model.id}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#0F1115] px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-white truncate">
                        {model.displayName}
                      </p>
                      <p className="text-[11px] text-zinc-400 truncate">
                        {instance.displayName} ·{" "}
                        {model.pricingTier === "free"
                          ? "Free"
                          : model.pricingSummary || model.id}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleAssignCatalogModel(instance, model)}
                      className="min-h-[38px] shrink-0 rounded-xl border border-[var(--jarvis-accent)]/30 bg-[var(--jarvis-accent-soft)] px-3 text-[11px] font-semibold text-[var(--jarvis-accent-text)] hover:bg-[var(--jarvis-accent-soft)] whitespace-nowrap"
                    >
                      Set Default
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Configured Provider Cards */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h3 className="font-display text-sm font-semibold text-white">
            Configured Providers ({instances.length})
          </h3>
        </div>

        {loading && instances.length === 0 ? (
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-[#171a22] p-4 text-xs text-zinc-300">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--jarvis-accent-text)]" />
            <span>Loading provider configurations...</span>
          </div>
        ) : (
          instances.map((inst) => {
            const status = formatInstanceStatus(inst);
            const activeSlot =
              inst.keySlots.find((s) => s.slotId === inst.activeSlotId) ||
              inst.keySlots[0];
            const keyedCount = inst.keySlots.filter((s) => s.hasKey).length;
            const isBusy = busyId === inst.instanceId;
            const isChatDefault =
              capDefaults.chat.providerInstanceId === inst.instanceId;
            const isImgDefault =
              capDefaults.image_generation.providerInstanceId === inst.instanceId;

            return (
              <div
                key={inst.instanceId}
                className={`rounded-2xl border p-4 space-y-3 transition-colors ${
                  isChatDefault
                    ? "border-[var(--jarvis-accent)]/45 bg-[#232734]"
                    : "border-white/10 bg-[#171a22]"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="font-display text-sm font-semibold text-white truncate">
                        {inst.displayName}
                      </h4>
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      <span className={status.toneClass}>{status.label}</span>
                      {" · "}
                      {PROTOCOL_LABELS[inst.protocol]}
                      {isChatDefault ? " · Chat Default" : ""}
                      {isImgDefault ? " · Image Default" : ""}
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-400 break-words">
                      {inst.lastStatusMessage}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={inst.enabled}
                    aria-label={`Enable ${inst.displayName}`}
                    disabled={isBusy}
                    onClick={() => void handleToggleInstanceEnabled(inst)}
                    className={`relative inline-flex h-8 w-14 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                      inst.enabled
                        ? "border-[var(--jarvis-accent)]/40 bg-[var(--jarvis-accent)]"
                        : "border-white/15 bg-[#0F1115]"
                    }`}
                  >
                    <span
                      className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform ${
                        inst.enabled ? "translate-x-7" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>

                {inst.creditsSummary?.label && (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-200">
                    <Coins className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{inst.creditsSummary.label}</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#0F1115] px-3 py-2 text-xs">
                  <span className="text-zinc-400 shrink-0">
                    {inst.serverManaged ? "Access" : "Credentials"}
                  </span>
                  <span className="font-mono text-zinc-200 truncate">
                    {inst.serverManaged
                      ? "Server-Managed"
                      : keyedCount > 0
                        ? `${activeSlot?.maskedKey || "Configured"} · ${keyedCount} slot(s)`
                        : "Not set"}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => openConfigureModal(inst)}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/5 px-3 text-xs font-medium text-zinc-100 hover:bg-white/10 whitespace-nowrap"
                  >
                    <Sliders className="h-3.5 w-3.5 text-[var(--jarvis-accent-text)]" />
                    <span>Configure</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleTestInstance(inst.instanceId)}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent)]/10 px-3 text-xs font-medium text-[var(--jarvis-accent-text)] hover:bg-[var(--jarvis-accent-soft)] whitespace-nowrap"
                  >
                    {isBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    <span>Test</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleSyncModels(inst.instanceId)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/5 px-3 text-xs font-medium text-zinc-200 hover:bg-white/10 whitespace-nowrap"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Sync</span>
                  </button>

                  {!inst.builtIn && (
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Remove ${inst.displayName}`}
                      onClick={() =>
                        void handleDeleteCustomInstance(inst.instanceId)
                      }
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-rose-400/25 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Configure Provider & Key Slots Modal */}
      {editingInstance && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <form
            onSubmit={handleSaveInstanceModal}
            className="w-full max-w-[410px] max-h-[88vh] max-h-[88dvh] overflow-y-auto rounded-3xl border border-white/15 bg-[#171a22] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-display text-base font-semibold text-white truncate">
                  Configure {editingInstance.displayName}
                </h3>
                <p className="text-[11px] text-zinc-400 truncate">
                  {UNIVERSAL_PROVIDER_TEMPLATES[editingInstance.providerType]
                    ?.pricingNote || editingInstance.providerType}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close configure modal"
                onClick={() => {
                  setEditingId(null);
                  setModalFeedback(null);
                  setNewSlotKey("");
                }}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-zinc-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {modalFeedback && (
              <div
                className={`rounded-xl border px-3 py-2 text-xs break-words ${
                  modalFeedback.ok
                    ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-400/30 bg-rose-500/10 text-rose-200"
                }`}
              >
                {modalFeedback.text}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  Display Name
                </label>
                <input
                  type="text"
                  value={draftDisplayName}
                  onChange={(e) => setDraftDisplayName(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
                />
              </div>

              {(
                UNIVERSAL_PROVIDER_TEMPLATES[editingInstance.providerType]
                  ?.supportedProtocols.length || 0
              ) > 1 && (
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    API Protocol
                  </label>
                  <select
                    value={draftProtocol}
                    onChange={(e) =>
                      setDraftProtocol(e.target.value as ApiProtocolId)
                    }
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
                  >
                    {UNIVERSAL_PROVIDER_TEMPLATES[
                      editingInstance.providerType
                    ].supportedProtocols.map((proto) => (
                      <option key={proto} value={proto}>
                        {PROTOCOL_LABELS[proto]}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {editingInstance.protocol !== "custom_http" &&
                !editingInstance.serverManaged && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-300 mb-1">
                      HTTPS Base URL
                    </label>
                    <input
                      type="url"
                      value={draftBaseUrl}
                      onChange={(e) => setDraftBaseUrl(e.target.value)}
                      placeholder="https://api.example.com/v1"
                      className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 font-mono text-xs text-white placeholder:text-zinc-500 focus:border-[var(--jarvis-accent)] focus:outline-none"
                    />
                  </div>
                )}

              {editingInstance.providerType === "cloudflare" && (
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    Cloudflare Account ID (Optional for BYOK / Model Discovery)
                  </label>
                  <input
                    type="text"
                    value={draftAccountId}
                    onChange={(e) => setDraftAccountId(e.target.value)}
                    placeholder="32-character Cloudflare Account ID"
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 font-mono text-xs text-white placeholder:text-zinc-500 focus:border-[var(--jarvis-accent)] focus:outline-none"
                  />
                </div>
              )}

              {editingInstance.protocol === "custom_http" && (
                <div className="space-y-2.5 rounded-2xl border border-white/10 bg-[#0F1115] p-3">
                  <p className="text-xs font-semibold text-white">
                    Custom HTTPS Request &amp; Response Extractor
                  </p>
                  <input
                    type="url"
                    value={draftCustomHttp.endpointUrl}
                    onChange={(e) =>
                      setDraftCustomHttp((prev) => ({
                        ...prev,
                        endpointUrl: e.target.value,
                      }))
                    }
                    placeholder="https://api.example.com/v1/generate"
                    className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#171a22] px-3 font-mono text-xs text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={draftCustomHttp.authType}
                      onChange={(e) =>
                        setDraftCustomHttp((prev) => ({
                          ...prev,
                          authType: e.target.value as CustomHttpProtocolConfig["authType"],
                        }))
                      }
                      className="min-h-[42px] rounded-xl border border-white/15 bg-[#171a22] px-2.5 text-xs text-white"
                    >
                      <option value="bearer">Bearer Header</option>
                      <option value="header">Custom Header</option>
                      <option value="query">Query Param</option>
                      <option value="none">No Auth</option>
                    </select>
                    <select
                      value={draftCustomHttp.responseKind}
                      onChange={(e) =>
                        setDraftCustomHttp((prev) => ({
                          ...prev,
                          responseKind: e.target.value as CustomHttpProtocolConfig["responseKind"],
                        }))
                      }
                      className="min-h-[42px] rounded-xl border border-white/15 bg-[#171a22] px-2.5 text-xs text-white"
                    >
                      <option value="text_json">JSON Text Response</option>
                      <option value="image_json">JSON Base64/URL Image</option>
                      <option value="image_binary">Binary Image Response</option>
                      <option value="sse_openai">OpenAI SSE Stream</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={draftCustomHttp.requestTemplateJson}
                    onChange={(e) =>
                      setDraftCustomHttp((prev) => ({
                        ...prev,
                        requestTemplateJson: e.target.value,
                      }))
                    }
                    placeholder='{"model":"{{model}}","prompt":"{{prompt}}"}'
                    className="w-full rounded-xl border border-white/15 bg-[#171a22] p-2.5 font-mono text-[11px] text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={draftCustomHttp.responseTextPath || ""}
                      onChange={(e) =>
                        setDraftCustomHttp((prev) => ({
                          ...prev,
                          responseTextPath: e.target.value,
                        }))
                      }
                      placeholder="Text JSONPath (e.g. choices[0].message.content)"
                      className="min-h-[40px] rounded-xl border border-white/15 bg-[#171a22] px-2.5 font-mono text-[11px] text-white"
                    />
                    <input
                      type="text"
                      value={draftCustomHttp.responseImagePath || ""}
                      onChange={(e) =>
                        setDraftCustomHttp((prev) => ({
                          ...prev,
                          responseImagePath: e.target.value,
                        }))
                      }
                      placeholder="Image JSONPath (e.g. data[0].b64_json)"
                      className="min-h-[40px] rounded-xl border border-white/15 bg-[#171a22] px-2.5 font-mono text-[11px] text-white"
                    />
                  </div>
                </div>
              )}

              {/* Multi-Key Slots Section */}
              {!editingInstance.serverManaged && (
                <div className="space-y-2.5 rounded-2xl border border-white/10 bg-[#0F1115] p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      Encrypted API Key Slots
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setNewSlotId(undefined);
                        setNewSlotLabel(
                          `Key ${editingInstance.keySlots.length + 1}`
                        );
                        setNewSlotKey("");
                      }}
                      className="text-[11px] font-medium text-[var(--jarvis-accent-text)] hover:text-[var(--jarvis-accent-text)]"
                    >
                      + New Slot
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {editingInstance.keySlots.map((slot) => {
                      const isPrimary =
                        editingInstance.activeSlotId === slot.slotId;
                      return (
                        <div
                          key={slot.slotId}
                          className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#171a22] px-2.5 py-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-white truncate">
                              {slot.label}
                              {isPrimary ? " · Active" : ""}
                              {!slot.enabled ? " · Paused" : ""}
                            </p>
                            <p className="font-mono text-zinc-400 truncate">
                              {slot.hasKey
                                ? `${slot.maskedKey} (${
                                    slot.storageMode === "ios_keychain"
                                      ? "Keychain"
                                      : slot.storageMode === "android_keystore"
                                        ? "Keystore"
                                        : "Session"
                                  })`
                                : "Empty slot"}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {!isPrimary && slot.hasKey && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSlotAction("make_primary", slot)
                                }
                                className="rounded-lg border border-[var(--jarvis-accent)]/30 bg-[var(--jarvis-accent-soft)] px-2 py-1 text-[10px] font-semibold text-[var(--jarvis-accent-text)]"
                              >
                                Use First
                              </button>
                            )}
                            {slot.hasKey && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSlotAction("remove", slot)
                                }
                                aria-label={`Delete key slot ${slot.label}`}
                                className="rounded-lg border border-rose-400/25 bg-rose-500/10 p-1.5 text-rose-200"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-2 pt-1 border-t border-white/8">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={newSlotLabel}
                        onChange={(e) => setNewSlotLabel(e.target.value)}
                        placeholder="Slot label"
                        className="min-h-[40px] rounded-xl border border-white/15 bg-[#171a22] px-2.5 text-xs text-white"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setNewSlotId("primary");
                          setNewSlotLabel("Primary Key");
                        }}
                        className="min-h-[40px] rounded-xl border border-white/12 bg-white/5 px-2.5 text-[11px] text-zinc-300"
                      >
                        {newSlotId === "primary"
                          ? "Updating Primary Slot"
                          : "Target: New Slot"}
                      </button>
                    </div>
                    <input
                      type="password"
                      autoComplete="off"
                      value={newSlotKey}
                      onChange={(e) => setNewSlotKey(e.target.value)}
                      placeholder={
                        UNIVERSAL_PROVIDER_TEMPLATES[
                          editingInstance.providerType
                        ]?.keyPlaceholder || "Paste API key..."
                      }
                      className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#171a22] px-3 font-mono text-xs text-white placeholder:text-zinc-500 focus:border-[var(--jarvis-accent)] focus:outline-none"
                    />
                    <p className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                      <ShieldCheck className="h-3.5 w-3.5 text-[var(--jarvis-accent-text)] shrink-0" />
                      <span>
                        Keys are encrypted in device Keychain / Keystore and automatically fail over on 429/401 across enabled slots.
                      </span>
                    </p>
                  </div>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={modalSaving}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--jarvis-accent)] text-sm font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50"
            >
              {modalSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{modalSaving ? "Saving & Testing..." : "Save & Test"}</span>
            </button>
          </form>
        </div>
      )}

      {/* Add Provider Wizard Modal */}
      {addModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <form
            onSubmit={handleCreateInstance}
            className="w-full max-w-[410px] max-h-[88vh] max-h-[88dvh] overflow-y-auto rounded-3xl border border-white/15 bg-[#171a22] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-semibold text-white">
                  Add AI Provider
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Add another OpenRouter, OpenAI-compatible, or custom HTTPS endpoint.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close add provider modal"
                onClick={() => {
                  setAddModalOpen(false);
                  setAddError(null);
                  setAddApiKey("");
                }}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-zinc-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {addError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="break-words">{addError}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1">
                Provider Template
              </label>
              <select
                value={addTemplateType}
                onChange={(e) =>
                  handleSelectTemplateInWizard(e.target.value as BuiltInProviderId)
                }
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
              >
                {TEMPLATE_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {UNIVERSAL_PROVIDER_TEMPLATES[id].displayName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1">
                Custom Label
              </label>
              <input
                type="text"
                required
                value={addDisplayName}
                onChange={(e) => setAddDisplayName(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
              />
            </div>

            {UNIVERSAL_PROVIDER_TEMPLATES[addTemplateType].supportedProtocols.length >
              1 && (
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  API Protocol
                </label>
                <select
                  value={addProtocol}
                  onChange={(e) =>
                    setAddProtocol(e.target.value as ApiProtocolId)
                  }
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 text-xs text-white focus:border-[var(--jarvis-accent)] focus:outline-none"
                >
                  {UNIVERSAL_PROVIDER_TEMPLATES[
                    addTemplateType
                  ].supportedProtocols.map((proto) => (
                    <option key={proto} value={proto}>
                      {PROTOCOL_LABELS[proto]}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {addTemplateType === "custom_http" ? (
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  HTTPS Endpoint URL
                </label>
                <input
                  type="url"
                  required
                  value={addEndpointCustom}
                  onChange={(e) => setAddEndpointCustom(e.target.value)}
                  placeholder="https://my-api.example.com/v1/infer"
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 font-mono text-xs text-white"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  HTTPS Base URL
                </label>
                <input
                  type="url"
                  required={addTemplateType !== "gemini"}
                  value={addBaseUrl}
                  onChange={(e) => setAddBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 font-mono text-xs text-white"
                />
              </div>
            )}

            {addTemplateType === "cloudflare" && (
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  Cloudflare Account ID
                </label>
                <input
                  type="text"
                  value={addAccountId}
                  onChange={(e) => setAddAccountId(e.target.value)}
                  placeholder="32-char Cloudflare Account ID"
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 font-mono text-xs text-white"
                />
              </div>
            )}

            {UNIVERSAL_PROVIDER_TEMPLATES[addTemplateType].requiresApiKey && (
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  API Key (Optional now — encrypted locally)
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={addApiKey}
                  onChange={(e) => setAddApiKey(e.target.value)}
                  placeholder={
                    UNIVERSAL_PROVIDER_TEMPLATES[addTemplateType].keyPlaceholder ||
                    "Paste API key"
                  }
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#0F1115] px-3 font-mono text-xs text-white"
                />
              </div>
            )}

            {existingDuplicateBuiltIn && (
              <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 space-y-2 text-xs text-amber-100">
                <p className="leading-relaxed">
                  <strong>{existingDuplicateBuiltIn.displayName}</strong> is already configured for this endpoint. Add additional API key slots inside its Configure modal, or enter a different custom HTTPS base URL.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const target = existingDuplicateBuiltIn;
                    setAddModalOpen(false);
                    setAddError(null);
                    setAddApiKey("");
                    openConfigureModal(target);
                  }}
                  className="rounded-lg border border-[var(--jarvis-accent)]/35 bg-[var(--jarvis-accent-soft)] px-3 py-1.5 text-[11px] font-semibold text-[var(--jarvis-accent-text)] hover:bg-[var(--jarvis-accent-soft)]"
                >
                  Open Configure ({existingDuplicateBuiltIn.displayName})
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={addSaving || Boolean(existingDuplicateBuiltIn)}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--jarvis-accent)] text-sm font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50"
            >
              {addSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              <span>{addSaving ? "Adding Provider..." : "Add Provider"}</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
