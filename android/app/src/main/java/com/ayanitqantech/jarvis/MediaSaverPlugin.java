package com.ayanitqantech.jarvis;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Locale;

@CapacitorPlugin(name = "MediaSaver")
public class MediaSaverPlugin extends Plugin {

    private static final int MAX_IMAGE_BYTES = 20 * 1024 * 1024;
    private static final String SHARED_DIR = "shared_media";

    private byte[] decodeImageBase64(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            throw new IllegalArgumentException("Image data is empty.");
        }
        String trimmed = raw.trim();
        int commaIdx = trimmed.indexOf(',');
        if (trimmed.startsWith("data:") && commaIdx > 0) {
            trimmed = trimmed.substring(commaIdx + 1);
        }
        byte[] bytes = Base64.decode(trimmed, Base64.DEFAULT);
        if (bytes.length == 0) {
            throw new IllegalArgumentException("Decoded image is empty.");
        }
        if (bytes.length > MAX_IMAGE_BYTES) {
            throw new IllegalArgumentException("Image exceeds 20 MB export limit.");
        }
        return bytes;
    }

    private String sanitizeExtension(String mimeType) {
        String lower = mimeType != null ? mimeType.toLowerCase(Locale.US) : "";
        if (lower.contains("jpeg") || lower.contains("jpg")) return "jpg";
        if (lower.contains("webp")) return "webp";
        return "png";
    }

    private String sanitizeFileName(String rawName, String ext) {
        String base = (rawName == null ? "" : rawName).replaceAll("[^a-zA-Z0-9._-]", "_");
        if (base.isEmpty()) {
            base = "jarvis-image-" + System.currentTimeMillis();
        }
        if (!base.toLowerCase(Locale.US).endsWith("." + ext)) {
            int dotIdx = base.lastIndexOf('.');
            if (dotIdx > 0) {
                base = base.substring(0, dotIdx);
            }
            base = base + "." + ext;
        }
        return base;
    }

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        String base64Data = call.getString("base64Data", "");
        String mimeType = call.getString("mimeType", "image/png");
        String requestedName = call.getString("fileName", "");

        try {
            byte[] imageBytes = decodeImageBase64(base64Data);
            String ext = sanitizeExtension(mimeType);
            String safeMime = ext.equals("jpg")
                ? "image/jpeg"
                : ext.equals("webp")
                    ? "image/webp"
                    : "image/png";
            String safeName = sanitizeFileName(requestedName, ext);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                values.put(MediaStore.Images.Media.MIME_TYPE, safeMime);
                values.put(
                    MediaStore.Images.Media.RELATIVE_PATH,
                    Environment.DIRECTORY_PICTURES + "/JARVIS"
                );
                values.put(MediaStore.Images.Media.IS_PENDING, 1);

                Uri uri = resolver.insert(
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                    values
                );
                if (uri == null) {
                    call.reject("Could not create MediaStore gallery entry.");
                    return;
                }

                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) {
                        resolver.delete(uri, null, null);
                        call.reject("Could not open MediaStore stream for writing.");
                        return;
                    }
                    out.write(imageBytes);
                    out.flush();
                }

                ContentValues clearPending = new ContentValues();
                clearPending.put(MediaStore.Images.Media.IS_PENDING, 0);
                resolver.update(uri, clearPending, null, null);

                JSObject res = new JSObject();
                res.put("saved", true);
                res.put("uri", uri.toString());
                res.put("fileName", safeName);
                res.put("location", "Pictures/JARVIS");
                call.resolve(res);
                return;
            }

            File picturesBase = getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES);
            if (picturesBase == null) {
                picturesBase = new File(getContext().getFilesDir(), "Pictures");
            }
            File jarvisDir = new File(picturesBase, "JARVIS");
            if (!jarvisDir.exists()) {
                jarvisDir.mkdirs();
            }
            File outFile = new File(jarvisDir, safeName);
            try (FileOutputStream fos = new FileOutputStream(outFile, false)) {
                fos.write(imageBytes);
                fos.flush();
            }
            MediaScannerConnection.scanFile(
                getContext(),
                new String[]{outFile.getAbsolutePath()},
                new String[]{safeMime},
                null
            );

            JSObject res = new JSObject();
            res.put("saved", true);
            res.put("uri", Uri.fromFile(outFile).toString());
            res.put("fileName", safeName);
            res.put("location", "Pictures/JARVIS");
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Unable to save image to device gallery: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void shareImage(PluginCall call) {
        String base64Data = call.getString("base64Data", "");
        String mimeType = call.getString("mimeType", "image/png");
        String requestedName = call.getString("fileName", "");
        String title = call.getString("title", "Share JARVIS Image");

        try {
            byte[] imageBytes = decodeImageBase64(base64Data);
            String ext = sanitizeExtension(mimeType);
            String safeMime = ext.equals("jpg")
                ? "image/jpeg"
                : ext.equals("webp")
                    ? "image/webp"
                    : "image/png";
            String safeName = sanitizeFileName(requestedName, ext);

            File sharedDir = new File(getContext().getFilesDir(), SHARED_DIR);
            if (!sharedDir.exists()) {
                sharedDir.mkdirs();
            }
            // Clean up shared temp images older than 24h
            long cutoff = System.currentTimeMillis() - (24L * 60L * 60L * 1000L);
            File[] existing = sharedDir.listFiles();
            if (existing != null) {
                for (File f : existing) {
                    if (f.lastModified() < cutoff) {
                        f.delete();
                    }
                }
            }

            File outFile = new File(sharedDir, safeName);
            try (FileOutputStream fos = new FileOutputStream(outFile, false)) {
                fos.write(imageBytes);
                fos.flush();
            }

            Uri contentUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                outFile
            );

            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(safeMime);
            shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);

            JSObject res = new JSObject();
            res.put("shared", true);
            res.put("fileName", safeName);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Unable to share image: " + ex.getMessage());
        }
    }
}
