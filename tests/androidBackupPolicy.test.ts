import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, "android/app/src/main/AndroidManifest.xml");
const BACKUP_RULES_PATH = path.join(ROOT, "android/app/src/main/res/xml/backup_rules.xml");
const DATA_EXTRACTION_RULES_PATH = path.join(
  ROOT,
  "android/app/src/main/res/xml/data_extraction_rules.xml"
);

const EXPECTED_ALLOWLIST = [
  '<include domain="file" path="Pictures" />',
  '<include domain="external" path="Pictures" />',
];

function extractIncludeTags(xml: string): string[] {
  const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, "");
  return withoutComments.match(/<include\b[^>]*>/g) ?? [];
}

function assertOnlyNarrowSafeIncludes(tags: string[]): void {
  assert.deepEqual(tags, EXPECTED_ALLOWLIST);
  for (const tag of tags) {
    assert.doesNotMatch(
      tag,
      /(sharedpref|database|root|keystore|persistent_state|apk_updates|shared_media|app_webview)/i
    );
    // Never include the root of any domain (e.g. path="." or path="/" or missing path)
    assert.doesNotMatch(tag, /path="\s*(\.|\/)?\s*"/);
  }
}

test("AndroidManifest wires explicit backup_rules and data_extraction_rules", () => {
  const manifest = fs.readFileSync(MANIFEST_PATH, "utf8");
  assert.match(manifest, /android:allowBackup="true"/);
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
});

test("backup_rules.xml uses an explicit allowlist excluding sensitive domains", () => {
  const xml = fs.readFileSync(BACKUP_RULES_PATH, "utf8");
  const includes = extractIncludeTags(xml);
  assert.ok(includes.length > 0, "backup_rules.xml must declare an explicit <include> allowlist");
  assertOnlyNarrowSafeIncludes(includes);
});

test("data_extraction_rules.xml enforces the explicit allowlist for both cloud-backup and device-transfer", () => {
  const xml = fs.readFileSync(DATA_EXTRACTION_RULES_PATH, "utf8");
  const cloudMatch = xml.match(/<cloud-backup>([\s\S]*?)<\/cloud-backup>/);
  const transferMatch = xml.match(/<device-transfer>([\s\S]*?)<\/device-transfer>/);
  assert.ok(cloudMatch, "Missing <cloud-backup> section");
  assert.ok(transferMatch, "Missing <device-transfer> section");

  assertOnlyNarrowSafeIncludes(extractIncludeTags(cloudMatch[1]));
  assertOnlyNarrowSafeIncludes(extractIncludeTags(transferMatch[1]));
});
