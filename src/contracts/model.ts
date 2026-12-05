/** Selection translation/summary run through the Rust router; remaining task contracts are reserved. */
export type TaskKind =
  | "translate"
  | "summarize"
  | "paper-qa"
  | "explain-formula"
  | "reading-report"
  | "compare-papers";
export type ProviderKind = "local" | "school" | "cloud";
export interface EvidenceRef {
  documentHash: string;
  pageIndex: number;
  blockId: string;
  quote: string;
}
export interface ModelCapabilities {
  text: boolean;
  vision: boolean;
  structuredOutput: boolean;
  streaming: boolean;
  maxContextTokens: number | null;
}
export interface ModelRoute {
  providerId: string;
  modelId: string;
  kind: ProviderKind;
  credentialRef?: string;
}
export interface ProcessingConsent {
  taskId: string;
  providerId: string;
  documentHashes: string[];
  blockIds: string[];
  allowImages: boolean;
  allowFullText: boolean;
  grantedAt: string;
}
export interface ModelTask {
  id: string;
  kind: TaskKind;
  route: ModelRoute;
  evidence: EvidenceRef[];
  consent?: ProcessingConsent;
  promptVersion: string;
  schemaVersion: number;
  parameters: Record<string, unknown>;
}
export type ModelEvent =
  | { type: "delta"; text: string }
  | { type: "evidence"; source: EvidenceRef }
  | { type: "complete"; cacheKey: string }
  | { type: "error"; code: string; retryable: boolean };
export interface ProviderAdapter {
  id: string;
  kind: ProviderKind;
  capabilities: ModelCapabilities;
  run(task: ModelTask, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
export interface ModelRouter {
  resolve(
    kind: TaskKind,
    policy: { localOnly: boolean; providerId?: string },
  ): Promise<ModelRoute>;
  cancel(taskId: string): Promise<void>;
}
export interface WorkflowAdapter {
  id: string;
  availability: "unavailable" | "unverified" | "verified";
  run(task: ModelTask, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
export const codexAvailability = "unverified" as const;
