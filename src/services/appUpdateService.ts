import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import {
  ANDROID_PACKAGE_ID,
  GITHUB_RELEASES_API_URL,
} from "../constants/jarvisDefaults";
import type { AppUpdateManifest } from "../types/jarvis";
import { getAppUpdateSettings, saveAppUpdateSettings } from "./localAccountStore";
import {
  getNativePlatform,
  isNativeAndroid,
  isNativeIos,
} from "./platform/devicePlatform";

export interface InstalledAppInfo {
  packageName: string;
  versionCode: number;
  versionName: string;
  signingCertSha256: string;
  androidSdkInt: number;
  isNativeAndroid: boolean;
  isNativeIos?: boolean;
  platform?: "android" | "ios" | "web";
  installChannel?: string;
  systemVersion?: string;
}

export interface UpdateDownloadProgressEvent {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface UpdateInstallStatusEvent {
  state: "awaiting_confirmation" | "installed" | "cancelled" | "error";
  statusCode?: number;
  message?: string;
}

interface NativeAppUpdatePlugin {
  getInstalledAppInfo(): Promise<{
    packageName: string;
    versionCode: number;
    versionName: string;
    signingCertSha256?: string;
    androidSdkInt?: number;
    platform?: "android" | "ios";
    installChannel?: string;
    systemVersion?: string;
  }>;
  openExternalUpdatePage(options: { url: string }): Promise<{ opened: boolean }>;
  canRequestPackageInstalls(): Promise<{ granted: boolean }>;
  openInstallPermissionSettings(): Promise<{ opened: boolean }>;
  cancelDownload(): Promise<void>;
  downloadAndVerifyApk(options: {
    url: string;
    expectedSha256: string;
    expectedVersionCode?: number;
    manifestPayloadJson?: string;
    manifestSignatureAlgorithm?: string;
    manifestSignatureBase64?: string;
    manifestPublicKeyBase64?: string;
  }): Promise<{
    filePath: string;
    sha256: string;
    bytesDownloaded: number;
    archivePackageName: string;
    archiveVersionCode: number;
    archiveVersionName: string;
    certMatched: boolean;
    manifestSignatureVerified: boolean;
  }>;
  installVerifiedApk(): Promise<{
    status: "awaiting_permission" | "awaiting_confirmation";
    sessionId?: number;
    message?: string;
  }>;
  addListener(
    eventName: "updateDownloadProgress",
    listenerFunc: (event: UpdateDownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "updateInstallStatus",
    listenerFunc: (event: UpdateInstallStatusEvent) => void
  ): Promise<PluginListenerHandle>;
}

const NativeAppUpdate = registerPlugin<NativeAppUpdatePlugin>("AppUpdate");

const REQUIRED_SIGNATURE_ALGORITHM = "SHA256withECDSA";
export const DEFAULT_UPDATE_CHECK_TIMEOUT_MS = 12_000;
export const DEFAULT_AUTO_CHECK_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      globalThis.clearTimeout(timer);
      throw new DOMException("Update check cancelled.", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  try {
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

function readEnvFlag(): { publicKey: string; isProd: boolean } {
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  const publicKey =
    typeof env?.VITE_UPDATE_MANIFEST_PUBLIC_KEY === "string"
      ? env.VITE_UPDATE_MANIFEST_PUBLIC_KEY.replace(/\s+/g, "")
      : "";
  const isProd = env?.PROD === true;
  return { publicKey, isProd };
}

const PINNED_MANIFEST_PUBLIC_KEY_B64 = readEnvFlag().publicKey;

export function isReleaseSignatureVerificationRequired(): boolean {
  return readEnvFlag().isProd;
}

export function assertValidHttpsUpdateUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Update URL is empty.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Update URL is not a valid URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Update endpoints and APK downloads must use HTTPS.");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "169.254.169.254"
  ) {
    throw new Error("Local or private network update URLs are not permitted.");
  }
  return parsed;
}

export function compareSemver(a: string, b: string): number {
  const clean = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n.replace(/\D/g, ""), 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function isRemoteUpdateNewer(
  installed: Pick<InstalledAppInfo, "versionCode" | "versionName">,
  remote: Pick<AppUpdateManifest, "versionCode" | "versionName">
): boolean {
  if (remote.versionCode > 0 && installed.versionCode > 0) {
    if (remote.versionCode > installed.versionCode) return true;
    if (remote.versionCode < installed.versionCode) return false;
  }
  return compareSemver(remote.versionName, installed.versionName) > 0;
}

export function canonicalManifestSignPayload(manifest: {
  packageName: string;
  versionCode: number;
  versionName: string;
  apkDownloadUrl: string;
  sha256: string;
}): string {
  return JSON.stringify({
    packageName: manifest.packageName,
    versionCode: manifest.versionCode,
    versionName: manifest.versionName,
    apkDownloadUrl: manifest.apkDownloadUrl,
    sha256: manifest.sha256,
  });
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Strictly converts an ASN.1 DER ECDSA signature (emitted by OpenSSL / Java
 * `SHA256withECDSA` / Node crypto) into 64-byte IEEE P1363 format required by
 * WebCrypto SubtleCrypto for P-256. Rejects raw P1363 or malformed DER bytes so
 * TypeScript and Android Java verification agree on signature encoding.
 */
function derEcdsaToP1363(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 1;
  let seqLen = der[offset++];
  if ((seqLen & 0x80) !== 0) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes < 1 || lenBytes > 2 || offset + lenBytes > der.length) {
      return null;
    }
    seqLen = 0;
    for (let i = 0; i < lenBytes; i += 1) {
      seqLen = (seqLen << 8) | der[offset++];
    }
  }
  if (offset + seqLen !== der.length) return null;

  if (offset >= der.length || der[offset++] !== 0x02) return null;
  if (offset >= der.length) return null;
  const rLen = der[offset++];
  if (rLen < 1 || offset + rLen > der.length) return null;
  const rBytes = der.slice(offset, offset + rLen);
  offset += rLen;

  if (offset >= der.length || der[offset++] !== 0x02) return null;
  if (offset >= der.length) return null;
  const sLen = der[offset++];
  if (sLen < 1 || offset + sLen !== der.length) return null;
  const sBytes = der.slice(offset, offset + sLen);

  // Reject negative ASN.1 integers (high bit set without leading 0x00)
  if ((rBytes[0] & 0x80) !== 0 || (sBytes[0] & 0x80) !== 0) return null;

  const out = new Uint8Array(64);
  const copyInt = (src: Uint8Array, destOffset: number): boolean => {
    let trimmed = src;
    while (trimmed.length > 32 && trimmed[0] === 0x00) {
      trimmed = trimmed.slice(1);
    }
    if (trimmed.length > 32) return false;
    out.set(trimmed, destOffset + (32 - trimmed.length));
    return true;
  };
  if (!copyInt(rBytes, 0) || !copyInt(sBytes, 32)) return null;
  return out;
}

export async function computeSha256HexWebCrypto(
  data: Uint8Array
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto SHA-256 is unavailable.");
  }
  const digest = await subtle.digest("SHA-256", toArrayBuffer(data));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyManifestEcdsaSignature(
  payloadJson: string,
  signatureBase64: string,
  spkiPublicKeyBase64: string
): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  const cleanSig = signatureBase64.replace(/\s+/g, "");
  const cleanKey = spkiPublicKeyBase64.replace(/\s+/g, "");
  if (
    !subtle ||
    !payloadJson ||
    !cleanSig ||
    !cleanKey ||
    !/^[A-Za-z0-9+/=]+$/.test(cleanSig) ||
    !/^[A-Za-z0-9+/=]+$/.test(cleanKey)
  ) {
    return false;
  }
  try {
    const pubBytes = base64ToUint8Array(cleanKey);
    const sigRaw = base64ToUint8Array(cleanSig);
    const sigP1363 = derEcdsaToP1363(sigRaw);
    if (!sigP1363) return false;
    const cryptoKey = await subtle.importKey(
      "spki",
      toArrayBuffer(pubBytes),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    return await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      cryptoKey,
      toArrayBuffer(sigP1363),
      toArrayBuffer(new TextEncoder().encode(payloadJson))
    );
  } catch {
    return false;
  }
}

export async function assertManifestSignatureVerified(
  manifest: Pick<
    AppUpdateManifest,
    | "packageName"
    | "versionCode"
    | "versionName"
    | "apkDownloadUrl"
    | "sha256"
    | "signatureAlgorithm"
    | "signatureBase64"
  >,
  options?: {
    pinnedPublicKeyBase64?: string;
    requireSignature?: boolean;
  }
): Promise<boolean> {
  const requireSignature =
    options?.requireSignature ?? isReleaseSignatureVerificationRequired();
  const pinnedKey = (
    options?.pinnedPublicKeyBase64 ?? PINNED_MANIFEST_PUBLIC_KEY_B64
  ).replace(/\s+/g, "");

  if (requireSignature && !pinnedKey) {
    throw new Error(
      "Update manifest public verification key is missing. Release update verification cannot be bypassed."
    );
  }

  if (!pinnedKey) {
    return false;
  }

  if (manifest.packageName !== ANDROID_PACKAGE_ID) {
    throw new Error(
      `Invalid update manifest packageName: expected ${ANDROID_PACKAGE_ID}.`
    );
  }
  if (!Number.isInteger(manifest.versionCode) || manifest.versionCode <= 0) {
    throw new Error("Update manifest has invalid versionCode.");
  }
  const algo = manifest.signatureAlgorithm?.trim() || "";
  if (algo && algo !== REQUIRED_SIGNATURE_ALGORITHM) {
    throw new Error(
      `Unsupported update manifest signature algorithm: ${algo}. Expected ${REQUIRED_SIGNATURE_ALGORITHM}.`
    );
  }
  const sigB64 = manifest.signatureBase64?.replace(/\s+/g, "") || "";
  if (!sigB64) {
    throw new Error(
      "Update manifest is unsigned while a pinned release public key is active."
    );
  }

  const verified = await verifyManifestEcdsaSignature(
    canonicalManifestSignPayload(manifest),
    sigB64,
    pinnedKey
  );
  if (!verified) {
    throw new Error("Update manifest signature verification failed.");
  }
  return true;
}

export function parseUpdateManifestJson(
  raw: Record<string, unknown>,
  sourceKind: "manifest" | "github_release" = "manifest"
): AppUpdateManifest {
  const packageName = String(raw.packageName || "").trim();
  if (packageName !== ANDROID_PACKAGE_ID) {
    throw new Error(
      `Invalid update manifest packageName: expected ${ANDROID_PACKAGE_ID}.`
    );
  }
  const versionCode = Number(raw.versionCode);
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    throw new Error("Update manifest has invalid versionCode.");
  }
  const versionName = String(raw.versionName || "").trim();
  if (!versionName) {
    throw new Error("Update manifest is missing versionName.");
  }
  const apkDownloadUrl = String(raw.apkDownloadUrl || "").trim();
  assertValidHttpsUpdateUrl(apkDownloadUrl);

