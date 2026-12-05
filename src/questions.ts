import type { AiSource } from "./ai";
import type { Quad } from "./types";
export interface QuestionDraft {
  kind?: "ask" | "formula" | "report";
  sources: AiSource[];
  nonce: string;
  prefill?: string;
}
export interface EvidenceSource {
  origin?: string;
  id: string;
  block_id: string;
  page: number;
  quads: Quad[];
  quote: string;
  confidence: string;
  excerpted: boolean;
}
export interface QuestionTarget {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  fingerprint: string;
}
export interface QuestionPreview {
  formula_review_required: boolean;
  id: string;
  paper_id: string;
  document_sha: string;
  thread_id: string;
  thread_version: number;
  question: string;
  scope: "paper" | "selection";
  kind: string;
  sources: EvidenceSource[];
  context: {
    turn_id: string;
    question: string;
    answer: string;
    truncated: boolean;
  }[];
  target: QuestionTarget;
  paper_title: string;
  authors: string;
  year: string;
  notices: string[];
  created: number;
}
export interface AnswerSection {
  key?: string;
  title: string;
  text: string;
  basis: "source" | "inference" | "knowledge" | "uncertain";
  evidence: { block_id: string; quote: string }[];
}
export interface QuestionTurn {
  id: string;
  preview_id: string;
  paper_id: string;
  document_sha: string;
  thread_id: string;
  question: string;
  scope: "paper" | "selection";
  kind: string;
  sources: EvidenceSource[];
  context_turn_ids: string[];
  target: QuestionTarget;
  prompt_version: string;
  status: "running" | "succeeded" | "failed" | "canceled" | "interrupted";
  answer: {
    status: "supported" | "partial" | "insufficient" | "contextual";
    followups?: string[];
    sections: AnswerSection[];
  } | null;
  error: string | null;
  cached: boolean;
  created: number;
}
export interface QuestionThread {
  id: string;
  title: string;
  updated: number;
  turns: QuestionTurn[];
}
