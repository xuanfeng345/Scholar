import type { AiSource } from "./ai";
import type { Quad } from "./types";
export interface DocumentBlock {
  paper_id: string;
  page_index: number;
  block_id: string;
  document_sha: string;
  text: string;
  quads: Quad[];
  confidence: "high" | "low";
  translation_eligible?: boolean;
}
export interface BlockIndex {
  complete: boolean;
  parser_version: string;
  blocks: DocumentBlock[];
}
export interface TranslationLink {
  paper_id: string;
  page_index: number;
  block_id: string;
  block_ids: string[];
  record_id: string;
  source_id: string;
  document_sha: string;
  quads: Quad[];
  original: string;
  translation: string;
  confidence: "high" | "range" | "low";
  reason: string;
  created: number;
}
export interface TranslationFocus {
  recordId: string;
  sourceId: string;
  nonce: string;
}
export function compactText(text: string): string {
  return text.replace(/[\s\u00ad\u0002]/gu, "");
}
export const translationKey = (link: TranslationLink) =>
  `${link.record_id}:${link.source_id}`;

export function groupByPage<T extends { page_index: number }>(items: T[]) {
  const pages = new Map<number, T[]>();
  for (const item of items) {
    if (!pages.has(item.page_index)) pages.set(item.page_index, []);
    pages.get(item.page_index)!.push(item);
  }
  return pages;
}

export function cachedSelection(
  selection: Pick<AiSource, "page" | "quote" | "quads">[],
  blocks: Map<number, DocumentBlock[]>,
  links: Map<number, TranslationLink[]>,
): TranslationLink[] {
  return selection.flatMap((source) => {
    const quote = compactText(source.quote);
    const pageLinks = links.get(source.page) ?? [];
    const point = source.quads[0];
    if (!point || !quote) return [];
    const hits = hitTranslations(pageLinks, source.page, point[0], point[3]);
    const exact = hits.filter((link) => compactText(link.original) === quote);
    if (exact.length) return exact.length === 1 ? exact : [];
    const pageBlocks = blocks.get(source.page) ?? [];
    const paragraph = paragraphForSelection(pageBlocks, [source]);
    const matched = paragraph
      ? [paragraph]
      : pageBlocks.filter(
          (block) =>
            block.confidence === "high" &&
            quote.includes(compactText(block.text)) &&
            block.quads.some((box) =>
              source.quads.some((quad) => {
                const width = Math.max(
                  0,
                  Math.min(box[2], quad[2]) - Math.max(box[0], quad[0]),
                );
                const height = Math.max(
                  0,
                  Math.min(box[3], quad[3]) - Math.max(box[1], quad[1]),
                );
                return (
                  width * height >= 0.5 * (box[2] - box[0]) * (box[3] - box[1])
                );
              }),
            ),
        );
    return matched.flatMap((block) => {
      const translated = pageLinks.find(
        (link) =>
          link.confidence === "high" &&
          link.block_id === block.block_id &&
          compactText(link.original) === compactText(block.text),
      );
      return translated ? [translated] : [];
    });
  });
}

export function readingOrder(blocks: DocumentBlock[]): DocumentBlock[] {
  if (blocks.length < 5) return blocks;
  const positioned = blocks.map((block) => ({
    block,
    left: Math.min(...block.quads.map((q) => q[0])),
    right: Math.max(...block.quads.map((q) => q[2])),
    top: Math.max(...block.quads.map((q) => q[3])),
  }));
  const min = Math.min(...positioned.map((b) => b.left));
  const max = Math.max(...positioned.map((b) => b.right));
  const gutter = (min + max) / 2;
  const side = (b: (typeof positioned)[number]) =>
    b.right <= gutter - 2 ? -1 : b.left >= gutter + 2 ? 1 : 0;
  const long = positioned.filter((b) => b.block.text.length >= 80);
  if (
    [-1, 1].some((column) => long.filter((b) => side(b) === column).length < 2)
  )
    return blocks;
  const result: DocumentBlock[] = [];
  let segment: typeof positioned = [];
  const flush = () => {
    segment.sort((a, b) => side(a) - side(b) || b.top - a.top);
    result.push(...segment.map((b) => b.block));
    segment = [];
  };
  positioned.sort((a, b) => b.top - a.top);
  for (const box of positioned) {
    if (side(box)) segment.push(box);
    else {
      flush();
      result.push(box.block);
    }
  }
  flush();
  return result;
}
export function sourceOf(block: DocumentBlock): AiSource {
  return {
    id: "",
    page: block.page_index,
    quads: block.quads,
    quote: block.text,
  };
}
export function hitTranslations(
  links: TranslationLink[],
  page: number,
  x: number,
  y: number,
): TranslationLink[] {
  const groups = new Map<string, TranslationLink>();
  for (const link of [...links].sort((a, b) => b.created - a.created)) {
    if (
      link.page_index !== page ||
      link.confidence === "low" ||
      !link.quads.some(
        (q) => x >= q[0] - 1 && x <= q[2] + 1 && y >= q[1] - 1 && y <= q[3] + 1,
      )
    )
      continue;
    const key = link.block_id + ":" + compactText(link.original);
    if (!groups.has(key)) groups.set(key, link);
  }
  return [...groups.values()];
}
export function clampPanelWidth(width: number, space: number): number {
  const maximum = Math.max(280, Math.min(800, space - 360));
  return Math.round(
    Math.min(maximum, Math.max(280, Number.isFinite(width) ? width : 380)),
  );
}
export function paragraphForSelection(
  blocks: DocumentBlock[],
  selection: { page: number; quote: string; quads: Quad[] }[],
): DocumentBlock | null {
  if (selection.length !== 1 || !selection[0].quads.length) return null;
  const source = selection[0],
    quote = compactText(source.quote),
    first = source.quads[0];
  const found = blocks.filter(
    (block) =>
      block.confidence === "high" &&
      block.page_index === source.page &&
      compactText(block.text).includes(quote) &&
      block.quads.some(
        (q) =>
          first[0] >= q[0] - 4 &&
          first[0] <= q[2] + 4 &&
          first[1] >= q[1] - 4 &&
          first[1] <= q[3] + 4,
      ),
  );
  return found.length === 1 ? found[0] : null;
}
