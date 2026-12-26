import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Coins,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from "react";
import {
  UNIVERSAL_PROVIDER_TEMPLATES,
  VOICE_PROFILES,
} from "../../constants/jarvisDefaults";
import {
  getAiExecutionMode,
  getCapabilityDefaults,
  getRoutingPreferences,
  saveAiExecutionMode,
  saveCapabilityDefaults,
  saveImageFileSettings,
  saveRoutingPreferences,
} from "../../services/localAccountStore";
import { isManagedAiConfigured } from "../../services/managed/managedConfig";
import { getPersonalUsageSnapshot } from "../../services/managed/managedUsageService";
import { openExternalUrl } from "../../services/platform/externalBrowser";
import {
  getOfficialKeyUrl,
  isGatewayProviderType,
  OFFICIAL_PROVIDER_LINKS,
  PRIMARY_DIRECT_PROVIDERS,
  PRIMARY_GATEWAYS,
  SECONDARY_DIRECT_PROVIDERS,
} from "../../services/providers/officialKeyLinks";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
  getModelCatalogCacheStatus,
  searchUniversalCatalog,
} from "../../services/providers/universalModelRegistry";
import {
  assertSafeUniversalBaseUrl,
  createUniversalProviderInstance,
  deleteUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  getMigrationDiagnosticsSnapshot,
  refreshInstanceModelsAndCredits,
  removeProviderKeySlot,
  resolveCredentialMigrationConflict,
  saveProviderKeySlot,
  setCapabilityDefaultBinding,
  testUniversalProviderInstance,
  updateUniversalProviderInstance,
} from "../../services/providers/universalProviderService";
import {
  clearDiagnosticEvents,
  getDiagnosticEvents,
  getTargetHealthSnapshots,
  resetTargetCircuit,
  type DiagnosticEvent,
  type RoutingPreferences,
  type TargetHealthSnapshot,
} from "../../services/routing/routingEngine";
import { isAutoModelSelection } from "../../services/routing/dynamicModelRouter";
import { sanitizeSecretString } from "../../services/secureKeyStorage";
import type {
  AiExecutionMode,
  ApiProtocolId,
  BuiltInProviderId,
  CapabilityDefaultsMap,
  CustomHttpProtocolConfig,
  ProviderMigrationDiagnostics,
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";
import { ManagedAiStatusPanel } from "./ManagedAiStatusPanel";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_ALERT_WARN,
  UI_BTN_ACCENT_SOFT,
  UI_BTN_DANGER_SOFT,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_CARD_COMPACT,
  UI_DIALOG,
  UI_INPUT,
  UI_INPUT_SM,
  UI_INSET,
  UI_LABEL,
  UI_SEGMENT_ACTIVE,
  UI_SEGMENT_INACTIVE,
  UI_SEGMENT_TRACK,
  UI_SELECT_SM,
  UI_TEXTAREA,
} from "./uiTokens";

type HubTab = "providers" | "gateways" | "fallback" | "diagnostics";

interface ApiManagementHubProps {
  uid: string;
  executionMode?: AiExecutionMode;
  closeModalRef?: MutableRefObject<(() => boolean) | null>;
  onModeChanged?: (mode: AiExecutionMode) => void;
  onStateChanged?: () => void;
}

const CAPABILITY_LABELS: Array<{ key: UniversalCapabilityKey; label: string }> = [
  { key: "chat", label: "Chat" },
  { key: "reasoning", label: "Reasoning" },
  { key: "vision", label: "Vision & Image Understanding" },
  { key: "image_generation", label: "Image Generation" },
  { key: "stt", label: "Speech-to-Text (STT)" },
  { key: "tts", label: "Text-to-Speech (TTS)" },
  { key: "video", label: "Video Understanding" },
  { key: "embeddings", label: "Embeddings" },
];

const DEFAULT_CUSTOM_HTTP: CustomHttpProtocolConfig = {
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
};

function inferCapabilityForModel(
  model: UniversalModelRecord
): UniversalCapabilityKey {
  if (model.capabilities.image_generation) return "image_generation";
  if (model.capabilities.reasoning) return "reasoning";
  if (model.capabilities.vision) return "vision";
  if (model.capabilities.tts) return "tts";
  if (model.capabilities.stt) return "stt";
  if (model.capabilities.video) return "video";
  if (model.capabilities.embeddings) return "embeddings";
  return "chat";
}