  const sha256 = String(raw.sha256 || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Update manifest is missing a valid 64-char SHA-256 checksum.");
  }

  return {
    packageName,
    versionCode,
    versionName,
    apkFileName: String(raw.apkFileName || `jarvis-v${versionName}.apk`),
    apkDownloadUrl,
    sha256,
    fileSizeBytes:
      typeof raw.fileSizeBytes === "number" ? raw.fileSizeBytes : undefined,
    releaseNotes: String(raw.releaseNotes || ""),
    publishedAt: typeof raw.publishedAt === "string" ? raw.publishedAt : undefined,
    signatureAlgorithm:
      typeof raw.signatureAlgorithm === "string"
        ? raw.signatureAlgorithm
        : undefined,
    signatureBase64:
      typeof raw.signatureBase64 === "string" ? raw.signatureBase64 : undefined,
    signingCertSha256:
      typeof raw.signingCertSha256 === "string"
        ? raw.signingCertSha256.toLowerCase()
        : undefined,
    sourceKind,
  };
}

interface GithubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GithubReleaseResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: GithubReleaseAsset[];
}

export async function parseGithubReleaseToManifest(
  release: GithubReleaseResponse,
  fetchImpl: typeof fetch = globalThis.fetch,
  options?: {
    allowPrerelease?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }
): Promise<AppUpdateManifest> {
  if (release.draft) {
    throw new Error("Draft releases are not eligible for production updates.");
  }
  if (release.prerelease && !options?.allowPrerelease) {
    throw new Error(
      "Prerelease builds are ignored by the stable production update channel."
    );
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_UPDATE_CHECK_TIMEOUT_MS;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const manifestAsset = assets.find(
    (a) =>
      typeof a.name === "string" &&
      a.name.toLowerCase() === "update-manifest.json" &&
      typeof a.browser_download_url === "string"
  );

  if (manifestAsset?.browser_download_url) {
    assertValidHttpsUpdateUrl(manifestAsset.browser_download_url);
    const resp = await fetchWithTimeout(
      fetchImpl,
      manifestAsset.browser_download_url,
      { headers: { Accept: "application/json" } },
      timeoutMs,
      options?.signal
    );
    if (!resp.ok) {
      throw new Error(`Failed to fetch release update-manifest.json (${resp.status}).`);
    }
    const json = (await resp.json()) as Record<string, unknown>;
    const manifest = parseUpdateManifestJson(json, "github_release");
    if (!manifest.releaseNotes && release.body) {
      manifest.releaseNotes = release.body;
    }
    return manifest;
  }

  const apkAsset = assets.find(
    (a) =>
      typeof a.name === "string" &&
      a.name.toLowerCase().endsWith(".apk") &&
      typeof a.browser_download_url === "string"
  );
  if (!apkAsset?.browser_download_url) {
    throw new Error("No downloadable .apk asset found in the latest release.");
  }
  assertValidHttpsUpdateUrl(apkAsset.browser_download_url);

  let sha256 = "";
  const shaAsset = assets.find(
    (a) =>
      typeof a.name === "string" &&
      a.name.toLowerCase().endsWith(".sha256") &&
      typeof a.browser_download_url === "string"
  );
  if (shaAsset?.browser_download_url) {
    assertValidHttpsUpdateUrl(shaAsset.browser_download_url);
    const shaResp = await fetchWithTimeout(
      fetchImpl,
      shaAsset.browser_download_url,
      undefined,
      timeoutMs,
      options?.signal
    );
    if (shaResp.ok) {
      const text = await shaResp.text();
      const match = text.match(/\b([a-fA-F0-9]{64})\b/);
      if (match) sha256 = match[1].toLowerCase();
    }
  }
  if (!sha256 && release.body) {
    const match = release.body.match(/SHA-?256[:\s`]+([a-fA-F0-9]{64})/i);
    if (match) sha256 = match[1].toLowerCase();
  }
  if (!sha256) {
    throw new Error(
      "Release APK is missing a SHA-256 checksum asset (.sha256) or update-manifest.json."
    );
  }

  const tagVersion = String(release.tag_name || release.name || "1.0.0").replace(
    /^v/i,
    ""
  );
  const bodyCodeMatch = release.body?.match(/versionCode[:\s]+(\d+)/i);
  const versionCode = bodyCodeMatch ? Number(bodyCodeMatch[1]) : 0;

  return {
    packageName: ANDROID_PACKAGE_ID,
    versionCode: versionCode > 0 ? versionCode : 0,
    versionName: tagVersion,
    apkFileName: apkAsset.name || `jarvis-v${tagVersion}.apk`,
    apkDownloadUrl: apkAsset.browser_download_url,
    sha256,
    fileSizeBytes: apkAsset.size,
    releaseNotes: release.body || "",
    publishedAt: release.published_at,
    sourceKind: "github_release",
  };
}

export async function getInstalledAppInfo(): Promise<InstalledAppInfo> {
  if (isNativeAndroid()) {
    const info = await NativeAppUpdate.getInstalledAppInfo();
    return {
      packageName: info.packageName || ANDROID_PACKAGE_ID,
      versionCode: Number(info.versionCode) || 1,
      versionName: info.versionName || "1.2.0",
      signingCertSha256: info.signingCertSha256 || "",
      androidSdkInt: Number(info.androidSdkInt) || 34,
      isNativeAndroid: true,
      isNativeIos: false,
      platform: "android",
    };
  }
  if (isNativeIos()) {
    const info = await NativeAppUpdate.getInstalledAppInfo();
    return {
      packageName: info.packageName || ANDROID_PACKAGE_ID,
      versionCode: Number(info.versionCode) || 1,
      versionName: info.versionName || "1.2.0",
      signingCertSha256: "",
      androidSdkInt: 0,
      isNativeAndroid: false,
      isNativeIos: true,
      platform: "ios",
      installChannel: info.installChannel || "adhoc_or_dev",
      systemVersion: info.systemVersion || "",
    };
  }
  return {
    packageName: ANDROID_PACKAGE_ID,
    versionCode: 2,
    versionName: "1.2.0",
    signingCertSha256: "",
    androidSdkInt: 0,
    isNativeAndroid: false,
    isNativeIos: false,
    platform: getNativePlatform(),
  };
}

export async function openExternalUpdatePage(
  url = "https://github.com/ayanitqantech/JARVIS-MOBILE/releases"
): Promise<boolean> {
  assertValidHttpsUpdateUrl(url);
  if (isNativeIos()) {
    const res = await NativeAppUpdate.openExternalUpdatePage({ url });
    return Boolean(res?.opened);
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
    return true;
  }
  return false;
}

export function shouldAutoCheckForUpdate(
  uid: string,
  options?: {
    nowMs?: number;
    cooldownMs?: number;
    isOnline?: boolean;
  }
): boolean {
  if (!uid.trim()) return false;
  const isOnline =
    options?.isOnline ??
    (typeof navigator !== "undefined" ? navigator.onLine !== false : true);
  if (!isOnline) return false;

  const settings = getAppUpdateSettings(uid);
  if (!settings.autoCheckOnLaunch) return false;

  const cooldownMs = options?.cooldownMs ?? DEFAULT_AUTO_CHECK_COOLDOWN_MS;
  const nowMs = options?.nowMs ?? Date.now();
  if (
    typeof settings.lastCheckedAtMs === "number" &&
    nowMs - settings.lastCheckedAtMs < cooldownMs
  ) {
    return false;
  }
  return true;
}

export async function checkForAppUpdate(
  uid: string,
  options?: {
    overrideUrl?: string;
    fetchImpl?: typeof fetch;
    pinnedPublicKeyBase64?: string;
    requireSignature?: boolean;
    allowPrerelease?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }
): Promise<{
  installed: InstalledAppInfo;
  latest: AppUpdateManifest | null;
  updateAvailable: boolean;
  signingCertMatched?: boolean;
  message: string;
}> {
  const requireSignature =
    options?.requireSignature ?? isReleaseSignatureVerificationRequired();
  const pinnedKey = (
    options?.pinnedPublicKeyBase64 ?? PINNED_MANIFEST_PUBLIC_KEY_B64
  ).replace(/\s+/g, "");
  if (requireSignature && !pinnedKey) {
    throw new Error(
      "Update manifest public verification key is missing. Release update verification cannot be bypassed."
    );
  }

  const installed = await getInstalledAppInfo();
  const settings = getAppUpdateSettings(uid);
  const endpointUrl =
    options?.overrideUrl?.trim() ||
    settings.customManifestUrl.trim() ||
    GITHUB_RELEASES_API_URL;
  assertValidHttpsUpdateUrl(endpointUrl);

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_UPDATE_CHECK_TIMEOUT_MS;
  const resp = await fetchWithTimeout(
    fetchFn,
    endpointUrl,
    {
      headers: {
        Accept: "application/vnd.github+json, application/json",
      },
    },
    timeoutMs,
    options?.signal
  );

  saveAppUpdateSettings(uid, { lastCheckedAtMs: Date.now() });

  if (resp.status === 404 && endpointUrl.includes("api.github.com")) {
    return {
      installed,
      latest: null,
      updateAvailable: false,
      message: isNativeIos()
        ? "No published releases exist yet on GitHub Releases."
        : "No published APK releases exist yet on GitHub Releases.",
    };
  }
  if (!resp.ok) {
    throw new Error(`Update check failed (HTTP ${resp.status}).`);
  }

  const rawJson = (await resp.json()) as Record<string, unknown>;
  const latest =
    typeof rawJson.packageName === "string" &&
    typeof rawJson.apkDownloadUrl === "string"
      ? parseUpdateManifestJson(rawJson, "manifest")
      : await parseGithubReleaseToManifest(
          rawJson as unknown as GithubReleaseResponse,
          fetchFn,
          {
            allowPrerelease: options?.allowPrerelease,
            timeoutMs,
            signal: options?.signal,
          }
        );

  await assertManifestSignatureVerified(latest, {
    pinnedPublicKeyBase64: pinnedKey,
    requireSignature,
  });

  const updateAvailable = isRemoteUpdateNewer(installed, latest);
  const signingCertMatched =
    installed.isNativeAndroid &&
    installed.signingCertSha256 &&
    latest.signingCertSha256
      ? installed.signingCertSha256.toLowerCase() ===
        latest.signingCertSha256.toLowerCase()
      : undefined;

  return {
    installed,
    latest,
    updateAvailable,
    signingCertMatched,
    message: updateAvailable
      ? signingCertMatched === false
        ? `Version v${latest.versionName} (build ${latest.versionCode}) is available, but its signing certificate differs from this install.`
        : `Version v${latest.versionName} (build ${latest.versionCode}) is available.`
      : `JARVIS v${installed.versionName} (build ${installed.versionCode}) is up to date.`,
  };
}

export async function canRequestApkInstallPermission(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  const res = await NativeAppUpdate.canRequestPackageInstalls();
  return Boolean(res?.granted);
}

export async function openApkInstallPermissionSettings(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  const res = await NativeAppUpdate.openInstallPermissionSettings();
  return Boolean(res?.opened);
}

export async function downloadAndVerifyApkUpdate(
  manifest: AppUpdateManifest,
  options?: {
    pinnedPublicKeyBase64?: string;
    requireSignature?: boolean;
  }
): Promise<{
  filePath: string;
  sha256: string;
  bytesDownloaded: number;
  archiveVersionCode: number;
  archiveVersionName: string;
}> {
  if (!isNativeAndroid()) {
    throw new Error(
      "Direct APK installation is only available in the installed Android app."
    );
  }
  assertValidHttpsUpdateUrl(manifest.apkDownloadUrl);
  const pinnedKey = (
    options?.pinnedPublicKeyBase64 ?? PINNED_MANIFEST_PUBLIC_KEY_B64
  ).replace(/\s+/g, "");
  await assertManifestSignatureVerified(manifest, {
    pinnedPublicKeyBase64: pinnedKey,
    requireSignature: options?.requireSignature,
  });
  const payloadJson = canonicalManifestSignPayload(manifest);
  return await NativeAppUpdate.downloadAndVerifyApk({
    url: manifest.apkDownloadUrl,
    expectedSha256: manifest.sha256,
    expectedVersionCode:
      manifest.versionCode > 0 ? manifest.versionCode : undefined,
    manifestPayloadJson: payloadJson,
    manifestSignatureAlgorithm: manifest.signatureAlgorithm,
    manifestSignatureBase64: manifest.signatureBase64,
    manifestPublicKeyBase64: pinnedKey || undefined,
  });
}

export async function installVerifiedApkUpdate(): Promise<{
  status: "awaiting_permission" | "awaiting_confirmation";
  message?: string;
}> {
  if (!isNativeAndroid()) {
    throw new Error(
      "Direct APK installation is only available in the installed Android app."
    );
  }
  return await NativeAppUpdate.installVerifiedApk();
}

export async function cancelApkUpdateDownload(): Promise<void> {
  if (!isNativeAndroid()) return;
  await NativeAppUpdate.cancelDownload();
}

export async function subscribeUpdateDownloadProgress(
  handler: (event: UpdateDownloadProgressEvent) => void
): Promise<() => Promise<void>> {
  if (!isNativeAndroid()) {
    return async () => {};
  }
  const listener = await NativeAppUpdate.addListener(
    "updateDownloadProgress",
    handler
  );
  return () => listener.remove();
}

export async function subscribeUpdateInstallStatus(
  handler: (event: UpdateInstallStatusEvent) => void
): Promise<() => Promise<void>> {
  if (!isNativeAndroid()) {
    return async () => {};
  }
  const listener = await NativeAppUpdate.addListener(
    "updateInstallStatus",
    handler
  );
  return () => listener.remove();
}
