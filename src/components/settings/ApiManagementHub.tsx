import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from "react";
import { UNIVERSAL_PROVIDER_TEMPLATES } from "../../constants/jarvisDefaults";
import {
  getAiExecutionMode,
  getCapabilityDefaults,
  getRoutingPreferences,
  saveAiExecutionMode,
  saveCapabilityDefaults,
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
  createUniversalProviderInstance,
  deleteUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  refreshInstanceModelsAndCredits,
  removeProviderKeySlot,
  saveProviderKeySlot,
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
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
  getModelCatalogCacheStatus,
} from "../../services/providers/universalModelRegistry";
import { isAutoModelSelection } from "../../services/routing/dynamicModelRouter";
import type {
  AiExecutionMode,
  BuiltInProviderId,
  CapabilityDefaultsMap,
  UniversalCapabilityKey,
  UniversalProviderInstance,
} from "../../types/jarvis";
import { ManagedAiStatusPanel } from "./ManagedAiStatusPanel";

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

  const [editing, setEditing] = useState<UniversalProviderInstance | null>(null);
  const [addGatewayOpen, setAddGatewayOpen] = useState(false);
  const [showSecondary, setShowSecondary] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null
  );

  // Editor form states
  const [keyInput, setKeyInput] = useState("");
  const [keyLabel, setKeyLabel] = useState("Primary Key");
  const [showKey, setShowKey] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [customKeyUrlInput, setCustomKeyUrlInput] = useState("");
  const [allowLocalHttp, setAllowLocalHttp] = useState(false);
  const [selectedModelInput, setSelectedModelInput] = useState("");
  const [saving, setSaving] = useState(false);

  const [newGwName, setNewGwName] = useState("");
  const [newGwBaseUrl, setNewGwBaseUrl] = useState("");
  const [newGwKey, setNewGwKey] = useState("");
  const [newGwKeyUrl, setNewGwKeyUrl] = useState("");

  const reloadAll = useCallback(async () => {
    setLoading(true);
    try {
      const list = await ensureUniversalProvidersInitialized(uid);
      setInstances(list);
      setRoutingPrefs(getRoutingPreferences(uid));
      setCapDefaults(getCapabilityDefaults(uid));
      setHealth(getTargetHealthSnapshots(uid));
      setEvents(getDiagnosticEvents(uid));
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
    // Refresh count whenever instances/events reload
    [uid, events.length, activeMode]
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
        isGatewayProviderType(i.providerType) ||
        builtInIds.has(i.instanceId)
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
    setAllowLocalHttp(Boolean(inst.allowLocalHttp));
    setSelectedModelInput(
      isGatewayProviderType(inst.providerType) ? inst.selectedModelId || "" : ""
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

  const handleSaveEditor = async () => {
    if (!editing) return;
    setSaving(true);
    setNotice(null);
    try {
      const nextUrl = baseUrlInput.trim();
      if (
        nextUrl.startsWith("http://") &&
        editing.providerType !== "omniroute" &&
        !allowLocalHttp
      ) {
        throw new Error(
          "Use HTTPS for remote endpoints. HTTP is allowed only for explicitly enabled self-hosted OmniRoute local endpoints."
        );
      }
      await updateUniversalProviderInstance(uid, editing.instanceId, {
        displayName: displayNameInput.trim() || editing.displayName,
        baseUrl: nextUrl || editing.baseUrl,
        customKeyUrl: customKeyUrlInput.trim(),
        allowLocalHttp,
        ...(isGatewayProviderType(editing.providerType)
          ? { selectedModelId: selectedModelInput }
          : { selectedModelId: "" }),
      });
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
        text: `${inst.displayName}: ${res.message} (${res.latencyMs} ms)`,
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
      setNotice({
        kind: "ok",
        text: `Fetched ${res.models.length} models from ${inst.displayName}.`,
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
    // Keep any capability default bound to this gateway in sync when user changes model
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
      setNotice({ kind: "err", text: "Enter both a gateway name and base URL." });
      return;
    }
    setSaving(true);
    try {
      await createUniversalProviderInstance(uid, {
        providerType: "openai_compatible",
        displayName: name,
        protocol: "openai_chat",
        baseUrl: url,
        initialApiKey: newGwKey.trim() || undefined,
      });
      setAddGatewayOpen(false);
      setNewGwName("");
      setNewGwBaseUrl("");
      setNewGwKey("");
      setNewGwKeyUrl("");
      await reloadAll();
      setNotice({ kind: "ok", text: `Added gateway "${name}".` });
      onStateChanged?.();
    } catch (err) {
      setNotice({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not add gateway.",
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
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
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
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
          Key Saved
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
        Not Configured
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top-Level Dual-Mode Separation: JARVIS AI (Managed) vs Personal AI (BYOK) */}
      <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[#E5E7EB] bg-[#F1F5F9] p-1 dark:border-white/10 dark:bg-[#1E293B]">
        <button
          type="button"
          onClick={() => {
            setModeTab("managed");
            setNotice(null);
          }}
          className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-xs font-semibold transition-all ${
            modeTab === "managed"
              ? "bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#0F172A] dark:text-[var(--jarvis-accent-text)]"
              : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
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
            modeTab === "personal"
              ? "bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#0F172A] dark:text-[var(--jarvis-accent-text)]"
              : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E5E7EB] bg-white px-4 py-3 dark:border-white/10 dark:bg-[#1E293B]">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">
                {activeMode === "personal"
                  ? "Personal AI (BYOK) is active"
                  : "Personal AI (BYOK) is inactive"}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Today: {personalUsage.totalRequests} req ·{" "}
                {personalUsage.totalChars.toLocaleString()} chars (separate from JARVIS AI)
              </p>
            </div>
            {activeMode !== "personal" ? (
              <button
                type="button"
                onClick={() => handleSelectExecutionMode("personal")}
                className="min-h-[38px] shrink-0 rounded-xl bg-[var(--jarvis-accent)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] transition-colors"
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

          {/* Section Tabs (Strictly separated Providers vs Gateways vs Fallback vs Diagnostics) */}
          <div className="grid grid-cols-4 gap-1 rounded-2xl border border-[#E5E7EB] bg-[#F1F5F9] p-1 dark:border-white/10 dark:bg-[#1E293B]">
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
                    active
                      ? "bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#0F172A] dark:text-[var(--jarvis-accent-text)]"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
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
                notice.kind === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
                  : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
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
            <div className="flex items-center justify-center py-10 text-xs text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--jarvis-accent)]" />
              Loading providers and gateways…
            </div>
          ) : null}

      {/* SECTION A — Direct AI Provider API Keys */}
      {!loading && tab === "providers" && (
        <div className="space-y-3">
          <div className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs text-indigo-900 flex items-start gap-2.5 dark:border-indigo-500/20 dark:bg-indigo-500/10 dark:text-indigo-200">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--jarvis-accent)] mt-0.5" />
            <p className="leading-relaxed">
              Direct provider API keys stay encrypted on this device only (never synced to Firestore or backups). Google Gemini uses your own BYOK key directly.
            </p>
          </div>

          <div className="divide-y divide-[#E5E7EB] rounded-2xl border border-[#E5E7EB] bg-white dark:divide-white/8 dark:border-white/10 dark:bg-[#1E293B]">
            {directInstances.primary.map((inst) => {
              const officialUrl = getOfficialKeyUrl(inst.providerType, inst.customKeyUrl);
              const masked = inst.keySlots.find((s) => s.hasKey)?.maskedKey;
              return (
                <div key={inst.instanceId} className="flex items-center gap-2.5 px-3.5 py-3">
                  <button
                    type="button"
                    onClick={() => openEditor(inst)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {inst.displayName}
                      </p>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {renderStatusLabel(inst)}
                      <span className="text-[10px] text-slate-400">
                        Automatic models
                      </span>
                      {masked && (
                        <span className="font-mono text-[10px] text-slate-400 truncate">
                          {masked}
                        </span>
                      )}
                    </div>
                  </button>

                  {officialUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenExternalKey(inst.providerType, inst.customKeyUrl)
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
                    className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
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
            className="flex min-h-[42px] w-full items-center justify-between rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3.5 text-xs font-semibold text-slate-700 dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-300"
          >
            <span>More Direct Providers ({directInstances.secondary.length})</span>
            <ChevronRight
              className={`h-4 w-4 transition-transform ${showSecondary ? "rotate-90" : ""}`}
            />
          </button>

          {showSecondary && (
            <div className="divide-y divide-[#E5E7EB] rounded-2xl border border-[#E5E7EB] bg-white dark:divide-white/8 dark:border-white/10 dark:bg-[#1E293B]">
              {directInstances.secondary.map((inst) => {
                const officialUrl = getOfficialKeyUrl(inst.providerType, inst.customKeyUrl);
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
                      <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {inst.displayName}
                      </p>
                      <div className="mt-0.5 flex items-center gap-2">
                        {renderStatusLabel(inst)}
                        <span className="text-[10px] text-slate-400">
                          Automatic models
                        </span>
                      </div>
                    </button>
                    {officialUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleOpenExternalKey(inst.providerType, inst.customKeyUrl)
                        }
                        className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 text-[11px] font-medium text-[var(--jarvis-accent)] dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-300"
                      >
                        Get Key
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                    <ChevronRight
                      onClick={() => openEditor(inst)}
                      className="h-4 w-4 shrink-0 text-slate-400"
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION B — AI Gateways / Routers */}
      {!loading && tab === "gateways" && (
        <div className="space-y-3">
          <div className="rounded-2xl border border-[#E5E7EB] bg-[#F8FAFC] p-3 text-xs text-slate-600 dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-300">
            Configure multi-model routers separately from direct providers. Set a default gateway and fallback priority for fast automatic routing.
          </div>

          <div className="space-y-2.5">
            {gatewayInstances.map((inst) => {
              const isDefault = routingPrefs.defaultGatewayId === inst.instanceId;
              const officialUrl = getOfficialKeyUrl(inst.providerType, inst.customKeyUrl);
              const gwModels = getMergedModelsForInstance(uid, inst);
              const gwAvailableCount = gwModels.filter(
                (m) => m.isAvailable !== false
              ).length;
              const gwUnavailableCount = gwModels.length - gwAvailableCount;
              const gwCacheStatus = getModelCatalogCacheStatus(uid, inst.instanceId);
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
                  className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-3 dark:border-white/10 dark:bg-[#1E293B]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {inst.displayName}
                        </p>
                        {isDefault && (
                          <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-500" />
                        )}
                      </div>
                      <p className="mt-0.5 font-mono text-[10px] text-slate-400 truncate">
                        {inst.baseUrl || "Base URL not set"}
                      </p>
                      <div className="mt-1 flex items-center gap-2">
                        {renderStatusLabel(inst)}
                        <span className="text-[10px] text-slate-400">
                          {capLabels.join(" · ")}
                        </span>
                      </div>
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
                          : "border-slate-300 bg-slate-200 dark:border-white/15 dark:bg-slate-700"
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
                          void handleOpenExternalKey(inst.providerType, inst.customKeyUrl)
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
                      className="min-h-[34px] rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-[#0F172A] dark:text-slate-200"
                    >
                      Configure
                    </button>
                    <button
                      type="button"
                      disabled={testingId === inst.instanceId}
                      onClick={() => void handleTest(inst)}
                      className="min-h-[34px] rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-[#0F172A] dark:text-slate-200"
                    >
                      {testingId === inst.instanceId ? "Testing…" : "Test"}
                    </button>
                    <button
                      type="button"
                      disabled={fetchingId === inst.instanceId}
                      onClick={() => void handleFetchModels(inst)}
                      className="min-h-[34px] rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-[#0F172A] dark:text-slate-200"
                    >
                      {fetchingId === inst.instanceId
                        ? "Syncing…"
                        : `Models (${inst.discoveredModels.length})`}
                    </button>
                    {!isDefault && (
                      <button
                        type="button"
                        onClick={() => handleSetDefaultGateway(inst.instanceId)}
                        className="min-h-[34px] rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 text-[11px] font-medium text-[var(--jarvis-accent)] dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-300"
                      >
                        Set Default
                      </button>
                    )}
                    {!inst.builtIn && (
                      <button
                        type="button"
                        onClick={() => {
                          void deleteUniversalProviderInstance(uid, inst.instanceId).then(() =>
                            reloadAll()
                          );
                        }}
                        aria-label={`Delete ${inst.displayName}`}
                        className="min-h-[34px] rounded-xl border border-rose-200 bg-rose-50 px-2 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {/* Gateway Model Selection (Required for AI Gateways only) */}
                  <div className="rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] p-2.5 space-y-1.5 dark:border-white/10 dark:bg-[#0F172A]">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        Gateway Model
                      </span>
                      <span className="truncate font-mono text-[10px] text-indigo-600 dark:text-indigo-300">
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
                        className="min-h-[38px] min-w-0 flex-1 rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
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
                        className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-200"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${
                            fetchingId === inst.instanceId ? "animate-spin" : ""
                          }`}
                        />
                        <span>Fetch</span>
                      </button>
                    </div>
                    {gwSelectedUnavailable && (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                        <span>Selected model is currently unavailable.</span>
                        <button
                          type="button"
                          onClick={() => void handleSelectGatewayModel(inst, "")}
                          className="shrink-0 font-semibold underline"
                        >
                          Use Auto
                        </button>
                      </div>
                    )}
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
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

          <button
            type="button"
            onClick={() => setAddGatewayOpen(true)}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-indigo-300 bg-indigo-50/50 text-xs font-semibold text-[var(--jarvis-accent)] hover:bg-indigo-50 dark:border-indigo-400/30 dark:bg-indigo-500/10 dark:text-indigo-300"
          >
            <Plus className="h-4 w-4" />
            Add Custom OpenAI-Compatible Gateway
          </button>
        </div>
      )}

      {/* SECTION C — Fallback Priority Pool & Capability Defaults */}
      {!loading && tab === "fallback" && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 dark:border-white/10 dark:bg-[#1E293B]">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Automatic Failover
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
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

            <div className="flex items-center justify-between gap-3 border-t border-[#E5E7EB] pt-3 dark:border-white/10">
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Groq Auto-Fallback
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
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

          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2 dark:border-white/10 dark:bg-[#1E293B]">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Gateway Priority Order
            </p>
            {routingPrefs.gatewayPriorityOrder.map((id, idx) => (
              <div
                key={id}
                className="flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 py-2 text-xs dark:border-white/10 dark:bg-[#0F172A]"
              >
                <span className="font-medium text-slate-900 dark:text-white">
                  {idx + 1}. {instances.find((i) => i.instanceId === id)?.displayName || id}
                </span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    aria-label={`Move ${id} up`}
                    disabled={idx === 0}
                    onClick={() => handleMoveOrder("gateway", id, -1)}
                    className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${id} down`}
                    disabled={idx === routingPrefs.gatewayPriorityOrder.length - 1}
                    onClick={() => handleMoveOrder("gateway", id, 1)}
                    className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2 dark:border-white/10 dark:bg-[#1E293B]">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Direct Provider Fallback Order
            </p>
            {routingPrefs.directProviderFallbackOrder.map((id, idx) => (
              <div
                key={id}
                className="flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 py-2 text-xs dark:border-white/10 dark:bg-[#0F172A]"
              >
                <span className="font-medium text-slate-900 dark:text-white">
                  {idx + 1}. {instances.find((i) => i.instanceId === id)?.displayName || id}
                </span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    aria-label={`Move ${id} up`}
                    disabled={idx === 0}
                    onClick={() => handleMoveOrder("direct", id, -1)}
                    className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${id} down`}
                    disabled={idx === routingPrefs.directProviderFallbackOrder.length - 1}
                    onClick={() => handleMoveOrder("direct", id, 1)}
                    className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Per-Capability Bindings */}
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2.5 dark:border-white/10 dark:bg-[#1E293B]">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Capability Default Routing
            </p>
            {CAPABILITY_LABELS.map(({ key, label }) => {
              const binding = capDefaults[key];
              const isAuto = isAutoModelSelection(binding.modelId);
              const selectedInst = instances.find(
                (i) => i.instanceId === binding.providerInstanceId
              );
              const isGatewayTarget = Boolean(
                selectedInst && isGatewayProviderType(selectedInst.providerType)
              );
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
                <div key={key} className="space-y-1.5 rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] p-2.5 dark:border-white/10 dark:bg-[#0F172A]">
                  <div className="flex items-center justify-between text-[11px] gap-2">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {label}
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate font-mono text-[10px] text-indigo-600 dark:text-indigo-300">
                        {isGatewayTarget
                          ? isAuto
                            ? "Auto (Recommended)"
                            : binding.modelId
                          : "Automatic"}
                      </span>
                      {selectedInst && isGatewayTarget && (
                        <button
                          type="button"
                          aria-label={`Fetch models for ${selectedInst.displayName}`}
                          disabled={fetchingId === selectedInst.instanceId}
                          onClick={() => void handleFetchModels(selectedInst)}
                          className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-800 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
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
                      isGatewayTarget && key !== "stt" && key !== "tts"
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
                          [key]: { ...binding, providerInstanceId: nextId, modelId: "" },
                        });
                        setCapDefaults(next);
                        onStateChanged?.();
                      }}
                      className="min-h-[38px] w-full rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
                    >
                      {key === "stt" || key === "tts" ? (
                        <option value="device">Device Native Speech</option>
                      ) : null}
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
                        className="min-h-[38px] w-full rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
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
                  </div>
                  {selectedInst && isGatewayTarget && (
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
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
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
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
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 dark:border-white/10 dark:bg-[#1E293B]">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Configured Targets
              </p>
              <p className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                {instances.filter((i) => i.keySlots.some((s) => s.hasKey)).length}
              </p>
            </div>
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 dark:border-white/10 dark:bg-[#1E293B]">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Avg Latency
              </p>
              <p className="mt-1 font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                {(() => {
                  const lats = health
                    .map((h) => h.avgLatencyMs)
                    .filter((v): v is number => typeof v === "number");
                  if (lats.length === 0) return "—";
                  const avg = Math.round(lats.reduce((a, b) => a + b, 0) / lats.length);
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
              className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--jarvis-accent)] text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50"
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
              className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-[#E5E7EB] bg-white px-3.5 text-xs font-semibold text-slate-700 dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-200"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
          </div>

          {health.length > 0 && (
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2 dark:border-white/10 dark:bg-[#1E293B]">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Circuit Breaker &amp; Health
              </p>
              {health.map((snap) => {
                const total = snap.successCount + snap.failureCount;
                const rate = total > 0 ? Math.round((snap.successCount / total) * 100) : 0;
                return (
                  <div
                    key={snap.targetId}
                    className="rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] p-2.5 text-xs dark:border-white/10 dark:bg-[#0F172A]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-white">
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
                    <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-500 tabular-nums">
                      <span>Success: {rate}%</span>
                      <span>
                        Latency: {snap.avgLatencyMs !== null ? `${snap.avgLatencyMs}ms` : "—"}
                      </span>
                      {snap.state !== "closed" && (
                        <button
                          type="button"
                          onClick={() => {
                            resetTargetCircuit(uid, snap.targetId);
                            setHealth(getTargetHealthSnapshots(uid));
                          }}
                          className="ml-auto text-[var(--jarvis-accent)] font-semibold"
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

          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-3.5 space-y-2 dark:border-white/10 dark:bg-[#1E293B]">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              Recent Routing Events (Sanitized)
            </p>
            {events.length === 0 ? (
              <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
                <WifiOff className="h-4 w-4" />
                <span>No live requests logged in this session yet.</span>
              </div>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {events.slice(0, 20).map((evt) => (
                  <div
                    key={evt.id}
                    className="rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-2.5 py-2 text-[11px] dark:border-white/10 dark:bg-[#0F172A]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white truncate">
                        {evt.targetLabel} · {evt.outcome}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                        {evt.latencyMs > 0 ? `${evt.latencyMs}ms` : ""}
                      </span>
                    </div>
                    <p className="mt-0.5 text-slate-500 dark:text-slate-400 leading-snug">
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
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-xs p-3 pb-[max(0.75rem,var(--jarvis-safe-bottom))]"
        >
          <div className="w-full max-w-[420px] max-h-[88dvh] overflow-y-auto rounded-3xl border border-[#E5E7EB] bg-white p-5 space-y-4 shadow-2xl dark:border-white/10 dark:bg-[#0F172A]">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold text-slate-950 dark:text-white truncate">
                  {editing.displayName}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {OFFICIAL_PROVIDER_LINKS[editing.providerType]?.securityNote ||
                    "Credentials are stored encrypted locally on this device."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Close editor"
                className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {getOfficialKeyUrl(editing.providerType, editing.customKeyUrl) && (
              <button
                type="button"
                onClick={() =>
                  void handleOpenExternalKey(
                    editing.providerType,
                    editing.customKeyUrl
                  )
                }
                className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--jarvis-accent)] text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)]"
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
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Display Name
                </label>
                <input
                  type="text"
                  value={displayNameInput}
                  onChange={(e) => setDisplayNameInput(e.target.value)}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 text-sm text-slate-900 dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  API Base URL
                </label>
                <input
                  type="url"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder={
                    UNIVERSAL_PROVIDER_TEMPLATES[editing.providerType]?.defaultBaseUrl ||
                    "https://..."
                  }
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 font-mono text-xs text-slate-900 dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
                />
                {editing.providerType === "omniroute" && (
                  <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
                    <input
                      type="checkbox"
                      checked={allowLocalHttp}
                      onChange={(e) => setAllowLocalHttp(e.target.checked)}
                    />
                    Allow local self-hosted HTTP endpoint (e.g. http://localhost:20128/v1)
                  </label>
                )}
              </div>

              {isGatewayProviderType(editing.providerType) ? (
                <div className="rounded-2xl border border-[#E5E7EB] bg-[#F8FAFC] p-3 space-y-2 dark:border-white/10 dark:bg-[#1E293B]">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Gateway Model Selection
                    </p>
                    <button
                      type="button"
                      disabled={fetchingId === editing.instanceId}
                      onClick={() => void handleFetchModels(editing)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-white px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:bg-[#0F172A] dark:text-slate-200"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${
                          fetchingId === editing.instanceId ? "animate-spin" : ""
                        }`}
                      />
                      <span>Fetch Models</span>
                    </button>
                  </div>
                  <select
                    aria-label={`${editing.displayName} default model`}
                    value={selectedModelInput}
                    onChange={(e) => setSelectedModelInput(e.target.value)}
                    className="min-h-[40px] w-full rounded-xl border border-[#E5E7EB] bg-white px-2.5 text-xs text-slate-900 dark:border-white/10 dark:bg-[#0F172A] dark:text-white"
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
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {selectedModelInput
                      ? `Selected: ${selectedModelInput}. Switch back to Auto (Recommended) anytime if unavailable.`
                      : "Auto (Recommended): dynamically selects the best available gateway model per request."}
                  </p>
                </div>
              ) : (
                <div className="rounded-2xl border border-indigo-100 bg-indigo-50/60 p-3 text-xs text-indigo-900 dark:border-indigo-500/20 dark:bg-indigo-500/10 dark:text-indigo-200">
                  <p className="font-semibold">Automatic model handling</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed opacity-90">
                    No manual model selection needed. Available models are discovered automatically and chosen dynamically for each capability.
                  </p>
                </div>
              )}

              <div className="rounded-2xl border border-[#E5E7EB] bg-[#F8FAFC] p-3 space-y-2 dark:border-white/10 dark:bg-[#1E293B]">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Add API Key (Encrypted Locally)
                </p>
                <input
                  type="text"
                  value={keyLabel}
                  onChange={(e) => setKeyLabel(e.target.value)}
                  placeholder="Key label (e.g. Primary Key)"
                  className="min-h-[38px] w-full rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs text-slate-900 dark:border-white/10 dark:bg-[#0F172A] dark:text-white"
                />
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder={
                      UNIVERSAL_PROVIDER_TEMPLATES[editing.providerType]?.keyPlaceholder ||
                      "Paste API key…"
                    }
                    className="min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-white pl-3 pr-10 font-mono text-xs text-slate-900 dark:border-white/10 dark:bg-[#0F172A] dark:text-white"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? "Hide API key" : "Show API key"}
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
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
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Stored Keys
                  </p>
                  {editing.keySlots
                    .filter((s) => s.hasKey)
                    .map((slot) => (
                      <div
                        key={slot.slotId}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 py-2 text-xs dark:border-white/10 dark:bg-[#1E293B]"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-white truncate">
                            {slot.label} ·{" "}
                            <span className="font-mono text-[11px] text-slate-400">
                              {slot.maskedKey}
                            </span>
                          </p>
                          <p className="text-[10px] text-slate-400">
                            {slot.lastStatus || "untested"}
                            {slot.lastTestedAtMs
                              ? ` · Tested ${new Date(slot.lastTestedAtMs).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}`
                              : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRemoveSlot(editing.instanceId, slot.slotId)}
                          aria-label={`Remove ${slot.label}`}
                          className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={testingId === editing.instanceId}
                onClick={() => void handleTest(editing)}
                className="min-h-[44px] flex-1 rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] text-xs font-semibold text-slate-800 dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-100"
              >
                {testingId === editing.instanceId ? "Testing…" : "Test Connection"}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveEditor()}
                className="min-h-[44px] flex-1 rounded-xl bg-[var(--jarvis-accent)] text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Custom Gateway Modal */}
      {addGatewayOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-xs p-3 pb-[max(0.75rem,var(--jarvis-safe-bottom))]"
        >
          <div className="w-full max-w-[420px] rounded-3xl border border-[#E5E7EB] bg-white p-5 space-y-3 shadow-2xl dark:border-white/10 dark:bg-[#0F172A]">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold text-slate-950 dark:text-white">
                Add Custom Gateway
              </h2>
              <button
                type="button"
                onClick={() => setAddGatewayOpen(false)}
                aria-label="Close"
                className="p-1.5 text-slate-400"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <input
              type="text"
              value={newGwName}
              onChange={(e) => setNewGwName(e.target.value)}
              placeholder="Gateway name (e.g. LiteLLM Proxy)"
              className="min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 text-sm dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
            />
            <input
              type="url"
              value={newGwBaseUrl}
              onChange={(e) => setNewGwBaseUrl(e.target.value)}
              placeholder="https://your-gateway.example.com/v1"
              className="min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 font-mono text-xs dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
            />
            <input
              type="password"
              value={newGwKey}
              onChange={(e) => setNewGwKey(e.target.value)}
              placeholder="API Key (stored encrypted locally)"
              className="min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 font-mono text-xs dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
            />
            <input
              type="url"
              value={newGwKeyUrl}
              onChange={(e) => setNewGwKeyUrl(e.target.value)}
              placeholder="Optional official Get API Key URL (https://...)"
              className="min-h-[40px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 text-xs dark:border-white/10 dark:bg-[#1E293B] dark:text-white"
            />

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleAddCustomGateway()}
              className="min-h-[44px] w-full rounded-xl bg-[var(--jarvis-accent)] text-sm font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50"
            >
              {saving ? "Adding…" : "Save Gateway"}
            </button>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
