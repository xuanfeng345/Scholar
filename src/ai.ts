import type { Quad } from "./types";
export type AiKind = "translate" | "summarize";
export interface AiSource {
  id: string;
  page: number;
  quads: Quad[];
  quote: string;
}
export interface AiDraft {
  kind: AiKind;
  sources: AiSource[];
  nonce: string;
}
export interface Provider {
  max_output_tokens?: number | null;
  transport:
    | "chat_completions"
    | "mtranserver"
    | "codex"
    | "dsh"
    | "claude_code"
    | "antigravity"
    | "pi_anthropic"
    | "pi_openrouter";
  runtime_path?: string;
  codex_path: string;
  id: string;
  name: string;
  endpoint: string;
  model: string;
  json_mode: boolean;
  temperature: number | null;
}
export interface PublicProvider extends Provider {
  has_credential: boolean;
  local: boolean;
}
export function isFastTranslation(
  provider: Pick<Provider, "transport">,
): boolean {
  return provider.transport === "mtranserver";
}
export function isManagedTranslation(
  provider: Pick<Provider, "transport" | "endpoint">,
): boolean {
  return (
    provider.transport === "mtranserver" &&
    provider.endpoint === "http://127.0.0.1:49789/translate/batch"
  );
}
export function deepSeekToolProvider(provider: PublicProvider): boolean {
  if (
    !provider.has_credential ||
    !["chat_completions", "dsh"].includes(provider.transport)
  )
    return false;
  try {
    return new URL(provider.endpoint).origin === "https://api.deepseek.com";
  } catch {
    return false;
  }
}
export function modelDestination(provider: Provider): string {
  if (isManagedTranslation(provider)) return "本机离线翻译";
  switch (provider.transport) {
    case "codex":
      return "ChatGPT（通过 Codex）";
    case "claude_code":
      return "Claude（通过 Claude Code）";
    case "dsh":
      return "DSH → DeepSeek API";
    case "antigravity":
      return "Antigravity SDK → Gemini API";
    default:
      return provider.endpoint;
  }
}
export interface AiRecord {
  id: string;
  paper_id: string;
  kind: AiKind;
  provider_id: string;
  provider_name: string;
  endpoint: string;
  model: string;
  document_sha: string;
  prompt_version: string;
  sources: AiSource[];
  output: {
    blocks: { id: string; translation: string; uncertain_terms: string[] }[];
    points: { text: string; evidence: { block_id: string; quote: string }[] }[];
  };
  warnings: string[];
  created: number;
  cached: boolean;
  edited_output: AiRecord["output"] | null;
  edited_at: number | null;
  edited_warnings: string[] | null;
}
