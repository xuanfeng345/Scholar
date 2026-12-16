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
// PDF.js records one rectangle per extracted line for regular prose. Narrow
// a citation only when the quote has a single exact match ignoring whitespace.
export function citedLines(
  source: EvidenceSource,
  quote: string,
): EvidenceSource {
  const lines = source.quote.split(/\r?\n/);
  if (
    source.confidence !== "high" ||
    lines.length !== source.quads.length ||
    lines.length < 2
  )
    return source;
  const compact = (s: string) => s.replace(/\s/g, "");
  const needle = compact(quote);
  const text = compact(source.quote);
  const start = text.indexOf(needle);
  if (!needle || start < 0 || text.lastIndexOf(needle) !== start) return source;
  let offset = 0;
  const quads = source.quads.filter((_, index) => {
    const before = offset;
    offset += compact(lines[index]).length;
    return offset > before && offset > start && before < start + needle.length;
  });
  return quads.length ? { ...source, quads, quote } : source;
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
