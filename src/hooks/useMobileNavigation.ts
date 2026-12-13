import { App as CapacitorApp } from "@capacitor/app";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  isNativeAndroid,
  isNativeIos,
  isNativeMobile,
} from "../services/platform/devicePlatform";
import type { MobileScreen, SettingsSection } from "../types/jarvis";

export interface RouteEntry {
  screen: MobileScreen;
  settingsSection: SettingsSection;
}

const HOME_ROUTE: RouteEntry = {
  screen: "chat",
  settingsSection: "main",
};

function routesEqual(a: RouteEntry, b: RouteEntry): boolean {
  return (
    a.screen === b.screen &&
    (a.screen !== "settings" || a.settingsSection === b.settingsSection)
  );
}

interface UseMobileNavigationOptions {
  isAuthenticatedShell: boolean;
  onBeforeLeaveVoice?: () => void;
  closeTopOverlay: () => boolean;
  handleAuthBack?: () => boolean;
}

export function useMobileNavigation({
  isAuthenticatedShell,
  onBeforeLeaveVoice,
  closeTopOverlay,
  handleAuthBack,
}: UseMobileNavigationOptions) {
  const [historyStack, setHistoryStack] = useState<RouteEntry[]>([HOME_ROUTE]);
  const [exitToastVisible, setExitToastVisible] = useState(false);

  const historyRef = useRef<RouteEntry[]>([HOME_ROUTE]);
  const lastBackPressMsRef = useRef<number>(0);
  const exitTimerRef = useRef<number | null>(null);
  const pendingPopCountRef = useRef(0);

  const closeTopOverlayRef = useRef(closeTopOverlay);
  closeTopOverlayRef.current = closeTopOverlay;

  const handleAuthBackRef = useRef(handleAuthBack);
  handleAuthBackRef.current = handleAuthBack;

  const onBeforeLeaveVoiceRef = useRef(onBeforeLeaveVoice);
  onBeforeLeaveVoiceRef.current = onBeforeLeaveVoice;

  const isAuthShellRef = useRef(isAuthenticatedShell);
  isAuthShellRef.current = isAuthenticatedShell;

  const currentRoute = historyStack[historyStack.length - 1] || HOME_ROUTE;

  const clearExitConfirmation = useCallback(() => {
    lastBackPressMsRef.current = 0;
    setExitToastVisible(false);
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  const commitStack = useCallback(
    (nextStack: RouteEntry[]) => {
      const normalized = nextStack.length > 0 ? nextStack : [HOME_ROUTE];
      historyRef.current = normalized;
      setHistoryStack(normalized);
      clearExitConfirmation();
    },
    [clearExitConfirmation]
  );

  const navigateTo = useCallback(
    (
      screen: MobileScreen,
      options?: { settingsSection?: SettingsSection; replace?: boolean }
    ) => {
      const target: RouteEntry = {
        screen,
        settingsSection:
          screen === "settings" ? options?.settingsSection || "main" : "main",
      };

      const stack = historyRef.current;
      const top = stack[stack.length - 1] || HOME_ROUTE;

      if (routesEqual(top, target)) {
        return;
      }

      if (top.screen === "voice" && target.screen !== "voice") {
        onBeforeLeaveVoiceRef.current?.();
      }

      const nextStack = options?.replace
        ? [...stack.slice(0, -1), target]
        : [...stack, target];

      commitStack(nextStack);

      if (!isNativeMobile() && typeof window !== "undefined") {
        if (options?.replace) {
          window.history.replaceState({ jarvisIdx: nextStack.length - 1 }, "");
        } else {
          window.history.pushState({ jarvisIdx: nextStack.length - 1 }, "");
        }
      }
    },
    [commitStack]
  );

  const goBack = useCallback((): boolean => {
    // Priority 1: Close open modal, confirmation dialog, or drawer first.
    if (closeTopOverlayRef.current()) {
      clearExitConfirmation();
      return true;
    }

    // Priority 2: Auth flow internal navigation (e.g., Login / Sign Up / Forgot Password -> Welcome).
    if (!isAuthShellRef.current) {
      if (handleAuthBackRef.current?.()) {
        clearExitConfirmation();
        return true;
      }
      return false;
    }

    // Priority 3: Pop route history stack when a previous screen/section exists.
    const stack = historyRef.current;
    if (stack.length > 1) {
      const leaving = stack[stack.length - 1];
      if (leaving?.screen === "voice") {
        onBeforeLeaveVoiceRef.current?.();
      }
      const nextStack = stack.slice(0, -1);
      commitStack(nextStack);

      if (!isNativeMobile() && typeof window !== "undefined") {
        pendingPopCountRef.current += 1;
        window.history.back();
      }
      return true;
    }

    // Defensive fallback: if not on chat despite stack length 1, return to chat.
    if (stack[0] && stack[0].screen !== "chat") {
      if (stack[0].screen === "voice") {
        onBeforeLeaveVoiceRef.current?.();
      }
      commitStack([HOME_ROUTE]);
      return true;
    }

    return false;
  }, [clearExitConfirmation, commitStack]);

  const resetToHome = useCallback(() => {
    commitStack([HOME_ROUTE]);
    if (!isNativeMobile() && typeof window !== "undefined") {
      window.history.replaceState({ jarvisIdx: 0 }, "");
    }
  }, [commitStack]);

  const triggerBackPress = useCallback(() => {
    if (goBack()) {
      return;
    }

    // Priority 4: Home screen (or root auth screen) double-tap exit protection (Android only).
    if (!isNativeAndroid()) {
      return;
    }
    const now = Date.now();
    if (
      lastBackPressMsRef.current > 0 &&
      now - lastBackPressMsRef.current < 2000
    ) {
      clearExitConfirmation();
      void CapacitorApp.exitApp();
      return;
    }

    lastBackPressMsRef.current = now;
    setExitToastVisible(true);
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
    }
    exitTimerRef.current = window.setTimeout(() => {
      lastBackPressMsRef.current = 0;
      setExitToastVisible(false);
      exitTimerRef.current = null;
    }, 2000);
  }, [clearExitConfirmation, goBack]);

  // Register centralized Capacitor Android Back handler (covers both hardware Back and edge-swipe Back).
  useEffect(() => {
    if (!isNativeAndroid()) {
      return;
    }

    let removed = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;

    void CapacitorApp.addListener("backButton", () => {
      triggerBackPress();
    }).then((handle) => {
      if (removed) {
        void handle.remove();
      } else {
        listenerHandle = handle;
      }
    });

    return () => {
      removed = true;
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }, [triggerBackPress]);

  // Support lightweight left-edge swipe-back gesture on iOS WKWebView.
  useEffect(() => {
    if (!isNativeIos() || typeof window === "undefined") {
      return;
    }
    let tracking = false;
    let startX = 0;
    let startY = 0;

    const onTouchStart = (ev: TouchEvent) => {
      if (ev.touches.length !== 1) return;
      const touch = ev.touches[0];
      if (touch.clientX <= 28) {
        tracking = true;
        startX = touch.clientX;
        startY = touch.clientY;
      } else {
        tracking = false;
      }
    };

    const onTouchEnd = (ev: TouchEvent) => {
      if (!tracking) return;
      tracking = false;
      const touch = ev.changedTouches[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (dx >= 68 && dy < 44) {
        goBack();
      }
    };

    const onTouchCancel = () => {
      tracking = false;
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [goBack]);

  // Keep Web browser history in sync on non-native platforms without conflicting with Capacitor.
  useEffect(() => {
    if (isNativeMobile() || typeof window === "undefined") {
      return;
    }

    window.history.replaceState({ jarvisIdx: 0 }, "");

    const onPopState = () => {
      if (pendingPopCountRef.current > 0) {
        pendingPopCountRef.current -= 1;
        return;
      }
      if (closeTopOverlayRef.current()) {
        window.history.pushState(
          { jarvisIdx: historyRef.current.length - 1 },
          ""
        );
        return;
      }
      if (!isAuthShellRef.current) {
        handleAuthBackRef.current?.();
        return;
      }
      const stack = historyRef.current;
      if (stack.length > 1) {
        const leaving = stack[stack.length - 1];
        if (leaving?.screen === "voice") {
          onBeforeLeaveVoiceRef.current?.();
        }
        commitStack(stack.slice(0, -1));
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, [commitStack]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  return {
    screen: currentRoute.screen,
    settingsSection: currentRoute.settingsSection,
    canGoBack: historyStack.length > 1,
    exitToastVisible,
    navigateTo,
    goBack,
    resetToHome,
    triggerBackPress,
  };
}
