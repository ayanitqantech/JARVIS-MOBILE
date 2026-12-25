import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("FileProvider exposes only app-owned media and preserves read-granted image sharing", () => {
  const paths = readFileSync("android/app/src/main/res/xml/file_paths.xml", "utf8");
  const mediaPlugin = readFileSync(
    "android/app/src/main/java/com/ayanitqantech/jarvis/MediaSaverPlugin.java",
    "utf8"
  );
  assert.equal(paths.includes("<external-path"), false);
  assert.match(paths, /<external-files-path[^>]+path="Pictures\/"/);
  assert.match(paths, /<files-path[^>]+path="shared_media\/"/);
  assert.match(mediaPlugin, /FileProvider\.getUriForFile/);
  assert.match(mediaPlugin, /Intent\.FLAG_GRANT_READ_URI_PERMISSION/);
});
