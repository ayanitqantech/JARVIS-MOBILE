import { Check, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import {
  getCustomInstructions,
  resetCustomInstructions,
  saveCustomInstructions,
} from "../../services/customInstructionsService";
import type {
  AssistantLanguage,
  AssistantSettings,
  CustomInstructionsProfile,
} from "../../types/jarvis";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_INPUT,
  UI_INPUT_SM,
  UI_LABEL,
  UI_SELECT,
  UI_TEXTAREA,
} from "./uiTokens";

interface CustomInstructionsPanelProps {
  uid: string;
  settings: AssistantSettings;
  onUpdateSettings: (patch: Partial<AssistantSettings>) => void;
}

export function CustomInstructionsPanel({
  uid,
  settings,
  onUpdateSettings,
}: CustomInstructionsPanelProps) {
  const [profile, setProfile] = useState<CustomInstructionsProfile>(() =>
    getCustomInstructions(uid)
  );
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  useEffect(() => {
    setProfile(getCustomInstructions(uid));
    setFeedback(null);
  }, [uid]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const saved = saveCustomInstructions(uid, profile);
      setProfile(saved);
      onUpdateSettings({
        personalization: saved.responseStyle || settings.personalization,
      });
      setFeedback({ ok: true, text: "Custom instructions saved locally." });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Failed to save instructions.",
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className={`${UI_CARD} space-y-4`}>
        <div className="grid grid-cols-1 gap-3">
          <div>
            <label htmlFor="ci-user-name" className={`${UI_LABEL} mb-1.5`}>
              Your Display Name
            </label>
            <input
              id="ci-user-name"
              type="text"
              value={settings.userName}
              onChange={(e) => onUpdateSettings({ userName: e.target.value })}
              className={UI_INPUT}
            />
          </div>

          <div>
            <label htmlFor="ci-lang" className={`${UI_LABEL} mb-1.5`}>
              Preferred Language
            </label>
            <select
              id="ci-lang"
              value={settings.language}
              onChange={(e) =>
                onUpdateSettings({
                  language: e.target.value as AssistantLanguage,
                })
              }
              className={`${UI_SELECT} text-sm`}
            >
              <option value="bilingual">Bilingual (English &amp; বাংলা)</option>
              <option value="en">English</option>
              <option value="bn">Bangla (বাংলা)</option>
            </select>
          </div>
        </div>
      </div>

      <form onSubmit={handleSave} className={`${UI_CARD} space-y-3.5`}>
        <div>
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
            Local Custom Instructions Profile
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Stored locally under your Firebase UID. Secrets or API keys placed here are blocked automatically.
          </p>
        </div>

        {feedback && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              feedback.ok ? UI_ALERT_OK : UI_ALERT_ERR
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div>
          <label htmlFor="ci-tone" className={`${UI_LABEL} mb-1`}>
            Assistant Persona &amp; Tone
          </label>
          <input
            id="ci-tone"
            type="text"
            value={profile.personaTone}
            onChange={(e) =>
              setProfile((prev) => ({ ...prev, personaTone: e.target.value }))
            }
            className={`${UI_INPUT_SM} min-h-[42px]`}
          />
        </div>

        <div>
          <label htmlFor="ci-style" className={`${UI_LABEL} mb-1`}>
            Response Style &amp; Formatting
          </label>
          <textarea
            id="ci-style"
            rows={3}
            value={profile.responseStyle}
            onChange={(e) =>
              setProfile((prev) => ({ ...prev, responseStyle: e.target.value }))
            }
            className={UI_TEXTAREA}
          />
        </div>

        <div>
          <label htmlFor="ci-always" className={`${UI_LABEL} mb-1`}>
            Always Follow Rules
          </label>
          <textarea
            id="ci-always"
            rows={2}
            value={profile.alwaysFollowRules}
            onChange={(e) =>
              setProfile((prev) => ({
                ...prev,
                alwaysFollowRules: e.target.value,
              }))
            }
            placeholder="e.g., Prefer TypeScript examples, summarize key takeaways first."
            className={UI_TEXTAREA}
          />
        </div>

        <div>
          <label htmlFor="ci-avoid" className={`${UI_LABEL} mb-1`}>
            Rules to Avoid
          </label>
          <textarea
            id="ci-avoid"
            rows={2}
            value={profile.avoidRules}
            onChange={(e) =>
              setProfile((prev) => ({ ...prev, avoidRules: e.target.value }))
            }
            placeholder="e.g., Avoid unnecessary filler intros or emojis."
            className={UI_TEXTAREA}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-300">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={profile.includeInChat}
              onChange={(e) =>
                setProfile((prev) => ({ ...prev, includeInChat: e.target.checked }))
              }
              className="accent-[var(--jarvis-accent)]"
            />
            <span>Apply in Chat</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={profile.includeInVoice}
              onChange={(e) =>
                setProfile((prev) => ({ ...prev, includeInVoice: e.target.checked }))
              }
              className="accent-[var(--jarvis-accent)]"
            />
            <span>Apply in Voice Mode</span>
          </label>
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              const reset = resetCustomInstructions(uid);
              setProfile(reset);
              setFeedback({ ok: true, text: "Custom instructions reset." });
            }}
            className={`${UI_BTN_SECONDARY} min-h-[42px] px-3.5`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <button type="submit" className={`${UI_BTN_PRIMARY} flex-1`}>
            <Check className="h-3.5 w-3.5" />
            <span>Save Instructions</span>
          </button>
        </div>
      </form>
    </div>
  );
}
