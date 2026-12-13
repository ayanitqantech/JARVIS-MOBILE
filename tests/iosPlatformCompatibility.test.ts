import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { addSafari15ColorMixFallbacks } from "../scripts/safari15ColorMix";
import {
  assertValidHttpsUpdateUrl,
  compareSemver,
} from "../src/services/appUpdateService";
import { resolveAudioUploadFilename } from "../src/services/providers/adapters/openaiCompatibleAdapter";

describe("iOS 15.8.x / iPhone 7 Plus Platform Compatibility", () => {
  it("generates sRGB rgba() fallbacks before Tailwind color-mix() declarations for Safari 15.8", () => {
    const sampleCss = `
      :root, :host {
        --color-sky-500: oklch(68.5% 0.169 237.323);
        --color-white: #ffffff;
      }
      .glass {
        background-color: color-mix(in oklab, var(--color-sky-500) 20%, transparent);
        border-color: color-mix(in oklab, var(--color-white) 10%, transparent);
        color: color-mix(in oklab, currentcolor 50%, transparent);
      }
      @supports (color: color-mix(in lab, red, red)) {
        .grad {
          background-color: color-mix(in oklab, var(--color-sky-500) 30%, transparent);
        }
      }
    `;

    const transformed = addSafari15ColorMixFallbacks(sampleCss);
    assert.match(
      transformed,
      /background-color:\s*rgba\([^)]+\);\s*background-color:\s*color-mix\(in oklab,\s*var\(--color-sky-500\)\s*20%,\s*transparent\)/
    );
    assert.match(
      transformed,
      /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.1[0-9]*\);\s*border-color:\s*color-mix\(in oklab,\s*var\(--color-white\)\s*10%,\s*transparent\)/
    );
    // @supports block and dynamic currentcolor should not have bogus fallbacks injected
    assert.ok(
      !/(?:^|[;{]\s*)color:\s*rgba\(/m.test(transformed),
      "currentcolor color-mix should remain untouched"
    );

    // Must be idempotent when invoked more than once
    const twice = addSafari15ColorMixFallbacks(transformed);
    assert.equal(twice, transformed);
  });

  it("maps iOS MediaRecorder audio/mp4 & audio/aac recordings to .m4a for Whisper transcription", () => {
    assert.equal(resolveAudioUploadFilename("audio/mp4"), "recording.m4a");
    assert.equal(
      resolveAudioUploadFilename("audio/mp4;codecs=mp4a.40.2"),
      "recording.m4a"
    );
    assert.equal(resolveAudioUploadFilename("audio/aac"), "recording.m4a");
    assert.equal(resolveAudioUploadFilename("audio/webm"), "recording.webm");
    assert.equal(resolveAudioUploadFilename(""), "recording.webm");
  });

  it("validates HTTPS external release URLs and semver comparison for iOS update checks", () => {
    assert.equal(
      assertValidHttpsUpdateUrl(
        "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest"
      ).hostname,
      "github.com"
    );
    assert.throws(() => assertValidHttpsUpdateUrl("http://github.com/release"));
    assert.throws(() => assertValidHttpsUpdateUrl("https://127.0.0.1/ipa"));
    assert.equal(compareSemver("1.3.0", "1.2.9"), 1);
    assert.equal(compareSemver("1.2.0", "1.2.0"), 0);
  });

  it("registers all 6 custom Swift plugins, iOS 15.0 deployment target, and portrait/dark config", () => {
    const pbxprojPath = path.resolve(
      process.cwd(),
      "ios/App/App.xcodeproj/project.pbxproj"
    );
    const pbxproj = fs.readFileSync(pbxprojPath, "utf8");

    const requiredSwiftFiles = [
      "JarvisBridgeViewController.swift",
      "SecureKeyStorePlugin.swift",
      "MediaSaverPlugin.swift",
      "NativeSpeechPlugin.swift",
      "AppUpdatePlugin.swift",
      "GoogleDriveOAuthPlugin.swift",
    ];

    for (const swiftFile of requiredSwiftFiles) {
      assert.ok(
        pbxproj.includes(swiftFile),
        `${swiftFile} must be registered in project.pbxproj`
      );
    }

    assert.ok(
      pbxproj.includes("IPHONEOS_DEPLOYMENT_TARGET = 15.0;"),
      "Xcode project must target iOS 15.0 minimum for iPhone 7 Plus (iOS 15.8.x)"
    );
    assert.ok(
      pbxproj.includes("PRODUCT_BUNDLE_IDENTIFIER = com.ayanitqantech.jarvis;"),
      "Bundle ID must remain com.ayanitqantech.jarvis"
    );

    const plistPath = path.resolve(process.cwd(), "ios/App/App/Info.plist");
    const plist = fs.readFileSync(plistPath, "utf8");
    for (const key of [
      "NSCameraUsageDescription",
      "NSMicrophoneUsageDescription",
      "NSPhotoLibraryAddUsageDescription",
      "NSPhotoLibraryUsageDescription",
      "NSSpeechRecognitionUsageDescription",
      "UIInterfaceOrientationPortrait",
      "UIUserInterfaceStyle",
    ]) {
      assert.ok(plist.includes(key), `Info.plist missing ${key}`);
    }
  });
});
