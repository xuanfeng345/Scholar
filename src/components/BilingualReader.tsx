import { isFastTranslation } from "../ai";
import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PublicProvider } from "../ai";
import {
  compactText,
  groupByPage,
  readingOrder,
  translationKey,
  type BlockIndex,
  type TranslationLink,
} from "../bilingual";

export interface BilingualNavigation {
  reveal: (links: TranslationLink[]) => void;
  follow: (page: number, fraction: number) => void;
}

interface Props {
  navigation: RefObject<BilingualNavigation | null>;
  paperId: string;
  pageCount: number;
  currentPage: number;
  index: BlockIndex;
  links: TranslationLink[];
  mappingStatus: string;
  onPrepare: () => void;
  onLocalSettings: () => void;
  onRefresh: () => Promise<void>;
  generatePdf: boolean;
  onGeneratePdf: () => Promise<void>;
  onOcrPage: (page: number) => void;
  ocrBusy: boolean;
  onLocate: (link: TranslationLink) => void;
  onFollow: (page: number, fraction: number) => void;
}

interface Progress {
  completed: number;
  total: number;
  unsupported: number;
  failed_pages: number[];
}

export function BilingualReader({
  navigation,
  paperId,
  pageCount,
  currentPage,
  index: fullIndex,
  links,
  mappingStatus,
  onPrepare,
  onLocalSettings,
  onRefresh,
  generatePdf,
  onGeneratePdf,
  onOcrPage,
  ocrBusy,
  onLocate,
  onFollow,
}: Props) {
  const index = useMemo(
    () => ({
      ...fullIndex,
      blocks: fullIndex.blocks.filter(
        (block) => block.translation_eligible !== false,
      ),
    }),
    [fullIndex],
  );
  const pane = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLElement[]>([]);
  const scrollTarget = useRef<number | null>(null);
  const job = useRef<string | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const mounted = useRef(false);
  const [provider, setProvider] = useState<PublicProvider>();
  const [concurrency, setConcurrency] = useState(2);
  const [pending, setPending] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [synced, setSynced] = useState(true);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    mounted.current = true;
    const refreshProviders = () => {
      void invoke<PublicProvider[]>("ai_providers")
        .then((list) => {
          if (!mounted.current) return;
          setProvider(list.find(isFastTranslation));
        })
        .catch((error) => {
          if (mounted.current) setMessage(String(error));
        });
    };
    refreshProviders();
    window.addEventListener("focus", refreshProviders);
    window.addEventListener("scholar:model-settings", refreshProviders);
    const stop = listen<Progress & { id: string }>(
      "scholar:document-translation",
      ({ payload }) => {
        if (!mounted.current || job.current !== payload.id) return;
        setProgress(payload);
        if (refreshTimer.current === null) {
          refreshTimer.current = setTimeout(() => {
            refreshTimer.current = null;
            void refresh.current().catch(() => {});
          }, 600);
        }
      },
    );
    void stop.catch(() => {});
    return () => {
      mounted.current = false;
      if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
      window.removeEventListener("focus", refreshProviders);
      window.removeEventListener("scholar:model-settings", refreshProviders);
      void stop.then((unlisten) => unlisten()).catch(() => {});
      if (job.current)
        void invoke("ai_cancel", { id: job.current }).catch(() => {});
    };
  }, []);

  const { pages, completed } = useMemo(() => {
    const blocks = groupByPage(index.blocks);
    const exact = new Map<string, TranslationLink>();
    const byId = new Map(
      fullIndex.blocks.map((block) => [block.block_id, block]),
    );
    const protectedPages = new Set(
      fullIndex.blocks
        .filter((block) => block.translation_eligible === false)
        .map((block) => block.page_index),
    );
    const extras = new Map<string, TranslationLink>();
    for (const link of links) {
      const block = link.block_ids.length === 1 && byId.get(link.block_id);
      if (block && block.translation_eligible === false) continue;
      const full =
        block && compactText(block.text) === compactText(link.original);
      if (full && !exact.has(link.block_id)) exact.set(link.block_id, link);
      if (!full) {
        const key = `${link.page_index}:${link.block_id}:${compactText(link.original)}`;
        if (!extras.has(key)) extras.set(key, link);
      }
    }
    const extrasByPage = groupByPage([...extras.values()]);
    const pageNumbers = new Set([...blocks.keys(), ...extrasByPage.keys()]);
    if (index.complete && pageCount <= 2000) {
      for (let page = 0; page < pageCount; page++) pageNumbers.add(page);
    }
    return {
      completed: exact.size,
      pages: [...pageNumbers]
        .sort((a, b) => a - b)
        .map((page) => ({
          page,
          protectedContent: protectedPages.has(page),
          blocks: readingOrder(blocks.get(page) ?? []).map((block) => ({
            id: block.block_id,
            link: exact.get(block.block_id),
            supported:
              Array.from(block.text).length <= 6000 &&
              block.quads.length <= 600,
          })),
          extras: extrasByPage.get(page) ?? [],
        })),
    };
  }, [index.blocks, index.complete, fullIndex.blocks, links, pageCount]);

  const follow = (page: number, fraction: number) => {
    const scroller = pane.current;
    const item = document.getElementById(`bilingual-page-${page}`);
    if (!scroller || !item) return;
    scroller.scrollTop = item.offsetTop + fraction * item.offsetHeight;
    scrollTarget.current = scroller.scrollTop;
  };
  useImperativeHandle(
    navigation,
    () => ({
      reveal: (links) => {
        for (const item of selected.current)
          item.classList.remove("is-current");
        selected.current = links.flatMap((link) => {
          const item = document.getElementById(
            `bilingual-link-${translationKey(link)}`,
          );
          if (!item) return [];
          item.classList.add("is-current");
          return [item];
        });
        const scroller = pane.current;
        const item = selected.current[0];
        if (scroller && item) {
          const offset =
            item.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top;
          scroller.scrollTop += offset - 16;
          scrollTarget.current = scroller.scrollTop;
        }
      },
      follow: (page, fraction) => {
        if (synced) follow(page, fraction);
      },
    }),
    [synced],
  );

  useEffect(() => {
    if (pages.length) follow(currentPage, 0);
    // Align once when the document first becomes available.
  }, [pages.length > 0]);

  const onScroll = () => {
    const scroller = pane.current;
    if (!synced || !scroller) return;
    const top = scroller.scrollTop;
    const expected = scrollTarget.current;
    scrollTarget.current = null;
    if (expected !== null && Math.abs(top - expected) < 2) return;
    const sections = scroller.children as HTMLCollectionOf<HTMLElement>;
    let low = 0,
      high = sections.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (sections[middle].offsetTop <= top + 1) low = middle + 1;
      else high = middle;
    }
    const item = sections[Math.max(0, low - 1)];
    if (!item) return;
    onFollow(
      Number(item.dataset.page),
      Math.max(
        0,
        Math.min(1, (top - item.offsetTop) / Math.max(1, item.offsetHeight)),
      ),
    );
  };

  const autoStarted = useRef(false);
  const start = async () => {
    if (
      !provider ||
      pending ||
      job.current ||
      !index.complete ||
      !index.blocks.length
    )
      return;
    setMessage("");
    const {
      local: _local,
      has_credential: _credential,
      ...expected
    } = provider;
    const id = crypto.randomUUID();
    job.current = id;
    setProgress(null);
    setBusy(true);
    let translated = false;
    try {
      const result = await invoke<Progress>("translate_document", {
        id,
        paperId,
        documentSha: index.blocks[0].document_sha,
        expectedProvider: expected,
        concurrency,
        allowRemote: false,
      });
      if (mounted.current) {
        setProgress(result);
        if (result.failed_pages.length) {
          setMessage(
            `全文已继续处理。第 ${result.failed_pages.join("、")} 页仍有待补译段落。`,
          );
        }
      }
      translated = result.completed > 0;
    } catch (error) {
      if (mounted.current) setMessage(String(error));
    } finally {
      if (refreshTimer.current !== null) clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
      try {
        await onRefresh();
      } catch (error) {
        if (mounted.current) setMessage(`无法刷新本地译文：${error}`);
      }
      job.current = null;
      if (mounted.current) {
        setBusy(false);
        setStopping(false);
      }
    }
    if (mounted.current && generatePdf && translated) await generate();
  };
  const generate = async () => {
    setRendering(true);
    setPending(true);
    try {
      await onGeneratePdf();
    } catch (error) {
      if (mounted.current) setMessage(String(error));
    } finally {
      if (mounted.current) {
        setRendering(false);
        setPending(false);
      }
    }
  };
  useEffect(() => {
    if (
      !generatePdf ||
      autoStarted.current ||
      !index.complete ||
      !index.blocks.length ||
      !provider
    )
      return;
    autoStarted.current = true;
    void (completed === index.blocks.length ? generate() : start());
  }, [
    generatePdf,
    index.complete,
    index.blocks.length,
    provider?.id,
    completed,
  ]);
  const cancel = async () => {
    if (!job.current) return;
    setStopping(true);
    try {
      await invoke("ai_cancel", { id: job.current });
    } catch (error) {
      setMessage(String(error));
      setStopping(false);
    }
  };
  const passage = (link: TranslationLink) => (
    <button
      id={`bilingual-link-${translationKey(link)}`}
      className="bilingual-passage"
      key={translationKey(link)}
      title={link.confidence === "high" ? "定位 PDF 原文" : link.reason}
      onClick={() => {
        navigation.current?.reveal([link]);
        onLocate(link);
      }}
    >
      <span>{link.translation}</span>
      {link.confidence === "low" && <small>仅定位页码</small>}
    </button>
  );

  return (
    <aside className="bilingual-reader" aria-label="双语对照">
      <header>
        <h2>对照译文</h2>
        <label>
          <input
            type="checkbox"
            checked={synced}
            onChange={(event) => {
              setSynced(event.target.checked);
              if (event.target.checked) follow(currentPage, 0);
            }}
          />
          同步滚动
        </label>
      </header>
      <div className="bilingual-controls">
        <select
          aria-label="全文翻译并发"
          value={concurrency}
          disabled={busy || pending}
          onChange={(event) => setConcurrency(Number(event.target.value))}
        >
          <option value={1}>1 路并发</option>
          <option value={2}>2 路并发</option>
        </select>
        {busy ? (
          <button onClick={() => void cancel()} disabled={stopping}>
            暂停
          </button>
        ) : (
          <button
            onClick={() =>
              void (generatePdf && completed === index.blocks.length
                ? generate()
                : start())
            }
            disabled={
              (!provider &&
                !(
                  generatePdf &&
                  completed > 0 &&
                  completed === index.blocks.length
                )) ||
              pending ||
              !index.complete ||
              (completed === index.blocks.length && !generatePdf)
            }
          >
            {rendering
              ? "正在生成译文 PDF…"
              : completed && completed === index.blocks.length
                ? generatePdf
                  ? "生成译文 PDF"
                  : "已完成"
                : generatePdf
                  ? "翻译并生成 PDF"
                  : completed
                    ? "继续翻译"
                    : "翻译全文"}
          </button>
        )}
      </div>
      <button
        className="switch-local"
        disabled={busy}
        onClick={onLocalSettings}
      >
        {provider ? "管理离线翻译语言包" : "下载英译简中语言包"}
      </button>
      <div className="bilingual-progress" role="status">
        {index.complete && index.blocks.length
          ? `已译 ${busy ? (progress?.completed ?? completed) : completed} / ${index.blocks.length} 段`
          : mappingStatus}
        {!!progress?.unsupported && ` · ${progress.unsupported} 段超出处理上限`}
        {!index.complete && <button onClick={onPrepare}>重试解析</button>}
      </div>
      {message && (
        <p className="bilingual-message" role="alert">
          {message}
        </p>
      )}
      <div className="bilingual-pages" ref={pane} onScroll={onScroll}>
        {pages.map(({ page, blocks, extras, protectedContent }) => (
          <section key={page} data-page={page} id={`bilingual-page-${page}`}>
            <h3>第 {page + 1} 页</h3>
            {blocks.map(({ id, link, supported }) =>
              link ? (
                <div key={id}>{passage(link)}</div>
              ) : (
                <div className="bilingual-pending" key={id}>
                  {supported ? "待翻译" : "超出单段处理上限"}
                </div>
              ),
            )}
            {extras.length > 0 && <h4>选区译文</h4>}
            {extras.map(passage)}
            {index.complete &&
              !blocks.length &&
              (protectedContent ? (
                <p>本页保留图表、公式等原文。</p>
              ) : (
                <p>
                  本页没有可提取的段落。{" "}
                  <button
                    disabled={ocrBusy}
                    onClick={() => onOcrPage(page + 1)}
                  >
                    识别第 {page + 1} 页
                  </button>
                </p>
              ))}
          </section>
        ))}
      </div>
    </aside>
  );
}
