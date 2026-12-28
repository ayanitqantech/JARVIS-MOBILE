import assert from "node:assert/strict";
import test from "node:test";
import { parseVersionProperties, resolveVersion } from "./version-config.mjs";

const valid = "VERSION_CODE=137\nVERSION_NAME=1.2.0\n";

test("parses the authoritative code and strict semantic version", () => {
  assert.deepEqual(parseVersionProperties(valid), { versionCode: 137, versionName: "1.2.0" });
  assert.deepEqual(
    parseVersionProperties("# comment\r\nVERSION_CODE=8\r\nVERSION_NAME=2.0.0-rc.1+build.7\r\n"),
    { versionCode: 8, versionName: "2.0.0-rc.1+build.7" }
  );
});

test("rejects missing keys, malformed lines, duplicate keys, and unsupported keys", () => {
  for (const source of ["VERSION_CODE=3\n", "VERSION_NAME=1.2.0\n", "VERSION_CODE 3\nVERSION_NAME=1.2.0\n", "VERSION_CODE=3\nVERSION_CODE=4\nVERSION_NAME=1.2.0\n", "VERSION_CODE=3\nVERSION_NAME=1.2.0\nOTHER=yes\n"]) {
    assert.throws(() => parseVersionProperties(source));
  }
});

test("rejects invalid, zero, and overflowing version codes", () => {
  for (const code of ["", "0", "-1", "01", "1.5", "2147483648", "999999999999999999999"]) {
    assert.throws(() => parseVersionProperties(`VERSION_CODE=${code}\nVERSION_NAME=1.2.0\n`));
  }
});

test("rejects invalid semantic versions", () => {
  for (const name of ["", "1.2", "v1.2.3", "01.2.3", "1.2.3-01", "1.2.3+"]) {
    assert.throws(() => parseVersionProperties(`VERSION_CODE=137\nVERSION_NAME=${name}\n`));
  }
});

test("manual workflow inputs are accepted only when they match central values", () => {
  assert.deepEqual(resolveVersion({ content: valid, inputVersionCode: "137", inputVersionName: "1.2.0" }), {
    versionCode: 137,
    versionName: "1.2.0",
  });
  assert.throws(() => resolveVersion({ content: valid, inputVersionCode: "4" }), /does not match/);
  assert.throws(() => resolveVersion({ content: valid, inputVersionName: "1.2.1" }), /does not match/);
});

test("release tags must match central VERSION_NAME", () => {
  assert.deepEqual(resolveVersion({ content: valid, ref: "refs/tags/v1.2.0" }), {
    versionCode: 137,
    versionName: "1.2.0",
  });
  assert.throws(() => resolveVersion({ content: valid, ref: "refs/tags/v1.2.1" }), /does not match/);
});
