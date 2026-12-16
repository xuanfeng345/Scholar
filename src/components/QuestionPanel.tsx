import { isFastTranslation } from "../ai";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PublicProvider, AiSource } from "../ai";
import { citedLines } from "../questions";
import type {
  EvidenceSource,
  QuestionDraft,
  QuestionPreview,
  QuestionThread,
  QuestionTurn,
} from "../questions";
import { suggestedModel, rememberProvider } from "../readingPreferences";
import { Icon } from "./Icon";
import { TaskFeedback } from "./TaskFeedback";

export function QuestionPanel({
  paperId,
  paperTitle,
  onDiscover,
  draft,
  onLocate,
  onClose,
  onSettings,
  onTranslate,
  onPrepareBlocks,
  onBusy,
}: {
  paperId: string;
  paperTitle: string;
  onDiscover: (topic: string, web: boolean) => void;
  draft: QuestionDraft | null;
  onLocate: (source: EvidenceSource) => void;
  onClose: () => void;
  onSettings: () => void;
  onTranslate: () => void;
  onPrepareBlocks: () => Promise<void>;
  onBusy: (busy: boolean) => void;
}) {
  const draftKey = `scholar.question-draft.${paperId}`;
  const [kind, setKind] = useState<"ask" | "formula" | "report">(
    draft?.kind ?? "ask",
  );
  const [formulaChecked, setFormulaChecked] = useState(false);
  const [appliedDraft, setAppliedDraft] = useState("");
  const [question, setQuestion] = useState(() => {
    try {
      return localStorage.getItem(draftKey) ?? "";
    } catch {
      return "";
    }
  });
  const [providers, setProviders] = useState<PublicProvider[]>([]),
    [providerId, setProviderId] = useState("");
  const [threads, setThreads] = useState<QuestionThread[]>([]),
    [threadId, setThreadId] = useState<string | null>(null);
  const [scope, setScope] = useState<"paper" | "selection">(
      draft?.sources.length ? "selection" : "paper",
    ),
    [contextLimit, setContextLimit] = useState(2);
  const [retrySelection, setRetrySelection] = useState<AiSource[] | null>(null);
  const currentSelection = retrySelection ?? draft?.sources ?? [];
  const [preview, setPreview] = useState<QuestionPreview | null>(null),
    [sourceIds, setSourceIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false),
    [preparing, setPreparing] = useState(false),
    [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copiedTurn, setCopiedTurn] = useState("");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  const mounted = useRef(true),
    request = useRef<string | null>(null),
    prepareVersion = useRef(0),
    scroller = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onBusy, onPrepareBlocks });
  callbacks.current = { onBusy, onPrepareBlocks };
  const provider = providers.find((provider) => provider.id === providerId);
  const thread = threads.find((thread) => thread.id === threadId);
  const loadHistory = async () => {
    const data = await invoke<QuestionThread[]>("qa_history", { paperId });
    if (mounted.current) setThreads(data);
    return data;
  };
  useEffect(() => {
    callbacks.current.onBusy(busy);
  }, [busy]);
  useEffect(() => {
    try {
      localStorage.setItem(draftKey, question);
    } catch {}
  }, [question, draftKey]);
  useEffect(() => {
    mounted.current = true;
    void loadHistory()
      .then((data) => {
        if (mounted.current)
          setThreadId(data.find((thread) => thread.turns.length)?.id ?? null);
      })
      .catch((error) => {
        if (mounted.current) setError(String(error));
      });
    const load = () =>
      void invoke<PublicProvider[]>("ai_providers")
        .then((configured) => {
          if (mounted.current) {
            const data = configured.filter((item) => !isFastTranslation(item));
            setProviders(data);
            setProviderId(suggestedModel(data, "question"));
          }
        })
        .catch((error) => {
          if (mounted.current) setError(String(error));
        });
    load();
    window.addEventListener("scholar:model-settings", load);
    return () => {
      mounted.current = false;
      prepareVersion.current++;
      callbacks.current.onBusy(false);
      window.removeEventListener("scholar:model-settings", load);
      const id = request.current;
      request.current = null;
      if (id) void invoke("ai_cancel", { id }).catch(() => {});
    };
  }, [paperId]);
  useEffect(() => {
    prepareVersion.current++;
    setPreview(null);
    setSourceIds([]);
    setScope(draft?.sources.length ? "selection" : "paper");
    setRetrySelection(null);
    setKind(draft?.kind ?? "ask");
    if (draft?.kind === "formula") setQuestion("解释这个公式");
    if (draft?.prefill) setQuestion(draft.prefill);
    setFormulaChecked(false);
    setAppliedDraft(draft?.nonce ?? "");
  }, [draft?.nonce]);
  useEffect(() => {
    setPreview(null);
    setSourceIds([]);
    prepareVersion.current++;
  }, [
    providerId,
    provider?.endpoint,
    provider?.model,
    provider?.name,
    provider?.transport,
    provider?.codex_path,
    provider?.temperature,
    provider?.json_mode,
    provider?.max_output_tokens,
  ]);
  useEffect(() => {
    if (scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [threadId, thread?.turns.length, busy]);
  const invalidate = () => {
    setFormulaChecked(false);
    prepareVersion.current++;
    setPreview(null);
    setSourceIds([]);
    setStatus("");
  };
  const prepare = async (followup?: string) => {
    const text = followup ?? question;
    const task = followup ? "ask" : kind;
    const range = followup ? "paper" : scope;
    if (busy || preparing || !text.trim()) return;
    if (!provider) {
      setError("请先选择模型；已有问答仍可离线阅读。");
      return;
    }
    const version = ++prepareVersion.current;
    setPreparing(true);
    setError("");
    setStatus("正在查找相关原文…");
    setPreview(null);
    try {
      if (range === "paper") await callbacks.current.onPrepareBlocks();
      else if (task === "formula") {
        try {
          await callbacks.current.onPrepareBlocks();
        } catch {
          /* The selected formula still works without a complete paragraph index. */
        }
      }
      const result = await invoke<QuestionPreview>("qa_prepare", {
        input: {
          kind: task,
          paper_id: paperId,
          thread_id: threadId,
          provider_id: provider.id,
          question: text,
          scope: range,
          selection: range === "selection" ? currentSelection : [],
          context_limit: task === "report" ? 0 : contextLimit,
        },
      });
      if (!mounted.current || version !== prepareVersion.current) return;
      setPreview(result);
      setThreadId(result.thread_id);
      setSourceIds(result.sources.map((source) => source.id));
      setStatus(
        result.sources.length || result.kind === "ask"
          ? ""
          : "没有找到相关原文，请换个问题。",
      );
    } catch (error) {
      if (mounted.current && version === prepareVersion.current) {
        setError(String(error));
        setStatus("");
      }
    } finally {
      if (mounted.current) setPreparing(false);
    }
  };
  const autoPrepared = useRef("");
  useEffect(() => {
    if (
      appliedDraft !== draft?.nonce ||
      draft?.kind !== "formula" ||
      kind !== "formula" ||
      !provider ||
      !currentSelection.length ||
      busy ||
      preparing
    )
      return;
    const key = JSON.stringify([
      draft.nonce,
      provider.id,
      provider.endpoint,
      provider.model,
    ]);
    if (autoPrepared.current === key) return;
    autoPrepared.current = key;
    void prepare();
  }, [
    draft?.nonce,
    appliedDraft,
    kind,
    provider?.id,
    provider?.endpoint,
    provider?.model,
    busy,
    preparing,
  ]);
  const send = async () => {
    if (!preview || (!sourceIds.length && preview.kind !== "ask") || busy)
      return;
    if (preview.formula_review_required && !formulaChecked) return;
    const id = crypto.randomUUID();
    request.current = id;
    setBusy(true);
    setError("");
    setStatus(`${preview.target.name} 正在回答…`);
    rememberProvider(preview.target.id, "question");
    try {
      const result = await invoke<QuestionTurn>("qa_send", {
        request: {
          formula_checked: formulaChecked,
          id,
          preview_id: preview.id,
          source_ids: sourceIds,
          allow_remote: true,
          force: false,
        },
      });
      if (!mounted.current || request.current !== id) return;
      setThreadId(result.thread_id);
      setQuestion("");
      setPreview(null);
      setSourceIds([]);
      setStatus(result.cached ? "已载入历史结果。" : "已保存。");
    } catch (error) {
      if (mounted.current && request.current === id) {
        setError(String(error));
        setStatus("");
      }
    } finally {
      if (mounted.current) {
        void loadHistory().catch(() => {});
        if (request.current === id) {
          request.current = null;
          setBusy(false);
        }
      }
    }
  };
  const stop = () => {
    const id = request.current;
    request.current = null;
    if (id) void invoke("ai_cancel", { id }).catch(() => {});
    setBusy(false);
    setStatus("已取消。");
  };
  const retry = (turn: QuestionTurn) => {
    if (busy) return;
    invalidate();
    setQuestion(turn.question);
    setKind(turn.kind as "ask" | "formula" | "report");
    setRetrySelection(
      turn.scope === "selection"
        ? turn.sources
            .filter(
              (source) =>
                turn.kind !== "formula" ||
                !source.origin ||
                source.origin === "selection",
            )
            .map((source) => ({
              id: source.id,
              page: source.page,
              quads: source.quads,
              quote: source.quote,
            }))
        : null,
    );
    setScope(turn.scope);
    setStatus("可以重新提问。");
  };
  const exportMarkdown = async () => {
    try {
      const saved = await invoke<boolean>("export_paper", {
        id: paperId,
        format: "md",
      });
      if (saved && mounted.current)
        setStatus("论文、翻译、批注与问答已导出 Markdown。");
    } catch (error) {
      if (mounted.current) setError(String(error));
    }
  };
  const visibleThreads = threads.filter((thread) => thread.turns.length);
  const errorInHistory = thread?.turns.some((turn) => turn.error === error);
  const copyAnswer = async (turn: QuestionTurn) => {
    if (!turn.answer) return;
    try {
      const text = turn.answer.sections
        .map((section) => {
          const references = section.evidence
            .map((evidence) => {
              const source = turn.sources.find(
                (source) => source.id === evidence.block_id,
              );
              return source
                ? `第 ${source.page + 1} 页：${evidence.quote}`
                : "";
            })
            .filter(Boolean)
            .join("\n");
          return `${section.title}\n${section.text}${references ? `\n${references}` : ""}`;
        })
        .join("\n\n");
      await navigator.clipboard.writeText(text);
      if (!mounted.current) return;
      setCopiedTurn(turn.id);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedTurn(""), 1800);
    } catch (error) {
      if (mounted.current) setError(String(error));
    }
  };
  return (
    <aside
      className="ai-panel reading-assistant question-panel"
      aria-label="论文问答"
    >
      <header className="assistant-heading">
        <div
          className="assistant-tabs"
          role="tablist"
          aria-label="阅读辅助模式"
        >
          <button role="tab" aria-selected={false} onClick={onTranslate}>
            翻译
          </button>
          <button role="tab" aria-selected={true}>
            提问
          </button>
        </div>
        <div className="assistant-heading-actions">
          <button
            title="新对话，保留已有记录"
            aria-label="新建论文对话"
            disabled={busy}
            onClick={() => {
              invalidate();
              setThreadId(null);
              setHistoryOpen(false);
              setStatus("新对话");
            }}
          >
            ＋
          </button>
          <button
            aria-label="查看问答历史"
            title="本地问答历史"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((value) => !value)}
          >
            <Icon name="recent" size={17} />
          </button>
          <button aria-label="关闭论文问答" title="关闭" onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </div>
      </header>
      {historyOpen && (
        <div className="assistant-history">
          <label>
            本地对话
            <select
              aria-label="论文问答历史"
              disabled={busy}
              value={threadId ?? ""}
              onChange={(event) => {
                invalidate();
                setThreadId(event.target.value || null);
              }}
            >
              <option value="">新对话</option>
              {visibleThreads.map((thread) => (
                <option key={thread.id} value={thread.id}>
                  {thread.title}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => void exportMarkdown()}>导出 Markdown</button>
        </div>
      )}
      <div className="ai-panel-scroll question-scroll" ref={scroller}>
        {!thread?.turns.length && !preview && (
          <div className="question-empty">
            <h3>读懂这篇论文</h3>
            <p>研究问题、方法、实验，你想先了解什么？</p>
            <div className="question-suggestions">
              {[
                "这篇论文的主要贡献是什么？",
                "论文的方法如何实现？",
                "实验结果和局限有哪些？",
              ].map((text) => (
                <button
                  key={text}
                  onClick={() => {
                    invalidate();
                    setQuestion(text);
                  }}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        {thread?.turns.map((turn) => (
          <article
            className="question-turn"
            key={turn.id}
            data-turn-id={turn.id}
          >
            <p className="question-bubble">{turn.question}</p>
            {turn.answer ? (
              <>
                {turn.answer.status !== "supported" && (
                  <div className={`answer-state ${turn.answer.status}`}>
                    {turn.answer.status === "insufficient"
                      ? "当前证据不足"
                      : turn.answer.status === "partial"
                        ? "部分信息缺失"
                        : "基于模型知识"}
                  </div>
                )}
                {turn.answer.sections.map((section, index) => {
                  const content = (
                    <section
                      className={`answer-section ${section.basis}`}
                      key={index}
                    >
                      <div className="answer-section-heading">
                        <h3>{section.title}</h3>
                        {section.basis !== "source" && (
                          <small>
                            {section.basis === "inference"
                              ? "AI 推断"
                              : section.basis === "knowledge"
                                ? "模型知识"
                                : "证据不足"}
                          </small>
                        )}
                      </div>
                      <p>{section.text}</p>
                      {section.evidence.length > 0 && (
                        <div className="answer-citations">
                          {section.evidence.map((evidence, index) => {
                            const match = turn.sources.find(
                              (item) => item.id === evidence.block_id,
                            );
                            const source =
                              match && citedLines(match, evidence.quote);
                            return (
                              source && (
                                <details key={index}>
                                  <summary title="展开或收起引文">
                                    <button
                                      aria-label={`引用第 ${source.page + 1} 页原文`}
                                      data-block-id={source.block_id}
                                      onClick={(event) => {
                                        event.preventDefault();
                                        onLocate(source);
                                      }}
                                    >
                                      第 {source.page + 1} 页{" "}
                                      {source.origin === "ocr" ? "· OCR" : ""}{" "}
                                      ↗
                                    </button>
                                    <span aria-label="展开引文">⌄</span>
                                  </summary>
                                  <blockquote>{evidence.quote}</blockquote>
                                  <button
                                    className="source-location"
                                    onClick={() => onLocate(source)}
                                  >
                                    定位原文段落 ↗
                                  </button>
                                </details>
                              )
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                  return turn.kind === "formula" &&
                    ["derivation", "method"].includes(section.key ?? "") ? (
                    <details className="formula-detail" key={index}>
                      <summary>{section.title}</summary>
                      {content}
                    </details>
                  ) : (
                    content
                  );
                })}
                <div className="question-turn-meta">
                  <details className="answer-model-details">
                    <summary>
                      {turn.target.name}
                      {turn.cached ? " · 本地结果" : ""}
                    </summary>
                    <span>{turn.target.model}</span>
                  </details>
                  <button
                    title="复制回答与原文引用"
                    onClick={() => void copyAnswer(turn)}
                  >
                    <Icon name="copy" size={14} />
                    {copiedTurn === turn.id ? "已复制" : "复制"}
                  </button>
                  <button
                    title="导出整篇文献的笔记与问答"
                    onClick={() => void exportMarkdown()}
                  >
                    导出
                  </button>
                </div>
                {turn.kind === "ask" && turn.id === thread.turns.at(-1)?.id && (
                  <div className="question-followups" aria-label="继续探索">
                    {(turn.answer.followups?.length
                      ? turn.answer.followups
                      : [
                          "这项研究可以解决哪些实际问题？",
                          "这种方法在哪些条件下可能失效？",
                          "后续研究如何改进了这个方法？",
                        ]
                    ).map((text) => (
                      <button
                        key={text}
                        disabled={busy || preparing}
                        onClick={() => {
                          invalidate();
                          setQuestion(text);
                          setKind("ask");
                          setScope("paper");
                          setRetrySelection(null);
                          void prepare(text);
                        }}
                      >
                        {text}
                      </button>
                    ))}
                    <div className="question-search-actions">
                      <button
                        onClick={() =>
                          onDiscover(`${paperTitle} ${turn.question}`, false)
                        }
                      >
                        查相关论文
                      </button>
                      <button
                        onClick={() =>
                          onDiscover(`${paperTitle} ${turn.question}`, true)
                        }
                      >
                        查网页来源
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="question-failed">
                {turn.status === "running" ? (
                  <p role="status">正在处理…</p>
                ) : (
                  <TaskFeedback error={turn.error || "任务未完成"} />
                )}
                {turn.status !== "running" && (
                  <button disabled={busy} onClick={() => retry(turn)}>
                    重新准备并重试
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
        {busy && (
          <div className="question-waiting" role="status">
            <span className="loading-dot" />
            {provider?.name ?? "联网模型"} 正在回答…
          </div>
        )}
        {preview && !busy && (
          <section className="question-preview" aria-label="问答发送预览">
            <div className="question-preview-header">
              <h3>
                {preview.kind === "formula"
                  ? "解释公式"
                  : sourceIds.length
                    ? "问答预览"
                    : "仅发送问题与论文信息"}
              </h3>
              {preview.sources.length > 1 &&
                sourceIds.length < preview.sources.length && (
                  <button
                    type="button"
                    className="source-pick-all"
                    onClick={() =>
                      setSourceIds(preview.sources.map((s) => s.id))
                    }
                  >
                    全选原文
                  </button>
                )}
            </div>
            <p>
              提交给 <strong>{preview.target.name}</strong> ·{" "}
              {preview.target.model}
            </p>
            {preview.kind === "ask" && (
              <p>回答可包含模型知识，论文引文会单独标注。</p>
            )}
            <details className="related-sources">
              <summary>
                <span>
                  已选原文 {sourceIds.length} / {preview.sources.length} 段
                </span>
                <span className="source-summary-action">查看与调整</span>
              </summary>
              {preview.sources.map((source, index) => (
                <details key={source.id} className="question-preview-source">
                  <summary>
                    <label onClick={(event) => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`发送第 ${source.page + 1} 页证据 ${index + 1}`}
                        checked={sourceIds.includes(source.id)}
                        onChange={(event) =>
                          setSourceIds((ids) =>
                            event.target.checked
                              ? [...ids, source.id]
                              : ids.filter((id) => id !== source.id),
                          )
                        }
                      />
                      第 {source.page + 1} 页 ·{" "}
                      {source.origin === "ocr"
                        ? "OCR 识别"
                        : source.origin === "selection"
                          ? "选中内容"
                          : source.origin === "formula"
                            ? "公式段落"
                            : source.origin === "nearby"
                              ? "附近解释"
                              : source.origin === "definition"
                                ? "符号定义"
                                : `片段 ${index + 1}`}
                    </label>
                    {preview.sources.length > 1 && (
                      <button
                        type="button"
                        className="source-pick-only"
                        aria-label={`只选第 ${source.page + 1} 页片段 ${index + 1}`}
                        disabled={
                          sourceIds.length === 1 && sourceIds[0] === source.id
                        }
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          setSourceIds([source.id]);
                        }}
                      >
                        只选此段
                      </button>
                    )}
                    <span>原文</span>
                  </summary>
                  <p>{source.quote}</p>
                  <button
                    className="source-location"
                    onClick={() => onLocate(source)}
                  >
                    查看原文 ↗
                  </button>
                </details>
              ))}
              <details>
                <summary>带入 {preview.context.length} 轮历史对话</summary>
                {preview.context.map((context) => (
                  <div className="question-context" key={context.turn_id}>
                    <strong>{context.question}</strong>
                    <p>{context.answer}</p>
                    {context.truncated && <small>长内容已截取</small>}
                  </div>
                ))}
              </details>
            </details>
            {preview.formula_review_required && (
              <label className="formula-check">
                <input
                  type="checkbox"
                  checked={formulaChecked}
                  onChange={(event) => setFormulaChecked(event.target.checked)}
                />
                部分符号未识别，使用当前文字解释
              </label>
            )}
          </section>
        )}
        {error && !errorInHistory && <TaskFeedback error={error} />}
        {!busy &&
          status &&
          !["已载入历史结果。", "已保存。"].includes(status) && (
            <p className="ai-status" role="status">
              {status}
            </p>
          )}
      </div>
      <footer className="assistant-footer question-composer">
        <div className="question-task">
          <select
            aria-label="科研辅助任务"
            value={kind}
            disabled={busy || preparing}
            onChange={(event) => {
              const value = event.target.value as "ask" | "formula" | "report";
              invalidate();
              setKind(value);
              if (value === "report") {
                setScope("paper");
                setThreadId(null);
                setQuestion("生成这篇论文的研究档案。");
              }
              if (value === "formula") {
                setScope("selection");
                setQuestion("解释这个公式");
              }
            }}
          >
            <option value="ask">论文问答</option>
            <option value="formula">公式解释</option>
            <option value="report">研究档案</option>
          </select>
          {kind === "formula" && !currentSelection.length && (
            <small>请先在 PDF 选中公式与相邻定义</small>
          )}
        </div>
        {kind === "ask" && (
          <div className="question-scope">
            <select
              aria-label="论文提问范围"
              value={scope}
              disabled={busy || preparing || kind !== "ask"}
              onChange={(event) => {
                invalidate();
                setScope(event.target.value as "paper" | "selection");
              }}
            >
              <option value="paper">整篇论文检索</option>
              <option value="selection" disabled={!currentSelection.length}>
                当前选段
              </option>
            </select>
            <select
              aria-label="问答上下文轮数"
              value={contextLimit}
              disabled={busy || preparing}
              onChange={(event) => {
                invalidate();
                setContextLimit(Number(event.target.value));
              }}
            >
              <option value={0}>不带历史</option>
              <option value={2}>最近 2 轮</option>
              <option value={4}>最近 4 轮</option>
            </select>
          </div>
        )}
        <textarea
          aria-label="论文问题"
          placeholder={
            thread?.turns.length ? "继续提问…" : "输入你想了解的问题…"
          }
          rows={kind === "formula" ? 1 : 3}
          maxLength={2000}
          value={question}
          disabled={busy}
          onKeyDown={(event) => {
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key === "Enter" &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              if (!busy && !preparing) void (preview ? send() : prepare());
            }
          }}
          onChange={(event) => {
            invalidate();
            setQuestion(event.target.value);
          }}
        />
        <div className="question-actions">
          {busy ? (
            <button className="assistant-stop" onClick={stop}>
              取消问答
            </button>
          ) : preview ? (
            <>
              <button
                onClick={() => {
                  setPreview(null);
                  setStatus("");
                }}
              >
                返回编辑
              </button>
              <button
                className="primary"
                aria-label={
                  preview.kind === "formula"
                    ? "发送并解释"
                    : "发送问题与已勾选原文"
                }
                title="发送所选原文与问题 · Ctrl+Enter"
                disabled={
                  (!sourceIds.length && preview.kind !== "ask") ||
                  (preview.formula_review_required && !formulaChecked)
                }
                onClick={() => void send()}
              >
                {preview.kind === "formula"
                  ? "发送并解释"
                  : sourceIds.length
                    ? `发送 · ${sourceIds.length} 段`
                    : "发送"}
              </button>
            </>
          ) : (
            <button
              className="primary"
              aria-label="检索证据并预览"
              title="查找相关原文，预览后发送 · Ctrl+Enter"
              aria-busy={preparing}
              disabled={
                preparing ||
                !question.trim() ||
                !provider ||
                (kind === "formula" && !currentSelection.length)
              }
              onClick={() => void prepare()}
            >
              {preparing ? "正在查找原文…" : "准备回答"}
            </button>
          )}
        </div>
        <div className="assistant-provider">
          <select
            aria-label="论文问答模型"
            value={providerId}
            disabled={busy}
            onChange={(event) => {
              invalidate();
              setProviderId(event.target.value);
              rememberProvider(event.target.value, "question");
            }}
          >
            {!providerId && (
              <option value="" disabled>
                {providers.length ? "选择联网模型" : "尚未配置模型"}
              </option>
            )}
            {providers.map((provider) => (
              <option value={provider.id} key={provider.id}>
                {provider.name} · {provider.model}
              </option>
            ))}
          </select>
          <button
            aria-label="问答模型设置"
            title="模型设置"
            onClick={onSettings}
          >
            <Icon name="settings" size={16} />
          </button>
        </div>
      </footer>
    </aside>
  );
}
