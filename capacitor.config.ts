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
    captureInput: false,
    webContentsDebuggingEnabled: false,
    backgroundColor: "#030914",
  },
  plugins: {
    SystemBars: {
      insetsHandling: "css",
      style: "DARK",
      initialViewportFitValueHint: "cover",
    },
  },
};

export default config;
