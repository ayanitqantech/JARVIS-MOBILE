import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.ayanitqantech.jarvis",
  appName: "JARVIS",
  webDir: "dist",
  backgroundColor: "#030914",
  server: {
    androidScheme: "https",
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    backgroundColor: "#030914",
  },
};

export default config;
