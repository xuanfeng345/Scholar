import {
  deepSeekToolProvider,
  isFastTranslation,
  modelDestination,
} from "../ai";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PublicProvider } from "../ai";
import { preferredProvider } from "../readingPreferences";
import { confirmAction } from "./ConfirmationHost";
import "./paper-discovery.css";

interface Candidate {
  doi: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  matched_queries: string[];
  local_id: string | null;
}

interface Result {
  candidates: Candidate[];
  failed_queries: string[];
}
interface WebHit {
  title: string;
  url: string;
  snippet: string;
}
type Source = "crossref" | "google" | "deepseek";

interface Props {
  initialQuestion: string;
  initialQueries?: string;
  initialSource?: Source;
  onClose: () => void;
  onSettings: () => void;
  onOpenPaper: (id: string) => void;
}

export function PaperDiscovery({
  initialQuestion,
  initialQueries = "",
  initialSource = "crossref",
  onClose,
  onSettings,
  onOpenPaper,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<string | null>(null);
  const mounted = useRef(false);
  const [question, setQuestion] = useState(initialQuestion);
  const [queries, setQueries] = useState(
    [...initialQueries.replace(/\s+/g, " ")]
      .slice(0, initialSource === "deepseek" ? 128 : 240)
      .join(""),
  );
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [providerId, setProviderId] = useState("");
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [source, setSource] = useState<Source>(initialSource);
  const [webHits, setWebHits] = useState<WebHit[] | null>(null);
  const [googleLine, setGoogleLine] = useState(0);
  const [googleSince, setGoogleSince] = useState("");
  const [downloadDoi, setDownloadDoi] = useState("");
  const [downloadMessages, setDownloadMessages] = useState<
    Record<string, string>
  >({});
  const lines = queries
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  const activeGoogleLine = Math.min(googleLine, Math.max(0, lines.length - 1));
  const queryLabel =
    source === "google"
      ? "发往 Google 学术的检索式"
      : source === "deepseek"
        ? "发往 DeepSeek 网页检索的检索式"
        : "发往 Crossref 的检索式";

  useEffect(() => {
    mounted.current = true;
    const box = dialog.current;
    box?.showModal();
    void invoke<PublicProvider[]>("ai_providers")
      .then((configured) => {
        if (!mounted.current) return;
        const current = configured.filter((item) => !isFastTranslation(item));
        setProviders(current);
        const preferred = preferredProvider("discovery");
        setProviderId(
          current.find((provider) => provider.id === preferred)?.id ??
            current[0]?.id ??
            "",
        );
      })
      .catch((reason) => {
        if (mounted.current) setError(String(reason));
      });
    return () => {
      mounted.current = false;
      box?.close();
      if (operation.current)
        void invoke("ai_cancel", { id: operation.current }).catch(() => {});
    };
  }, []);

  const run = async <T,>(
    label: string,
    execute: (id: string) => Promise<T>,
    accept: (result: T) => void,
  ) => {
    if (!mounted.current || operation.current) return;
    const id = crypto.randomUUID();
    operation.current = id;
    setStage(label);
    setError("");
    try {
      const data = await execute(id);
      if (mounted.current && operation.current === id) accept(data);
    } catch (reason) {
      if (mounted.current && operation.current === id) setError(String(reason));
    } finally {
      if (mounted.current && operation.current === id) {
        operation.current = null;
        setStage("");
      }
    }
  };
  const cancel = () => {
    if (!operation.current) return;
    const id = operation.current;
    operation.current = null;
    setStage("");
    void invoke("ai_cancel", { id }).catch((reason) => {
      if (mounted.current) setError(String(reason));
    });
  };
  const provider = providers.find((item) => item.id === providerId);
  const plan = async () => {
    if (!provider || !question.trim()) return;
    const submitted = question;
    const {
      local,
      has_credential: _credential,
      ...expectedProvider
    } = provider;
    const destination = modelDestination(provider);
    if (
      !local &&
      !(await confirmAction(
        `将上方研究问题发给 ${destination}（${provider.model}）来生成检索式。`,
        { title: "使用模型生成检索式", label: "发送研究问题" },
      ))
    )
      return;
    await run(
      "正在生成检索式…",
      (id) =>
        invoke<string[]>("plan_paper_search", {
          id,
          question: submitted,
          expectedProvider,
          allowRemote: !local,
        }),
      (items) => {
        setQueries(items.join("\n"));
        setResult(null);
      },
    );
  };
  const search = async () => {
    if (source === "deepseek") {
      const preferred = providers.find(
        (provider) =>
          provider.id === providerId && deepSeekToolProvider(provider),
      );
      const target = preferred ?? providers.find(deepSeekToolProvider);
      if (lines.length !== 1 || [...lines[0]].length > 128) {
        setError("网页检索需要一条检索式，最多 128 字符。");
        return;
      }
      if (!target) {
        setError("请先在模型连接中配置 DeepSeek API 密钥。");
        return;
      }
      if (
        !(await confirmAction(
          `将检索式「${lines[0]}」发送给 DeepSeek 网页检索（${target.name}）。按成功请求计费。`,
          { title: "发送网页检索式", label: "检索" },
        ))
      )
        return;
      setWebHits(null);
      await run(
        "正在检索网页…",
        (id) =>
          invoke<WebHit[]>("deepseek_web_search", {
            id,
            providerId: target.id,
            query: lines[0],
            approved: true,
          }),
        setWebHits,
      );
      return;
    }
    if (
      !lines.length ||
      lines.length > 3 ||
      lines.some((line) => [...line].length > 240)
    ) {
      setError("请填写 1–3 条检索式，每行最多 240 字符。");
      return;
    }
    if (source === "google") {
      if (googleSince && !/^[12]\d{3}$/.test(googleSince)) {
        setError("请输入四位起始年份。");
        return;
      }
      void run(
        "正在打开浏览器…",
        () =>
          invoke("open_google_scholar", {
            query: lines[activeGoogleLine],
            since: googleSince ? Number(googleSince) : null,
          }),
        () => {},
      );
      return;
    }
    void run(
      "正在检索 Crossref…",
      (id) => invoke<Result>("discover_papers", { id, queries: lines }),
      setResult,
    );
  };
  const download = async (paper: Candidate) => {
    if (downloadDoi || operation.current) return;
    setDownloadDoi(paper.doi);
    setDownloadMessages((messages) => ({ ...messages, [paper.doi]: "" }));
    await run(
      "正在下载开放全文…",
      (id) =>
        invoke<string>("download_discovery_paper", {
          id,
          doi: paper.doi,
          title: paper.title,
        }).then(
          (paperId) => paperId,
          (reason) => {
            if (mounted.current)
              setDownloadMessages((messages) => ({
                ...messages,
                [paper.doi]: String(reason),
              }));
            return null;
          },
        ),
      (paperId) => {
        if (!paperId) return;
        setResult(
          (old) =>
            old && {
              ...old,
              candidates: old.candidates.map((item) =>
                item.doi === paper.doi ? { ...item, local_id: paperId } : item,
              ),
            },
        );
        setDownloadMessages((messages) => ({
          ...messages,
          [paper.doi]: "已下载入库",
        }));
      },
    );
    if (mounted.current) setDownloadDoi("");
  };

  return (
    <dialog
      ref={dialog}
      className="paper-discovery settings-modal"
      aria-labelledby="discovery-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="panel-heading">
        <h2 id="discovery-title">发现论文</h2>
        <button onClick={onClose}>关闭</button>
      </div>
      <div className="discovery-form">
        <label>
          研究问题
          <textarea
            autoFocus
            value={question}
            maxLength={1200}
            rows={3}
            placeholder="例如，查找用于电池健康状态估计的不确定性量化方法"
            onChange={(event) => setQuestion(event.target.value)}
            disabled={!!stage}
          />
        </label>
        <div className="discovery-actions">
          <select
            aria-label="检索模型"
            value={providerId}
            onChange={(event) => setProviderId(event.target.value)}
            disabled={!!stage}
          >
            <option value="">选择模型</option>
            {providers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <button
            disabled={!provider || !question.trim() || !!stage}
            onClick={() => void plan()}
          >
            生成检索式
          </button>
          {!providers.length && <button onClick={onSettings}>配置模型</button>}
          <button
            disabled={!question.trim() || !!stage}
            onClick={() => {
              setQueries(question.trim().replace(/\s+/g, " "));
              setError("");
            }}
          >
            使用原关键词
          </button>
        </div>
        <label>
          {queryLabel}
          <textarea
            aria-label={queryLabel}
            value={queries}
            rows={3}
            maxLength={722}
            placeholder="每行一条，最多三条。可直接输入，也可编辑模型建议。"
            onChange={(event) => setQueries(event.target.value)}
            disabled={!!stage}
          />
        </label>
        <div className="discovery-actions">
          <label htmlFor="discovery-source">检索来源</label>
          <select
            id="discovery-source"
            value={source}
            disabled={!!stage}
            onChange={(event) => {
              setSource(event.target.value as Source);
              setError("");
            }}
          >
            <option value="crossref">Crossref</option>
            <option value="google">Google 学术</option>
            <option value="deepseek">DeepSeek 网页检索</option>
          </select>
          {source === "google" && (
            <>
              {lines.length > 1 && (
                <select
                  aria-label="要打开的检索式"
                  value={activeGoogleLine}
                  disabled={!!stage}
                  onChange={(event) =>
                    setGoogleLine(Number(event.target.value))
                  }
                >
                  {lines.map((line, index) => (
                    <option key={index} value={index}>
                      {line}
                    </option>
                  ))}
                </select>
              )}
              <input
                aria-label="起始年份"
                placeholder="起始年份"
                inputMode="numeric"
                size={8}
                maxLength={4}
                value={googleSince}
                disabled={!!stage}
                onChange={(event) => setGoogleSince(event.target.value)}
              />
            </>
          )}
        </div>
        {source === "google" && (
          <p className="hint">
            在默认浏览器打开。可用引号查精确标题，用 author:
            查作者，并在结果中查看被引、相关文章和各版本。
          </p>
        )}
        <div className="discovery-actions">
          <button
            className="primary"
            disabled={!queries.trim() || !!stage}
            onClick={() => void search()}
          >
            {source === "google" ? "在 Google 学术打开" : "联网检索"}
          </button>
          {!!stage && <button onClick={cancel}>取消</button>}
          {stage && <span role="status">{stage}</span>}
        </div>
      </div>
      {error && (
        <p className="discovery-error" role="alert">
          {error}
        </p>
      )}
      {source === "crossref" && !!result?.failed_queries.length && (
        <ul className="discovery-error" aria-label="失败的检索式">
          {result.failed_queries.map((query) => (
            <li key={query}>{query}</li>
          ))}
        </ul>
      )}
      {source === "deepseek" && webHits && (
        <section className="discovery-results" aria-label="网页来源">
          <h3>
            {webHits.length
              ? `${webHits.length} 条网页来源`
              : "没有找到匹配网页"}
          </h3>
          {webHits.map((hit, index) => (
            <article key={`${hit.url}:${index}`}>
              <h4>{hit.title}</h4>
              <p>{hit.snippet}</p>
              <p>{new URL(hit.url).hostname}</p>
              <button
                onClick={() =>
                  void invoke("open_search_page", { url: hit.url }).catch(
                    (reason) => setError(String(reason)),
                  )
                }
              >
                打开来源
              </button>
            </article>
          ))}
        </section>
      )}
      {source === "crossref" && result && (
        <section className="discovery-results" aria-label="检索结果">
          <h3>
            {result.candidates.length
              ? `${result.candidates.length} 条 Crossref 结果`
              : result.failed_queries.length
                ? "没有可用的检索结果"
                : "没有找到匹配论文"}
          </h3>
          {result.candidates.map((paper) => (
            <article key={paper.doi}>
              <h4>{paper.title}</h4>
              <p>
                {[paper.authors.join(", "), paper.year, paper.venue]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p>DOI {paper.doi}</p>
              <p>命中检索式 {paper.matched_queries.join(" / ")}</p>
              <div className="discovery-actions">
                <button
                  onClick={() =>
                    void invoke("open_discovery_doi", { doi: paper.doi }).catch(
                      (reason) => setError(String(reason)),
                    )
                  }
                >
                  打开 DOI
                </button>
                {paper.local_id && (
                  <button onClick={() => onOpenPaper(paper.local_id!)}>
                    打开本地文献
                  </button>
                )}
                {!paper.local_id && (
                  <button
                    disabled={!!stage || !!downloadDoi}
                    onClick={() => void download(paper)}
                  >
                    {downloadDoi === paper.doi ? "正在下载…" : "下载 PDF"}
                  </button>
                )}
              </div>
              {downloadMessages[paper.doi] && (
                <p role="status">{downloadMessages[paper.doi]}</p>
              )}
            </article>
          ))}
        </section>
      )}
    </dialog>
  );
}