export function ApiManagementHub({
  uid,
  executionMode,
  closeModalRef,
  onModeChanged,
  onStateChanged,
}: ApiManagementHubProps) {
  const resolveInitialMode = (): AiExecutionMode =>
    executionMode ??
    getAiExecutionMode(uid) ??
    (isManagedAiConfigured() ? "managed" : "personal");

  const [activeMode, setActiveMode] = useState<AiExecutionMode>(resolveInitialMode);
  const [modeTab, setModeTab] = useState<AiExecutionMode>(resolveInitialMode);
  const [tab, setTab] = useState<HubTab>("providers");
  const [instances, setInstances] = useState<UniversalProviderInstance[]>([]);
  const [loading, setLoading] = useState(true);
  const [routingPrefs, setRoutingPrefs] = useState<RoutingPreferences>(() =>
    getRoutingPreferences(uid)
  );
  const [capDefaults, setCapDefaults] = useState<CapabilityDefaultsMap>(() =>
    getCapabilityDefaults(uid)
  );
  const [health, setHealth] = useState<TargetHealthSnapshot[]>([]);
  const [events, setEvents] = useState<DiagnosticEvent[]>([]);
  const [migrationDiag, setMigrationDiag] = useState<ProviderMigrationDiagnostics>(() =>
    getMigrationDiagnosticsSnapshot(uid)
  );
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);

  const [editing, setEditing] = useState<UniversalProviderInstance | null>(null);
  const [addGatewayOpen, setAddGatewayOpen] = useState(false);
  const [showSecondary, setShowSecondary] = useState(false);
  const [showCatalogExplorer, setShowCatalogExplorer] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  );

  // Gateway Model Catalog Explorer state
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogCapability, setCatalogCapability] = useState<
    UniversalCapabilityKey | "all"
  >("all");
  const [catalogFreeOnly, setCatalogFreeOnly] = useState(false);

  // Editor form states
  const [keyInput, setKeyInput] = useState("");
  const [keyLabel, setKeyLabel] = useState("Primary Key");
  const [showKey, setShowKey] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [customKeyUrlInput, setCustomKeyUrlInput] = useState("");
  const [accountIdInput, setAccountIdInput] = useState("");
  const [allowLocalHttp, setAllowLocalHttp] = useState(false);
  const [selectedModelInput, setSelectedModelInput] = useState("");
  const [customHttpInput, setCustomHttpInput] = useState<CustomHttpProtocolConfig>({
    ...DEFAULT_CUSTOM_HTTP,
  });
  const [saving, setSaving] = useState(false);

  // Add Provider / Gateway modal states
  const [newTemplateType, setNewTemplateType] = useState<
    "openai_compatible" | "custom_http"
  >("openai_compatible");
  const [newGwName, setNewGwName] = useState("");
  const [newGwBaseUrl, setNewGwBaseUrl] = useState("");
  const [newGwKey, setNewGwKey] = useState("");
  const [newGwKeyUrl, setNewGwKeyUrl] = useState("");
  const [newGwResponseKind, setNewGwResponseKind] =
    useState<CustomHttpProtocolConfig["responseKind"]>("text_json");

  const reloadAll = useCallback(async () => {
    setLoading(true);
    try {
      const list = await ensureUniversalProvidersInitialized(uid);
      setInstances(list);
      setRoutingPrefs(getRoutingPreferences(uid));
      setCapDefaults(getCapabilityDefaults(uid));
      setHealth(getTargetHealthSnapshots(uid));
      setEvents(getDiagnosticEvents(uid));
      setMigrationDiag(getMigrationDiagnosticsSnapshot(uid));
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    void reloadAll();
  }, [reloadAll]);

  useEffect(() => {
    if (executionMode) {
      setActiveMode(executionMode);
    }
  }, [executionMode]);

  const handleSelectExecutionMode = (nextMode: AiExecutionMode) => {
    if (nextMode === "managed" && !isManagedAiConfigured()) {
      setModeTab("managed");
      setNotice({
        kind: "err",
        text: "JARVIS AI is not configured in this build. Use Personal AI (BYOK) with your own API key.",
      });
      return;
    }
    saveAiExecutionMode(uid, nextMode);
    setActiveMode(nextMode);
    setModeTab(nextMode);
    setNotice({
      kind: "ok",
      text:
        nextMode === "managed"
          ? "Switched to JARVIS Managed AI."
          : "Switched to Personal AI (BYOK).",
    });
    onModeChanged?.(nextMode);
    onStateChanged?.();
  };

  const personalUsage = useMemo(
    () => getPersonalUsageSnapshot(uid),
    [uid, events.length, activeMode]
  );

  const unresolvedConflicts = useMemo(
    () => (migrationDiag.conflicts || []).filter((c) => !c.resolved),
    [migrationDiag.conflicts]
  );

  useEffect(() => {
    if (!closeModalRef) return;
    closeModalRef.current = () => {
      if (editing) {
        setEditing(null);
        return true;
      }
      if (addGatewayOpen) {
        setAddGatewayOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      closeModalRef.current = null;
    };
  }, [closeModalRef, editing, addGatewayOpen]);

  const directInstances = useMemo(() => {
    const map = new Map(instances.map((i) => [i.instanceId, i]));
    const primary = PRIMARY_DIRECT_PROVIDERS.map((id) => map.get(id)).filter(
      (i): i is UniversalProviderInstance => Boolean(i)
    );
    const secondary = SECONDARY_DIRECT_PROVIDERS.map((id) => map.get(id)).filter(
      (i): i is UniversalProviderInstance => Boolean(i)
    );
    const customDirect = instances.filter(
      (i) =>
        !isGatewayProviderType(i.providerType) &&
        !PRIMARY_DIRECT_PROVIDERS.includes(i.providerType) &&
        !SECONDARY_DIRECT_PROVIDERS.includes(i.providerType)
    );
    return { primary, secondary: [...secondary, ...customDirect] };
  }, [instances]);

  const gatewayInstances = useMemo(() => {
    const builtInIds = new Set<string>(PRIMARY_GATEWAYS);
    const list = instances.filter(
      (i) =>
        isGatewayProviderType(i.providerType) || builtInIds.has(i.instanceId)
    );
    const orderMap = new Map(
      routingPrefs.gatewayPriorityOrder.map((id, idx) => [id, idx])
    );
    return [...list].sort((a, b) => {
      const aDef = routingPrefs.defaultGatewayId === a.instanceId ? -1 : 0;
      const bDef = routingPrefs.defaultGatewayId === b.instanceId ? -1 : 0;
      if (aDef !== bDef) return aDef - bDef;
      return (orderMap.get(a.instanceId) ?? 99) - (orderMap.get(b.instanceId) ?? 99);
    });
  }, [instances, routingPrefs]);

  const catalogMatches = useMemo(() => {
    if (!showCatalogExplorer) return [];
    const gatewayList = instances.filter((i) =>
      isGatewayProviderType(i.providerType)
    );
    return searchUniversalCatalog({
      uid,
      instances: gatewayList,
      query: catalogQuery,
      capability: catalogCapability,
      freeOnly: catalogFreeOnly,
    }).slice(0, 60);
  }, [
    showCatalogExplorer,
    uid,
    instances,
    catalogQuery,
    catalogCapability,
    catalogFreeOnly,
  ]);

  const openEditor = (inst: UniversalProviderInstance) => {
    setEditing(inst);
    setKeyInput("");
    setKeyLabel(
      inst.keySlots.some((s) => s.hasKey)
        ? `Backup Key ${inst.keySlots.length + 1}`
        : "Primary Key"
    );
    setShowKey(false);
    setBaseUrlInput(inst.baseUrl || "");
    setDisplayNameInput(inst.displayName);
    setCustomKeyUrlInput(inst.customKeyUrl || "");
    setAccountIdInput(inst.accountId || "");
    setAllowLocalHttp(Boolean(inst.allowLocalHttp));
    setSelectedModelInput(
      isGatewayProviderType(inst.providerType) ? inst.selectedModelId || "" : ""
    );
    setCustomHttpInput(
      inst.customHttp
        ? { ...DEFAULT_CUSTOM_HTTP, ...inst.customHttp }
        : { ...DEFAULT_CUSTOM_HTTP, endpointUrl: inst.baseUrl || "" }
    );
    setNotice(null);
  };

  const handleOpenExternalKey = async (
    providerType: BuiltInProviderId,
    customOverride?: string
  ) => {
    const url = getOfficialKeyUrl(providerType, customOverride);
    if (!url) {
      setNotice({
        kind: "err",
        text: "No key portal URL configured for this custom entry.",
      });
      return;
    }
    const ok = await openExternalUrl(url, { allowLocalhost: false });
    if (!ok) {
      setNotice({
        kind: "err",
        text: "Could not open the external browser. Please copy the official URL manually.",
      });
    }
  };

  const handleResolveConflict = async (
    conflictId: string,
    resolution: "keep_canonical" | "import_secondary" | "replace_primary"
  ) => {
    setResolvingConflictId(conflictId);
    setNotice(null);
    try {
      const res = await resolveCredentialMigrationConflict(
        uid,
        conflictId,
        resolution
      );
      setMigrationDiag(res.diagnostics);
      setInstances(res.providers);
      setNotice({
        kind: "ok",
        text:
          resolution === "import_secondary"
            ? "Legacy key added as a backup slot."
            : resolution === "replace_primary"
              ? "Legacy key set as the primary slot."
              : "Canonical primary key retained.",
      });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text:
          err instanceof Error ? err.message : "Could not resolve conflict.",
      });
    } finally {
      setResolvingConflictId(null);
    }
  };

  const handleSaveEditor = async () => {
    if (!editing) return;
    setSaving(true);
    setNotice(null);
    try {
      const nextUrl = baseUrlInput.trim();
      if (editing.providerType === "custom_http") {
        const endpoint = assertSafeUniversalBaseUrl(
          customHttpInput.endpointUrl.trim()
        );
        if (!endpoint) {
          throw new Error(
            "Enter a valid HTTPS endpoint URL for this custom provider."
          );
        }
        await updateUniversalProviderInstance(uid, editing.instanceId, {
          displayName: displayNameInput.trim() || editing.displayName,
          customKeyUrl: customKeyUrlInput.trim(),
          customHttp: {
            ...customHttpInput,
            endpointUrl: endpoint,
          },
        });
      } else {
        if (nextUrl) {
          assertSafeUniversalBaseUrl(
            nextUrl,
            editing.providerType === "gemini",
            editing.providerType === "omniroute" && allowLocalHttp
          );
        }
        const trimmedAccountId = accountIdInput.trim();
        await updateUniversalProviderInstance(uid, editing.instanceId, {
          displayName: displayNameInput.trim() || editing.displayName,
          baseUrl: nextUrl || editing.baseUrl,
          customKeyUrl: customKeyUrlInput.trim(),
          allowLocalHttp,
          ...(editing.providerType === "cloudflare"
            ? { accountId: trimmedAccountId }
            : {}),
          ...(isGatewayProviderType(editing.providerType)
            ? { selectedModelId: selectedModelInput }
            : { selectedModelId: "" }),
        });
        if (editing.providerType === "cloudflare") {
          saveImageFileSettings(uid, { cloudflareAccountId: trimmedAccountId });
        }
      }
      if (keyInput.trim()) {
        const hasAnyKey = editing.keySlots.some((s) => s.hasKey);
        const slotId = hasAnyKey
          ? `slot_${Date.now().toString(36)}`
          : "primary";
        await saveProviderKeySlot(uid, editing.instanceId, {
          slotId,
          label: keyLabel.trim() || (hasAnyKey ? "Backup Key" : "Primary Key"),
          apiKey: keyInput.trim(),
          makePrimary: !hasAnyKey,
        });
      }
      await reloadAll();
      const updatedList = await ensureUniversalProvidersInitialized(uid);
      const updated = updatedList.find((p) => p.instanceId === editing.instanceId);
      if (updated) setEditing(updated);
      setKeyInput("");
      setNotice({
        kind: "ok",
        text: `${displayNameInput.trim() || editing.displayName} saved locally (encrypted).`,
      });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to save configuration.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handlePromoteSlot = async (
    instanceId: string,
    slotId: string,
    label: string
  ) => {
    setSaving(true);
    setNotice(null);
    try {
      await saveProviderKeySlot(uid, instanceId, {
        slotId,
        label,
        makePrimary: true,
      });
      await reloadAll();
      const updatedList = await ensureUniversalProvidersInitialized(uid);
      const updated = updatedList.find((p) => p.instanceId === instanceId);
      if (updated) setEditing(updated);
      setNotice({ kind: "ok", text: `"${label}" promoted to primary key slot.` });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text:
          err instanceof Error ? err.message : "Failed to promote key slot.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (inst: UniversalProviderInstance, slotId?: string) => {
    setTestingId(inst.instanceId);
    setNotice(null);
    try {
      const res = await testUniversalProviderInstance(uid, inst.instanceId, {
        slotId,
      });
      await reloadAll();
      setNotice({
        kind: res.ok ? "ok" : "err",
        text: `${inst.displayName}: ${sanitizeSecretString(res.message)} (${res.latencyMs} ms)`,
      });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Connection test failed.",
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleFetchModels = async (inst: UniversalProviderInstance) => {
    setFetchingId(inst.instanceId);
    setNotice(null);
    try {
      const res = await refreshInstanceModelsAndCredits(uid, inst.instanceId, {
        forceRefresh: true,
      });
      await reloadAll();
      const creditNote = res.creditsSummary?.label
        ? ` · ${res.creditsSummary.label}`
        : "";
      setNotice({
        kind: "ok",
        text: `Fetched ${res.models.length} models from ${inst.displayName}${creditNote}.`,
      });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to fetch models.",
      });
    } finally {
      setFetchingId(null);
    }
  };

  const handleToggleEnabled = async (inst: UniversalProviderInstance) => {
    await updateUniversalProviderInstance(uid, inst.instanceId, {
      enabled: !inst.enabled,
    });
    await reloadAll();
    onStateChanged?.();
  };

  const handleSelectGatewayModel = async (
    inst: UniversalProviderInstance,
    nextModelId: string
  ) => {
    if (!isGatewayProviderType(inst.providerType)) return;
    const normalized = nextModelId.trim();
    await updateUniversalProviderInstance(uid, inst.instanceId, {
      selectedModelId: normalized,
    });
    const currentCaps = getCapabilityDefaults(uid);
    const patch: Partial<CapabilityDefaultsMap> = {};
    (Object.keys(currentCaps) as UniversalCapabilityKey[]).forEach((capKey) => {
      if (currentCaps[capKey].providerInstanceId === inst.instanceId) {
        patch[capKey] = {
          ...currentCaps[capKey],
          modelId: normalized,
        };
      }
    });
    if (Object.keys(patch).length > 0) {
      saveCapabilityDefaults(uid, patch);
    }
    await reloadAll();
    setNotice({
      kind: "ok",
      text: normalized
        ? `${inst.displayName} model set to ${normalized}.`
        : `${inst.displayName} switched to Auto (Recommended).`,
    });
    onStateChanged?.();
  };

  const handleAssignCatalogModel = async (
    instance: UniversalProviderInstance,
    model: UniversalModelRecord
  ) => {
    const capKey =
      catalogCapability !== "all"
        ? catalogCapability
        : inferCapabilityForModel(model);
    try {
      const current = capDefaults[capKey];
      const next = await setCapabilityDefaultBinding(uid, capKey, {
        providerInstanceId: instance.instanceId,
        modelId: model.id,
        protocol: instance.protocol,
        allowFallback: current?.allowFallback ?? true,
      });
      setCapDefaults(next);
      setNotice({
        kind: "ok",
        text: `Default ${capKey.replace("_", " ")} model set to ${model.displayName} (${instance.displayName}).`,
      });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text:
          err instanceof Error ? err.message : "Could not set default model.",
      });
    }
  };

  const handleRemoveSlot = async (instanceId: string, slotId: string) => {
    await removeProviderKeySlot(uid, instanceId, slotId);
    await reloadAll();
    const updatedList = await ensureUniversalProvidersInitialized(uid);
    const updated = updatedList.find((p) => p.instanceId === instanceId);
    if (updated) setEditing(updated);
    onStateChanged?.();
  };

  const handleSetDefaultGateway = (instanceId: string) => {
    const next = saveRoutingPreferences(uid, {
      defaultGatewayId: instanceId,
    });
    setRoutingPrefs(next);
    setNotice({ kind: "ok", text: "Default AI Gateway updated." });
    onStateChanged?.();
  };

  const handleMoveOrder = (
    kind: "gateway" | "direct",
    id: string,
    dir: -1 | 1
  ) => {
    const list =
      kind === "gateway"
        ? [...routingPrefs.gatewayPriorityOrder]
        : [...routingPrefs.directProviderFallbackOrder];
    const idx = list.indexOf(id);
    if (idx === -1) list.push(id);
    const cur = list.indexOf(id);
    const nextIdx = cur + dir;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    [list[cur], list[nextIdx]] = [list[nextIdx], list[cur]];
    const next = saveRoutingPreferences(
      uid,
      kind === "gateway"
        ? { gatewayPriorityOrder: list }
        : { directProviderFallbackOrder: list }
    );
    setRoutingPrefs(next);
  };

  const handleAddCustomGateway = async () => {
    const name = newGwName.trim();
    const url = newGwBaseUrl.trim();
    if (!name || !url) {
      setNotice({
        kind: "err",
        text: "Enter both a provider/gateway name and endpoint URL.",
      });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const safeUrl = assertSafeUniversalBaseUrl(url);
      if (newTemplateType === "custom_http") {
        await createUniversalProviderInstance(uid, {
          providerType: "custom_http",
          displayName: name,
          protocol: "custom_http" as ApiProtocolId,
          initialApiKey: newGwKey.trim() || undefined,
          customHttp: {
            ...DEFAULT_CUSTOM_HTTP,
            endpointUrl: safeUrl,
            responseKind: newGwResponseKind,
          },
        });
      } else {
        await createUniversalProviderInstance(uid, {
          providerType: "openai_compatible",
          displayName: name,
          protocol: "openai_chat",
          baseUrl: safeUrl,
          initialApiKey: newGwKey.trim() || undefined,
        });
      }
      setAddGatewayOpen(false);
      setNewGwName("");
      setNewGwBaseUrl("");
      setNewGwKey("");
      setNewGwKeyUrl("");
      setNewTemplateType("openai_compatible");
      await reloadAll();
      setNotice({ kind: "ok", text: `Added "${name}".` });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not add endpoint.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestAllEnabled = async () => {
    setTestingAll(true);
    setNotice(null);
    const configured = instances.filter(
      (i) => i.enabled && i.keySlots.some((s) => s.enabled && s.hasKey)
    );
    let okCount = 0;
    for (const inst of configured.slice(0, 6)) {
      const res = await testUniversalProviderInstance(uid, inst.instanceId).catch(
        () => ({ ok: false })
      );
      if (res.ok) okCount += 1;
    }
    await reloadAll();
    setTestingAll(false);
    setNotice({
      kind: okCount > 0 ? "ok" : "err",
      text: `Tested ${configured.slice(0, 6).length} configured targets: ${okCount} connected.`,
    });
  };

  const renderStatusLabel = (inst: UniversalProviderInstance) => {
    const hasKey = inst.keySlots.some((s) => s.enabled && s.hasKey);
    if (!inst.enabled) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400">
          Disabled
        </span>
      );
    }
    if (inst.connectionStatus === "connected") {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="h-3 w-3" />
          Connected
        </span>
      );
    }
    if (inst.connectionStatus === "error") {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
          <AlertTriangle className="h-3 w-3" />
          Error
        </span>
      );
    }
    if (hasKey) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--jarvis-accent-text)]">
          Key Saved
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
        Not Configured
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top-Level Dual-Mode Separation: JARVIS AI (Managed) vs Personal AI (BYOK) */}
      <div className={`grid grid-cols-2 gap-1.5 ${UI_SEGMENT_TRACK}`}>
        <button
          type="button"
          onClick={() => {
            setModeTab("managed");
            setNotice(null);
          }}
          className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-xs font-semibold transition-all ${
            modeTab === "managed" ? UI_SEGMENT_ACTIVE : UI_SEGMENT_INACTIVE
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>JARVIS AI</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setModeTab("personal");
            setNotice(null);
          }}
          className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-xs font-semibold transition-all ${
            modeTab === "personal" ? UI_SEGMENT_ACTIVE : UI_SEGMENT_INACTIVE
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Personal AI</span>
        </button>
      </div>

      {modeTab === "managed" && (
        <ManagedAiStatusPanel
          uid={uid}
          activeMode={activeMode}
          onSelectMode={handleSelectExecutionMode}
        />
      )}

      {modeTab === "personal" && (
        <>
          <div className={`flex flex-wrap items-center justify-between gap-3 ${UI_CARD_COMPACT}`}>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                {activeMode === "personal"
                  ? "Personal AI (BYOK) is active"
                  : "Personal AI (BYOK) is inactive"}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Today: {personalUsage.totalRequests} req ·{" "}
                {personalUsage.totalChars.toLocaleString()} chars (separate from JARVIS AI)
              </p>
            </div>
            {activeMode !== "personal" ? (
              <button
                type="button"
                onClick={() => handleSelectExecutionMode("personal")}
                className={`${UI_BTN_PRIMARY} min-h-[38px] shrink-0 px-3.5`}
              >
                Use Personal AI
              </button>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Active
              </span>
            )}
          </div>

          {/* Credential Migration Conflict Review (Migrated from UniversalProvidersPanel) */}
          {unresolvedConflicts.length > 0 && (
            <div className={`rounded-2xl border p-3.5 space-y-2.5 ${UI_ALERT_WARN}`}>
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold">
                    Credential Conflict Detected ({unresolvedConflicts.length})
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed opacity-90">
                    A legacy API key differs from your current primary key. Choose how to reconcile it safely on this device.
                  </p>
                </div>
              </div>
              {unresolvedConflicts.map((conflict) => (
                <div
                  key={conflict.id}
                  className="rounded-xl border border-amber-300/70 bg-white/80 p-3 space-y-2 text-[11px] text-zinc-800 dark:border-amber-400/25 dark:bg-[#0F1115]/80 dark:text-zinc-200"
                >
                  <div className="space-y-0.5 font-mono text-[10px]">
                    <p>
                      Source: <span className="font-semibold">{conflict.sourceSlot}</span> →{" "}
                      {conflict.targetInstanceId}
                    </p>
                    <p className="text-zinc-500 dark:text-zinc-400">
                      Legacy: {conflict.maskedLegacyKey} · Canonical: {conflict.maskedCanonicalKey}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={resolvingConflictId === conflict.id}
                      onClick={() =>
                        void handleResolveConflict(conflict.id, "import_secondary")
                      }
                      className={`${UI_BTN_ACCENT_SOFT} min-h-[34px] px-2.5 text-[11px]`}
                    >
                      Add Legacy as Backup Slot
                    </button>
                    <button
                      type="button"
                      disabled={resolvingConflictId === conflict.id}
                      onClick={() =>
                        void handleResolveConflict(conflict.id, "keep_canonical")
                      }
                      className={`${UI_BTN_SECONDARY} min-h-[34px] px-2.5 text-[11px]`}
                    >
                      Keep Canonical Primary
                    </button>
                    <button
                      type="button"
                      disabled={resolvingConflictId === conflict.id}
                      onClick={() =>
                        void handleResolveConflict(conflict.id, "replace_primary")
                      }
                      className={`${UI_BTN_DANGER_SOFT} min-h-[34px] px-2.5 text-[11px]`}
                    >
                      Use Legacy as Primary
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Section Tabs (Strictly separated Providers vs Gateways vs Fallback vs Diagnostics) */}
          <div className={`grid grid-cols-4 gap-1 ${UI_SEGMENT_TRACK}`}>
            {(
              [
                { id: "providers", label: "Providers", icon: KeyRound },
                { id: "gateways", label: "Gateways", icon: Layers },
                { id: "fallback", label: "Fallback", icon: RefreshCw },
                { id: "diagnostics", label: "Health", icon: Activity },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTab(id);
                    setNotice(null);
                  }}
                  className={`flex min-h-[40px] flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1.5 text-[11px] font-semibold transition-all ${
                    active ? UI_SEGMENT_ACTIVE : UI_SEGMENT_INACTIVE
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Inline Feedback Notice */}
          {notice && (
            <div
              role="status"
              className={`flex items-start justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
                notice.kind === "ok" ? UI_ALERT_OK : UI_ALERT_ERR
              }`}
            >
              <span className="leading-relaxed">{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss message"
                className="shrink-0 opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--jarvis-accent)]" />
              Loading providers and gateways…
            </div>
          ) : null}

          {/* SECTION A — Direct AI Provider API Keys */}
          {!loading && tab === "providers" && (
            <div className="space-y-3">
              <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--jarvis-accent)]/20 bg-[var(--jarvis-accent-soft)] p-3 text-xs text-zinc-800 dark:text-zinc-200">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--jarvis-accent-text)]" />
                <p className="leading-relaxed">
                  Direct provider API keys stay encrypted on this device only (never synced to Firestore or backups). Google Gemini uses your own BYOK key directly.
                </p>
              </div>

              <div className="divide-y divide-zinc-200 rounded-2xl border border-zinc-200 bg-white dark:divide-white/8 dark:border-white/10 dark:bg-[#171a22]">
                {directInstances.primary.map((inst) => {
                  const officialUrl = getOfficialKeyUrl(
                    inst.providerType,
                    inst.customKeyUrl
                  );
                  const masked = inst.keySlots.find((s) => s.hasKey)?.maskedKey;
                  return (
                    <div
                      key={inst.instanceId}
                      className="flex items-center gap-2.5 px-3.5 py-3"
                    >
                      <button
                        type="button"
                        onClick={() => openEditor(inst)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            {inst.displayName}
                          </p>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {renderStatusLabel(inst)}
                          <span className="text-[10px] text-zinc-400">
                            Automatic models
                          </span>
                          {masked && (
                            <span className="truncate font-mono text-[10px] text-zinc-400">
                              {masked}
                            </span>
                          )}
                          {inst.creditsSummary?.label && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                              <Coins className="h-3 w-3 shrink-0" />
                              <span className="truncate">{inst.creditsSummary.label}</span>
                            </span>
                          )}
                        </div>
                        {inst.lastStatusMessage && inst.connectionStatus === "error" && (
                          <p className="mt-0.5 truncate text-[10px] text-rose-600 dark:text-rose-400">
                            {sanitizeSecretString(inst.lastStatusMessage)}
                          </p>
                        )}
                      </button>

                      {officialUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleOpenExternalKey(
                              inst.providerType,
                              inst.customKeyUrl
                            )
                          }
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl bg-[var(--jarvis-accent)] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] transition-colors"
                        >
                          <span>Get Key</span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openEditor(inst)}
                        aria-label={`Manage ${inst.displayName}`}
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-100"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Secondary / Specialized Direct Providers */}
              <button
                type="button"
                onClick={() => setShowSecondary((s) => !s)}
                className="flex min-h-[42px] w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 text-xs font-semibold text-zinc-700 dark:border-white/10 dark:bg-[#171a22] dark:text-zinc-300"
              >
                <span>
                  More Direct Providers ({directInstances.secondary.length})
                </span>
                <ChevronRight
                  className={`h-4 w-4 transition-transform ${
                    showSecondary ? "rotate-90" : ""
                  }`}
                />
              </button>

              {showSecondary && (
                <div className="divide-y divide-zinc-200 rounded-2xl border border-zinc-200 bg-white dark:divide-white/8 dark:border-white/10 dark:bg-[#171a22]">
                  {directInstances.secondary.map((inst) => {
                    const officialUrl = getOfficialKeyUrl(
                      inst.providerType,
                      inst.customKeyUrl
                    );
                    return (
                      <div
                        key={inst.instanceId}
                        className="flex items-center gap-2.5 px-3.5 py-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => openEditor(inst)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {inst.displayName}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {renderStatusLabel(inst)}
                            <span className="text-[10px] text-zinc-400">
                              {inst.protocol === "custom_http"
                                ? "Custom HTTPS"
                                : "Automatic models"}
                            </span>
                            {inst.creditsSummary?.label && (
                              <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                                <Coins className="h-3 w-3 shrink-0" />
                                <span className="truncate">{inst.creditsSummary.label}</span>
                              </span>
                            )}
                          </div>
                        </button>
                        {officialUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenExternalKey(
                                inst.providerType,
                                inst.customKeyUrl
                              )
                            }
                            className={`${UI_BTN_ACCENT_SOFT} min-h-[30px] shrink-0 rounded-lg px-2 text-[11px]`}
                          >
                            Get Key
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                        <ChevronRight
                          onClick={() => openEditor(inst)}
                          className="h-4 w-4 shrink-0 cursor-pointer text-zinc-400"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setNewTemplateType("custom_http");
                  setAddGatewayOpen(true);
                }}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-zinc-300 bg-zinc-50 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 dark:border-white/15 dark:bg-[#171a22] dark:text-zinc-300 dark:hover:bg-[#1f232e]"
              >
                <Plus className="h-4 w-4" />
                Add Custom HTTPS Provider
              </button>
            </div>
          )}

          {/* SECTION B — AI Gateways / Routers */}
          {!loading && tab === "gateways" && (
            <div className="space-y-3">
              <div className={`${UI_INSET} p-3 text-xs text-zinc-600 dark:text-zinc-300`}>
                Configure multi-model routers separately from direct providers. Set a default gateway and fallback priority for fast automatic routing.
              </div>

              <div className="space-y-2.5">
                {gatewayInstances.map((inst) => {
                  const isDefault = routingPrefs.defaultGatewayId === inst.instanceId;
                  const officialUrl = getOfficialKeyUrl(
                    inst.providerType,
                    inst.customKeyUrl
                  );
                  const gwModels = getMergedModelsForInstance(uid, inst);
                  const gwAvailableCount = gwModels.filter(
                    (m) => m.isAvailable !== false
                  ).length;
                  const gwUnavailableCount = gwModels.length - gwAvailableCount;
                  const gwCacheStatus = getModelCatalogCacheStatus(
                    uid,
                    inst.instanceId
                  );
                  const gwSelectedModel = isAutoModelSelection(inst.selectedModelId)
                    ? ""
                    : inst.selectedModelId!.trim();
                  const gwSelectedRecord = gwSelectedModel
                    ? gwModels.find((m) => m.id === gwSelectedModel)
                    : undefined;
                  const gwSelectedUnavailable = Boolean(
                    gwSelectedModel &&
                      gwSelectedRecord &&
                      gwSelectedRecord.isAvailable === false
                  );
                  const capLabels = [
                    inst.capabilities.chat ? "Chat" : null,
                    inst.capabilities.reasoning ? "Reason" : null,
                    inst.capabilities.vision ? "Vision" : null,
                    inst.capabilities.image_generation ? "Image" : null,
                  ].filter(Boolean);
                  return (
                    <div
                      key={inst.instanceId}
                      className={`${UI_CARD_COMPACT} space-y-3`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {inst.displayName}
                            </p>
                            {isDefault && (
                              <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-500" />
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[10px] text-zinc-400">
                            {inst.baseUrl || "Base URL not set"}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {renderStatusLabel(inst)}
                            <span className="text-[10px] text-zinc-400">
                              {capLabels.join(" · ")}
                            </span>
                            {inst.creditsSummary?.label && (
                              <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                                <Coins className="h-3 w-3 shrink-0" />
                                <span className="truncate">{inst.creditsSummary.label}</span>
                              </span>
                            )}
                          </div>
                          {inst.lastStatusMessage && inst.connectionStatus === "error" && (
                            <p className="mt-0.5 truncate text-[10px] text-rose-600 dark:text-rose-400">
                              {sanitizeSecretString(inst.lastStatusMessage)}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={inst.enabled}
                          aria-label={`Toggle ${inst.displayName}`}
                          onClick={() => void handleToggleEnabled(inst)}
                          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                            inst.enabled
                              ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)]"
                              : "border-zinc-300 bg-zinc-200 dark:border-white/15 dark:bg-zinc-700"
                          }`}
                        >
                          <span
                            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                              inst.enabled ? "translate-x-6" : "translate-x-1"
                            }`}
                          />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {officialUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenExternalKey(
                                inst.providerType,
                                inst.customKeyUrl
                              )
                            }
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-xl bg-[var(--jarvis-accent)] px-2.5 text-[11px] font-semibold text-white hover:bg-[var(--jarvis-accent-hover)]"
                          >
                            Get API Key
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditor(inst)}
                          className={`${UI_BTN_SECONDARY} min-h-[34px] px-2.5 text-[11px]`}
                        >
                          Configure
                        </button>
                        <button
                          type="button"
                          disabled={testingId === inst.instanceId}
                          onClick={() => void handleTest(inst)}
                          className={`${UI_BTN_SECONDARY} min-h-[34px] px-2.5 text-[11px]`}
                        >
                          {testingId === inst.instanceId ? "Testing…" : "Test"}
                        </button>
                        <button
                          type="button"
                          disabled={fetchingId === inst.instanceId}
                          onClick={() => void handleFetchModels(inst)}
                          className={`${UI_BTN_SECONDARY} min-h-[34px] px-2.5 text-[11px]`}
                        >
                          {fetchingId === inst.instanceId
                            ? "Syncing…"
                            : `Models (${inst.discoveredModels.length})`}
                        </button>
                        {!isDefault && (
                          <button
                            type="button"
                            onClick={() => handleSetDefaultGateway(inst.instanceId)}
                            className={`${UI_BTN_ACCENT_SOFT} min-h-[34px] px-2.5 text-[11px]`}
                          >
                            Set Default
                          </button>
                        )}
                        {!inst.builtIn && (
                          <button
                            type="button"
                            onClick={() => {
                              void deleteUniversalProviderInstance(
                                uid,
                                inst.instanceId
                              ).then(() => reloadAll());
                            }}
                            aria-label={`Delete ${inst.displayName}`}
                            className={`${UI_BTN_DANGER_SOFT} min-h-[34px] px-2`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      {/* Gateway Model Selection (Required for AI Gateways only) */}
                      <div className={`${UI_INSET} p-2.5 space-y-1.5`}>
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-zinc-700 dark:text-zinc-200">
                            Gateway Model
                          </span>
                          <span className="truncate font-mono text-[10px] text-[var(--jarvis-accent-text)]">
                            {gwSelectedModel ? gwSelectedModel : "Auto (Recommended)"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`${inst.displayName} model`}
                            value={gwSelectedModel}
                            onChange={(e) =>
                              void handleSelectGatewayModel(inst, e.target.value)
                            }
                            className={`${UI_SELECT_SM} min-h-[38px] min-w-0 flex-1 bg-white dark:bg-[#171a22]`}
                          >
                            <option value="">Auto (Recommended)</option>
                            {gwSelectedModel && !gwSelectedRecord && (
                              <option value={gwSelectedModel}>
                                {gwSelectedModel} (Not in current catalog)
                              </option>
                            )}
                            {gwModels.map((m) => {
                              const unavailable = m.isAvailable === false;
                              return (
                                <option
                                  key={m.id}
                                  value={m.id}
                                  disabled={unavailable}
                                >
                                  {m.displayName}
                                  {unavailable
                                    ? " (Unavailable)"
                                    : m.pricingTier === "free"
                                      ? " (Free)"
                                      : ""}
                                </option>
                              );
                            })}
                          </select>
                          <button
                            type="button"
                            disabled={fetchingId === inst.instanceId}
                            onClick={() => void handleFetchModels(inst)}
                            className={`${UI_BTN_SECONDARY} min-h-[38px] shrink-0 px-2.5 text-[11px]`}
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${
                                fetchingId === inst.instanceId
                                  ? "animate-spin"
                                  : ""
                              }`}
                            />
                            <span>Fetch</span>
                          </button>
                        </div>
                        {gwSelectedUnavailable && (
                          <div className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-[10px] ${UI_ALERT_WARN}`}>
                            <span>Selected model is currently unavailable.</span>
                            <button
                              type="button"
                              onClick={() =>
                                void handleSelectGatewayModel(inst, "")
                              }
                              className="shrink-0 font-semibold underline"
                            >
                              Use Auto
                            </button>
                          </div>
                        )}
                        <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
                          {gwCacheStatus.lastError
                            ? `Cached catalog preserved (${gwAvailableCount} available · ${gwCacheStatus.lastError})`
                            : gwCacheStatus.fetchedAtMs
                              ? `${gwAvailableCount} available${gwUnavailableCount > 0 ? ` · ${gwUnavailableCount} unavailable` : ""} · ${gwCacheStatus.isStale ? "Refresh recommended" : "Catalog fresh"}`
                              : gwAvailableCount > 0
                                ? `${gwAvailableCount} listed (tap Fetch to verify live catalog)`
                                : "No gateway models fetched yet — tap Fetch"}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Collapsible Gateway Model Catalog Explorer (Migrated from UniversalProvidersPanel) */}
              <div className={`${UI_CARD_COMPACT} space-y-3`}>
                <button
                  type="button"
                  onClick={() => setShowCatalogExplorer((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Search className="h-4 w-4 shrink-0 text-[var(--jarvis-accent-text)]" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        Gateway Model Catalog Explorer
                      </p>
                      <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
                        Search synced gateway models and assign capability defaults.
                      </p>
                    </div>
                  </div>
                  <ChevronRight
                    className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform ${
                      showCatalogExplorer ? "rotate-90" : ""
                    }`}
                  />
                </button>

                {showCatalogExplorer && (
                  <div className="space-y-2.5 border-t border-zinc-200 pt-3 dark:border-white/8">
                    <input
                      type="search"
                      value={catalogQuery}
                      onChange={(e) => setCatalogQuery(e.target.value)}
                      placeholder="Search models (e.g. llama, deepseek, gemini, flux)…"
                      aria-label="Search gateway models"
                      className={UI_INPUT_SM}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Filter catalog capability"
                        value={catalogCapability}
                        onChange={(e) =>
                          setCatalogCapability(
                            e.target.value as UniversalCapabilityKey | "all"
                          )
                        }
                        className={`${UI_SELECT_SM} min-w-[140px] flex-1`}
                      >
                        <option value="all">All Capabilities</option>
                        {CAPABILITY_LABELS.map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <label className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-[11px] font-medium text-zinc-700 dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={catalogFreeOnly}
                          onChange={(e) => setCatalogFreeOnly(e.target.checked)}
                          className="accent-[var(--jarvis-accent)]"
                        />
                        Free only
                      </label>
                    </div>
                    {catalogMatches.length === 0 ? (
                      <p className="py-4 text-center text-[11px] text-zinc-500 dark:text-zinc-400">
                        No matching gateway models found. Try fetching models from a gateway above.
                      </p>
                    ) : (
                      <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                        {catalogMatches.map(({ instance, model }) => {
                          const unavailable = model.isAvailable === false;
                          return (
                            <div
                              key={`${instance.instanceId}:${model.id}`}
                              className={`flex items-center justify-between gap-2 ${UI_INSET} px-2.5 py-2`}
                            >
                              <div className="min-w-0">
                                <p className="truncate text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                                  {model.displayName}
                                </p>
                                <p className="truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                                  {instance.displayName}
                                  {model.pricingTier === "free" ? " · Free" : ""}
                                  {unavailable ? " · Unavailable" : ""}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={unavailable}
                                onClick={() =>
                                  void handleAssignCatalogModel(instance, model)
                                }
                                className={`${UI_BTN_ACCENT_SOFT} min-h-[30px] shrink-0 rounded-lg px-2 text-[10px]`}
                              >
                                Set Default
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setNewTemplateType("openai_compatible");
                  setAddGatewayOpen(true);
                }}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--jarvis-accent)]/40 bg-[var(--jarvis-accent-soft)] text-xs font-semibold text-[var(--jarvis-accent-text)] hover:opacity-90 transition-opacity"
              >
                <Plus className="h-4 w-4" />
                Add Custom OpenAI-Compatible Gateway
              </button>
            </div>
          )}

          {/* SECTION C — Fallback Priority Pool & Capability Defaults */}
          {!loading && tab === "fallback" && (
            <div className="space-y-4">
              <div className={`${UI_CARD} space-y-3`}>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Automatic Failover
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Switch automatically on HTTP 429, 5xx, timeout, or network outage.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={routingPrefs.autoFailoverEnabled}
                    onChange={(e) =>
                      setRoutingPrefs(
                        saveRoutingPreferences(uid, {
                          autoFailoverEnabled: e.target.checked,
                        })
                      )
                    }
                    className="h-5 w-5 accent-[var(--jarvis-accent)]"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-zinc-200 pt-3 dark:border-white/8">
                  <div>
                    <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Groq Auto-Fallback
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Include Groq in fast failover rotation when configured.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={routingPrefs.groqAutoFallbackEnabled}
                    onChange={(e) =>
                      setRoutingPrefs(
                        saveRoutingPreferences(uid, {
                          groqAutoFallbackEnabled: e.target.checked,
                        })
                      )
                    }
                    className="h-5 w-5 accent-[var(--jarvis-accent)]"
                  />
                </div>
              </div>

              <div className={`${UI_CARD_COMPACT} space-y-2`}>
                <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Gateway Priority Order
                </p>
                {routingPrefs.gatewayPriorityOrder.map((id, idx) => (
                  <div
                    key={id}
                    className={`flex items-center justify-between ${UI_INSET} px-3 py-2 text-xs`}
                  >
                    <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {idx + 1}.{" "}
                      {instances.find((i) => i.instanceId === id)?.displayName || id}
                    </span>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        aria-label={`Move ${id} up`}
                        disabled={idx === 0}
                        onClick={() => handleMoveOrder("gateway", id, -1)}
                        className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-200 disabled:opacity-30 dark:hover:bg-white/10"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${id} down`}
                        disabled={idx === routingPrefs.gatewayPriorityOrder.length - 1}
                        onClick={() => handleMoveOrder("gateway", id, 1)}
                        className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-200 disabled:opacity-30 dark:hover:bg-white/10"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className={`${UI_CARD_COMPACT} space-y-2`}>
                <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Direct Provider Fallback Order
                </p>
                {routingPrefs.directProviderFallbackOrder.map((id, idx) => (
                  <div
                    key={id}
                    className={`flex items-center justify-between ${UI_INSET} px-3 py-2 text-xs`}
                  >
                    <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {idx + 1}.{" "}
                      {instances.find((i) => i.instanceId === id)?.displayName || id}
                    </span>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        aria-label={`Move ${id} up`}
                        disabled={idx === 0}
                        onClick={() => handleMoveOrder("direct", id, -1)}
                        className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-200 disabled:opacity-30 dark:hover:bg-white/10"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${id} down`}
                        disabled={
                          idx === routingPrefs.directProviderFallbackOrder.length - 1
                        }
                        onClick={() => handleMoveOrder("direct", id, 1)}
                        className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-200 disabled:opacity-30 dark:hover:bg-white/10"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Per-Capability Bindings */}
              <div className={`${UI_CARD_COMPACT} space-y-2.5`}>
                <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Capability Default Routing
                </p>
                {CAPABILITY_LABELS.map(({ key, label }) => {
                  const binding = capDefaults[key];
                  const isAuto = isAutoModelSelection(binding.modelId);
                  const selectedInst = instances.find(
                    (i) => i.instanceId === binding.providerInstanceId
                  );
                  const isGatewayTarget = Boolean(
                    selectedInst &&
                      isGatewayProviderType(selectedInst.providerType)
                  );
                  const isDeviceVoice =
                    binding.providerInstanceId === "device" &&
                    (key === "tts" || key === "stt");
                  const allCapModels =
                    selectedInst && isGatewayTarget
                      ? filterModelsByCapability(
                          getMergedModelsForInstance(uid, selectedInst),
                          key
                        )
                      : [];
                  const availableCount = allCapModels.filter(
                    (m) => m.isAvailable !== false
                  ).length;
                  const unavailableCount = allCapModels.length - availableCount;
                  const cacheStatus =
                    selectedInst && isGatewayTarget
                      ? getModelCatalogCacheStatus(uid, selectedInst.instanceId)
                      : null;
                  return (
                    <div key={key} className={`${UI_INSET} space-y-1.5 p-2.5`}>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-zinc-700 dark:text-zinc-200">
                          {label}
                        </span>
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-mono text-[10px] text-[var(--jarvis-accent-text)]">
                            {isGatewayTarget
                              ? isAuto
                                ? "Auto (Recommended)"
                                : binding.modelId
                              : isDeviceVoice && key === "tts" && binding.modelId
                                ? binding.modelId
                                : "Automatic"}
                          </span>
                          {selectedInst && isGatewayTarget && (
                            <button
                              type="button"
                              aria-label={`Fetch models for ${selectedInst.displayName}`}
                              disabled={fetchingId === selectedInst.instanceId}
                              onClick={() => void handleFetchModels(selectedInst)}
                              className="shrink-0 rounded-md p-1 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-800 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"
                            >
                              <RefreshCw
                                className={`h-3 w-3 ${
                                  fetchingId === selectedInst.instanceId
                                    ? "animate-spin"
                                    : ""
                                }`}
                              />
                            </button>
                          )}
                        </div>
                      </div>
                      <div
                        className={`grid grid-cols-1 gap-1.5 ${
                          (isGatewayTarget && key !== "stt" && key !== "tts") ||
                          (binding.providerInstanceId === "device" && key === "tts")
                            ? "sm:grid-cols-2"
                            : ""
                        }`}
                      >
                        <select
                          aria-label={`${label} provider`}
                          value={binding.providerInstanceId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            const next = saveCapabilityDefaults(uid, {
                              [key]: {
                                ...binding,
                                providerInstanceId: nextId,
                                modelId: "",
                              },
                            });
                            setCapDefaults(next);
                            onStateChanged?.();
                          }}
                          className={`${UI_SELECT_SM} min-h-[38px] bg-white dark:bg-[#171a22]`}
                        >
                          {key === "stt" || key === "tts" ? (
                            <option value="device">Device Native Speech</option>
                          ) : (
                            <option value="auto">Auto (Configured Providers)</option>
                          )}
                          {instances
                            .filter((i) => i.enabled && i.capabilities[key])
                            .map((i) => (
                              <option key={i.instanceId} value={i.instanceId}>
                                {i.displayName}
                              </option>
                            ))}
                        </select>
                        {selectedInst && isGatewayTarget && key !== "stt" && key !== "tts" && (
                          <select
                            aria-label={`${label} model`}
                            value={isAuto ? "" : binding.modelId}
                            onChange={(e) => {
                              const next = saveCapabilityDefaults(uid, {
                                [key]: { ...binding, modelId: e.target.value },
                              });
                              setCapDefaults(next);
                              onStateChanged?.();
                            }}
                            className={`${UI_SELECT_SM} min-h-[38px] bg-white dark:bg-[#171a22]`}
                          >
                            <option value="">Auto (Recommended)</option>
                            {allCapModels.map((m) => {
                              const unavailable = m.isAvailable === false;
                              return (
                                <option
                                  key={m.id}
                                  value={m.id}
                                  disabled={unavailable}
                                >
                                  {m.displayName}
                                  {unavailable
                                    ? " (Unavailable)"
                                    : m.pricingTier === "free"
                                      ? " (Free)"
                                      : ""}
                                </option>
                              );
                            })}
                          </select>
                        )}
                        {binding.providerInstanceId === "device" && key === "tts" && (
                          <select
                            aria-label="Device voice profile"
                            value={binding.modelId || VOICE_PROFILES[0]?.id || ""}
                            onChange={(e) => {
                              const next = saveCapabilityDefaults(uid, {
                                [key]: { ...binding, modelId: e.target.value },
                              });
                              setCapDefaults(next);
                              onStateChanged?.();
                            }}
                            className={`${UI_SELECT_SM} min-h-[38px] bg-white dark:bg-[#171a22]`}
                          >
                            {VOICE_PROFILES.map((voice) => (
                              <option key={voice.id} value={voice.id}>
                                {voice.name} — {voice.tone} ({voice.langHint})
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <label className="inline-flex items-center gap-1.5 text-[10px] text-zinc-600 dark:text-zinc-400">
                          <input
                            type="checkbox"
                            checked={binding.allowFallback}
                            onChange={(e) => {
                              const next = saveCapabilityDefaults(uid, {
                                [key]: {
                                  ...binding,
                                  allowFallback: e.target.checked,
                                },
                              });
                              setCapDefaults(next);
                              onStateChanged?.();
                            }}
                            className="h-3.5 w-3.5 accent-[var(--jarvis-accent)]"
                          />
                          Allow fallback on failure
                        </label>
                        {binding.providerInstanceId === "device" && key === "stt" && (
                          <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                            Uses Android / browser native speech recognition
                          </span>
                        )}
                      </div>

                      {selectedInst && isGatewayTarget && (
                        <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
                          {cacheStatus?.lastError
                            ? `Cached catalog preserved (${availableCount} available · last refresh error: ${cacheStatus.lastError})`
                            : cacheStatus?.fetchedAtMs
                              ? `${availableCount} available${unavailableCount > 0 ? ` · ${unavailableCount} unavailable` : ""} · ${cacheStatus.isStale ? "Refresh recommended" : "Catalog fresh"}${cacheStatus.addedCount > 0 || cacheStatus.removedCount > 0 ? ` (+${cacheStatus.addedCount} / −${cacheStatus.removedCount})` : ""}`
                              : availableCount > 0
                                ? `${availableCount} listed (tap refresh to verify live availability)`
                                : "No gateway models fetched yet — tap refresh"}
                        </p>
                      )}
                      {selectedInst && !isGatewayTarget && (
                        <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
                          Automatic model handling enabled for direct provider.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* SECTION D — API Diagnostics Dashboard */}
          {!loading && tab === "diagnostics" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div className={UI_CARD_COMPACT}>
                  <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Configured Targets
                  </p>
                  <p className="mt-1 font-display text-xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {instances.filter((i) => i.keySlots.some((s) => s.hasKey)).length}
                  </p>
                </div>
                <div className={UI_CARD_COMPACT}>
                  <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Avg Latency
                  </p>
                  <p className="mt-1 font-display text-xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {(() => {
                      const lats = health
                        .map((h) => h.avgLatencyMs)
                        .filter((v): v is number => typeof v === "number");
                      if (lats.length === 0) return "—";
                      const avg = Math.round(
                        lats.reduce((a, b) => a + b, 0) / lats.length
                      );
                      return `${avg} ms`;
                    })()}
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={testingAll}
                  onClick={() => void handleTestAllEnabled()}
                  className={`${UI_BTN_PRIMARY} flex-1`}
                >
                  {testingAll ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{testingAll ? "Testing…" : "Test Configured"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetTargetCircuit(uid);
                    clearDiagnosticEvents(uid);
                    setHealth([]);
                    setEvents([]);
                  }}
                  className={`${UI_BTN_SECONDARY} min-h-[42px] px-3.5`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </button>
              </div>

              {health.length > 0 && (
                <div className={`${UI_CARD_COMPACT} space-y-2`}>
                  <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                    Circuit Breaker &amp; Health
                  </p>
                  {health.map((snap) => {
                    const total = snap.successCount + snap.failureCount;
                    const rate =
                      total > 0
                        ? Math.round((snap.successCount / total) * 100)
                        : 0;
                    return (
                      <div
                        key={snap.targetId}
                        className={`${UI_INSET} p-2.5 text-xs`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                            {snap.label}
                          </span>
                          <span
                            className={`font-mono text-[10px] font-semibold uppercase ${
                              snap.state === "closed"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : snap.state === "open"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-amber-600 dark:text-amber-400"
                            }`}
                          >
                            {snap.state}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-3 text-[11px] tabular-nums text-zinc-500">
                          <span>Success: {rate}%</span>
                          <span>
                            Latency:{" "}
                            {snap.avgLatencyMs !== null
                              ? `${snap.avgLatencyMs}ms`
                              : "—"}
                          </span>
                          {snap.state !== "closed" && (
                            <button
                              type="button"
                              onClick={() => {
                                resetTargetCircuit(uid, snap.targetId);
                                setHealth(getTargetHealthSnapshots(uid));
                              }}
                              className="ml-auto font-semibold text-[var(--jarvis-accent-text)]"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className={`${UI_CARD_COMPACT} space-y-2`}>
                <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Recent Routing Events (Sanitized)
                </p>
                {events.length === 0 ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-zinc-400">
                    <WifiOff className="h-4 w-4" />
                    <span>No live requests logged in this session yet.</span>
                  </div>
                ) : (
                  <div className="max-h-64 space-y-1.5 overflow-y-auto">
                    {events.slice(0, 20).map((evt) => (
                      <div
                        key={evt.id}
                        className={`${UI_INSET} px-2.5 py-2 text-[11px]`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                            {evt.targetLabel} · {evt.outcome}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-zinc-400">
                            {evt.latencyMs > 0 ? `${evt.latencyMs}ms` : ""}
                          </span>
                        </div>
                        <p className="mt-0.5 leading-snug text-zinc-500 dark:text-zinc-400">
                          {evt.message}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Provider / Gateway Detail Editor Sheet */}
          {editing && (
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 pb-[max(0.75rem,var(--jarvis-safe-bottom))] backdrop-blur-xs"
            >
              <div
                className={`max-h-[88dvh] w-full max-w-[420px] space-y-4 overflow-y-auto ${UI_DIALOG}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                      {editing.displayName}
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {OFFICIAL_PROVIDER_LINKS[editing.providerType]?.securityNote ||
                        "Credentials are stored encrypted locally on this device."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    aria-label="Close editor"
                    className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-100 dark:hover:bg-white/10"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {editing.creditsSummary?.label && (
                  <div className={`flex items-center gap-2 ${UI_INSET} px-3 py-2 text-xs text-zinc-700 dark:text-zinc-300`}>
                    <Coins className="h-3.5 w-3.5 shrink-0 text-[var(--jarvis-accent-text)]" />
                    <span className="truncate">{editing.creditsSummary.label}</span>
                  </div>
                )}

                {getOfficialKeyUrl(editing.providerType, editing.customKeyUrl) && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleOpenExternalKey(
                        editing.providerType,
                        editing.customKeyUrl
                      )
                    }
                    className={`${UI_BTN_PRIMARY} w-full`}
                  >
                    <span>
                      Get API Key at{" "}
                      {OFFICIAL_PROVIDER_LINKS[editing.providerType]?.officialKeyLabel ||
                        "Official Console"}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}

                <div className="space-y-3">
                  <div>
                    <label className={UI_LABEL}>Display Name</label>
                    <input
                      type="text"
                      value={displayNameInput}
                      onChange={(e) => setDisplayNameInput(e.target.value)}
                      className={`mt-1 ${UI_INPUT}`}
                    />
                  </div>

                  {editing.providerType === "cloudflare" && (
                    <div>
                      <label className={UI_LABEL}>Cloudflare Account ID</label>
                      <input
                        type="text"
                        value={accountIdInput}
                        onChange={(e) => setAccountIdInput(e.target.value)}
                        placeholder="e.g. 0123456789abcdef0123456789abcdef"
                        className={`mt-1 ${UI_INPUT_SM} font-mono`}
                      />
                      <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                        Required for Workers AI image generation (synced with Image &amp; File settings).
                      </p>
                    </div>
                  )}

                  {editing.providerType === "custom_http" ? (
                    <div className={`${UI_INSET} space-y-2.5 p-3`}>
                      <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                        Custom HTTPS Endpoint &amp; JSONPath
                      </p>
                      <div>
                        <label className={UI_LABEL}>Endpoint URL (HTTPS)</label>
                        <input
                          type="url"
                          value={customHttpInput.endpointUrl}
                          onChange={(e) =>
                            setCustomHttpInput((prev) => ({
                              ...prev,
                              endpointUrl: e.target.value,
                            }))
                          }
                          placeholder="https://api.example.com/v1/chat/completions"
                          className={`mt-1 ${UI_INPUT_SM} font-mono`}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className={UI_LABEL}>Auth Type</label>
                          <select
                            value={customHttpInput.authType}
                            onChange={(e) =>
                              setCustomHttpInput((prev) => ({
                                ...prev,
                                authType: e.target
                                  .value as CustomHttpProtocolConfig["authType"],
                              }))
                            }
                            className={`mt-1 ${UI_SELECT_SM}`}
                          >
                            <option value="bearer">Bearer Token</option>
                            <option value="header">Custom Header</option>
                            <option value="query">Query Param</option>
                            <option value="none">None</option>
                          </select>
                        </div>
                        <div>
                          <label className={UI_LABEL}>Response Kind</label>
                          <select
                            value={customHttpInput.responseKind}
                            onChange={(e) =>
                              setCustomHttpInput((prev) => ({
                                ...prev,
                                responseKind: e.target
                                  .value as CustomHttpProtocolConfig["responseKind"],
                              }))
                            }
                            className={`mt-1 ${UI_SELECT_SM}`}
                          >
                            <option value="text_json">Text JSON</option>
                            <option value="sse_openai">SSE OpenAI</option>
                            <option value="image_json">Image JSON</option>
                            <option value="image_binary">Image Binary</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label className={UI_LABEL}>Request Body Template (JSON)</label>
                        <textarea
                          rows={4}
                          value={customHttpInput.requestTemplateJson}
                          onChange={(e) =>
                            setCustomHttpInput((prev) => ({
                              ...prev,
                              requestTemplateJson: e.target.value,
                            }))
                          }
                          className={`mt-1 ${UI_TEXTAREA} font-mono text-[11px]`}
                        />
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className={UI_LABEL}>Text JSONPath</label>
                          <input
                            type="text"
                            value={customHttpInput.responseTextPath || ""}
                            onChange={(e) =>
                              setCustomHttpInput((prev) => ({
                                ...prev,
                                responseTextPath: e.target.value,
                              }))
                            }
                            placeholder="choices[0].message.content"
                            className={`mt-1 ${UI_INPUT_SM} font-mono text-[11px]`}
                          />
                        </div>
                        <div>
                          <label className={UI_LABEL}>Image JSONPath</label>
                          <input
                            type="text"
                            value={customHttpInput.responseImagePath || ""}
                            onChange={(e) =>
                              setCustomHttpInput((prev) => ({
                                ...prev,
                                responseImagePath: e.target.value,
                              }))
                            }
                            placeholder="data[0].b64_json"
                            className={`mt-1 ${UI_INPUT_SM} font-mono text-[11px]`}
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className={UI_LABEL}>API Base URL</label>
                      <input
                        type="url"
                        value={baseUrlInput}
                        onChange={(e) => setBaseUrlInput(e.target.value)}
                        placeholder={
                          UNIVERSAL_PROVIDER_TEMPLATES[editing.providerType]
                            ?.defaultBaseUrl || "https://..."
                        }
                        className={`mt-1 ${UI_INPUT_SM} font-mono`}
                      />
                      {editing.providerType === "omniroute" && (
                        <label className="mt-2 flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                          <input
                            type="checkbox"
                            checked={allowLocalHttp}
                            onChange={(e) => setAllowLocalHttp(e.target.checked)}
                            className="accent-[var(--jarvis-accent)]"
                          />
                          Allow local self-hosted HTTP endpoint (e.g. http://localhost:20128/v1)
                        </label>
                      )}
                    </div>
                  )}

                  {isGatewayProviderType(editing.providerType) ? (
                    <div className={`${UI_INSET} space-y-2 p-3`}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                          Gateway Model Selection
                        </p>
                        <button
                          type="button"
                          disabled={fetchingId === editing.instanceId}
                          onClick={() => void handleFetchModels(editing)}
                          className={`${UI_BTN_SECONDARY} min-h-[30px] rounded-lg px-2 text-[10px]`}
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${
                              fetchingId === editing.instanceId
                                ? "animate-spin"
                                : ""
                            }`}
                          />
                          <span>Fetch Models</span>
                        </button>
                      </div>
                      <select
                        aria-label={`${editing.displayName} default model`}
                        value={selectedModelInput}
                        onChange={(e) => setSelectedModelInput(e.target.value)}
                        className={`${UI_SELECT_SM} bg-white dark:bg-[#171a22]`}
                      >
                        <option value="">Auto (Recommended)</option>
                        {selectedModelInput &&
                          !getMergedModelsForInstance(uid, editing).some(
                            (m) => m.id === selectedModelInput
                          ) && (
                            <option value={selectedModelInput}>
                              {selectedModelInput} (Not in current catalog)
                            </option>
                          )}
                        {getMergedModelsForInstance(uid, editing).map((m) => {
                          const unavailable = m.isAvailable === false;
                          return (
                            <option key={m.id} value={m.id} disabled={unavailable}>
                              {m.displayName}
                              {unavailable
                                ? " (Unavailable)"
                                : m.pricingTier === "free"
                                  ? " (Free)"
                                  : ""}
                            </option>
                          );
                        })}
                      </select>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {selectedModelInput
                          ? `Selected: ${selectedModelInput}. Switch back to Auto (Recommended) anytime if unavailable.`
                          : "Auto (Recommended): dynamically selects the best available gateway model per request."}
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-[var(--jarvis-accent)]/20 bg-[var(--jarvis-accent-soft)] p-3 text-xs text-zinc-800 dark:text-zinc-200">
                      <p className="font-semibold">Automatic model handling</p>
                      <p className="mt-0.5 text-[11px] leading-relaxed opacity-90">
                        No manual model selection needed. Available models are discovered automatically and chosen dynamically for each capability.
                      </p>
                    </div>
                  )}

                  <div className={`${UI_INSET} space-y-2 p-3`}>
                    <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                      Add API Key (Encrypted Locally)
                    </p>
                    <input
                      type="text"
                      value={keyLabel}
                      onChange={(e) => setKeyLabel(e.target.value)}
                      placeholder="Key label (e.g. Primary Key)"
                      className={`${UI_INPUT_SM} bg-white dark:bg-[#171a22]`}
                    />
                    <div className="relative">
                      <input
                        type={showKey ? "text" : "password"}
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        placeholder={
                          UNIVERSAL_PROVIDER_TEMPLATES[editing.providerType]
                            ?.keyPlaceholder || "Paste API key…"
                        }
                        className={`${UI_INPUT_SM} bg-white pr-10 font-mono dark:bg-[#171a22]`}
                      />
                      <button
                        type="button"
                        aria-label={showKey ? "Hide API key" : "Show API key"}
                        onClick={() => setShowKey((s) => !s)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400"
                      >
                        {showKey ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      Never share your API key. Keys stay on-device only and are excluded from cloud sync and backups.
                    </p>
                  </div>

                  {/* Saved Key Slots */}
                  {editing.keySlots.some((s) => s.hasKey) && (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                        Stored Keys
                      </p>
                      {editing.keySlots
                        .filter((s) => s.hasKey)
                        .map((slot) => {
                          const isPrimary = editing.activeSlotId === slot.slotId;
                          return (
                            <div
                              key={slot.slotId}
                              className={`flex items-center justify-between gap-2 ${UI_INSET} bg-white px-3 py-2 text-xs dark:bg-[#0F1115]`}
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                                  {slot.label}{" "}
                                  {isPrimary && (
                                    <span className="text-[10px] font-semibold text-[var(--jarvis-accent-text)]">
                                      (Primary)
                                    </span>
                                  )}{" "}
                                  ·{" "}
                                  <span className="font-mono text-[11px] text-zinc-400">
                                    {slot.maskedKey}
                                  </span>
                                </p>
                                <p className="text-[10px] text-zinc-400">
                                  {slot.lastStatus || "untested"}
                                  {slot.lastTestedAtMs
                                    ? ` · Tested ${new Date(
                                        slot.lastTestedAtMs
                                      ).toLocaleTimeString([], {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}`
                                    : ""}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {!isPrimary && (
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() =>
                                      void handlePromoteSlot(
                                        editing.instanceId,
                                        slot.slotId,
                                        slot.label
                                      )
                                    }
                                    className={`${UI_BTN_ACCENT_SOFT} min-h-[28px] rounded-lg px-2 text-[10px]`}
                                  >
                                    Use First
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRemoveSlot(
                                      editing.instanceId,
                                      slot.slotId
                                    )
                                  }
                                  aria-label={`Remove ${slot.label}`}
                                  className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={testingId === editing.instanceId}
                    onClick={() => void handleTest(editing)}
                    className={`${UI_BTN_SECONDARY} min-h-[44px] flex-1`}
                  >
                    {testingId === editing.instanceId
                      ? "Testing…"
                      : "Test Connection"}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveEditor()}
                    className={`${UI_BTN_PRIMARY} min-h-[44px] flex-1`}
                  >
                    {saving ? "Saving…" : "Save Changes"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Add Custom Gateway / HTTPS Provider Modal */}
          {addGatewayOpen && (
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 pb-[max(0.75rem,var(--jarvis-safe-bottom))] backdrop-blur-xs"
            >
              <div className={`w-full max-w-[420px] space-y-3 ${UI_DIALOG}`}>
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                    {newTemplateType === "custom_http"
                      ? "Add Custom HTTPS Provider"
                      : "Add Custom Gateway"}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setAddGatewayOpen(false)}
                    aria-label="Close"
                    className="p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-100"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div>
                  <label className={UI_LABEL}>Endpoint Template</label>
                  <select
                    aria-label="Endpoint template"
                    value={newTemplateType}
                    onChange={(e) =>
                      setNewTemplateType(
                        e.target.value as "openai_compatible" | "custom_http"
                      )
                    }
                    className={`mt-1 ${UI_SELECT_SM}`}
                  >
                    <option value="openai_compatible">
                      OpenAI-Compatible Gateway / Proxy
                    </option>
                    <option value="custom_http">
                      Custom HTTPS Endpoint (JSONPath)
                    </option>
                  </select>
                </div>

                <input
                  type="text"
                  value={newGwName}
                  onChange={(e) => setNewGwName(e.target.value)}
                  placeholder={
                    newTemplateType === "custom_http"
                      ? "Provider name (e.g. Custom Inference API)"
                      : "Gateway name (e.g. LiteLLM Proxy)"
                  }
                  className={UI_INPUT}
                />
                <input
                  type="url"
                  value={newGwBaseUrl}
                  onChange={(e) => setNewGwBaseUrl(e.target.value)}
                  placeholder={
                    newTemplateType === "custom_http"
                      ? "https://api.example.com/v1/generate"
                      : "https://your-gateway.example.com/v1"
                  }
                  className={`${UI_INPUT_SM} font-mono`}
                />
                {newTemplateType === "custom_http" && (
                  <div>
                    <label className={UI_LABEL}>Response Kind</label>
                    <select
                      aria-label="Custom response kind"
                      value={newGwResponseKind}
                      onChange={(e) =>
                        setNewGwResponseKind(
                          e.target.value as CustomHttpProtocolConfig["responseKind"]
                        )
                      }
                      className={`mt-1 ${UI_SELECT_SM}`}
                    >
                      <option value="text_json">Text JSON</option>
                      <option value="sse_openai">SSE OpenAI</option>
                      <option value="image_json">Image JSON</option>
                      <option value="image_binary">Image Binary</option>
                    </select>
                  </div>
                )}
                <input
                  type="password"
                  value={newGwKey}
                  onChange={(e) => setNewGwKey(e.target.value)}
                  placeholder="API Key (stored encrypted locally)"
                  className={`${UI_INPUT_SM} font-mono`}
                />
                <input
                  type="url"
                  value={newGwKeyUrl}
                  onChange={(e) => setNewGwKeyUrl(e.target.value)}
                  placeholder="Optional official Get API Key URL (https://...)"
                  className={UI_INPUT_SM}
                />

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleAddCustomGateway()}
                  className={`${UI_BTN_PRIMARY} min-h-[44px] w-full text-sm`}
                >
                  {saving
                    ? "Adding…"
                    : newTemplateType === "custom_http"
                      ? "Save Provider"
                      : "Save Gateway"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
