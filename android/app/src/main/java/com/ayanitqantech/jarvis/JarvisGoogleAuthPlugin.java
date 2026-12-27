package com.ayanitqantech.jarvis;

import android.app.Activity;
import android.content.Context;
import android.os.CancellationSignal;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException;
import java.util.concurrent.Executor;

/**
 * Native Android Google Sign-In bridge backed by AndroidX Credential Manager.
 * Returns a Google ID token for Firebase Auth `signInWithCredential` / `linkWithCredential`
 * (preserving guest account UID and data during account upgrades).
 */
@CapacitorPlugin(name = "JarvisGoogleAuth")
public class JarvisGoogleAuthPlugin extends Plugin {

    private static final String ERROR_UNCONFIGURED = "jarvis/native-google-auth-unconfigured";
    private static final String ERROR_CANCELLED = "auth/popup-closed-by-user";
    private static final String ERROR_INVALID_CREDENTIAL = "jarvis/google-auth-failed";
    private static final String ERROR_NO_CREDENTIAL = "jarvis/google-no-credential";

    private String resolveWebClientId(PluginCall call) {
        String explicit = call.getString("serverClientId");
        if (explicit != null && !explicit.trim().isEmpty()) {
            return explicit.trim();
        }
        Context context = getContext();
        int resId = context.getResources().getIdentifier(
            "default_web_client_id",
            "string",
            context.getPackageName()
        );
        if (resId == 0) {
            return null;
        }
        String value = context.getString(resId);
        return (value != null && !value.trim().isEmpty()) ? value.trim() : null;
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable for Google Sign-In.", ERROR_UNCONFIGURED);
            return;
        }

        String serverClientId = resolveWebClientId(call);
        if (serverClientId == null) {
            call.reject(
                "Native Google Sign-In requires default_web_client_id from android/app/google-services.json " +
                    "and SHA-1/SHA-256 fingerprints registered in Firebase Console.",
                ERROR_UNCONFIGURED
            );
            return;
        }

        GetGoogleIdOption googleIdOption = new GetGoogleIdOption.Builder()
            .setServerClientId(serverClientId)
            .setFilterByAuthorizedAccounts(false)
            .setAutoSelectEnabled(false)
            .build();

        GetCredentialRequest request = new GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build();

        CredentialManager credentialManager = CredentialManager.create(getContext());
        Executor executor = ContextCompat.getMainExecutor(getContext());
        CancellationSignal cancellationSignal = new CancellationSignal();

        credentialManager.getCredentialAsync(
            activity,
            request,
            cancellationSignal,
            executor,
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(@NonNull GetCredentialResponse result) {
                    Credential credential = result.getCredential();
                    if (
                        !(credential instanceof CustomCredential) ||
                        !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())
                    ) {
                        call.reject("Google Sign-In returned an unsupported credential type.", ERROR_INVALID_CREDENTIAL);
                        return;
                    }
                    GoogleIdTokenCredential googleCredential;
                    try {
                        googleCredential = GoogleIdTokenCredential.createFrom(credential.getData());
                    } catch (Exception ex) {
                        // Kotlin's createFrom() throws GoogleIdTokenParsingException without declaring @Throws.
                        if (ex instanceof GoogleIdTokenParsingException) {
                            call.reject("Failed to parse Google ID token credential.", ERROR_INVALID_CREDENTIAL);
                            return;
                        }
                        if (ex instanceof RuntimeException) {
                            throw (RuntimeException) ex;
                        }
                        throw new RuntimeException(ex);
                    }
                    String idToken = googleCredential.getIdToken();
                    if (idToken == null || idToken.trim().isEmpty()) {
                        call.reject("Google Sign-In did not return a valid ID token.", ERROR_INVALID_CREDENTIAL);
                        return;
                    }
                    JSObject payload = new JSObject();
                    payload.put("idToken", idToken);
                    if (googleCredential.getId() != null && !googleCredential.getId().isEmpty()) {
                        payload.put("email", googleCredential.getId());
                    }
                    if (googleCredential.getDisplayName() != null && !googleCredential.getDisplayName().isEmpty()) {
                        payload.put("displayName", googleCredential.getDisplayName());
                    }
                    call.resolve(payload);
                }

                @Override
                public void onError(@NonNull GetCredentialException e) {
                    if (e instanceof GetCredentialCancellationException) {
                        call.reject("Google Sign-In was cancelled.", ERROR_CANCELLED);
                        return;
                    }
                    if (e instanceof NoCredentialException) {
                        call.reject(
                            "No Google account is available on this device. Add a Google account in Android Settings and try again.",
                            ERROR_NO_CREDENTIAL
                        );
                        return;
                    }
                    call.reject(
                        e.getMessage() != null ? e.getMessage() : "Google Sign-In failed.",
                        ERROR_INVALID_CREDENTIAL
                    );
                }
            }
        );
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        CredentialManager credentialManager = CredentialManager.create(getContext());
        Executor executor = ContextCompat.getMainExecutor(getContext());
        ClearCredentialStateRequest clearRequest = new ClearCredentialStateRequest();
        credentialManager.clearCredentialStateAsync(
            clearRequest,
            new CancellationSignal(),
            executor,
            new CredentialManagerCallback<Void, ClearCredentialException>() {
                @Override
                public void onResult(Void result) {
                    call.resolve();
                }

                @Override
                public void onError(@NonNull ClearCredentialException e) {
                    // Non-fatal sign-out cleanup
                    call.resolve();
                }
            }
        );
    }
}
