import { LayoutGrid } from "lucide-react";
import type { AdPlacementId } from "../../types/ads";
import {
  getActiveAdProvider,
  getAdPlacementConfig,
  shouldRenderAdPlaceholder,
} from "../../services/ads/adProvider";
import { UI_INSET } from "../settings/uiTokens";

export interface AdPlacementContainerProps {
  placementId: AdPlacementId;
  /**
   * "auto" follows the placement config (`collapsedWhenDisabled`).
   * "placeholder" renders a neutral informational notice when no provider is configured.
   * "collapse" renders nothing (zero layout gap) when advertising is disabled.
   */
  mode?: "auto" | "placeholder" | "collapse";
  title?: string;
  description?: string;
  className?: string;
}

/**
 * Reusable ad placement container that preserves future integration locations
 * without loading ad SDKs, rendering fake ads, or granting rewards on interaction.
 */
export function AdPlacementContainer({
  placementId,
  mode = "auto",
  title,
  description,
  className = "",
}: AdPlacementContainerProps) {
  const provider = getActiveAdProvider();
  const placement = getAdPlacementConfig(placementId);

  if (!shouldRenderAdPlaceholder(placementId, mode)) {
    return null;
  }

  // No live provider is configured in this development phase; always render a
  // neutral, non-interactive placeholder.
  if (!provider.isConfigured || !placement.enabled) {
    return (
      <div
        role="region"
        aria-label={placement.label}
        data-ad-placement={placementId}
        data-ad-state="disabled"
        className={`flex items-start gap-2.5 p-3.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300 ${UI_INSET} ${className}`.trim()}
      >
        <LayoutGrid
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400"
        />
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium text-zinc-800 dark:text-zinc-200">
            {title || placement.placeholderTitle}
          </p>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {description || placement.placeholderDescription}
          </p>
        </div>
      </div>
    );
  }

  return null;
}
