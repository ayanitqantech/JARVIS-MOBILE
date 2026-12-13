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
  ios: {
    scheme: "App",
    backgroundColor: "#030914",
    contentInset: "never",
    limitsNavigationsToAppBoundDomains: false,
    preferredContentMode: "mobile",
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SystemBars: {
      insetsHandling: "css",
      style: "DARK",
      initialViewportFitValueHint: "cover",
      animation: "FADE",
    },
  },
};

export default config;
