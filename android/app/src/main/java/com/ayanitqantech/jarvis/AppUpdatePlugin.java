package com.ayanitqantech.jarvis;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import org.json.JSONObject;

@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    private static final String ACTION_INSTALL_STATUS = "com.ayanitqantech.jarvis.ACTION_APK_INSTALL_STATUS";
    private static final String UPDATES_DIR = "apk_updates";
    private static final String PENDING_APK_NAME = "pending-update.apk";
    private static final long MAX_APK_BYTES = 260L * 1024L * 1024L;
    private static final int CONNECT_TIMEOUT_MS = 20000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final String REQUIRED_SIGNATURE_ALGORITHM = "SHA256withECDSA";
    private static final Pattern SHA256_HEX_PATTERN = Pattern.compile("^[a-f0-9]{64}$");
    private static final boolean REQUIRE_MANIFEST_SIGNATURE = !BuildConfig.DEBUG;
    private static final String PINNED_MANIFEST_PUBLIC_KEY_B64 =
        BuildConfig.UPDATE_MANIFEST_PUBLIC_KEY != null
            ? BuildConfig.UPDATE_MANIFEST_PUBLIC_KEY.replaceAll("\\s+", "")
            : "";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private volatile HttpURLConnection activeConnection = null;
    private BroadcastReceiver installReceiver = null;

    @Override
    protected void handleOnDestroy() {
        cancelRequested.set(true);
        if (activeConnection != null) {
            try {
                activeConnection.disconnect();
            } catch (Exception ignored) {
            }
        }
        unregisterInstallReceiver();
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private File getUpdatesDir() {
        File dir = new File(getContext().getFilesDir(), UPDATES_DIR);
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    private File getPendingApkFile() {
        return new File(getUpdatesDir(), PENDING_APK_NAME);
    }

    private long getPackageVersionCode(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        @SuppressWarnings("deprecation")
        long v = info.versionCode;
        return v;
    }

    private String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    static String normalizeSha256Digest(String raw) {
        if (raw == null) return "";
        String normalized = raw.trim().toLowerCase(Locale.US);
        return SHA256_HEX_PATTERN.matcher(normalized).matches() ? normalized : "";
    }

    /**
     * Fails closed: returns true ONLY when both certificate digests are valid
     * 64-character hexadecimal SHA-256 values and match.
     */
    static boolean doSigningCertificatesMatch(
        String installedCertSha256,
        String archiveCertSha256
    ) {
        String normalizedInstalled = normalizeSha256Digest(installedCertSha256);
        String normalizedArchive = normalizeSha256Digest(archiveCertSha256);
        if (normalizedInstalled.isEmpty() || normalizedArchive.isEmpty()) {
            return false;
        }
        return MessageDigest.isEqual(
            normalizedInstalled.getBytes(StandardCharsets.US_ASCII),
            normalizedArchive.getBytes(StandardCharsets.US_ASCII)
        );
    }

    @SuppressWarnings("deprecation")
    private String extractSigningCertSha256(PackageInfo info) {
        if (info == null) return "";
        try {
            Signature[] signatures = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
                signatures = info.signingInfo.hasMultipleSigners()
                    ? info.signingInfo.getApkContentsSigners()
                    : info.signingInfo.getSigningCertificateHistory();
                if ((signatures == null || signatures.length == 0)) {
                    signatures = info.signingInfo.getApkContentsSigners();
                }
            }
            if (signatures == null || signatures.length == 0) {
                signatures = info.signatures;
            }
            if (signatures == null || signatures.length == 0) {
                return "";
            }
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(signatures[0].toByteArray());
            return toHex(digest);
        } catch (Exception ex) {
            return "";
        }
    }

    @SuppressWarnings("deprecation")
    private int getSigningFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES;
        }
        return PackageManager.GET_SIGNATURES;
    }

    private boolean verifyEcdsaSignature(
        String payloadUtf8,
        String signatureBase64,
        String publicKeyBase64
    ) {
        if (payloadUtf8 == null || payloadUtf8.isEmpty()) return false;
        if (signatureBase64 == null || publicKeyBase64 == null) return false;
        try {
            String cleanKey = publicKeyBase64.replaceAll("\\s+", "");
            String cleanSig = signatureBase64.replaceAll("\\s+", "");
            if (cleanKey.isEmpty() || cleanSig.isEmpty()) return false;
            if (!cleanKey.matches("^[A-Za-z0-9+/=]+$") || !cleanSig.matches("^[A-Za-z0-9+/=]+$")) {
                return false;
            }
            byte[] keyBytes = Base64.decode(cleanKey, Base64.NO_WRAP);
            byte[] sigBytes = Base64.decode(cleanSig, Base64.NO_WRAP);
            // Strictly require ASN.1 DER SEQUENCE encoding to match TypeScript WebCrypto check.
            if (sigBytes.length < 8 || sigBytes[0] != 0x30) {
                return false;
            }
            KeyFactory keyFactory = KeyFactory.getInstance("EC");
            PublicKey pubKey = keyFactory.generatePublic(new X509EncodedKeySpec(keyBytes));
            java.security.Signature sig = java.security.Signature.getInstance(REQUIRED_SIGNATURE_ALGORITHM);
            sig.initVerify(pubKey);
            sig.update(payloadUtf8.getBytes(StandardCharsets.UTF_8));
            return sig.verify(sigBytes);
        } catch (Exception ex) {
            return false;
        }
    }

    private boolean signedPayloadMatchesTarget(
        String payloadJson,
        String expectedPackageName,
        String expectedUrl,
        String expectedSha256,
        Long expectedVersionCode
    ) {
        try {
            JSONObject obj = new JSONObject(payloadJson);
            String pkg = obj.optString("packageName", "").trim();
            String url = obj.optString("apkDownloadUrl", "").trim();
            String sha = obj.optString("sha256", "").trim().toLowerCase(Locale.US);
            long vc = obj.optLong("versionCode", -1L);
            if (!expectedPackageName.equals(pkg)) return false;
            if (!expectedUrl.equals(url)) return false;
            if (!expectedSha256.equals(sha)) return false;
            if (vc <= 0) return false;
            if (expectedVersionCode != null && vc != expectedVersionCode) return false;
            return true;
        } catch (Exception ex) {
            return false;
        }
    }

    @PluginMethod
    public void getInstalledAppInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            String pkg = ctx.getPackageName();
            PackageInfo info = pm.getPackageInfo(pkg, getSigningFlags());

            JSObject res = new JSObject();
            res.put("packageName", pkg);
            res.put("versionCode", getPackageVersionCode(info));
            res.put("versionName", info.versionName != null ? info.versionName : "1.0.0");
            res.put("signingCertSha256", extractSigningCertSha256(info));
            res.put("androidSdkInt", Build.VERSION.SDK_INT);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Unable to read installed app metadata: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        boolean granted = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            granted = getContext().getPackageManager().canRequestPackageInstalls();
        }
        JSObject res = new JSObject();
        res.put("granted", granted);
        call.resolve(res);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                JSObject res = new JSObject();
                res.put("opened", true);
                call.resolve(res);
                return;
            } catch (Exception ex) {
                call.reject("Unable to open unknown-sources permission screen: " + ex.getMessage());
                return;
            }
        }
        JSObject res = new JSObject();
        res.put("opened", false);
        call.resolve(res);
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested.set(true);
        if (activeConnection != null) {
            try {
                activeConnection.disconnect();
            } catch (Exception ignored) {
            }
        }
        File partFile = new File(getUpdatesDir(), PENDING_APK_NAME + ".part");
        if (partFile.exists()) {
            partFile.delete();
        }
        call.resolve();
    }

    @PluginMethod
    public void downloadAndVerifyApk(PluginCall call) {
        final String urlStr = call.getString("url", "").trim();
        final String expectedSha256 = call.getString("expectedSha256", "").trim().toLowerCase(Locale.US);
        final Long expectedVersionCode = call.hasOption("expectedVersionCode")
            ? Long.valueOf(call.getInt("expectedVersionCode", 0))
            : null;
        final String manifestPayloadJson = call.getString("manifestPayloadJson", "");
        final String manifestSignatureAlgorithm = call.getString("manifestSignatureAlgorithm", "").trim();
        final String manifestSignatureBase64 = call.getString("manifestSignatureBase64", "");
        final String callerPublicKeyBase64 = call.getString("manifestPublicKeyBase64", "").replaceAll("\\s+", "");

        if (!urlStr.startsWith("https://")) {
            call.reject("Update downloads strictly require an HTTPS URL.");
            return;
        }
        if (!expectedSha256.matches("^[a-f0-9]{64}$")) {
            call.reject("Missing or invalid SHA-256 checksum for APK update.");
            return;
        }

        // Release builds strictly ignore any JS-supplied public key and fail closed if BuildConfig key is absent.
        final String effectivePublicKeyBase64 = !PINNED_MANIFEST_PUBLIC_KEY_B64.isEmpty()
            ? PINNED_MANIFEST_PUBLIC_KEY_B64
            : (REQUIRE_MANIFEST_SIGNATURE ? "" : callerPublicKeyBase64);

        if (REQUIRE_MANIFEST_SIGNATURE && effectivePublicKeyBase64.isEmpty()) {
            call.reject("Release build is missing the pinned update manifest public verification key.");
            return;
        }

        final boolean manifestVerificationActive = REQUIRE_MANIFEST_SIGNATURE || !effectivePublicKeyBase64.isEmpty();
        if (manifestVerificationActive) {
            if (
                !manifestSignatureAlgorithm.isEmpty() &&
                !REQUIRED_SIGNATURE_ALGORITHM.equals(manifestSignatureAlgorithm)
            ) {
                call.reject("Unsupported update manifest signature algorithm.");
                return;
            }
            if (
                manifestSignatureBase64 == null ||
                manifestSignatureBase64.trim().isEmpty() ||
                manifestPayloadJson == null ||
                manifestPayloadJson.trim().isEmpty()
            ) {
                call.reject("Release manifest signature is required for update verification.");
                return;
            }
            if (!verifyEcdsaSignature(manifestPayloadJson, manifestSignatureBase64, effectivePublicKeyBase64)) {
                call.reject("Update manifest cryptographic signature verification failed.");
                return;
            }
            if (
                !signedPayloadMatchesTarget(
                    manifestPayloadJson,
                    getContext().getPackageName(),
                    urlStr,
                    expectedSha256,
                    expectedVersionCode
                )
            ) {
                call.reject("Signed update manifest payload does not match requested APK download target.");
                return;
            }
        }

        cancelRequested.set(false);
        executor.execute(() -> {
            File partFile = new File(getUpdatesDir(), PENDING_APK_NAME + ".part");
            File targetFile = getPendingApkFile();
            if (partFile.exists()) {
                partFile.delete();
            }

            HttpURLConnection conn = null;
            try {
                URL parsedUrl = new URL(urlStr);
                if (!"https".equalsIgnoreCase(parsedUrl.getProtocol())) {
                    call.reject("Non-HTTPS APK download URL rejected.");
                    return;
                }

                conn = (HttpURLConnection) parsedUrl.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream");
                activeConnection = conn;

                int statusCode = conn.getResponseCode();
                if (statusCode < 200 || statusCode >= 300) {
                    call.reject("APK download failed with HTTP status " + statusCode + ".");
                    return;
                }

                URL finalUrl = conn.getURL();
                if (finalUrl != null && !"https".equalsIgnoreCase(finalUrl.getProtocol())) {
                    call.reject("APK download redirected to non-HTTPS URL and was blocked.");
                    return;
                }

                long totalBytes = conn.getContentLengthLong();
                if (totalBytes > MAX_APK_BYTES) {
                    call.reject("APK size exceeds 260 MB safety limit.");
                    return;
                }

                MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                long downloaded = 0;
                long lastNotify = 0;

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream fos = new FileOutputStream(partFile, false)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (cancelRequested.get()) {
                            partFile.delete();
                            call.reject("Update download cancelled.");
                            return;
                        }
                        downloaded += read;
                        if (downloaded > MAX_APK_BYTES) {
                            partFile.delete();
                            call.reject("Downloaded APK exceeded safety size limit.");
                            return;
                        }
                        sha256.update(buffer, 0, read);
                        fos.write(buffer, 0, read);

                        long now = System.currentTimeMillis();
                        if (now - lastNotify >= 150) {
                            lastNotify = now;
                            JSObject progress = new JSObject();
                            progress.put("downloadedBytes", downloaded);
                            progress.put("totalBytes", totalBytes);
                            progress.put(
                                "percent",
                                totalBytes > 0 ? Math.min(99, (int) ((downloaded * 100L) / totalBytes)) : -1
                            );
                            notifyListeners("updateDownloadProgress", progress);
                        }
                    }
                    fos.flush();
                    fos.getFD().sync();
                }

                String actualSha256 = toHex(sha256.digest());
                if (!actualSha256.equalsIgnoreCase(expectedSha256)) {
                    partFile.delete();
                    call.reject("SHA-256 integrity mismatch: downloaded APK does not match expected checksum.");
                    return;
                }

                if (targetFile.exists()) {
                    targetFile.delete();
                }
                if (!partFile.renameTo(targetFile)) {
                    call.reject("Failed to stage verified APK in private storage.");
                    return;
                }

                PackageManager pm = getContext().getPackageManager();
                String installedPkgName = getContext().getPackageName();
                PackageInfo installedInfo = pm.getPackageInfo(installedPkgName, getSigningFlags());
                long installedVersionCode = getPackageVersionCode(installedInfo);
                String installedCertSha256 = extractSigningCertSha256(installedInfo);

                PackageInfo archiveInfo = pm.getPackageArchiveInfo(
                    targetFile.getAbsolutePath(),
                    getSigningFlags()
                );
                if (archiveInfo == null) {
                    targetFile.delete();
                    call.reject("Downloaded file is not a valid Android APK package.");
                    return;
                }
                if (!installedPkgName.equals(archiveInfo.packageName)) {
                    targetFile.delete();
                    call.reject(
                        "Package ID mismatch: expected " + installedPkgName +
                        " but APK contains " + archiveInfo.packageName + "."
                    );
                    return;
                }

                long archiveVersionCode = getPackageVersionCode(archiveInfo);
                if (archiveVersionCode <= installedVersionCode) {
                    targetFile.delete();
                    call.reject(
                        "Downloaded APK versionCode (" + archiveVersionCode +
                        ") is not newer than installed version (" + installedVersionCode + ")."
                    );
                    return;
                }
                if (expectedVersionCode != null && archiveVersionCode != expectedVersionCode) {
                    targetFile.delete();
                    call.reject(
                        "Downloaded APK versionCode (" + archiveVersionCode +
                        ") does not match update manifest versionCode (" + expectedVersionCode + ")."
                    );
                    return;
                }

                String archiveCertSha256 = extractSigningCertSha256(archiveInfo);
                String normalizedInstalledCert = normalizeSha256Digest(installedCertSha256);
                String normalizedArchiveCert = normalizeSha256Digest(archiveCertSha256);
                if (normalizedInstalledCert.isEmpty()) {
                    targetFile.delete();
                    call.reject(
                        "Unable to verify installed app signing certificate digest. Update blocked for safety."
                    );
                    return;
                }
                if (normalizedArchiveCert.isEmpty()) {
                    targetFile.delete();
                    call.reject(
                        "Unable to verify downloaded APK signing certificate digest. Update blocked for safety."
                    );
                    return;
                }
                boolean certMatched = doSigningCertificatesMatch(
                    normalizedInstalledCert,
                    normalizedArchiveCert
                );
                if (!certMatched) {
                    targetFile.delete();
                    call.reject(
                        "Signing certificate mismatch: the update APK was signed with a different key than the installed app. Cannot safely upgrade without data loss."
                    );
                    return;
                }

                JSObject finalProgress = new JSObject();
                finalProgress.put("downloadedBytes", downloaded);
                finalProgress.put("totalBytes", downloaded);
                finalProgress.put("percent", 100);
                notifyListeners("updateDownloadProgress", finalProgress);

                JSObject res = new JSObject();
                res.put("filePath", targetFile.getAbsolutePath());
                res.put("sha256", actualSha256);
                res.put("bytesDownloaded", downloaded);
                res.put("archivePackageName", archiveInfo.packageName);
                res.put("archiveVersionCode", archiveVersionCode);
                res.put(
                    "archiveVersionName",
                    archiveInfo.versionName != null ? archiveInfo.versionName : ""
                );
                res.put("certMatched", certMatched);
                res.put("manifestSignatureVerified", manifestVerificationActive);
                call.resolve(res);
            } catch (Exception ex) {
                if (partFile.exists()) {
                    partFile.delete();
                }
                call.reject("Update download/verification failed: " + ex.getMessage());
            } finally {
                activeConnection = null;
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    private void unregisterInstallReceiver() {
        if (installReceiver != null) {
            try {
                getContext().unregisterReceiver(installReceiver);
            } catch (Exception ignored) {
            }
            installReceiver = null;
        }
    }

    private void ensureInstallReceiverRegistered() {
        if (installReceiver != null) return;
        installReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
                String statusMessage = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);

                JSObject event = new JSObject();
                event.put("statusCode", status);
                event.put("message", statusMessage != null ? statusMessage : "");

                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    @SuppressWarnings("deprecation")
                    Intent confirmIntent = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    event.put("state", "awaiting_confirmation");
                    notifyListeners("updateInstallStatus", event);
                    if (confirmIntent != null) {
                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try {
                            if (getActivity() != null) {
                                getActivity().startActivity(confirmIntent);
                            } else {
                                getContext().startActivity(confirmIntent);
                            }
                        } catch (Exception ex) {
                            JSObject errEvent = new JSObject();
                            errEvent.put("state", "error");
                            errEvent.put("message", "Could not launch system installer prompt: " + ex.getMessage());
                            notifyListeners("updateInstallStatus", errEvent);
                        }
                    }
                } else if (status == PackageInstaller.STATUS_SUCCESS) {
                    File pending = getPendingApkFile();
                    if (pending.exists()) {
                        pending.delete();
                    }
                    event.put("state", "installed");
                    notifyListeners("updateInstallStatus", event);
                } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                    event.put("state", "cancelled");
                    notifyListeners("updateInstallStatus", event);
                } else {
                    event.put("state", "error");
                    if (statusMessage == null || statusMessage.isEmpty()) {
                        event.put("message", "Android installer returned status code " + status + ".");
                    }
                    notifyListeners("updateInstallStatus", event);
                }
            }
        };

        IntentFilter filter = new IntentFilter(ACTION_INSTALL_STATUS);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(installReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(installReceiver, filter);
        }
    }

    @PluginMethod
    public void installVerifiedApk(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!getContext().getPackageManager().canRequestPackageInstalls()) {
                JSObject res = new JSObject();
                res.put("status", "awaiting_permission");
                res.put("message", "Allow 'Install unknown apps' permission for JARVIS to proceed.");
                call.resolve(res);
                return;
            }
        }

        File apkFile = getPendingApkFile();
        if (!apkFile.exists() || apkFile.length() == 0) {
            call.reject("Verified update APK is missing. Please download the update again.");
            return;
        }

        executor.execute(() -> {
            PackageInstaller.Session session = null;
            try {
                PackageManager pm = getContext().getPackageManager();
                String installedPkgName = getContext().getPackageName();
                PackageInfo archiveInfo = pm.getPackageArchiveInfo(
                    apkFile.getAbsolutePath(),
                    getSigningFlags()
                );
                if (archiveInfo == null || !installedPkgName.equals(archiveInfo.packageName)) {
                    apkFile.delete();
                    call.reject("Staged APK package verification failed before installation.");
                    return;
                }

                ensureInstallReceiverRegistered();

                PackageInstaller installer = pm.getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                    PackageInstaller.SessionParams.MODE_FULL_INSTALL
                );
                params.setAppPackageName(installedPkgName);
                int sessionId = installer.createSession(params);
                session = installer.openSession(sessionId);

                try (FileInputStream in = new FileInputStream(apkFile);
                     OutputStream out = session.openWrite("base.apk", 0, apkFile.length())) {
                    byte[] buf = new byte[32768];
                    int len;
                    while ((len = in.read(buf)) != -1) {
                        out.write(buf, 0, len);
                    }
                    session.fsync(out);
                }

                Intent callbackIntent = new Intent(ACTION_INSTALL_STATUS);
                callbackIntent.setPackage(installedPkgName);
                int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    pendingFlags |= PendingIntent.FLAG_MUTABLE;
                }
                PendingIntent statusIntent = PendingIntent.getBroadcast(
                    getContext(),
                    sessionId,
                    callbackIntent,
                    pendingFlags
                );
                session.commit(statusIntent.getIntentSender());
                session.close();
                session = null;

                JSObject res = new JSObject();
                res.put("status", "awaiting_confirmation");
                res.put("sessionId", sessionId);
                call.resolve(res);
            } catch (Exception ex) {
                if (session != null) {
                    try {
                        session.abandon();
                    } catch (Exception ignored) {
                    }
                }
                call.reject("Failed to launch Android APK installer: " + ex.getMessage());
            }
        });
    }
}
