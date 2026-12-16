import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type CSSProperties,
} from "react";
import { localModels, bytesLabel, type LocalCatalog } from "./localModels";
import { rememberSidebar, sidebarPreference } from "./readingPreferences";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type {
  PDFViewer,
  PDFLinkService,
  EventBus,
} from "pdfjs-dist/types/web/pdf_viewer.component";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import {
  intersectRect,
  mergeTextRects,
  normalizeRect,
  overlapsSelectedText,
} from "./geometry";
import { AiPanel } from "./components/AiPanel";
import {
  BilingualReader,
  type BilingualNavigation,
} from "./components/BilingualReader";
import { ReadingSidebar } from "./components/ReadingSidebar";
import { QuestionPanel } from "./components/QuestionPanel";
import { EvidenceDialog } from "./components/EvidenceDialog";
import { PdfRevisionDialog } from "./components/PdfRevisionDialog";
import {
  TranslatedPdf,
  hitPdfAnchor,
  pdfRegionBounds,
  pdfSelectionPoints,
  revealPdfRegion,
  type PdfAnchor,
  type PdfArtifact,
  type PdfNavigation,
  type PdfPrecision,
} from "./components/TranslatedPdf";
import { useTouchPdfSelection } from "./components/useTouchPdfSelection";
import type { EvidenceSource, QuestionDraft } from "./questions";
import {
  hitTranslations,
  cachedSelection,
  groupByPage,
  paragraphForSelection,
  sourceOf,
  type BlockIndex,
  type TranslationFocus,
  type TranslationLink,
} from "./bilingual";
import {
  deepSeekToolProvider,
  type AiDraft,
  type AiKind,
  type AiSource,
  type PublicProvider,
} from "./ai";
import { confirmAction } from "./components/ConfirmationHost";
import { Icon } from "./components/Icon";
import type { Note, Paper, Reading } from "./types";

