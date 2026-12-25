import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Android disables automatic backup and excludes plaintext databases, account state, and WebView storage", () => {
  const manifest = readFileSync("android/app/src/main/AndroidManifest.xml", "utf8");
  const legacyRules = readFileSync("android/app/src/main/res/xml/backup_rules.xml", "utf8");
  const modernRules = readFileSync("android/app/src/main/res/xml/data_extraction_rules.xml", "utf8");

  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);

  const requiredExclusions = [
    '<exclude domain="sharedpref" path="jarvis_secure_keystore_prefs.xml" />',
    '<exclude domain="sharedpref" path="jarvis_keystore_meta_v1.xml" />',
    '<exclude domain="database" path="." />',
    '<exclude domain="file" path="jarvis_persistent_state.json" />',
    '<exclude domain="file" path="jarvis_persistent_state.json.tmp" />',
    '<exclude domain="file" path="apk_updates" />',
    '<exclude domain="root" path="app_webview" />',
  ];

  for (const rule of requiredExclusions) {
    assert.equal(legacyRules.includes(rule), true, `Missing legacy backup exclusion: ${rule}`);
  }

  const cloudMatch = modernRules.match(/<cloud-backup>([\s\S]*?)<\/cloud-backup>/);
  const transferMatch = modernRules.match(/<device-transfer>([\s\S]*?)<\/device-transfer>/);
  assert.ok(cloudMatch, "Missing <cloud-backup> section");
  assert.ok(transferMatch, "Missing <device-transfer> section");

  for (const rule of requiredExclusions) {
    assert.equal(cloudMatch[1].includes(rule), true, `Missing cloud-backup exclusion: ${rule}`);
    assert.equal(transferMatch[1].includes(rule), true, `Missing device-transfer exclusion: ${rule}`);
  }
});
