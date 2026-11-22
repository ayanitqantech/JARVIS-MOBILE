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
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-4">
        <div className="grid grid-cols-1 gap-3">
          <div>
            <label
              htmlFor="ci-user-name"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Your Display Name
            </label>
            <input
              id="ci-user-name"
              type="text"
              value={settings.userName}
              onChange={(e) => onUpdateSettings({ userName: e.target.value })}
              className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="ci-lang"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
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
              className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
            >
              <option value="bilingual">Bilingual (English &amp; বাংলা)</option>
              <option value="en">English</option>
              <option value="bn">Bangla (বাংলা)</option>
            </select>
          </div>
        </div>
      </div>

      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3.5"
      >
        <div>
          <h2 className="font-display text-sm font-semibold text-white">
            Local Custom Instructions Profile
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Stored locally under your Firebase UID. Secrets or API keys placed here are blocked automatically.
          </p>
        </div>

        {feedback && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              feedback.ok
                ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                : "border-rose-400/30 bg-rose-500/10 text-rose-200"
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div>
          <label
            htmlFor="ci-tone"
            className="block text-xs font-medium text-slate-300 mb-1"
          >
            Assistant Persona &amp; Tone
          </label>
          <input
            id="ci-tone"
            type="text"
            value={profile.personaTone}
            onChange={(e) =>
              setProfile((prev) => ({ ...prev, personaTone: e.target.value }))
            }
            className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="ci-style"
            className="block text-xs font-medium text-slate-300 mb-1"
          >
            Response Style &amp; Formatting
          </label>
          <textarea
            id="ci-style"
            rows={3}
            value={profile.responseStyle}
            onChange={(e) =>
              setProfile((prev) => ({ ...prev, responseStyle: e.target.value }))
            }
            className="w-full rounded-xl border border-white/15 bg-[#040B18] p-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="ci-always"
            className="block text-xs font-medium text-slate-300 mb-1"
          >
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
            className="w-full rounded-xl border border-white/15 bg-[#040B18] p-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="ci-avoid"
            className="block text-xs font-medium text-slate-300 mb-1"
          >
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
            className="w-full rounded-xl border border-white/15 bg-[#040B18] p-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between text-xs text-slate-300">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={profile.includeInChat}
              onChange={(e) =>
                setProfile((prev) => ({ ...prev, includeInChat: e.target.checked }))
              }
              className="accent-sky-400"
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
              className="accent-sky-400"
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
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/5 px-3.5 text-xs font-medium text-slate-200"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <button
            type="submit"
            className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Save Instructions</span>
          </button>
        </div>
      </form>
    </div>
  );
}