interface Outline {
  title: string;
  dest: unknown;
  items: Outline[];
}
type PdfMode = "original" | "translated" | "horizontal" | "vertical";
const defaultTarget = "zh-Hans";
interface TranslationLanguage {
  code: string;
  label: string;
  installed: boolean;
}
interface LayoutProgress {
  job: string;
  model: string;
  stage: string;
  percent?: number;
  done?: number;
  total?: number;
}
const stages: Record<string, string> = {
  loading_model: "加载翻译语言包",
  loading_layout: "加载排版引擎",
  validating: "核对译文 PDF",
  "Parse PDF and Create Intermediate Representation": "解析原文",
  DetectScannedFile: "检测扫描页",
  "Parse Page Layout": "识别版面",
  "Parse Table": "识别表格",
  "Parse Paragraphs": "划分段落",
  "Parse Formulas and Styles": "识别公式与样式",
  "Translate Paragraphs": "翻译段落",
  Typesetting: "重排译文",
  "Add Fonts": "嵌入字体",
  "Generate drawing instructions": "合成页面",
  "Subset font": "精简字体",
  "Save PDF": "保存译文",
};
function layoutStatus(progress: LayoutProgress) {
  const label = stages[progress.stage] ?? "生成译文 PDF";
  const count =
    progress.total && progress.done !== undefined
      ? " " + progress.done + " / " + progress.total
      : "";
  return progress.model + " · " + label + count;
}
const defaultPdfLayout = {
  mode: "horizontal" as PdfMode,
  driver: "original",
  gap: 14,
  ratio: 50,
  sync: true,
  reversed: false,
  scale: "page-width",
  precision: "sentence" as PdfPrecision,
  targetLang: defaultTarget,
};
function pdfLayout(id: string) {
  try {
    const value = JSON.parse(
      localStorage.getItem(`scholar.pdf-layout.${id}`) ?? "null",
    );
    return value &&
      ["original", "translated", "horizontal", "vertical"].includes(value.mode)
      ? ({ ...defaultPdfLayout, ...value } as typeof defaultPdfLayout)
      : defaultPdfLayout;
  } catch {
    return defaultPdfLayout;
  }
}
interface Props {
  onDiscover: (topic: string, web: boolean) => void;
  onModelSettings: () => void;
  onLocalSettings: () => void;
  onAiDirty: (dirty: boolean) => void;
  onOpenAi: () => void;
  canLeaveAi: () => Promise<boolean>;
  notesOpen: boolean;
  onToggleNotes: () => void;
  paper: Paper;
  notes: Note[];
  targetPage: number | null;
  onNotes: (notes: Note[]) => void;
  onEdit: (note: Note) => void;
  onRemoveAnnotation: (note: Note) => Promise<void>;
  onError: (e: unknown) => void;
  onBack: () => void;
  onPage: (page: number) => void;
  onReading: (data: Reading) => void;
}
const colors: Record<string, string> = {
  yellow: "#f3d04e",
  blue: "#78b6f0",
  green: "#81c7a5",
  purple: "#b5a0e3",
};
export function Reader({
  onDiscover,
  onModelSettings,
  onLocalSettings,
  onAiDirty,
  onOpenAi,
  canLeaveAi,
  notesOpen,
  onToggleNotes,
  paper,
  notes,
  targetPage,
  onNotes,
  onEdit,
  onRemoveAnnotation,
  onError,
  onBack,
  onPage,
  onReading,
}: Props) {
  const container = useRef<HTMLDivElement>(null),
    viewerEl = useRef<HTMLDivElement>(null);
  const instance = useRef<{
    viewer: PDFViewer;
    link: PDFLinkService;
    bus: EventBus;
    doc: PDFDocumentProxy;
  } | null>(null);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const callbacks = useRef({ onEdit, onError, onNotes, onPage, onReading });
  callbacks.current = { onEdit, onError, onNotes, onPage, onReading };
  const targetRef = useRef(targetPage);
  targetRef.current = targetPage;
  const [status, setStatus] = useState("读取本地 PDF…"),
    [page, setPage] = useState(1),
    [count, setCount] = useState(0),
    [outline, setOutline] = useState<Outline[]>([]),
    [left, setLeft] = useState(() => sidebarPreference("outline")),
    [query, setQuery] = useState(""),
    [matches, setMatches] = useState(""),
    [tab, setTab] = useState<"outline" | "pages">("outline"),
    [selection, setSelection] = useState<
      Omit<Note, "id" | "revision" | "created" | "updated" | "deleted">[]
    >([]),
    [password, setPassword] = useState(""),
    [needPassword, setNeedPassword] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [removingAnnotation, setRemovingAnnotation] = useState(false);
  const selectedAnnotations = notes.filter(
    (note) =>
      !note.deleted &&
      note.paper_id === paper.id &&
      selection.some(
        (draft) =>
          draft.page === note.page &&
          draft.quads.some((quad) =>
            note.quads.some((mark) => overlapsSelectedText(quad, mark)),
          ),
      ),
  );
  const annotationName = (note: Note) =>
    note.body.trim() ? "批注" : note.color === "underline" ? "下划线" : "高亮";
  const removeAnnotation = async (note: Note) => {
    setRemovingAnnotation(true);
    try {
      await onRemoveAnnotation(note);
    } catch (error) {
      onError(error);
    } finally {
      setRemovingAnnotation(false);
    }
  };
  const [findReady, setFindReady] = useState(false);
  const [findState, setFindState] = useState(0);
  const [findTotal, setFindTotal] = useState(0);
  const [composing, setComposing] = useState(false);
  const searchRef = useRef({ query, open: findOpen });
  searchRef.current = { query, open: findOpen };
  const findInput = useRef<HTMLInputElement>(null);
  const [zoom, setZoom] = useState("auto");
  const leftBeforeAi = useRef<boolean | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [bilingual, setBilingual] = useState(false);
  const [dual, setDual] = useState(false);
  const [generateAfterTranslation, setGenerateAfterTranslation] =
    useState(false);
  const [layout, setLayout] = useState(() => pdfLayout(paper.id));
  const [catalog, setCatalog] = useState<LocalCatalog | null>(null);
  const [progressInfo, setProgressInfo] = useState<LayoutProgress | null>(null);
  const [languages, setLanguages] = useState<TranslationLanguage[]>([]);
  const refreshLanguages = () =>
    invoke<TranslationLanguage[]>("translation_languages")
      .then(setLanguages)
      .catch(() => {});
  useEffect(() => {
    if (!dual) return;
    let current = true;
    const refresh = () => {
      void refreshLanguages();
      void localModels()
        .then((data) => {
          if (current) setCatalog(data);
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("scholar:model-settings", refresh);
    const sub = listen("scholar:model-finished", refresh);
    return () => {
      current = false;
      window.removeEventListener("scholar:model-settings", refresh);
      void sub.then((stop) => stop()).catch(() => {});
    };
  }, [dual]);
  const targetLanguage = languages.find(
    ({ code }) => code === layout.targetLang,
  );
  const extraLanguage = layout.targetLang !== defaultTarget;
  const needsLanguage = targetLanguage?.installed === false;
  const [artifact, setArtifact] = useState<PdfArtifact | null>(null);
  const [chosenPdfAnchor, setChosenPdfAnchor] = useState<PdfAnchor | null>(
    null,
  );
  const [proof, setProof] = useState<PdfAnchor | null>(null);
  const [editingPdfAnchor, setEditingPdfAnchor] = useState<PdfAnchor | null>(
    null,
  );
  const languagePack = catalog?.models.find(
    (m) => m.code === layout.targetLang,
  );
  const missingLayout = languagePack?.runtime === false;
  const currentLayout =
    artifact?.paged_alignment &&
    (extraLanguage || artifact.layout_model === "Firefox");
  const retryLayout =
    currentLayout && !!artifact?.incomplete && !artifact.manual_revision;
  const [advancedJob, setAdvancedJob] = useState<string | null>(null);
  useEffect(() => {
    if (!advancedJob) return;
    let alive = true;
    const subscription = listen<LayoutProgress>(
      "scholar:layout-progress",
      ({ payload }) => {
        if (!alive || payload.job !== advancedJob) return;
        setProgressInfo(payload);
        setArtifactStatus(layoutStatus(payload));
      },
    );
    return () => {
      alive = false;
      void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [advancedJob]);
  const paired =
    dual &&
    !!artifact &&
    (layout.mode === "horizontal" || layout.mode === "vertical");
  const translatedOnly = dual && !!artifact && layout.mode === "translated";
  const alignmentPages = useMemo(
    () => new Map<number, PdfAnchor[] | null>(),
    [paper.id, artifact?.revision],
  );
  const alignmentRevision = useRef(artifact?.revision);
  alignmentRevision.current = artifact?.revision;
  const [alignmentReport, setAlignmentReport] = useState<{
    revision: string;
    ready: boolean;
  } | null>(null);
  const anchorsForPage = (index: number) => {
    if (!artifact?.paged_alignment) return artifact?.anchors ?? [];
    if (!Number.isInteger(index) || index < 0 || index >= artifact.pages)
      return [];
    if (!alignmentPages.has(index)) {
      alignmentPages.set(index, null);
      const revision = artifact.revision;
      const report = (ready: boolean) => {
        if (alignmentRevision.current !== revision) return;
        setAlignmentReport((previous) =>
          previous?.revision === revision && previous.ready === ready
            ? previous
            : { revision, ready },
        );
      };
      void invoke<PdfAnchor[]>("pdf_alignment_page", {
        id: paper.id,
        revision,
        page: index,
      }).then(
        (anchors) => {
          alignmentPages.set(index, anchors);
          report(true);
        },
        () => {
          alignmentPages.set(index, []);
          report(false);
        },
      );
    }
    return alignmentPages.get(index) ?? [];
  };
  const prefetchAlignment = (index: number) => {
    anchorsForPage(index);
    anchorsForPage(index + 1);
    anchorsForPage(index - 1);
  };
  const prefetchAlignmentRef = useRef(prefetchAlignment);
  prefetchAlignmentRef.current = prefetchAlignment;
  useEffect(() => {
    if (paired || translatedOnly) prefetchAlignmentRef.current(page - 1);
  }, [paired, translatedOnly, artifact?.revision, page]);
  const [artifactStatus, setArtifactStatus] = useState("");
  const [buildingPdf, setBuildingPdf] = useState(false);
  const translationPdf = useRef<PdfNavigation>(null);
  const sourceHover = useRef<string | null>(null);
  const pdfLink = useRef<PdfAnchor | null>(null);
  const pinnedPdfLink = useRef(false);
  const pdfStage = useRef<HTMLDivElement>(null);
  const [selectionPosition, setSelectionPosition] = useState({
    x: 0,
    y: 0,
    below: false,
  });
  const dualState = useRef({ dual, layout });
  dualState.current = { dual, layout };
  const dualBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    try {
      localStorage.setItem(
        `scholar.pdf-layout.${paper.id}`,
        JSON.stringify(layout),
      );
    } catch {
      /* Browser storage can be unavailable. */
    }
  }, [layout, paper.id]);
  useEffect(
    () => () => {
      if (artifact)
        void invoke("close_document", { token: artifact.token }).catch(
          () => {},
        );
    },
    [artifact],
  );
  const bilingualNavigation = useRef<BilingualNavigation>(null);
  const pdfSyncTarget = useRef<number | null>(null);
  const [assistantMode, setAssistantMode] = useState<"translate" | "question">(
    "translate",
  );
  const [questionDraft, setQuestionDraft] = useState<QuestionDraft | null>(
    null,
  );
  const [questionBusy, setQuestionBusy] = useState(false);
  const [aiDraft, setAiDraft] = useState<AiDraft | null>(null);
  const [blockIndex, setBlockIndex] = useState<BlockIndex>({
    complete: false,
    parser_version: "",
    blocks: [],
  });
  const [translationLinks, setTranslationLinks] = useState<TranslationLink[]>(
    [],
  );
  const linksRef = useRef(translationLinks);
  linksRef.current = translationLinks;
  const linksByPage = useMemo(
    () => groupByPage(translationLinks),
    [translationLinks],
  );
  const blocksByPage = useMemo(
    () => groupByPage(blockIndex.blocks),
    [blockIndex.blocks],
  );
  const [translationFocus, setTranslationFocus] =
    useState<TranslationFocus | null>(null);
  const [mappingStatus, setMappingStatus] = useState("");
  const [mappingHint, setMappingHint] = useState("");
  const [ocrStatus, setOcrStatus] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const ocrWork = useRef(false);
  const [mappingChoices, setMappingChoices] = useState<TranslationLink[]>([]);
  const preparingMapping = useRef(false);
  const mappingWork = useRef<Promise<void> | null>(null);
  const mappingAlive = useRef(true);
  const mappingGeneration = useRef(0);
  const paragraphSelection = paragraphForSelection(
    blockIndex.blocks,
    selection,
  );
  const reloadMappings = async () => {
    const generation = ++mappingGeneration.current;
    const [index, links] = await Promise.all([
      invoke<BlockIndex>("document_blocks", { paperId: paper.id }),
      invoke<TranslationLink[]>("translation_links", {
        paperId: paper.id,
        pageIndex: null,
      }),
    ]);
    if (mappingAlive.current && generation === mappingGeneration.current) {
      setBlockIndex(index);
      setTranslationLinks(links);
      if (index.complete)
        setMappingStatus(
          index.blocks.length
            ? `${index.blocks.length} 个原文块 · 双向定位已就绪`
            : "未提取到段落文字，扫描件需要 OCR",
        );
    }
    return { index, links };
  };
  const prepareMapping = (force = false): Promise<void> => {
    if (mappingWork.current) return mappingWork.current;
    const work = (async () => {
      preparingMapping.current = true;
      setMappingStatus("正在本地核对段落位置…");
      try {
        const { index } = await reloadMappings();
        if (!index.complete || force) {
          await invoke("parse_paper", { id: paper.id });
          const current = await reloadMappings();
          if (!current.index.complete && mappingAlive.current)
            setMappingStatus(
              "解析器未提供完整段落坐标，请更新或重试；已有译文仍可阅读",
            );
        }
      } catch (error) {
        if (mappingAlive.current) setMappingStatus(`段落定位未就绪：${error}`);
      } finally {
        preparingMapping.current = false;
      }
    })();
    mappingWork.current = work;
    void work.finally(() => {
      if (mappingWork.current === work) mappingWork.current = null;
    });
    return work;
  };
  useEffect(() => {
    mappingAlive.current = true;
    let unlisten: (() => void) | undefined;
    void reloadMappings()
      .then(({ index, links }) => {
        if (mappingAlive.current && !index.complete && links.length)
          void prepareMapping();
      })
      .catch(() => {});
    void listen<{ id: string; state: string }>("scholar:job", ({ payload }) => {
      if (payload.id === paper.id && payload.state === "succeeded")
        void reloadMappings().catch(() => {});
    }).then((stop) => {
      if (mappingAlive.current) unlisten = stop;
      else stop();
    });
    return () => {
      mappingAlive.current = false;
      unlisten?.();
    };
  }, [paper.id]);
  useEffect(() => {
    if (bilingual || (aiOpen && assistantMode === "translate"))
      void prepareMapping();
  }, [bilingual, aiOpen, assistantMode, paper.id]);
  const evidence = useRef<AiSource[]>([]);
  const passwordFn = useRef<((p: string) => void) | null>(null);
  const readingRef = useRef<Reading | null>(null);
  const paint = (withAnnotations = true) => {
    const item = instance.current;
    if (!item || !viewerEl.current) return;
    if (withAnnotations) {
      viewerEl.current
        .querySelectorAll(".scholar-annotation-layer")
        .forEach((el) => el.remove());
      for (const note of notesRef.current.filter((n) => !n.deleted)) {
        const pv = item.viewer.getPageView(note.page);
        if (!pv?.div?.isConnected || !pv.viewport) continue;
        let layer = (pv.div as HTMLDivElement).querySelector<HTMLDivElement>(
          ".scholar-annotation-layer",
        );
        if (!layer) {
          layer = document.createElement("div");
          layer.className = "scholar-annotation-layer";
          pv.div.append(layer);
        }
        const rectangles = mergeTextRects(
          note.quads.map((quad) =>
            normalizeRect(
              pv.viewport.convertToViewportPoint(quad[0], quad[1]),
              pv.viewport.convertToViewportPoint(quad[2], quad[3]),
            ),
          ),
        );
        for (const r of rectangles) {
          const mark = document.createElement("span");
          const underlined = note.color === "underline";
          mark.className = underlined
            ? "pdf-highlight pdf-underline"
            : "pdf-highlight";
          mark.dataset.noteId = note.id;
          if (underlined) {
            const edge = ["bottom", "left", "top", "right"][
              (((pv.viewport.rotation % 360) + 360) % 360) / 90
            ];
            mark.style.setProperty(`border-${edge}`, "1.5px solid #416b88");
          }
          Object.assign(mark.style, {
            left: `${r[0]}px`,
            top: `${r[1]}px`,
            width: `${r[2] - r[0]}px`,
            height: `${r[3] - r[1]}px`,
            backgroundColor: underlined
              ? "transparent"
              : `${colors[note.color] ?? colors.yellow}66`,
          });
          layer.append(mark);
        }
      }
    }
    viewerEl.current
      .querySelectorAll(".scholar-evidence-layer")
      .forEach((el) => el.remove());
    for (const source of evidence.current) {
      const pv = item.viewer.getPageView(source.page);
      if (pv?.div?.isConnected && pv.viewport) {
        let layer = pv.div.querySelector(".scholar-evidence-layer");
        if (!layer) {
          layer = document.createElement("div");
          layer.className = "scholar-evidence-layer";
          pv.div.append(layer);
        }
        for (const quad of source.quads) {
          const r = normalizeRect(
            pv.viewport.convertToViewportPoint(quad[0], quad[1]),
            pv.viewport.convertToViewportPoint(quad[2], quad[3]),
          );
          const mark = document.createElement("span");
          mark.className =
            pdfLink.current?.id === source.id
              ? "evidence-mark pdf-link-mark"
              : "evidence-mark";
          Object.assign(mark.style, {
            left: `${r[0]}px`,
            top: `${r[1]}px`,
            width: `${r[2] - r[0]}px`,
            height: `${r[3] - r[1]}px`,
          });
          layer.append(mark);
        }
      }
    }
  };
  const paintRef = useRef(paint);
  paintRef.current = paint;
  useEffect(() => {
    paintRef.current();
  }, [notes]);
  useEffect(() => {
    let disposed = false;
    let loading:
      | ReturnType<(typeof import("pdfjs-dist"))["getDocument"]>
      | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resize: ResizeObserver | undefined;
    let documentToken: string | undefined;
    setStatus("读取本地 PDF…");
    setFindReady(false);
    setOutline([]);
    setCount(0);
    setNeedPassword(false);
    setSelection([]);
    const flush = () => {
      if (readingRef.current)
        void invoke("save_reading", {
          id: paper.id,
          data: readingRef.current,
        }).catch((e) => callbacks.current.onError(`阅读位置保存失败：${e}`));
    };
    (async () => {
      const opened = await invoke<{
        document_token: string;
        annotations: Note[];
        reading: Reading | null;
      }>("open_paper", { id: paper.id });
      documentToken = opened.document_token;
      if (disposed) {
        void invoke("close_document", { token: documentToken });
        return;
      }
      if (disposed) return;
      callbacks.current.onNotes(opened.annotations);
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const mod = await import("pdfjs-dist/legacy/web/pdf_viewer.mjs");
      if (disposed || !container.current || !viewerEl.current) return;
      const bus = new mod.EventBus();
      const link = new mod.PDFLinkService({ eventBus: bus });
      link.externalLinkEnabled = false;
      const find = new mod.PDFFindController({
        eventBus: bus,
        linkService: link,
      });
      const viewer = new mod.PDFViewer({
        container: container.current,
        viewer: viewerEl.current,
        eventBus: bus,
        linkService: link,
        findController: find,
        annotationMode: pdfjs.AnnotationMode.ENABLE,
        textLayerMode: 1,
        maxCanvasPixels: 16 * 1024 * 1024,
      });
      link.setViewer(viewer);
      const assets = new URL("/pdfjs/", location.href).href;
      loading = pdfjs.getDocument({
        url: convertFileSrc(opened.document_token, "scholar-pdf"),
        cMapUrl: assets + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: assets + "standard_fonts/",
        wasmUrl: assets + "wasm/",
        enableXfa: false,
      });
      loading.onProgress = ({
        loaded,
        total,
      }: {
        loaded: number;
        total: number;
      }) => {
        if (!disposed)
          setStatus(
            total > 0
              ? `读取 PDF · ${Math.min(100, Math.floor((loaded / total) * 100))}%`
              : "读取本地 PDF…",
          );
      };
      loading.onPassword = (update: (p: string) => void, reason: number) => {
        passwordFn.current = update;
        if (!disposed) {
          setNeedPassword(true);
          setStatus(reason === 2 ? "密码不正确，请重试" : "请输入 PDF 密码");
        }
      };
      const doc = await loading.promise;
      if (disposed) {
        await loading.destroy();
        return;
      }
      instance.current = { viewer, link, bus, doc };
      setCount(doc.numPages);
      void invoke("set_page_count", {
        id: paper.id,
        pages: doc.numPages,
      }).catch(callbacks.current.onError);
      bus.on("pagesinit", () => {
        // PDFViewer attaches its find controller after the first render.
        // Queue after that continuation so a query entered during loading survives.
        void viewer.onePageRendered?.then(() => {
          setTimeout(() => {
            if (!disposed) setFindReady(true);
          }, 0);
        });
        viewer.currentScaleValue = opened.reading?.scale ?? "auto";
        setZoom(opened.reading?.scale ?? "auto");
        viewer.pagesRotation = opened.reading?.rotation ?? 0;
        if (opened.reading) {
          viewer.scrollPageIntoView({
            pageNumber: Math.min(
              doc.numPages,
              Math.max(1, opened.reading.pageNumber),
            ),
            destArray: [
              null,
              { name: "XYZ" },
              opened.reading.left,
              opened.reading.top,
              null,
            ],
            ignoreDestinationZoom: true,
          });
        }
        if (targetRef.current !== null)
          viewer.currentPageNumber = Math.min(
            doc.numPages,
            Math.max(1, targetRef.current + 1),
          );
        callbacks.current.onPage(viewer.currentPageNumber - 1);
        setStatus("");
      });
      bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
        const { dual, layout } = dualState.current;
        if (
          dual &&
          (layout.mode === "translated" ||
            (layout.mode !== "original" && layout.driver === "translated"))
        )
          return;
        setPage(pageNumber);
        callbacks.current.onPage(pageNumber - 1);
      });
      bus.on("pagerendered", () => paintRef.current());
      bus.on("scalechanging", () => {
        setZoom(viewer.currentScaleValue);
        requestAnimationFrame(() => paintRef.current());
      });
      let lastPairScrollTop: number | undefined;
      bus.on(
        "updateviewarea",
        ({
          location: loc,
        }: {
          location: { pageNumber: number; left: number; top: number };
        }) => {
          readingRef.current = {
            ...loc,
            scale: viewer.currentScaleValue,
            rotation: viewer.pagesRotation,
          };
          callbacks.current.onReading(readingRef.current);
          const scroller = container.current;
          const scrollTop = scroller?.scrollTop;
          const moved = scrollTop !== lastPairScrollTop;
          lastPairScrollTop = scrollTop;
          const target = pdfSyncTarget.current;
          const { dual, layout } = dualState.current;
          if (
            dual &&
            (layout.mode === "horizontal" || layout.mode === "vertical")
          )
            prefetchAlignmentRef.current(loc.pageNumber - 1);
          if (
            dual &&
            layout.sync &&
            layout.mode !== "original" &&
            layout.mode !== "translated" &&
            translationPdf.current &&
            scroller &&
            moved &&
            (target === null || Math.abs(scroller.scrollTop - target) >= 2)
          ) {
            pdfSyncTarget.current = null;
            const sourcePage = viewer.getPageView(loc.pageNumber - 1)?.div;
            if (sourcePage) {
              if (layout.driver === "translated") {
                setPage(loc.pageNumber);
                callbacks.current.onPage(loc.pageNumber - 1);
              }
              const offset =
                scroller.getBoundingClientRect().top -
                sourcePage.getBoundingClientRect().top;
              // PDF.js already coalesces scroll events per animation frame.
              // Each pane ignores its own programmatic scroll destination.
              translationPdf.current.follow(
                loc.pageNumber - 1,
                Math.max(
                  0,
                  Math.min(1, offset / Math.max(1, sourcePage.offsetHeight)),
                ),
              );
            }
          }
          if (
            bilingualNavigation.current &&
            scroller &&
            (target === null || Math.abs(scroller.scrollTop - target) >= 2)
          ) {
            pdfSyncTarget.current = null;
            const page = viewer.getPageView(loc.pageNumber - 1)?.div;
            if (page) {
              const offset =
                scroller.getBoundingClientRect().top -
                page.getBoundingClientRect().top;
              bilingualNavigation.current.follow(
                loc.pageNumber - 1,
                Math.max(
                  0,
                  Math.min(1, offset / Math.max(1, page.offsetHeight)),
                ),
              );
            }
          }
          clearTimeout(timer);
          timer = setTimeout(flush, 600);
        },
      );
      bus.on(
        "updatefindmatchescount",
        ({
          matchesCount,
        }: {
          matchesCount: { current: number; total: number };
        }) => {
          if (!searchRef.current.open || !searchRef.current.query.trim())
            return;
          setMatches(`${matchesCount.current} / ${matchesCount.total}`);
          setFindTotal(matchesCount.total);
        },
      );
      bus.on(
        "updatefindcontrolstate",
        ({
          state,
          rawQuery,
          matchesCount,
        }: {
          state: number;
          rawQuery: string | null;
          matchesCount: { current: number; total: number };
        }) => {
          if (
            !searchRef.current.open ||
            rawQuery !== searchRef.current.query.trim()
          )
            return;
          setFindState(state);
          setFindTotal(matchesCount.total);
          setMatches(`${matchesCount.current} / ${matchesCount.total}`);
        },
      );
      link.setDocument(doc);
      viewer.setDocument(doc);
      resize = new ResizeObserver(() => {
        if (
          viewer.currentScaleValue === "page-width" ||
          viewer.currentScaleValue === "page-fit" ||
          viewer.currentScaleValue === "auto"
        )
          viewer.currentScaleValue = viewer.currentScaleValue;
      });
      resize.observe(container.current);
      const items = await doc.getOutline();
      if (!disposed) setOutline((items ?? []) as Outline[]);
      const labels = await doc.getPageLabels();
      if (labels && !disposed) viewer.setPageLabels(labels);
    })().catch((e) => {
      if (!disposed) {
        setStatus(
          `PDF 无法打开：${e instanceof Error ? e.message : String(e)}`,
        );
        callbacks.current.onError(e);
      }
    });
    const onBlur = () => flush();
    window.addEventListener("blur", onBlur);
    return () => {
      disposed = true;
      clearTimeout(timer);
      flush();
      window.removeEventListener("blur", onBlur);
      resize?.disconnect();
      const item = instance.current;
      instance.current = null;
      if (item) {
        item.viewer.setDocument(null!);
        item.link.setDocument(null!);
      }
      void loading?.destroy();
      if (documentToken)
        void invoke("close_document", { token: documentToken }).catch(() => {});
      readingRef.current = null;
    };
  }, [paper.id]);
  useEffect(() => {
    if (
      targetPage !== null &&
      instance.current &&
      instance.current.viewer.pagesCount > 0
    )
      instance.current.viewer.currentPageNumber = Math.max(
        1,
        Math.min(count, targetPage + 1),
      );
  }, [targetPage, count]);
  const select = (keepLink = false) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (!viewerEl.current?.contains(range.commonAncestorContainer)) return;
    const quote = sel.toString().trim();
    if (!quote) return;
    const item = instance.current;
    if (!item) return;
    const groups: typeof selection = [];
    const rects = range.getClientRects();
    for (const element of viewerEl.current.querySelectorAll<HTMLElement>(
      ".page",
    )) {
      const pn = Number(element.dataset.pageNumber) - 1,
        pv = item.viewer.getPageView(pn);
      const textLayer = element.querySelector(".textLayer");
      if (!pv?.viewport || !textLayer || !range.intersectsNode(textLayer))
        continue;
      const pageRange = document.createRange();
      pageRange.selectNodeContents(textLayer);
      const clippedRange = range.cloneRange();
      if (range.compareBoundaryPoints(Range.START_TO_START, pageRange) < 0)
        clippedRange.setStart(pageRange.startContainer, pageRange.startOffset);
      if (range.compareBoundaryPoints(Range.END_TO_END, pageRange) > 0)
        clippedRange.setEnd(pageRange.endContainer, pageRange.endOffset);
      const pageQuote = clippedRange.toString().trim();
      if (!pageQuote) continue;
      const box = element.getBoundingClientRect();
      const quads = [];
      for (const rect of rects) {
        const clipped = intersectRect(
          [rect.left, rect.top, rect.right, rect.bottom],
          [box.left, box.top, box.right, box.bottom],
        );
        if (clipped) {
          const a = pv.viewport.convertToPdfPoint(
              clipped[0] - box.left,
              clipped[1] - box.top,
            ),
            b = pv.viewport.convertToPdfPoint(
              clipped[2] - box.left,
              clipped[3] - box.top,
            );
          quads.push(normalizeRect(a, b));
        }
      }
      if (quads.length)
        groups.push({
          paper_id: paper.id,
          page: pn,
          quads,
          quote: pageQuote,
          body: "",
          color: "yellow",
        });
    }
    if (bilingual) {
      const links = cachedSelection(groups, blocksByPage, linksByPage);
      setMappingChoices([]);
      bilingualNavigation.current?.reveal(links);
      onBilingualHighlight(links);
    } else if (!keepLink) {
      evidence.current = [];
      paintRef.current();
    }
    const stage = pdfStage.current?.getBoundingClientRect();
    const tail = [...rects]
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .at(-1);
    if (stage && tail) {
      const below = tail.top - stage.top < 62;
      setSelectionPosition({
        x: (tail.left + tail.right) / 2 - stage.left,
        y: (below ? tail.bottom : tail.top) - stage.top,
        below,
      });
    }
    setSelection(groups);
  };
  const openAssistant = () => {
    setDual(false);
    setBilingual(false);
    if (!aiOpen) {
      leftBeforeAi.current = left;
      setLeft(false);
    }
    setAiOpen(true);
    onOpenAi();
  };
  const closeAssistant = () => {
    setAiOpen(false);
    setAiDraft(null);
    setTranslationFocus(null);
    setMappingChoices([]);
    evidence.current = [];
    paintRef.current();
    if (leftBeforeAi.current !== null) {
      setLeft(leftBeforeAi.current);
      leftBeforeAi.current = null;
    }
  };
  const closeFind = () => {
    setFindOpen(false);
    setQuery("");
    setMatches("");
    setFindTotal(0);
    searchRef.current = { query: "", open: false };
    instance.current?.bus.dispatch("findbarclose", { source: window });
  };
  useEffect(() => {
    const menus = () =>
      document.querySelectorAll<HTMLDetailsElement>(
        ".reader-more[open],.selection-colors[open],.assistant-menu[open]",
      );
    const outside = (event: PointerEvent) =>
      menus().forEach((menu) => {
        if (!menu.contains(event.target as Node)) menu.open = false;
      });
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape")
        menus().forEach((menu) => (menu.open = false));
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        if (document.querySelector('[role="dialog"], dialog[open]')) return;
        event.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInput.current?.focus();
          findInput.current?.select();
        });
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (findOpen) findInput.current?.focus();
  }, [findOpen]);
  useEffect(() => {
    if (!findOpen || !findReady || composing) return;
    setFindTotal(0);
    setMatches("");
    setFindState(query.trim() ? 3 : 0);
    instance.current?.bus.dispatch("find", {
      source: window,
      type: "",
      query: query.trim(),
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: false,
    });
  }, [query, findOpen, findReady, composing]);
  const requestAi = (kind: AiKind) => {
    setAssistantMode("translate");
    const sources = selection.map((s) => ({
      id: "",
      page: s.page,
      quads: s.quads,
      quote: s.quote,
    }));
    if (!sources.length) return;
    if (
      sources.reduce((n, s) => n + [...s.quote].length, 0) > 6000 ||
      sources.length > 6
    ) {
      onError("请缩小选段：一次至多 6000 字符、6 页。");
      return;
    }
    setAiDraft({ kind, sources, nonce: crypto.randomUUID() });
    openAssistant();
    setSelection([]);
    window.getSelection()?.removeAllRanges();
  };
  const locateEvidence = (source: AiSource) => {
    evidence.current = [source];
    const item = instance.current;
    if (item) {
      const view = item.viewer.getPageView(source.page);
      const box = container.current;
      const region =
        view?.viewport && pdfRegionBounds(source.quads, view.viewport);
      if (region && view.div.isConnected && box?.clientHeight) {
        revealPdfRegion(box, view.div, region, true);
      } else {
        item.viewer.currentPageNumber = source.page + 1;
      }
      if (bilingualNavigation.current && container.current)
        pdfSyncTarget.current = container.current.scrollTop;
      requestAnimationFrame(() => paintRef.current(false));
    }
  };
  const translationJump = useRef(0);
  const locateTranslation = async (recordId: string, sourceId: string) => {
    const jump = ++translationJump.current;
    let link = linksRef.current.find(
      (link) => link.record_id === recordId && link.source_id === sourceId,
    );
    if (!link) {
      const mapping = await reloadMappings().catch(() => null);
      if (!mappingAlive.current || jump !== translationJump.current) return;
      link = mapping?.links.find(
        (item) => item.record_id === recordId && item.source_id === sourceId,
      );
      if (!link) {
        setMappingHint("这段译文暂无对应原文。");
        return;
      }
    }
    if (link.confidence === "low") {
      evidence.current = [];
      if (instance.current)
        instance.current.viewer.currentPageNumber = link.page_index + 1;
      paintRef.current();
      setMappingHint(`第 ${link.page_index + 1} 页`);
      return;
    }
    setMappingHint(link.confidence === "range" ? link.reason : "");
    locateEvidence({
      id: link.source_id,
      page: link.page_index,
      quads: link.quads,
      quote: link.original,
    });
  };
  const showTranslation = (link: TranslationLink) => {
    if (bilingual) {
      bilingualNavigation.current?.reveal([link]);
      onBilingualHighlight([link]);
      setMappingChoices([]);
      return;
    }
    setAssistantMode("translate");
    setAiDraft(null);
    setTranslationFocus({
      recordId: link.record_id,
      sourceId: link.source_id,
      nonce: crypto.randomUUID(),
    });
    setMappingChoices([]);
    openAssistant();
  };
  const onBilingualHighlight = (links: TranslationLink[]) => {
    if (container.current) pdfSyncTarget.current = container.current.scrollTop;
    evidence.current = links
      .filter((link) => link.confidence !== "low")
      .map((link) => ({
        id: link.source_id,
        page: link.page_index,
        quads: link.quads,
        quote: link.original,
      }));
    setMappingHint(
      links.find((link) => link.confidence !== "high")?.reason ?? "",
    );
    paintRef.current();
  };
  const onBilingualLocate = (link: TranslationLink) => {
    window.getSelection()?.removeAllRanges();
    setSelection([]);
    onBilingualHighlight([link]);
    if (evidence.current[0]) locateEvidence(evidence.current[0]);
    else if (instance.current && container.current) {
      instance.current.viewer.currentPageNumber = link.page_index + 1;
      pdfSyncTarget.current = container.current.scrollTop;
    }
  };
  const followBilingualPage = (index: number, fraction: number) => {
    const scroller = container.current;
    const target = instance.current?.viewer.getPageView(index)?.div;
    if (!scroller || !target) return;
    const offset =
      target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += offset + fraction * target.offsetHeight;
    pdfSyncTarget.current = scroller.scrollTop;
  };
  const loadPdf = async (
    generate: boolean,
    reveal = false,
    advanced = false,
    targetLang = layout.targetLang,
  ) => {
    const job = advanced ? crypto.randomUUID() : null;
    if (job) setAdvancedJob(job);
    setBuildingPdf(true);
    const allowDownload =
      advanced &&
      languages.some(
        ({ code, installed }) => code === targetLang && !installed,
      );
    setProgressInfo(null);
    setArtifactStatus(
      allowDownload
        ? "正在下载语言包，完成后将自动排版…"
        : job
          ? "正在加载离线翻译语言包…"
          : "",
    );
    try {
      if (generate && !advanced) await prepareMapping();
      const result = job
        ? await invoke<PdfArtifact | null>("advanced_translated_pdf", {
            id: paper.id,
            job,
            targetLang,
            allowDownload,
          })
        : await invoke<PdfArtifact | null>("translated_pdf", {
            id: paper.id,
            generate,
            targetLang,
          });
      if (!mappingAlive.current) {
        if (result)
          void invoke("close_document", { token: result.token }).catch(
            () => {},
          );
        return;
      }
      if (result) {
        setArtifact(result);
        setArtifactStatus("");
        if (reveal) {
          setGenerateAfterTranslation(false);
          setBilingual(false);
          setDual(true);
          setLayout((previous) => ({
            ...previous,
            mode: previous.mode === "vertical" ? "vertical" : "horizontal",
          }));
        }
      } else if (!advanced) {
        setArtifact(null);
        setArtifactStatus("");
      }
    } catch (error) {
      if (mappingAlive.current) setArtifactStatus(String(error));
      if (reveal && !advanced) throw error;
    } finally {
      if (mappingAlive.current) {
        if (job) {
          setAdvancedJob(null);
          setProgressInfo(null);
          void refreshLanguages();
        }
        setBuildingPdf(false);
      }
    }
  };
  const highlightPdf = (
    anchor: PdfAnchor | null,
    reveal: boolean,
    from: "source" | "target",
  ) => {
    if (!reveal && pinnedPdfLink.current) return;
    pinnedPdfLink.current = reveal && !!anchor;
    if (reveal) {
      const parent =
        anchor &&
        anchorsForPage(anchor.page).find(
          (item) =>
            item.id === anchor.id || anchor.id.startsWith(`${item.id}:s`),
        );
      setChosenPdfAnchor(parent ?? null);
    }
    pdfLink.current = anchor;
    const source =
      anchor && (reveal || from === "target")
        ? { id: anchor.id, page: anchor.page, quads: anchor.source, quote: "" }
        : null;
    if (reveal && source && from === "target" && layout.mode !== "translated") {
      evidence.current = [source];
      const page = instance.current?.viewer.getPageView(source.page);
      const box = container.current;
      if (page?.viewport && box) {
        const region = pdfRegionBounds(source.quads, page.viewport);
        if (region) revealPdfRegion(box, page.div, region);
      }
      paintRef.current(false);
    } else if (
      evidence.current[0]?.id !== source?.id ||
      (!source && evidence.current.length)
    ) {
      evidence.current = source ? [source] : [];
      paintRef.current(false);
    }
    if (reveal && container.current)
      pdfSyncTarget.current = container.current.scrollTop;
    translationPdf.current?.highlight(
      reveal || from === "source" ? anchor : null,
      reveal && from === "source",
    );
  };
  const matchSourcePdf = (
    target: EventTarget | null,
    points: number[][],
    selectedText?: string,
  ) => {
    const element =
      target instanceof Element
        ? target.closest<HTMLElement>(".page[data-page-number]")
        : null;
    if (!artifact || !element) return null;
    const number = Number(element.dataset.pageNumber) - 1;
    const view = instance.current?.viewer.getPageView(number);
    const bounds = element.getBoundingClientRect();
    return view?.viewport
      ? hitPdfAnchor(
          anchorsForPage(number),
          number,
          points.map(([x, y]) =>
            view.viewport.convertToPdfPoint(x - bounds.left, y - bounds.top),
          ),
          "source",
          artifact.advanced ? "paragraph" : layout.precision,
          selectedText,
        )
      : null;
  };
  useEffect(() => {
    sourceHover.current = null;
    setChosenPdfAnchor(null);
    if (pdfLink.current) highlightPdf(null, true, "source");
  }, [paired, artifact?.token, layout.precision]);
  const undoPdfRevision = async () => {
    if (!artifact?.manual_revision) return;
    setBuildingPdf(true);
    setArtifactStatus("");
    try {
      const restored = await invoke<PdfArtifact>("undo_pdf_revision", {
        id: paper.id,
        revision: artifact.revision,
      });
      if (mappingAlive.current) {
        setArtifact(restored);
        setArtifactStatus("已撤销上一处译文修订。");
      } else {
        void invoke("close_document", { token: restored.token }).catch(
          () => {},
        );
      }
    } catch (error) {
      if (mappingAlive.current) setArtifactStatus(String(error));
    } finally {
      if (mappingAlive.current) setBuildingPdf(false);
    }
  };
  const activateSourceSelection = (selection: Selection, range: Range) => {
    const node = range.startContainer;
    const anchor = paired
      ? matchSourcePdf(
          node instanceof Element ? node : node.parentElement,
          pdfSelectionPoints(range),
          selection.toString(),
        )
      : null;
    if (paired) highlightPdf(anchor, true, "source");
    select(!!anchor);
  };
  const sourceInput = useTouchPdfSelection(viewerEl, activateSourceSelection);
  const focusSelection = () => {
    const active = pdfLink.current;
    const parent =
      active &&
      anchorsForPage(active.page).find(
        (anchor) =>
          active.id === anchor.id || active.id.startsWith(`${anchor.id}:s`),
      );
    const focus = parent
      ? { page: parent.page, quads: parent.source }
      : paragraphSelection
        ? {
            page: paragraphSelection.page_index,
            quads: paragraphSelection.quads,
          }
        : selection[0];
    const viewer = instance.current?.viewer;
    const box = container.current;
    if (!viewer || !box || !focus) return;
    const view = viewer.getPageView(focus.page);
    if (!view?.viewport) return;
    const region = pdfRegionBounds(focus.quads, view.viewport);
    if (!region) return;
    const width = region[2] - region[0];
    if (width > view.viewport.width * 0.18 && width < box.clientWidth * 0.72) {
      viewer.currentScale = Math.max(
        viewer.currentScale,
        Math.min(2.5, (viewer.currentScale * box.clientWidth * 0.82) / width),
      );
    }
    requestAnimationFrame(() => {
      if (!view.div.isConnected) return;
      const resized = pdfRegionBounds(focus.quads, view.viewport);
      if (resized) revealPdfRegion(box, view.div, resized, true);
      pdfSyncTarget.current = box.scrollTop;
      if (parent && layout.sync)
        translationPdf.current?.highlight(parent, true);
    });
    setSelection([]);
    getSelection()?.removeAllRanges();
  };
  const followTranslated = (index: number, fraction: number) => {
    if (!dual || layout.mode === "original") return;
    prefetchAlignment(index);
    if (layout.driver === "translated" || layout.mode === "translated") {
      setPage(index + 1);
      callbacks.current.onPage(index);
    }
    if (layout.sync && paired) followBilingualPage(index, fraction);
  };
  const exportPdf = async (mode: "translated" | "horizontal" | "vertical") => {
    if (!artifact) return;
    setArtifactStatus("");
    try {
      const exported = await invoke<boolean>("export_translated_pdf", {
        id: paper.id,
        revision: artifact.revision,
        mode,
        gap: layout.gap,
        translatedFirst: layout.reversed,
      });
      if (exported) setArtifactStatus("PDF 已导出。");
    } catch (error) {
      setArtifactStatus(String(error));
    }
  };
  const clickPdfParagraph = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      getSelection()?.isCollapsed === false ||
      !(event.target instanceof Element) ||
      !event.target.closest(".textLayer")
    )
      return;
    const pageElement = event.target.closest<HTMLElement>(
      ".page[data-page-number]",
    );
    const index = Number(pageElement?.dataset.pageNumber) - 1;
    const view = instance.current?.viewer.getPageView(index);
    if (!pageElement || !view?.viewport) return;
    const rect = pageElement.getBoundingClientRect();
    const [x, y] = view.viewport.convertToPdfPoint(
      event.clientX - rect.left,
      event.clientY - rect.top,
    );
    const pageLinks = linksByPage.get(index) ?? [];
    const links = hitTranslations(pageLinks, index, x, y);
    if (links.length === 1) showTranslation(links[0]);
    else if (links.length > 1) setMappingChoices(links);
    else {
      const low = pageLinks.filter(
        (link) =>
          link.page_index === index &&
          link.confidence === "low" &&
          link.quads.some(
            (q) => x >= q[0] && x <= q[2] && y >= q[1] && y <= q[3],
          ),
      );
      if (low.length) setMappingChoices(low);
    }
  };
  const translateParagraph = () => {
    if (!paragraphSelection) return;
    setAssistantMode("translate");
    if ([...paragraphSelection.text].length > 6000) {
      onError("此段超过 6000 字符，请使用选段翻译缩小范围。");
      return;
    }
    setAiDraft({
      kind: "translate",
      sources: [sourceOf(paragraphSelection)],
      nonce: crypto.randomUUID(),
    });
    setSelection([]);
    openAssistant();
  };
  const askSelection = (
    sources: AiSource[],
    kind: "ask" | "formula" = "ask",
  ) => {
    if (questionBusy) {
      setAssistantMode("question");
      openAssistant();
      onError("问答仍在生成，请取消或等待完成后再更换选段。");
      return;
    }
    if (!sources.length) {
      setAssistantMode("question");
      openAssistant();
      return;
    }
    setQuestionDraft({ sources, kind, nonce: crypto.randomUUID() });
    setSelection([]);
    setAssistantMode("question");
    openAssistant();
  };
  const locateQuestionSource = (source: EvidenceSource) => {
    if (source.origin === "ocr") {
      locateEvidence(source);
      setMappingHint("定位至 OCR 识别区域，请核对原图。");
    } else if (source.confidence === "low") {
      evidence.current = [];
      if (instance.current)
        instance.current.viewer.currentPageNumber = source.page + 1;
      paintRef.current();
      setMappingHint("已跳转到原文页。");
    } else {
      setMappingHint("");
      locateEvidence(source);
    }
  };
  const scanPage = async (number: number) => {
    const sourcePdf = instance.current?.doc;
    if (
      !sourcePdf ||
      ocrWork.current ||
      number < 1 ||
      number > sourcePdf.numPages
    )
      return;
    ocrWork.current = true;
    setOcrBusy(true);
    setOcrStatus("");
    try {
      const providers = await invoke<PublicProvider[]>("ai_providers");
      const target = providers.find(deepSeekToolProvider);
      if (!target) {
        setOcrStatus("请先在「设置 → 模型连接」保存 DeepSeek API 密钥。");
        return;
      }
      if (
        !(await confirmAction(
          `将原文 PDF 第 ${number} 页渲染为图片，发送到 DeepSeek（${target.name}）。按成功识别页数计费。`,
          { title: "识别当前页", label: "上传并识别" },
        )) ||
        !mappingAlive.current
      )
        return;
      setOcrStatus(`正在识别第 ${number} 页…`);
      const sourcePage = await sourcePdf.getPage(number);
      const natural = sourcePage.getViewport({ scale: 1 });
      const viewport = sourcePage.getViewport({
        scale: Math.min(3, 2200 / Math.max(natural.width, natural.height)),
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await sourcePage.render({ canvas, viewport, annotationMode: 0 }).promise;
      const png = canvas.toDataURL("image/png").split(",")[1];
      const axes = [
        viewport.convertToPdfPoint(0, 0),
        viewport.convertToPdfPoint(canvas.width, 0),
        viewport.convertToPdfPoint(0, canvas.height),
      ];
      canvas.width = canvas.height = 0;
      if (!mappingAlive.current) return;
      const recognized = await invoke<number>("deepseek_ocr_page", {
        request: {
          paper_id: paper.id,
          document_sha: paper.sha,
          page: number - 1,
          provider_id: target.id,
          png,
          axes,
          approved: true,
        },
      });
      if (!mappingAlive.current) return;
      await prepareMapping();
      setOcrStatus(`第 ${number} 页已识别 ${recognized} 个文字区域`);
    } catch (error) {
      if (mappingAlive.current) setOcrStatus(String(error));
    } finally {
      ocrWork.current = false;
      if (mappingAlive.current) setOcrBusy(false);
    }
  };
  const markSelection = async (color: string, note = false) => {
    try {
      let refreshed = notesRef.current;
      for (const draft of selection) {
        const saved = await invoke<Note>("save_annotation", {
          annotation: {
            ...draft,
            color,
            id: "",
            revision: 0,
            created: 0,
            updated: 0,
            deleted: false,
          },
        });
        refreshed = [...refreshed, saved];
        if (note) callbacks.current.onEdit(saved);
      }
      callbacks.current.onNotes(refreshed);
      setSelection([]);
      window.getSelection()?.removeAllRanges();
    } catch (e) {
      callbacks.current.onError(e);
    }
  };
  const go = (value: string) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > count) return;
    if (
      dual &&
      (layout.mode === "translated" ||
        (paired && layout.driver === "translated"))
    ) {
      translationPdf.current?.follow(n - 1, 0);
      if (paired && layout.sync) followBilingualPage(n - 1, 0);
      setPage(n);
      callbacks.current.onPage(n - 1);
    } else if (instance.current) {
      instance.current.viewer.currentPageNumber = n;
      if (paired && layout.sync) translationPdf.current?.follow(n - 1, 0);
    }
  };
  const find = (back = false) => {
    if (!findReady || !query.trim() || composing) return;
    instance.current?.bus.dispatch("find", {
      source: window,
      type: "again",
      query: query.trim(),
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: back,
    });
  };
  const drawOutline = (items: Outline[], depth = 0) =>
    items.map((o, i) => (
      <div key={`${depth}-${i}`}>
        <button
          className="outline-entry"
          style={{ paddingLeft: 12 + depth * 12 }}
          title={o.title}
          onClick={() => {
            const dest = o.dest;
            if (typeof dest === "string" || Array.isArray(dest))
              void instance.current?.link.goToDestination(dest);
          }}
        >
          {o.title}
        </button>
        {drawOutline(o.items, depth + 1)}
      </div>
    ));
  return (
    <section className="reader-shell">
      <div
        className="reader-toolbar streamlined-toolbar"
        role="toolbar"
        aria-label="PDF 阅读工具"
      >
        <button className="reader-back" title="返回文献库" onClick={onBack}>
          ← 文献库
        </button>
        <button
          className="reader-icon"
          aria-label="切换论文目录"
          title="目录"
          aria-pressed={left}
          onClick={() => {
            const open = !left;
            rememberSidebar("outline", open);
            if (aiOpen) leftBeforeAi.current = open;
            setLeft(open);
          }}
        >
          <Icon name="sidebar" size={18} />
        </button>
        <span className="toolbar-rule" />
        <div className="page-navigation">
          <button
            aria-label="上一页"
            title="上一页"
            disabled={page <= 1}
            onClick={() => go(String(page - 1))}
          >
            ‹
          </button>
          <input
            aria-label="跳转页码"
            className="page-input"
            type="number"
            min="1"
            max={count || 1}
            value={page}
            onChange={(e) => setPage(Number(e.target.value))}
            onBlur={(e) => go(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") go(e.currentTarget.value);
            }}
          />
          <span className="muted">/ {count || "—"}</span>
          <button
            aria-label="下一页"
            title="下一页"
            disabled={page >= count}
            onClick={() => go(String(page + 1))}
          >
            ›
          </button>
        </div>
        <select
          aria-label="缩放比例"
          value={zoom}
          onChange={(e) => {
            setZoom(e.target.value);
            if (instance.current)
              instance.current.viewer.currentScaleValue = e.target.value;
          }}
        >
          {[
            ["auto", "自动"],
            ["page-width", "适合宽度"],
            ["page-fit", "适合整页"],
            ["0.75", "75%"],
            ["1", "100%"],
            ["1.25", "125%"],
            ["1.5", "150%"],
            ["2", "200%"],
          ].map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
          {![
            "auto",
            "page-width",
            "page-fit",
            "0.75",
            "1",
            "1.25",
            "1.5",
            "2",
          ].includes(zoom) && (
            <option value={zoom}>{Math.round(Number(zoom) * 100)}%</option>
          )}
        </select>
        <div className="reader-toolbar-end">
          <button
            className="reader-icon"
            aria-label="查找论文文字"
            title="查找 · Ctrl+F"
            aria-pressed={findOpen}
            onClick={() => {
              if (findOpen) closeFind();
              else setFindOpen(true);
            }}
          >
            <Icon name="search" size={18} />
          </button>
          <button
            className={`notes-toggle ${notesOpen ? "active" : ""}`}
            aria-pressed={notesOpen}
            onClick={async () => {
              if (!(await canLeaveAi())) return;
              closeAssistant();
              setBilingual(false);
              setDual(false);
              onToggleNotes();
            }}
          >
            <Icon name="notes" size={17} />
            批注
            {notes.filter((n) => !n.deleted).length
              ? ` · ${notes.filter((n) => !n.deleted).length}`
              : ""}
          </button>
          <button
            className={`notes-toggle ${aiOpen && assistantMode === "translate" ? "active" : ""}`}
            aria-label="译文与总结"
            aria-pressed={aiOpen && assistantMode === "translate"}
            onClick={async () => {
              if (aiOpen && assistantMode === "translate") {
                if (await canLeaveAi()) closeAssistant();
              } else {
                setAssistantMode("translate");
                openAssistant();
              }
            }}
          >
            <Icon name="translate" size={18} />
            翻译
          </button>
          <button
            className={`notes-toggle ${bilingual ? "active" : ""}`}
            title="双语对照"
            aria-pressed={bilingual}
            onClick={async () => {
              if (bilingual) {
                setBilingual(false);
                setMappingChoices([]);
                setMappingHint("");
                evidence.current = [];
                paintRef.current();
                return;
              }
              if (!(await canLeaveAi())) return;
              closeAssistant();
              onOpenAi();
              pdfSyncTarget.current = null;
              setGenerateAfterTranslation(false);
              setDual(false);
              setBilingual(true);
            }}
          >
            <Icon name="book" size={18} />
            双语对照
          </button>
          <button
            className={`notes-toggle ${dual ? "active" : ""}`}
            aria-pressed={dual}
            title="双 PDF 阅读"
            onClick={async () => {
              if (dual) {
                setDual(false);
                evidence.current = [];
                paintRef.current();
                if (instance.current)
                  setPage(instance.current.viewer.currentPageNumber);
                return;
              }
              if (!(await canLeaveAi())) return;
              closeAssistant();
              onOpenAi();
              setBilingual(false);
              setDual(true);
              if (!buildingPdf) void loadPdf(false);
            }}
          >
            <Icon name="sidebar" size={18} />双 PDF
          </button>
          <button
            className={`notes-toggle ${aiOpen && assistantMode === "question" ? "active" : ""}`}
            aria-label="论文问答"
            aria-pressed={aiOpen && assistantMode === "question"}
            onClick={async () => {
              if (aiOpen && assistantMode === "question") {
                if (await canLeaveAi()) closeAssistant();
              } else {
                setAssistantMode("question");
                openAssistant();
              }
            }}
          >
            <Icon name="question" size={18} />
            提问{questionBusy ? " ·" : ""}
          </button>
          <details className="reader-more">
            <summary aria-label="更多 PDF 操作" title="更多">
              <Icon name="more" size={18} />
            </summary>
            <div>
              <button
                onClick={(e) => {
                  if (instance.current)
                    instance.current.viewer.pagesRotation =
                      (instance.current.viewer.pagesRotation + 90) % 360;
                  e.currentTarget.closest("details")!.open = false;
                }}
              >
                <Icon name="rotate" size={16} />
                顺时针旋转 90°
              </button>
              <button
                disabled={ocrBusy || !count}
                onClick={(event) => {
                  event.currentTarget.closest("details")!.open = false;
                  void scanPage(page);
                }}
              >
                DeepSeek OCR 当前页
              </button>
            </div>
          </details>
        </div>
      </div>
      {findOpen && (
        <div className="reader-find-row">
          <Icon name="search" size={16} />
          <input
            ref={findInput}
            aria-label="文内查找"
            placeholder="输入即查找 · Enter 下一个，Shift+Enter 上一个"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || composing) return;
              if (e.key === "Enter") find(e.shiftKey);
              if (e.key === "Escape") closeFind();
            }}
          />
          <small
            role="status"
            aria-label="查找状态"
            title={
              findState === 1
                ? "当前 PDF 的可提取文字中没有匹配；扫描文字需要 OCR。"
                : "查找当前文档"
            }
          >
            {!query.trim()
              ? "输入关键词"
              : !findReady
                ? "等待文档加载…"
                : findState === 3
                  ? "查找中…"
                  : findState === 1
                    ? "未找到匹配"
                    : `${matches}${findState === 2 ? " · 已循环" : ""}`}
          </small>
          <button
            title="上一个匹配"
            aria-label="上一个匹配"
            disabled={
              !query.trim() || !findReady || findTotal === 0 || composing
            }
            onClick={() => find(true)}
          >
            ↑
          </button>
          <button
            title="下一个匹配"
            aria-label="下一个匹配"
            disabled={
              !query.trim() || !findReady || findTotal === 0 || composing
            }
            onClick={() => find(false)}
          >
            ↓
          </button>
          <button aria-label="关闭文内查找" onClick={closeFind}>
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {dual && (
        <div className="dual-pdf-toolbar">
          <select
            aria-label="PDF 阅读模式"
            value={layout.mode}
            onChange={(event) => {
              const mode = event.target.value as PdfMode;
              setLayout({ ...layout, mode });
              if (mode === "original" && instance.current)
                setPage(instance.current.viewer.currentPageNumber);
            }}
          >
            <option value="original">原文</option>
            <option value="translated" disabled={!artifact}>
              纯译文
            </option>
            <option value="horizontal" disabled={!artifact}>
              左右对照
            </option>
            <option value="vertical" disabled={!artifact}>
              上下对照
            </option>
          </select>
          <select
            aria-label="译文语言"
            value={layout.targetLang}
            disabled={buildingPdf || !languages.length}
            onChange={(event) => {
              const target = event.target.value;
              setLayout((previous) => ({ ...previous, targetLang: target }));
              setArtifact(null);
              void loadPdf(false, false, false, target);
            }}
          >
            {languages.length ? (
              languages.map(({ code, label, installed }) => (
                <option key={code} value={code}>
                  {label}
                  {!installed ? "（需下载）" : ""}
                </option>
              ))
            ) : (
              <option value={layout.targetLang}>译文语言</option>
            )}
          </select>
          {!advancedJob && (
            <button
              className="dual-model"
              onClick={onLocalSettings}
              disabled={buildingPdf}
              title="管理离线翻译语言包"
            >
              <Icon name="translate" size={16} />
              {missingLayout ? "安装翻译组件" : "语言包"}
            </button>
          )}
          {advancedJob ? (
            <button
              onClick={() =>
                void invoke("cancel_job", { id: advancedJob }).catch((error) =>
                  setArtifactStatus(String(error)),
                )
              }
            >
              取消高级排版
            </button>
          ) : (
            !missingLayout &&
            (!currentLayout || retryLayout) && (
              <button
                disabled={buildingPdf}
                className="primary"
                title="用离线翻译和 BabelDOC 生成独立译文 PDF"
                onClick={() => void loadPdf(true, true, true)}
              >
                {needsLanguage
                  ? "下载" +
                    (languagePack
                      ? " " + bytesLabel(languagePack.bytes) + " "
                      : "语言包") +
                    "并排版"
                  : retryLayout
                    ? "重试未译段落"
                    : artifact?.advanced
                      ? "更新高级排版"
                      : "高级排版"}
              </button>
            )
          )}
          {!artifact && !advancedJob && !missingLayout && (
            <>
              {" "}
              {!extraLanguage && translationLinks.length > 0 && (
                <button
                  disabled={buildingPdf}
                  onClick={() => void loadPdf(true)}
                >
                  {buildingPdf ? "正在处理…" : "用已有译文生成 PDF"}
                </button>
              )}
              {!extraLanguage && (
                <button
                  disabled={buildingPdf}
                  onClick={() => {
                    setGenerateAfterTranslation(true);
                    setDual(false);
                    setBilingual(true);
                  }}
                >
                  翻译并生成 PDF
                </button>
              )}
            </>
          )}
          {paired && (
            <>
              <select
                aria-label="主阅读侧"
                value={layout.driver}
                onChange={(event) =>
                  setLayout({ ...layout, driver: event.target.value })
                }
              >
                <option value="original">原文为主</option>
                <option value="translated">译文为主</option>
              </select>
              <button
                onClick={() =>
                  setLayout({ ...layout, reversed: !layout.reversed })
                }
              >
                交换位置
              </button>
              {!artifact?.advanced && (
                <select
                  aria-label="联动粒度"
                  value={layout.precision}
                  onChange={(event) => {
                    setLayout({
                      ...layout,
                      precision: event.target.value as PdfPrecision,
                    });
                  }}
                >
                  <option value="sentence">句子定位</option>
                  <option value="paragraph">段落定位</option>
                </select>
              )}
              <label>
                间距
                <input
                  aria-label="原译间距"
                  type="range"
                  min={0}
                  max={120}
                  value={layout.gap}
                  onChange={(event) =>
                    setLayout({ ...layout, gap: Number(event.target.value) })
                  }
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={layout.sync}
                  onChange={(event) => {
                    const sync = event.target.checked;
                    setLayout({ ...layout, sync });
                    if (sync) {
                      if (layout.driver === "translated")
                        followBilingualPage(page - 1, 0);
                      else translationPdf.current?.follow(page - 1, 0);
                    }
                  }}
                />
                同步滚动
              </label>
            </>
          )}
          {(paired || translatedOnly) && (
            <select
              aria-label="译文缩放"
              value={layout.scale}
              onChange={(event) =>
                setLayout({ ...layout, scale: event.target.value })
              }
            >
              <option value="page-width">译文适宽</option>
              <option value="page-fit">译文整页</option>
              <option value="0.75">译文 75%</option>
              <option value="1">译文 100%</option>
              <option value="1.5">译文 150%</option>
            </select>
          )}
          {(paired || translatedOnly) && artifact?.paged_alignment && (
            <button
              title={
                chosenPdfAnchor?.source_text
                  ? "查看当前段落的原译文和百分比"
                  : "先点选一段有对应关系的正文"
              }
              disabled={!chosenPdfAnchor?.source_text || buildingPdf}
              onClick={() => setProof(chosenPdfAnchor)}
            >
              核对原文
            </button>
          )}
          {(paired || translatedOnly) && (
            <button
              title="先点击或选中有对应关系的段落"
              disabled={!chosenPdfAnchor || buildingPdf}
              onClick={() => setEditingPdfAnchor(chosenPdfAnchor)}
            >
              编辑译文
            </button>
          )}
          {artifact?.manual_revision && (
            <button
              disabled={buildingPdf}
              onClick={() => void undoPdfRevision()}
            >
              撤销上次修订
            </button>
          )}
          {artifact && !artifact.advanced && (
            <span>
              已替换 {artifact.anchors.length} / {artifact.total} 个文字块
              {artifact.submitted > artifact.anchors.length &&
                ` · ${artifact.submitted - artifact.anchors.length} 段有译文，版面保留原文`}
              {artifact.total > artifact.submitted &&
                ` · ${artifact.total - artifact.submitted} 段缺少可写入的译文`}
            </span>
          )}
          {artifact && !advancedJob && (
            <details
              className="dual-more"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  event.currentTarget.open = false;
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") event.currentTarget.open = false;
              }}
            >
              <summary>导出与更多</summary>
              <div
                onClick={(event) => {
                  if (event.target instanceof HTMLButtonElement)
                    event.currentTarget.parentElement?.removeAttribute("open");
                }}
              >
                {artifact && (
                  <button onClick={() => void exportPdf("translated")}>
                    导出译文 PDF
                  </button>
                )}
                {paired && (
                  <button
                    onClick={() =>
                      void exportPdf(
                        layout.mode === "vertical" ? "vertical" : "horizontal",
                      )
                    }
                  >
                    导出对照 PDF
                  </button>
                )}

                {!extraLanguage && (
                  <button
                    disabled={buildingPdf}
                    onClick={() => void loadPdf(true)}
                  >
                    {buildingPdf
                      ? "正在处理…"
                      : artifact
                        ? "更新译文 PDF"
                        : "生成译文 PDF"}
                  </button>
                )}
                {!extraLanguage &&
                  (!artifact ||
                    artifact.advanced ||
                    artifact.submitted < artifact.total) && (
                    <button
                      disabled={buildingPdf}
                      onClick={() => {
                        setGenerateAfterTranslation(true);
                        setDual(false);
                        setBilingual(true);
                      }}
                    >
                      翻译并生成 PDF
                    </button>
                  )}
              </div>
            </details>
          )}
          {artifact?.advanced && !advancedJob && (
            <span className="alignment-state">
              {!artifact.paged_alignment
                ? "按页联动"
                : alignmentReport?.revision !== artifact.revision
                  ? "准备定位…"
                  : alignmentReport.ready
                    ? "段落联动"
                    : "按页联动"}
              {!!artifact.incomplete &&
                " · " + artifact.incomplete + " 段未译，已保留原文"}
              {!!artifact.preserved_numbers &&
                " · " +
                  artifact.preserved_numbers +
                  " 处数字需核对，已保留原文"}
            </span>
          )}
          {advancedJob && (
            <progress
              className="layout-progress"
              aria-label="高级排版进度"
              value={progressInfo?.percent}
              max={100}
            />
          )}
          {artifactStatus && <span role="status">{artifactStatus}</span>}
        </div>
      )}
      {artifact && proof && (
        <EvidenceDialog
          key={artifact.revision + proof.id}
          artifact={artifact}
          paperId={paper.id}
          anchor={proof}
          onClose={() => setProof(null)}
          onEdit={() => {
            setProof(null);
            setEditingPdfAnchor(proof);
          }}
        />
      )}
      {artifact && editingPdfAnchor && (
        <PdfRevisionDialog
          key={artifact.revision}
          paperId={paper.id}
          artifact={artifact}
          anchor={editingPdfAnchor}
          onClose={() => setEditingPdfAnchor(null)}
          onSaved={(result) => {
            setPage(editingPdfAnchor.page + 1);
            setEditingPdfAnchor(null);
            setArtifact(result);
            setArtifactStatus("译文修订已保存。");
          }}
        />
      )}
      <div
        className={`reader-body ${paired ? `dual-pdf-body ${layout.mode}` : ""} ${translatedOnly ? "dual-pdf-only" : ""} ${layout.reversed ? "dual-pdf-reversed" : ""}`}
        ref={dualBody}
        style={
          paired
            ? ({
                "--pair-tracks": `minmax(0, ${layout.ratio}fr) ${layout.gap}px minmax(0, ${100 - layout.ratio}fr)`,
              } as CSSProperties)
            : undefined
        }
      >
        {left && !bilingual && !paired && !translatedOnly && (
          <aside className="outline">
            <div className="tabs">
              <button
                className={tab === "outline" ? "active" : ""}
                onClick={() => setTab("outline")}
              >
                论文目录
              </button>
              <button
                className={tab === "pages" ? "active" : ""}
                onClick={() => setTab("pages")}
              >
                页码
              </button>
            </div>
            {tab === "outline" ? (
              outline.length ? (
                drawOutline(outline)
              ) : (
                <p className="hint">此 PDF 没有内置目录。可使用页码导航。</p>
              )
            ) : (
              <div className="page-grid">
                {Array.from({ length: Math.min(count, 200) }, (_, offset) => {
                  const i =
                    Math.max(0, Math.min(count - 200, page - 100)) + offset;
                  return (
                    <button
                      key={i}
                      className={page === i + 1 ? "active" : ""}
                      onClick={() => go(String(i + 1))}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            )}
            <p className="outline-foot">原版阅读 · 本地文献</p>
          </aside>
        )}
        <div
          className={`pdf-stage original-pdf-stage ${translatedOnly ? "dual-pdf-hidden" : ""}`}
          ref={pdfStage}
        >
          <div
            className="pdf-container"
            ref={container}
            onPointerDown={() => setSelection([])}
            onMouseUp={(event) => {
              if (event.button !== 0 || sourceInput.touch()) return;
              const sel = getSelection();
              if (
                sel &&
                !sel.isCollapsed &&
                sel.rangeCount &&
                viewerEl.current?.contains(sel.anchorNode)
              ) {
                activateSourceSelection(sel, sel.getRangeAt(0));
              }
            }}
            onClick={(event) => {
              if (
                getSelection()?.isCollapsed === false ||
                !(event.target instanceof Element)
              )
                return;
              if (event.target.closest("a, button, .annotationLayer")) return;
              const page = event.target.closest(".page[data-page-number]");
              const marks = page?.querySelectorAll<HTMLElement>(
                ".pdf-highlight[data-note-id]",
              );
              const mark =
                marks &&
                [...marks].reverse().find((item) => {
                  const box = item.getBoundingClientRect();
                  return (
                    event.clientX >= box.left &&
                    event.clientX <= box.right &&
                    event.clientY >= box.top &&
                    event.clientY <= box.bottom
                  );
                });
              const note =
                mark &&
                notesRef.current.find(
                  (item) => item.id === mark.dataset.noteId,
                );
              if (note) {
                callbacks.current.onEdit(note);
              } else if (paired) {
                const anchor = matchSourcePdf(event.target, [
                  [event.clientX, event.clientY],
                ]);
                highlightPdf(anchor, true, "source");
              } else clickPdfParagraph(event);
            }}
            onScroll={() =>
              setSelection((current) => (current.length ? [] : current))
            }
            onPointerLeave={() => {
              sourceHover.current = null;
              if (paired && !pinnedPdfLink.current)
                highlightPdf(null, false, "source");
            }}
            onPointerMove={(event) => {
              if (!paired || !sourceInput.hover(event)) return;
              const anchor = matchSourcePdf(event.target, [
                [event.clientX, event.clientY],
              ]);
              if ((anchor?.id ?? null) === sourceHover.current) return;
              sourceHover.current = anchor?.id ?? null;
              highlightPdf(anchor, false, "source");
            }}
          >
            <div ref={viewerEl} className="pdfViewer" />
          </div>
          {mappingChoices.length > 0 && (
            <div
              className="mapping-choices"
              role="dialog"
              aria-label="选择对应译文"
            >
              <div>
                <strong>请选择对应译文</strong>
                <button
                  aria-label="关闭译文选择"
                  onClick={() => setMappingChoices([])}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              {mappingChoices.slice(0, 8).map((link) => (
                <button
                  key={`${link.record_id}:${link.source_id}`}
                  onClick={() => showTranslation(link)}
                >
                  <span>{link.original.slice(0, 100)}</span>
                  <small>
                    {link.confidence === "low" ? "按页定位" : "已保存译文"}
                  </small>
                </button>
              ))}
            </div>
          )}
          {status && (
            <div
              className={`pdf-loading ${needPassword ? "password" : ""}`}
              role="status"
            >
              <p>{status}</p>
              {needPassword && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    passwordFn.current?.(password);
                    setPassword("");
                    setNeedPassword(false);
                  }}
                >
                  <input
                    autoFocus
                    type="password"
                    aria-label="PDF 密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button className="primary">解锁 PDF</button>
                </form>
              )}
            </div>
          )}
          {selection.length > 0 && (
            <div
              className="selection-tools"
              role="toolbar"
              aria-label="文字选择操作"
              data-below={selectionPosition.below}
              data-can-remove={selectedAnnotations.length > 0}
              style={
                {
                  "--selection-x": `${selectionPosition.x}px`,
                  "--selection-y": `${selectionPosition.y}px`,
                } as CSSProperties
              }
            >
              <details className="selection-colors">
                <summary title="高亮颜色" aria-label="选择高亮颜色">
                  <span style={{ background: colors.yellow }} />
                </summary>
                <div>
                  {Object.keys(colors).map((color) => (
                    <button
                      key={color}
                      style={{ background: colors[color] }}
                      title={`${color} 高亮`}
                      aria-label={`${color} 高亮`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void markSelection(color)}
                    />
                  ))}
                </div>
              </details>
              <button
                title="黄色高亮"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void markSelection("yellow")}
              >
                高亮
              </button>
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void markSelection("underline")}
              >
                下划线
              </button>
              <button onClick={() => void markSelection("yellow", true)}>
                添加笔记
              </button>
              {selectedAnnotations.length === 1 && (
                <button
                  disabled={removingAnnotation}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void removeAnnotation(selectedAnnotations[0])}
                >
                  删除{annotationName(selectedAnnotations[0])}
                </button>
              )}
              {selectedAnnotations.length > 1 && (
                <details className="selection-more">
                  <summary>删除标注</summary>
                  <div className="selection-remove-list">
                    {selectedAnnotations.map((note) => (
                      <button
                        key={note.id}
                        disabled={removingAnnotation}
                        title={note.body || note.quote}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void removeAnnotation(note)}
                      >
                        删除{annotationName(note)} ·{" "}
                        {(note.body || note.quote).slice(0, 28)}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => requestAi("translate")}
              >
                翻译选段
              </button>
              <details className="selection-more">
                <summary aria-label="更多选段操作" title="更多选段操作">
                  ⋯
                </summary>
                <div>
                  <button
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={focusSelection}
                  >
                    {paragraphSelection || (paired && pdfLink.current)
                      ? "聚焦所在段落"
                      : "聚焦选段"}
                  </button>
                  <button
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      askSelection(
                        selection.map((source) => ({
                          id: "",
                          page: source.page,
                          quads: source.quads,
                          quote: source.quote,
                        })),
                      )
                    }
                  >
                    提问选段
                  </button>
                  <button
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      askSelection(
                        selection.map((source) => ({
                          id: "",
                          page: source.page,
                          quads: source.quads,
                          quote: source.quote,
                        })),
                        "formula",
                      )
                    }
                  >
                    解释公式
                  </button>
                  {paragraphSelection && (
                    <button
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={translateParagraph}
                      title="翻译选区所在的完整原文段落"
                    >
                      翻译所在段落
                    </button>
                  )}
                  <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => requestAi("summarize")}
                  >
                    总结选段
                  </button>
                </div>
              </details>
              <button
                aria-label="关闭选段工具"
                title="关闭"
                onClick={() => setSelection([])}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          )}
        </div>
        {paired && (
          <div
            className="dual-pdf-divider"
            role="separator"
            tabIndex={0}
            aria-label="调整原译大小"
            aria-orientation={
              layout.mode === "vertical" ? "horizontal" : "vertical"
            }
            aria-valuemin={20}
            aria-valuemax={80}
            aria-valuenow={layout.ratio}
            onKeyDown={(event) => {
              const delta = ["ArrowLeft", "ArrowUp"].includes(event.key)
                ? -2
                : ["ArrowRight", "ArrowDown"].includes(event.key)
                  ? 2
                  : 0;
              if (delta) {
                event.preventDefault();
                setLayout({
                  ...layout,
                  ratio: Math.max(20, Math.min(80, layout.ratio + delta)),
                });
              }
            }}
            onPointerDown={(event) =>
              event.currentTarget.setPointerCapture(event.pointerId)
            }
            onPointerMove={(event) => {
              const body = dualBody.current;
              if (
                !body ||
                !event.currentTarget.hasPointerCapture(event.pointerId)
              )
                return;
              const box = body.getBoundingClientRect();
              const vertical = layout.mode === "vertical";
              const fraction = vertical
                ? (event.clientY - box.top) / box.height
                : (event.clientX - box.left) / box.width;
              setLayout({
                ...layout,
                ratio: Math.round(Math.max(20, Math.min(80, fraction * 100))),
              });
            }}
          />
        )}
        {(paired || translatedOnly) && artifact && (
          <TranslatedPdf
            key={artifact.token}
            pdf={artifact}
            anchorsForPage={anchorsForPage}
            navigation={translationPdf}
            currentPage={page - 1}
            scale={layout.scale}
            precision={artifact.advanced ? "paragraph" : layout.precision}
            onScroll={followTranslated}
            onAnchor={(anchor, reveal) =>
              highlightPdf(anchor, reveal, "target")
            }
          />
        )}
        {bilingual && (
          <BilingualReader
            onLocalSettings={onLocalSettings}
            navigation={bilingualNavigation}
            paperId={paper.id}
            pageCount={count}
            currentPage={page - 1}
            index={blockIndex}
            links={translationLinks}
            mappingStatus={mappingStatus}
            onPrepare={() => void prepareMapping(true)}
            onRefresh={async () => {
              await reloadMappings();
            }}
            onOcrPage={(number) => void scanPage(number)}
            ocrBusy={ocrBusy}
            generatePdf={generateAfterTranslation}
            onGeneratePdf={() => {
              setLayout((previous) => ({
                ...previous,
                targetLang: defaultTarget,
              }));
              return loadPdf(true, true, false, defaultTarget);
            }}
            onLocate={onBilingualLocate}
            onFollow={followBilingualPage}
          />
        )}
        {aiOpen && (
          <ReadingSidebar>
            <div
              className="assistant-view"
              hidden={assistantMode !== "translate"}
            >
              <AiPanel
                onDirty={onAiDirty}
                paperId={paper.id}
                draft={aiDraft}
                focus={translationFocus}
                links={translationLinks}
                mappingStatus={
                  blockIndex.complete && blockIndex.blocks.length
                    ? ""
                    : mappingStatus
                }
                onPrepareMapping={
                  !blockIndex.complete && !preparingMapping.current
                    ? () => void prepareMapping(true)
                    : undefined
                }
                onRecordChanged={() => void reloadMappings().catch(() => {})}
                onFocusReady={locateTranslation}
                onLocateTranslation={locateTranslation}
                onQuestion={askSelection}
                onLocate={locateEvidence}
                onSettings={onModelSettings}
                onClose={closeAssistant}
              />
            </div>
            <div
              className="assistant-view"
              hidden={assistantMode !== "question"}
            >
              <QuestionPanel
                paperId={paper.id}
                paperTitle={paper.title}
                onDiscover={onDiscover}
                draft={questionDraft}
                onLocate={locateQuestionSource}
                onClose={() =>
                  void (async () => {
                    if (await canLeaveAi()) closeAssistant();
                  })()
                }
                onSettings={onModelSettings}
                onTranslate={() => setAssistantMode("translate")}
                onBusy={setQuestionBusy}
                onPrepareBlocks={prepareMapping}
              />
            </div>
          </ReadingSidebar>
        )}
      </div>
      <div className="reader-status">
        <span>
          第 {page} / {count || "—"} 页
        </span>
        <span
          role="status"
          className={mappingHint || ocrStatus ? "mapping-warning" : ""}
        >
          {ocrStatus || mappingHint}
        </span>
      </div>
    </section>
  );
}
