package com.ayanitqantech.jarvis;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.Map;
import java.util.regex.Pattern;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "SecureKeyStore")
public class SecureKeyStorePlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "jarvis_local_api_keys_aes_v1";
    private static final String PREFS_NAME = "jarvis_secure_keystore_prefs";
    private static final String META_PREFS_NAME = "jarvis_keystore_meta_v1";
    private static final String PERSISTENT_STATE_FILENAME = "jarvis_persistent_state.json";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH_BYTES = 12;
    private static final int GCM_TAG_LENGTH_BITS = 128;
    private static final int KEYSTORE_SCHEMA_VERSION = 1;

    private static final Pattern VALID_KEY_PATTERN = Pattern.compile("^[a-zA-Z0-9_.:-]{1,180}$");
    private static final Pattern VALID_NAMESPACE_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{1,40}$");
    private static final Object LOCK = new Object();
    private static final Object FILE_LOCK = new Object();

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SharedPreferences getMetaPrefs() {
        return getContext().getSharedPreferences(META_PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateSecretKey(boolean allowCreate) throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);

        if (keyStore.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            if (!allowCreate) {
                throw new InvalidKeyException("Stored Android Keystore entry is invalid.");
            }
            keyStore.deleteEntry(KEY_ALIAS);
        } else if (!allowCreate) {
            return null;
        }

        KeyGenerator keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private String encryptValue(String plainText) throws Exception {
        SecretKey secretKey = getOrCreateSecretKey(true);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, secretKey);
        byte[] iv = cipher.getIV();
        byte[] cipherBytes = cipher.doFinal(plainText.getBytes(StandardCharsets.UTF_8));
        byte[] combined = new byte[iv.length + cipherBytes.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(cipherBytes, 0, combined, iv.length, cipherBytes.length);
        return Base64.encodeToString(combined, Base64.NO_WRAP);
    }

    private String decryptValue(String encodedPayload) throws Exception {
        byte[] combined = Base64.decode(encodedPayload, Base64.NO_WRAP);
        if (combined.length <= GCM_IV_LENGTH_BYTES + 16) {
            throw new IllegalArgumentException("Encrypted Keystore payload is truncated.");
        }
        byte[] iv = new byte[GCM_IV_LENGTH_BYTES];
        byte[] cipherBytes = new byte[combined.length - GCM_IV_LENGTH_BYTES];
        System.arraycopy(combined, 0, iv, 0, GCM_IV_LENGTH_BYTES);
        System.arraycopy(combined, GCM_IV_LENGTH_BYTES, cipherBytes, 0, cipherBytes.length);

        SecretKey secretKey = getOrCreateSecretKey(false);
        if (secretKey == null) {
            throw new InvalidKeyException("Android Keystore key missing for stored entry.");
        }
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        GCMParameterSpec gcmSpec = new GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv);
        cipher.init(Cipher.DECRYPT_MODE, secretKey, gcmSpec);
        byte[] plainBytes = cipher.doFinal(cipherBytes);
        return new String(plainBytes, StandardCharsets.UTF_8);
    }

    private boolean isValidStorageKey(String key) {
        return key != null && VALID_KEY_PATTERN.matcher(key).matches();
    }

    private String normalizeNamespace(String raw) {
        if (raw != null && VALID_NAMESPACE_PATTERN.matcher(raw).matches()) {
            return raw;
        }
        return "default";
    }

    private String classifyDecryptFailure(Exception ex) {
        if (ex instanceof KeyPermanentlyInvalidatedException) {
            return "key_invalidated";
        }
        if (ex instanceof AEADBadTagException || ex instanceof IllegalArgumentException) {
            return "corrupted";
        }
        if (ex instanceof InvalidKeyException) {
            return "key_invalidated";
        }
        return "decryption_failed";
    }

    private void recordMeta(String key, String namespace, String status, String errMsg) {
        SharedPreferences.Editor editor = getMetaPrefs().edit();
        editor.putString(key + "__ns", normalizeNamespace(namespace));
        editor.putInt(key + "__ver", KEYSTORE_SCHEMA_VERSION);
        editor.putLong(key + "__updated", System.currentTimeMillis());
        editor.putString(key + "__status", status);
        if (errMsg != null && !errMsg.isEmpty()) {
            editor.putString(key + "__err", errMsg.length() > 160 ? errMsg.substring(0, 160) : errMsg);
        } else {
            editor.remove(key + "__err");
        }
        editor.commit();
    }

    private void removeMeta(String key) {
        SharedPreferences.Editor editor = getMetaPrefs().edit();
        editor.remove(key + "__ns");
        editor.remove(key + "__ver");
        editor.remove(key + "__updated");
        editor.remove(key + "__status");
        editor.remove(key + "__err");
        editor.commit();
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        String namespace = call.getString("namespace", "default");
        if (!isValidStorageKey(key)) {
            call.reject("Invalid storage key.");
            return;
        }
        if (value == null) {
            call.reject("Storage value cannot be null.");
            return;
        }

        synchronized (LOCK) {
            try {
                String encrypted = encryptValue(value);
                // Atomic commit of ciphertext before updating metadata index
                boolean committed = getPrefs().edit().putString(key, encrypted).commit();
                if (!committed) {
                    call.reject("Failed to commit encrypted credential to private storage.");
                    return;
                }
                recordMeta(key, namespace, "ok", null);
                call.resolve();
            } catch (Exception ex) {
                call.reject("Failed to encrypt key using Android Keystore: " + ex.getClass().getSimpleName());
            }
        }
    }

    @PluginMethod
    public void getItem(PluginCall call) {
        String key = call.getString("key");
        if (!isValidStorageKey(key)) {
            call.reject("Invalid storage key.");
            return;
        }

        synchronized (LOCK) {
            JSObject result = new JSObject();
            String encoded = getPrefs().getString(key, null);
            if (encoded == null || encoded.isEmpty()) {
                result.put("value", (Object) null);
                result.put("status", "missing");
                result.put("recoverable", true);
                call.resolve(result);
                return;
            }
            try {
                String decrypted = decryptValue(encoded);
                result.put("value", decrypted);
                result.put("status", "ok");
                result.put("recoverable", true);
                recordMeta(
                    key,
                    getMetaPrefs().getString(key + "__ns", "default"),
                    "ok",
                    null
                );
                call.resolve(result);
            } catch (Exception ex) {
                // CRITICAL: NEVER silently delete ciphertext on decryption failure.
                // Preserve ciphertext and report explicit diagnostic state for recovery UX.
                String status = classifyDecryptFailure(ex);
                String diagMsg = "Keystore entry could not be decrypted (" + status + "). Re-enter credential to restore.";
                recordMeta(
                    key,
                    getMetaPrefs().getString(key + "__ns", "default"),
                    status,
                    diagMsg
                );
                result.put("value", (Object) null);
                result.put("status", status);
                result.put("recoverable", false);
                result.put("errorMessage", diagMsg);
                call.resolve(result);
            }
        }
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        String key = call.getString("key");
        if (!isValidStorageKey(key)) {
            call.reject("Invalid storage key.");
            return;
        }

        synchronized (LOCK) {
            boolean committed = getPrefs().edit().remove(key).commit();
            removeMeta(key);
            if (!committed) {
                call.reject("Failed to remove encrypted entry.");
                return;
            }
            call.resolve();
        }
    }

    @PluginMethod
    public void clearAll(PluginCall call) {
        synchronized (LOCK) {
            getPrefs().edit().clear().commit();
            getMetaPrefs().edit().clear().commit();
            call.resolve();
        }
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        synchronized (LOCK) {
            Map<String, ?> all = getPrefs().getAll();
            int healthyCount = 0;
            JSArray corruptedKeys = new JSArray();
            JSArray keyInvalidatedKeys = new JSArray();

            for (Map.Entry<String, ?> entry : all.entrySet()) {
                String key = entry.getKey();
                Object val = entry.getValue();
                if (!(val instanceof String) || ((String) val).isEmpty()) {
                    continue;
                }
                try {
                    decryptValue((String) val);
                    healthyCount++;
                } catch (Exception ex) {
                    String status = classifyDecryptFailure(ex);
                    if ("key_invalidated".equals(status)) {
                        keyInvalidatedKeys.put(key);
                    } else {
                        corruptedKeys.put(key);
                    }
                }
            }

            boolean keystoreReady = false;
            try {
                KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
                ks.load(null);
                keystoreReady = ks.containsAlias(KEY_ALIAS);
            } catch (Exception ignored) {
                keystoreReady = false;
            }

            File persistentFile = new File(getContext().getFilesDir(), PERSISTENT_STATE_FILENAME);
            long persistentBytes = persistentFile.exists() ? persistentFile.length() : 0L;

            JSObject out = new JSObject();
            out.put("keystoreReady", keystoreReady);
            out.put("totalEntries", all.size());
            out.put("healthyCount", healthyCount);
            out.put("corruptedKeys", corruptedKeys);
            out.put("keyInvalidatedKeys", keyInvalidatedKeys);
            out.put("persistentStateBytes", persistentBytes);
            out.put("storageLocation", "filesDir");
            call.resolve(out);
        }
    }

    private JSONObject readPersistentStateLocked() {
        File file = new File(getContext().getFilesDir(), PERSISTENT_STATE_FILENAME);
        if (!file.exists() || file.length() == 0) {
            return new JSONObject();
        }
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int len;
            while ((len = fis.read(buf)) != -1) {
                bos.write(buf, 0, len);
            }
            String raw = new String(bos.toByteArray(), StandardCharsets.UTF_8).trim();
            if (raw.isEmpty()) {
                return new JSONObject();
            }
            return new JSONObject(raw);
        } catch (Exception ex) {
            return new JSONObject();
        }
    }

    private boolean writePersistentStateLocked(JSONObject root) {
        File dir = getContext().getFilesDir();
        File target = new File(dir, PERSISTENT_STATE_FILENAME);
        File tmp = new File(dir, PERSISTENT_STATE_FILENAME + ".tmp");
        try {
            byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream fos = new FileOutputStream(tmp, false)) {
                fos.write(bytes);
                fos.flush();
                fos.getFD().sync();
            }
            if (target.exists() && !tmp.renameTo(target)) {
                // Fallback overwrite if rename across existing file is restricted
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(bytes);
                    fos.flush();
                    fos.getFD().sync();
                }
                tmp.delete();
            } else if (!target.exists()) {
                tmp.renameTo(target);
            }
            return true;
        } catch (Exception ex) {
            if (tmp.exists()) {
                tmp.delete();
            }
            return false;
        }
    }

    @PluginMethod
    public void setPersistentValue(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (!isValidStorageKey(key)) {
            call.reject("Invalid persistent key.");
            return;
        }
        if (value == null) {
            call.reject("Persistent value cannot be null.");
            return;
        }
        synchronized (FILE_LOCK) {
            try {
                JSONObject root = readPersistentStateLocked();
                root.put(key, value);
                if (!writePersistentStateLocked(root)) {
                    call.reject("Failed to commit persistent app state.");
                    return;
                }
                call.resolve();
            } catch (Exception ex) {
                call.reject("Failed to save persistent state: " + ex.getMessage());
            }
        }
    }

    @PluginMethod
    public void getPersistentValue(PluginCall call) {
        String key = call.getString("key");
        if (!isValidStorageKey(key)) {
            call.reject("Invalid persistent key.");
            return;
        }
        synchronized (FILE_LOCK) {
            JSONObject root = readPersistentStateLocked();
            JSObject res = new JSObject();
            if (root.has(key) && !root.isNull(key)) {
                res.put("value", root.optString(key, null));
            } else {
                res.put("value", (Object) null);
            }
            call.resolve(res);
        }
    }

    @PluginMethod
    public void removePersistentValue(PluginCall call) {
        String key = call.getString("key");
        if (!isValidStorageKey(key)) {
            call.reject("Invalid persistent key.");
            return;
        }
        synchronized (FILE_LOCK) {
            JSONObject root = readPersistentStateLocked();
            root.remove(key);
            writePersistentStateLocked(root);
            call.resolve();
        }
    }

    @PluginMethod
    public void getAllPersistentValues(PluginCall call) {
        String prefix = call.getString("prefix", "");
        synchronized (FILE_LOCK) {
            JSONObject root = readPersistentStateLocked();
            JSObject entries = new JSObject();
            Iterator<String> keys = root.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (prefix == null || prefix.isEmpty() || k.startsWith(prefix)) {
                    Object v = root.opt(k);
                    if (v instanceof String) {
                        entries.put(k, (String) v);
                    }
                }
            }
            JSObject res = new JSObject();
            res.put("entries", entries);
            call.resolve(res);
        }
    }
}
