package com.ayanitqantech.jarvis;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "SecureKeyStore")
public class SecureKeyStorePlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "jarvis_local_api_keys_aes_v1";
    private static final String PREFS_NAME = "jarvis_secure_keystore_prefs";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH_BYTES = 12;
    private static final int GCM_TAG_LENGTH_BITS = 128;
    private static final Pattern VALID_KEY_PATTERN = Pattern.compile("^[a-zA-Z0-9_.:-]{1,160}$");
    private static final Object LOCK = new Object();

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);

        if (keyStore.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            keyStore.deleteEntry(KEY_ALIAS);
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
        SecretKey secretKey = getOrCreateSecretKey();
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
        if (combined.length <= GCM_IV_LENGTH_BYTES) {
            throw new IllegalArgumentException("Corrupted encrypted entry.");
        }
        byte[] iv = new byte[GCM_IV_LENGTH_BYTES];
        byte[] cipherBytes = new byte[combined.length - GCM_IV_LENGTH_BYTES];
        System.arraycopy(combined, 0, iv, 0, GCM_IV_LENGTH_BYTES);
        System.arraycopy(combined, GCM_IV_LENGTH_BYTES, cipherBytes, 0, cipherBytes.length);

        SecretKey secretKey = getOrCreateSecretKey();
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        GCMParameterSpec gcmSpec = new GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv);
        cipher.init(Cipher.DECRYPT_MODE, secretKey, gcmSpec);
        byte[] plainBytes = cipher.doFinal(cipherBytes);
        return new String(plainBytes, StandardCharsets.UTF_8);
    }

    private boolean isValidStorageKey(String key) {
        return key != null && VALID_KEY_PATTERN.matcher(key).matches();
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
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
                boolean committed = getPrefs().edit().putString(key, encrypted).commit();
                if (!committed) {
                    call.reject("Failed to persist encrypted key locally.");
                    return;
                }
                call.resolve();
            } catch (Exception ex) {
                call.reject("Failed to encrypt key using Android Keystore.");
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
                call.resolve(result);
                return;
            }
            try {
                String decrypted = decryptValue(encoded);
                result.put("value", decrypted);
                call.resolve(result);
            } catch (Exception ex) {
                // Remove unreadable ciphertext (for example after OS backup restore)
                getPrefs().edit().remove(key).apply();
                result.put("value", (Object) null);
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
            getPrefs().edit().remove(key).commit();
            call.resolve();
        }
    }

    @PluginMethod
    public void clearAll(PluginCall call) {
        synchronized (LOCK) {
            getPrefs().edit().clear().commit();
            call.resolve();
        }
    }
}
