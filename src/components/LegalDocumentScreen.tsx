import { ArrowLeft, FileText, ShieldCheck } from "lucide-react";
import { APP_NAME } from "../constants/jarvisDefaults";
import {
  getActiveCompanyIdentity,
  getActiveRetentionPolicy,
} from "../services/platform/platformConfigService";

interface LegalDocumentScreenProps {
  mode: "privacy" | "terms";
  onBack: () => void;
}

interface LegalSection {
  title: string;
  body: string[];
}

export function LegalDocumentScreen({ mode, onBack }: LegalDocumentScreenProps) {
  const identity = getActiveCompanyIdentity();
  const retention = getActiveRetentionPolicy();

  const privacySections: LegalSection[] = [
    {
      title: "1. What Information We Collect",
      body: [
        "When you create or sign into an account, we process your Firebase Authentication identifier (UID), email address (when signing in with Google or email/password), and display name. Guest mode uses an anonymous UID with an empty email field.",
        "When Personal Cloud Sync is active, we store your conversation threads and messages, personal memory items you choose to save, preferences, custom instructions, voice settings, user-created automations, and metadata for temporary documents/attachments.",
      ],
    },
    {
      title: "2. Why Information Is Collected",
      body: [
        `Data is processed strictly to operate ${APP_NAME}: authenticate your account, isolate your personal workspace, synchronize supported settings and active chat history across devices, restore data after reinstall, and route prompts to the AI provider you select.`,
      ],
    },
    {
      title: "3. Authentication & Account Identity",
      body: [
        "We use Firebase Authentication (including Google Sign-In and email/password). Each account receives a permanent Firebase UID used as the sole internal database key. Your email address is never used as a database document ID.",
      ],
    },
    {
      title: "4. Local Storage & Encryption Realities",
      body: [
        "Conversations and settings are cached locally (SQLite on supported native devices, IndexedDB/localStorage in web browsers) so you can continue working offline.",
        "Personal API keys (BYOK) are stored strictly on-device (Android Keystore, Apple Keychain, or browser session memory) and are never synced to Cloud Firestore or included in cloud backups. No software system can guarantee absolute, unbreakable security against every possible threat or compromised device.",
      ],
    },
    {
      title: "5. AI Provider & External Data Processing",
      body: [
        "When you send a prompt, only the necessary context (recent messages, active custom instructions, and relevant saved memories) is transmitted to the selected AI provider — either via the Managed AI Cloudflare Worker proxy or directly from your device when using your own API key.",
        "Third-party AI providers process requests under their own privacy policies and terms. We recommend avoiding passwords, payment details, or sensitive government identifiers inside prompts or memory.",
      ],
    },
    {
      title: "6. Official Data Retention Policy",
      body: [
        `Chat History (threads and messages): Retained for ${retention.chatHistoryDays} days. Older chat history is eligible for automated, idempotent app-side cleanup during login and sync cycles.`,
        "Lifetime Account Data: Account profile, saved personal memory, preferences, custom instructions, voice settings, and user-created automations are preserved for the lifetime of your account and are never removed by routine cleanup.",
        `Large Files & Attachments Metadata: Document metadata is retained for ${retention.documentsDays} days and attachments/generated media metadata for ${retention.attachmentsDays}–${retention.maxRetentionDays} days (clamped within ${retention.minRetentionDays}–${retention.maxRetentionDays} days).`,
        "Because Cloud Firestore automatic TTL is not assumed free on the Firebase Spark tier, expiration relies on explicit expiry timestamps and bounded client-triggered cleanup passes.",
      ],
    },
    {
      title: "7. Binary Files & Current Free-Tier Scope",
      body: [
        "Binary file bodies, images, and attachments remain stored locally on your device (local-only mode). Only lightweight metadata (name, size, MIME type, expiry timestamp, and cleanup status) may be recorded in Firestore. Full cloud binary blob storage requires billing-enabled object storage and is not active on the free tier.",
      ],
    },
    {
      title: "8. Data Security & Access Controls",
      body: [
        "Firestore Security Rules isolate every user record strictly to its matching authenticated UID and reject unauthorized cross-user access and unknown fields. Administrative configuration documents are separated from user data and restricted to verified administrators.",
        "Authorized infrastructure administrators and cloud platform providers (Google Firebase, Cloudflare) technically operate the hosting infrastructure. We never claim zero infrastructure access or absolute security.",
      ],
    },
    {
      title: "9. Backups, Sync & Offline Recovery",
      body: [
        "Changes made offline are queued locally and deduplicated before syncing when connectivity returns. If two devices edit the same item, a deterministic version-and-timestamp conflict rule selects the winning update.",
      ],
    },
    {
      title: "10. Signing Out vs. Deleting Your Account",
      body: [
        "Logging out or uninstalling the app does NOT delete your cloud-stored data. You can restore supported cloud data by signing back in with the same Google or email account.",
        "Permanent deletion is available inside Account Profile and requires typing DELETE. Deletion attempts to remove your cloud subcollections, profile record, local cache, stored on-device keys, and authentication account. If Firebase requires recent sign-in to delete the auth record, you will be prompted honestly and shown any partial failures.",
      ],
    },
    {
      title: "11. Third-Party Services & Hosting",
      body: [
        "Core infrastructure runs on Google Firebase (Authentication & Cloud Firestore Spark Plan) and Cloudflare Workers (Managed AI proxy & non-secret configuration). We do not sell personal data to advertisers.",
      ],
    },
    {
      title: "12. Your Rights & Controls",
      body: [
        "You may inspect, edit, or delete saved memories, instructions, and chat threads at any time, toggle Cloud Sync on or off in Settings, trigger manual sync or retention cleanup, or permanently delete your account.",
      ],
    },
    {
      title: "13. Policy Updates",
      body: [
        "We may update this policy as retention limits, storage providers, or platform features evolve. Non-secret retention and storage parameters are reflected dynamically from platform configuration.",
      ],
    },
    {
      title: "14. Operator & Contact",
      body: [
        `${identity.product} (${identity.project}) is developed by ${identity.company}, created by ${identity.creator} (Founder & CEO). For privacy or account deletion inquiries, contact ${identity.company} through official support channels.`,
      ],
    },
  ];

  const termsSections: LegalSection[] = [
    {
      title: "1. Acceptance of Terms",
      body: [
        `By accessing or using ${APP_NAME} (${identity.project}), operated by ${identity.company}, you agree to these Terms and Conditions and our Privacy Policy.`,
      ],
    },
    {
      title: "2. Account Responsibilities",
      body: [
        "You are responsible for maintaining access to your Google or email account, keeping your device secure, and managing any personal API keys (BYOK) you choose to enter. Never share credentials or store secrets in chat prompts or memory.",
      ],
    },
    {
      title: "3. Free-Tier Service Limits & Availability",
      body: [
        "Personal Cloud Storage and Managed AI routes operate within free-tier infrastructure limits (including Firebase Spark Plan and Cloudflare Free Tier quotas). Storage capacity, request counts, and sync frequency are subject to fair-use quotas, rate limits, and cooldowns. We do not guarantee unlimited storage or uninterrupted 24/7 availability.",
      ],
    },
    {
      title: "4. Retention & Automatic Cleanup",
      body: [
        `By using cloud sync, you acknowledge our retention schedule: chat history is retained for ${retention.chatHistoryDays} days before becoming eligible for cleanup, temporary file metadata expires after ${retention.minRetentionDays}–${retention.maxRetentionDays} days, and core account data (profile, saved memories, preferences, instructions, voice settings, automations) is kept until you delete it or delete your account.`,
      ],
    },
    {
      title: "5. Acceptable Use",
      body: [
        "You agree not to abuse Managed AI quotas, attempt to bypass authentication or Firestore security rules, access another user's data, reverse-engineer private service credentials, or use the app for unlawful or harmful activities.",
      ],
    },
    {
      title: "6. AI-Generated Content",
      body: [
        "AI responses may occasionally be inaccurate, incomplete, or outdated. Verify important medical, legal, financial, or safety-critical information independently before acting on it.",
      ],
    },
    {
      title: "7. Bring Your Own Key (BYOK) Providers",
      body: [
        "When you configure your own API key (Groq, Gemini, OpenAI, etc.), requests are sent directly using your key and billed/limited under your own provider account. You remain responsible for any provider usage charges.",
      ],
    },
    {
      title: "8. Data Loss, Backups & Maintenance",
      body: [
        "While we design sync, offline queueing, and recovery flows carefully, local device wipes, browser storage clears, expired retention windows, or third-party outages can affect unsynced or local-only binary data. Maintenance windows may temporarily pause Managed AI routes.",
      ],
    },
    {
      title: "9. Account Termination & Deletion",
      body: [
        "You may permanently delete your account at any time from Account Profile by typing DELETE. We may suspend accounts that materially abuse quotas or violate these terms.",
      ],
    },
    {
      title: "10. Intellectual Property & Attribution",
      body: [
        `${identity.product} and ${identity.project} are created by ${identity.creator}, Founder & CEO of ${identity.company}. All branding, software, and trademarks remain the property of their respective owners.`,
      ],
    },
  ];

  const isPrivacy = mode === "privacy";
  const sections = isPrivacy ? privacySections : termsSections;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#F6F8FC] text-zinc-900 dark:bg-[#0F1115] dark:text-zinc-100">
      <header className="flex shrink-0 items-center justify-between border-b border-zinc-200/80 bg-white px-2 sm:px-3 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))] dark:border-white/8 dark:bg-[#0F1115]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Go back"
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/8 transition-colors"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>

        <h1 className="font-display text-base font-semibold text-zinc-950 dark:text-white truncate px-2">
          {isPrivacy ? "Privacy Policy" : "Terms & Conditions"}
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-5 pb-[max(2rem,calc(1rem+var(--jarvis-safe-bottom)))]">
        <div className="mx-auto w-full max-w-2xl space-y-4">
          <div className="flex items-start gap-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-[#171a22]">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--jarvis-accent)]/12 text-[var(--jarvis-accent)] dark:bg-[var(--jarvis-accent)]/20 dark:text-[var(--jarvis-accent-text)]">
              {isPrivacy ? (
                <ShieldCheck className="h-5 w-5" />
              ) : (
                <FileText className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0 space-y-1">
              <p className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                {APP_NAME} — {isPrivacy ? "Privacy Policy" : "Terms & Conditions"}
              </p>
              <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                Transparent summary for Personal Cloud Storage, Google Sign-In, retention windows, free-tier limits, and account deletion.
              </p>
              <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
                Operated by {identity.company} · Effective: Current Release
              </p>
            </div>
          </div>

          {sections.map((section) => (
            <section
              key={section.title}
              className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-2 dark:border-white/10 dark:bg-[#171a22]"
            >
              <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                {section.title}
              </h2>
              {section.body.map((paragraph, idx) => (
                <p
                  key={idx}
                  className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300"
                >
                  {paragraph}
                </p>
              ))}
            </section>
          ))}

          <div className="pt-2 text-center text-[11px] text-zinc-400 dark:text-zinc-500">
            <p>
              {identity.product} · {identity.project} · {identity.company}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
