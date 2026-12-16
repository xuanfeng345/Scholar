import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { PDFViewer } from "pdfjs-dist/types/web/pdf_viewer.component";
import type { PDFDocumentLoadingTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { Quad } from "../types";
import { normalizeRect } from "../geometry";
import { compactText } from "../bilingual";
import { useTouchPdfSelection } from "./useTouchPdfSelection";

export interface PdfAnchor {
  source_text?: string;
  target_text?: string;
  id: string;
  page: number;
  source: Quad[];
  target: Quad[];
  sentences?: (Pick<PdfAnchor, "source" | "target"> & {
    source_text: string;
    target_text: string;
  })[];
}
export type PdfPrecision = "sentence" | "paragraph";

export function pdfRegionBounds(
  quads: Quad[],
  viewport: { convertToViewportPoint(x: number, y: number): number[] },
) {
  const rects = quads.map(([x1, y1, x2, y2]) =>
    normalizeRect(
      viewport.convertToViewportPoint(x1, y1),
      viewport.convertToViewportPoint(x2, y2),
    ),
  );
  if (!rects.length) return null;
  return rects.reduce(([left, top, right, bottom], rect) => [
    Math.min(left, rect[0]),
    Math.min(top, rect[1]),
    Math.max(right, rect[2]),
    Math.max(bottom, rect[3]),
  ]);
}

export function revealPdfRegion(
  scroller: HTMLElement,
  page: HTMLElement,
  region: [number, number, number, number],
  focus = false,
) {
  const frame = scroller.getBoundingClientRect();
  const view = page.getBoundingClientRect();
  const left = view.left - frame.left + region[0];
  const right = view.left - frame.left + region[2];
  const top = view.top - frame.top + region[1];
  const bottom = view.top - frame.top + region[3];
  if (focus || left < 4 || right > scroller.clientWidth - 4) {
    scroller.scrollLeft += (left + right - scroller.clientWidth) / 2;
  }
  if (
    focus ||
    top < 16 ||
    (bottom > scroller.clientHeight - 16 && top > scroller.clientHeight * 0.25)
  ) {
    // Keep even a last-line citation on its own page. Scrolling that line
    // to the top would make PDF.js report the next page as the active one.
    const height = scroller.clientHeight;
    const inset = focus
      ? Math.max(16, (height - (bottom - top)) * 0.42)
      : Math.min(96, height * 0.2);
    const offset = Math.max(
      0,
      Math.min(region[1] - inset, view.height - height),
    );
    scroller.scrollTop += view.top - frame.top + offset;
  }
}

export function pdfSelectionPoints(range: Range) {
  const rectangles = [...range.getClientRects()].filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  return rectangles.flatMap((rect) => {
    const inset = Math.min(2, rect.width / 2);
    const y = (rect.top + rect.bottom) / 2;
    return [
      [rect.left + inset, y],
      [rect.right - inset, y],
    ];
  });
}

export interface PdfArtifact {
  advanced?: boolean;
  updated_academic_terms?: boolean;
  layout_model?: string;
  preserved_numbers?: number;
  incomplete?: number;
  paged_alignment?: boolean;
  target_lang?: string;
  manual_revision?: { base: string; previous: string };
  submitted: number;
  token: string;
  revision: string;
  pages: number;
  total: number;
  anchors: PdfAnchor[];
}

export interface PdfNavigation {
  follow: (page: number, fraction: number) => void;
  highlight: (anchor: PdfAnchor | null, reveal: boolean) => void;
}

export function hitPdfAnchor(
  anchors: PdfAnchor[],
  page: number,
  points: number[][],
  side: "source" | "target",
  precision: PdfPrecision,
  selectedText = "",
) {
  if (!points.length) return null;
  const contains = (quads: Quad[]) =>
    points.every((point) =>
      quads.some(
        ([x1, y1, x2, y2]) =>
          point[0] >= x1 && point[0] <= x2 && point[1] >= y1 && point[1] <= y2,
      ),
    );
  const matches = anchors.filter(
    (anchor) => anchor.page === page && contains(anchor[side]),
  );
  if (matches.length !== 1) return null;
  const paragraph = matches[0];
  if (precision === "sentence") {
    const selection = compactText(selectedText);
    const hits = (paragraph.sentences ?? []).flatMap((sentence, index) =>
      (
        selection
          ? compactText(
              side === "source" ? sentence.source_text : sentence.target_text,
            ).includes(selection)
          : contains(sentence[side])
      )
        ? [{ ...sentence, page, id: `${paragraph.id}:s${index}` }]
        : [],
    );
    if (hits.length === 1) return hits[0];
  }
  return paragraph;
}

interface Props {
  pdf: PdfArtifact;
  anchorsForPage: (page: number) => PdfAnchor[];
  navigation: RefObject<PdfNavigation | null>;
  currentPage: number;
  scale: string;
  precision: PdfPrecision;
  onScroll: (page: number, fraction: number) => void;
  onAnchor: (anchor: PdfAnchor | null, reveal: boolean) => void;
}

export function TranslatedPdf(props: Props) {
  const { pdf, navigation, scale } = props;
  const latest = useRef(props);
  latest.current = props;
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const instance = useRef<PDFViewer>(null);
  const target = useRef<number | null>(null);
  const active = useRef<PdfAnchor | null>(null);
  const [status, setStatus] = useState("读取译文 PDF…");

  const paint = () => {
    viewer.current
      ?.querySelectorAll(".scholar-target-layer")
      .forEach((layer) => layer.remove());
    const anchor = active.current;
    if (!anchor) return;
    const view = instance.current?.getPageView(anchor.page);
    if (!view?.viewport || !view.div.isConnected) return;
    const layer = document.createElement("div");
    layer.className = "scholar-evidence-layer scholar-target-layer";
    for (const quad of anchor.target) {
      const rect = normalizeRect(
        view.viewport.convertToViewportPoint(quad[0], quad[1]),
        view.viewport.convertToViewportPoint(quad[2], quad[3]),
      );
      const mark = document.createElement("span");
      mark.className = "evidence-mark pdf-link-mark";
      Object.assign(mark.style, {
        left: `${rect[0]}px`,
        top: `${rect[1]}px`,
        width: `${rect[2] - rect[0]}px`,
        height: `${rect[3] - rect[1]}px`,
      });
      layer.append(mark);
    }
    view.div.append(layer);
  };

  useImperativeHandle(
    navigation,
    () => ({
      follow: (page, fraction) => {
        const box = container.current;
        const view = instance.current?.getPageView(page);
        if (!box || !view) return;
        box.scrollTop +=
          view.div.getBoundingClientRect().top -
          box.getBoundingClientRect().top +
          fraction * view.div.offsetHeight;
        target.current = box.scrollTop;
      },
      highlight: (anchor, reveal) => {
        if (!reveal && active.current?.id === anchor?.id) return;
        active.current = anchor;
        const pdf = instance.current;
        const box = container.current;
        const page = anchor && pdf?.getPageView(anchor.page);
        if (anchor && reveal && page?.viewport && box) {
          const region = pdfRegionBounds(anchor.target, page.viewport);
          if (region) revealPdfRegion(box, page.div, region);
          target.current = box.scrollTop;
        }
        paint();
      },
    }),
    [],
  );

  useEffect(() => {
    let dead = false;
    let loading: PDFDocumentLoadingTask | null = null;
    let resize: ResizeObserver | null = null;
    void (async () => {
      const js = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const mod = await import("pdfjs-dist/legacy/web/pdf_viewer.mjs");
      const box = container.current;
      if (dead || !box || !viewer.current) return;
      js.GlobalWorkerOptions.workerSrc = workerUrl;
      const bus = new mod.EventBus();
      const link = new mod.PDFLinkService({ eventBus: bus });
      link.externalLinkEnabled = false;
      const rendered = new mod.PDFViewer({
        container: box,
        viewer: viewer.current,
        eventBus: bus,
        linkService: link,
        textLayerMode: 1,
        annotationMode: js.AnnotationMode.ENABLE,
        maxCanvasPixels: 16 * 1024 * 1024,
      });
      link.setViewer(rendered);
      instance.current = rendered;
      const assets = new URL("/pdfjs/", location.href).href;
      loading = js.getDocument({
        url: convertFileSrc(pdf.token, "scholar-pdf"),
        cMapUrl: assets + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: assets + "standard_fonts/",
        wasmUrl: assets + "wasm/",
        enableXfa: false,
      });
      const doc = await loading.promise;
      if (dead) return;
      bus.on("pagesinit", () => {
        rendered.currentScaleValue = latest.current.scale;
        rendered.currentPageNumber = Math.min(
          doc.numPages,
          latest.current.currentPage + 1,
        );
        target.current = box.scrollTop;
        setStatus("");
      });
      bus.on("pagerendered", paint);
      bus.on("scalechanging", () => requestAnimationFrame(paint));
      let lastScrollTop: number | undefined;
      bus.on(
        "updateviewarea",
        ({ location }: { location: { pageNumber: number } }) => {
          // Renders can report the same position again without a user scroll.
          if (box.scrollTop === lastScrollTop) return;
          lastScrollTop = box.scrollTop;
          if (
            target.current !== null &&
            Math.abs(target.current - box.scrollTop) < 2
          )
            return;
          target.current = null;
          const page = location.pageNumber - 1;
          const view = rendered.getPageView(page);
          if (view) {
            const offset =
              box.getBoundingClientRect().top -
              view.div.getBoundingClientRect().top;
            latest.current.onScroll(
              page,
              Math.max(
                0,
                Math.min(1, offset / Math.max(1, view.div.offsetHeight)),
              ),
            );
          }
        },
      );
      link.setDocument(doc);
      rendered.setDocument(doc);
      resize = new ResizeObserver(() => {
        const value = rendered.currentScaleValue;
        if (["auto", "page-width", "page-fit"].includes(value))
          rendered.currentScaleValue = value;
      });
      resize.observe(box);
    })().catch((error) => {
      if (!dead) setStatus(`译文无法打开 · ${error}`);
    });
    return () => {
      dead = true;
      resize?.disconnect();
      instance.current?.setDocument(null!);
      instance.current = null;
      void loading?.destroy();
    };
  }, [pdf.token]);

  useEffect(() => {
    if (instance.current?.pagesCount)
      instance.current.currentScaleValue = scale;
  }, [scale]);

  const match = (
    element: EventTarget | null,
    points: number[][],
    selectedText?: string,
  ) => {
    const page =
      element instanceof Element
        ? element.closest<HTMLElement>(".page[data-page-number]")
        : null;
    if (!page) return null;
    const number = Number(page.dataset.pageNumber) - 1;
    const view = instance.current?.getPageView(number);
    if (!view?.viewport) return null;
    const box = page.getBoundingClientRect();
    return hitPdfAnchor(
      props.anchorsForPage(number),
      number,
      points.map(([x, y]) =>
        view.viewport.convertToPdfPoint(x - box.left, y - box.top),
      ),
      "target",
      props.precision,
      selectedText,
    );
  };
  const hover = useRef<string | null>(null);
  const activateSelection = (selection: Selection, range: Range) => {
    const node = range.startContainer;
    props.onAnchor(
      match(
        node instanceof Element ? node : node.parentElement,
        pdfSelectionPoints(range),
        selection.toString(),
      ),
      true,
    );
  };
  const input = useTouchPdfSelection(viewer, activateSelection);
  const move = (event: PointerEvent) => {
    if (!input.hover(event)) return;
    const anchor = match(event.target, [[event.clientX, event.clientY]]);
    if ((anchor?.id ?? null) === hover.current) return;
    hover.current = anchor?.id ?? null;
    props.onAnchor(anchor, false);
  };
  return (
    <div className="translated-pdf-stage" aria-label="译文 PDF">
      <div
        className="pdf-container translated-pdf-container"
        ref={container}
        onPointerMove={move}
        onPointerLeave={() => {
          hover.current = null;
          props.onAnchor(null, false);
        }}
        onClick={(event) => {
          if (input.touch() && getSelection()?.isCollapsed !== false)
            props.onAnchor(
              match(event.target, [[event.clientX, event.clientY]]),
              true,
            );
        }}
        onMouseUp={(event) => {
          if (event.button !== 0 || input.touch()) return;
          const selection = getSelection();
          if (
            selection &&
            !selection.isCollapsed &&
            viewer.current?.contains(selection.anchorNode)
          ) {
            activateSelection(selection, selection.getRangeAt(0));
          } else {
            props.onAnchor(
              match(event.target, [[event.clientX, event.clientY]]),
              true,
            );
          }
        }}
      >
        <div className="pdfViewer" ref={viewer} />
      </div>
      {status && (
        <p className="pdf-loading" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
