import { useSyncExternalStore } from "react";
import type { AIStatus } from "../../bindings/uvromail/internal/mail/models";

// How the app names the AI in use ("Claude", "Gemini", a local model's
// name…), for wording such as "Gemini is reviewing this message…". Kept
// here so every component says the same, and updated whenever a fresh
// AIStatus arrives.
let assistant = "Claude";
// Whether a provider is set up, for "AI settings" vs "Set up AI features".
let configured = false;
const listeners = new Set<() => void>();

export function noteAIStatus(s: AIStatus | null | undefined) {
  const name = s?.assistant || "Claude";
  const ready = !!s?.configured;
  if (name === assistant && ready === configured) return;
  assistant = name;
  configured = ready;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Whether AI features are set up. */
export function useAIConfigured(): boolean {
  return useSyncExternalStore(subscribe, () => configured);
}

/** The name of the AI in use. */
export function useAssistant(): string {
  return useSyncExternalStore(subscribe, () => assistant);
}

/** What each provider's key looks like and where to get one. */
export const PROVIDER_HELP: Record<string, { placeholder: string; where: string }> = {
  anthropic: { placeholder: "sk-ant-…", where: "Create a key in the Claude Console under API keys." },
  openai: { placeholder: "sk-…", where: "Create a key on the OpenAI Platform under API keys." },
  gemini: { placeholder: "AIza…", where: "Create a key in Google AI Studio under Get API key." },
  compatible: {
    placeholder: "Optional for a server on this PC",
    where:
      "For example http://localhost:11434/v1 (Ollama), http://localhost:1234/v1 (LM Studio) or https://openrouter.ai/api/v1. A server on another computer must use https.",
  },
};
