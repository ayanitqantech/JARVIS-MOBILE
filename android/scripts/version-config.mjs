import fs from "node:fs";
import { pathToFileURL } from "node:url";

const MAX_VERSION_CODE = 2_147_483_647;
const VERSION_KEYS = new Set(["VERSION_CODE", "VERSION_NAME"]);
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseVersionProperties(text, source = "version.properties") {
  const values = new Map();
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
    const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) {
      throw new Error(`Malformed ${source} at line ${index + 1}; expected KEY=value.`);
    }
    const [, key, rawValue] = match;
    if (!VERSION_KEYS.has(key)) throw new Error(`Unsupported key '${key}' in ${source}.`);
    if (values.has(key)) throw new Error(`Duplicate key '${key}' in ${source}.`);
    const value = rawValue.trim();
    if (!value) throw new Error(`${key} is required in ${source}.`);
    values.set(key, value);
  }

  for (const key of VERSION_KEYS) {
    if (!values.has(key)) throw new Error(`Missing required ${key} in ${source}.`);
  }

  const rawCode = values.get("VERSION_CODE");
  if (!/^[1-9][0-9]*$/.test(rawCode)) {
    throw new Error(`Invalid VERSION_CODE in ${source}; expected a positive 32-bit integer.`);
  }
  const versionCode = Number(rawCode);
  if (!Number.isSafeInteger(versionCode) || versionCode > MAX_VERSION_CODE) {
    throw new Error(`VERSION_CODE in ${source} exceeds Android's maximum supported value ${MAX_VERSION_CODE}.`);
  }

  const versionName = values.get("VERSION_NAME");
  if (!SEMVER_PATTERN.test(versionName)) {
    throw new Error(`Invalid VERSION_NAME in ${source}; expected semantic versioning MAJOR.MINOR.PATCH with optional prerelease/build metadata.`);
  }
  return Object.freeze({ versionCode, versionName });
}

export function resolveVersion({
  content,
  inputVersionCode = "",
  inputVersionName = "",
  ref = "",
}) {
  const version = parseVersionProperties(content);
  const requestedCode = String(inputVersionCode).trim();
  const requestedName = String(inputVersionName).trim();
  if (requestedCode && requestedCode !== String(version.versionCode)) {
    throw new Error("version_code input does not match android/version.properties; update the central file explicitly.");
  }
  if (requestedName && requestedName !== version.versionName) {
    throw new Error("version_name input does not match android/version.properties; update the central file explicitly.");
  }
  if (ref.startsWith("refs/tags/v") && ref !== `refs/tags/v${version.versionName}`) {
    throw new Error(`Release tag '${ref.slice("refs/tags/".length)}' does not match central VERSION_NAME v${version.versionName}.`);
  }
  return version;
}

function main() {
  const configPath = new URL("../version.properties", import.meta.url);
  const content = fs.readFileSync(configPath, "utf8");
  const version = resolveVersion({
    content,
    inputVersionCode: process.env.INPUT_VERSION_CODE,
    inputVersionName: process.env.INPUT_VERSION_NAME,
    ref: process.env.TARGET_REF,
  });
  const output = `version_code=${version.versionCode}\nversion_name=${version.versionName}\n`;
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output, { encoding: "utf8" });
  process.stdout.write(`Resolved central Android versionCode=${version.versionCode}, versionName=${version.versionName}\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`::error::${error instanceof Error ? error.message : "Version resolution failed."}\n`);
    process.exitCode = 1;
  }
}
