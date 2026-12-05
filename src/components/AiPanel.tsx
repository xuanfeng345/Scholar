import { isFastTranslation, modelDestination } from "../ai";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  AiDraft,
  AiKind,
  AiRecord,
  AiSource,
  PublicProvider,
} from "../ai";
import {
  preferredProvider,
  quickEnabled,
  rememberProvider,
  rememberRoute,
  routeKey,
} from "../readingPreferences";
import { Icon } from "./Icon";
import { TaskFeedback } from "./TaskFeedback";
import { confirmAction } from "./ConfirmationHost";
import type { TranslationFocus, TranslationLink } from "../bilingual";
export function AiPanel({
  paperId,
  draft,
  onLocate,
  onClose,
  onSettings,
  onDirty,
  focus,
  links = [],
  mappingStatus = "",
  onPrepareMapping,
  onRecordChanged,
  onFocusReady,
  onLocateTranslation,
  onQuestion,
}: {
  paperId: string;
  draft: AiDraft | null;
  onLocate: (source: AiSource) => void;
  onClose: () => void;
  onSettings: () => void;
  onDirty: (dirty: boolean) => void;
  focus?: TranslationFocus | null;
  links?: TranslationLink[];
  mappingStatus?: string;
  onPrepareMapping?: () => void;
  onRecordChanged?: () => void;
  onFocusReady?: (recordId: string, sourceId: string) => void;
  onLocateTranslation?: (recordId: string, sourceId: string) => void;
  onQuestion?: (sources: AiSource[]) => void;
}) {
  const [edits, setEdits] = useState<string[] | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const dirtyCallback = useRef(onDirty);
  dirtyCallback.current = onDirty;
  useEffect(() => {
    dirtyCallback.current(edits !== null);
  }, [edits]);
  useEffect(() => () => dirtyCallback.current(false), []);
  const canDiscard = async () =>
    !edits || (await confirmAction("本地修订尚未保存，确认放弃这些编辑？"));
  const [providers, setProviders] = useState<PublicProvider[]>([]);
  const [providerId, setProviderId] = useState("");
  const [history, setHistory] = useState<AiRecord[]>([]);
  const [record, setRecord] = useState<AiRecord | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [rememberOnSend, setRememberOnSend] = useState(false);
  const [quick, setQuick] = useState(false);
  const [emptyKind, setEmptyKind] = useState<AiKind>("translate");
  const [copied, setCopied] = useState(false);
  const [activeSource, setActiveSource] = useState<string | null>(null);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const mappingCallbacks = useRef({ onRecordChanged, onFocusReady });
  mappingCallbacks.current = { onRecordChanged, onFocusReady };
  useEffect(() => {
    if (record) mappingCallbacks.current.onRecordChanged?.();
  }, [record?.id, record?.edited_at]);
  const autoHandled = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const request = useRef<string | null>(null);
  const mounted = useRef(true);
  const working = useRef<AiDraft | null>(null);
  const [current, setCurrent] = useState<AiDraft | null>(draft);
  working.current = current;
  const stop = () => {
    const id = request.current;
    request.current = null;
    if (id) void invoke("ai_cancel", { id }).catch(() => {});
    setBusy(false);
    setStatus("已取消。");
  };
  useEffect(() => {
    mounted.current = true;
    void invoke<AiRecord[]>("ai_history", { paperId })
      .then((data) => {
        if (mounted.current) {
          setHistory(data);
          if (!working.current && !focusRef.current) setRecord(data[0] ?? null);
        }
      })
      .catch((e) => {
        if (mounted.current) setError(String(e));
      });
    return () => {
      mounted.current = false;
      const id = request.current;
      request.current = null;
      if (id) void invoke("ai_cancel", { id }).catch(() => {});
    };
  }, [paperId]);
  useEffect(() => {
    if (!focus) return;
    let disposed = false;
    void (async () => {
      if (!(await canDiscard()) || disposed) return;
      stop();
      try {
        const result = await invoke<AiRecord>("ai_get_record", {
          paperId,
          recordId: focus.recordId,
        });
        if (disposed || !mounted.current) return;
        setEdits(null);
        setCurrent(null);
        setRecord(result);
        setShowOriginal(false);
        setHistoryOpen(false);
        setActiveSource(focus.sourceId);
        setError("");
        setStatus("已定位本地译文，没有发送模型请求。");
        mappingCallbacks.current.onFocusReady?.(result.id, focus.sourceId);
      } catch (error) {
        if (!disposed && mounted.current) setError(String(error));
      }
    })();
    return () => {
      disposed = true;
    };
  }, [focus?.nonce, paperId]);
  useEffect(() => {
    if (!activeSource) return;
    requestAnimationFrame(() => {
      const element = Array.from(
        scroller.current?.querySelectorAll<HTMLElement>("[data-source-id]") ??
          [],
      ).find((el) => el.dataset.sourceId === activeSource);
      element?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }, [activeSource, record?.id]);
  // No network call: provider refresh makes newly saved settings available.
  useEffect(() => {
    let alive = true;
    const load = () =>
      void invoke<PublicProvider[]>("ai_providers")
        .then((data) => {
          if (alive) {
            setProviders(data);
            setProviderId((id) => (data.some((p) => p.id === id) ? id : ""));
          }
        })
        .catch((e) => {
          if (alive) setError(String(e));
        });
    load();
    window.addEventListener("scholar:model-settings", load);
    return () => {
      alive = false;
      window.removeEventListener("scholar:model-settings", load);
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    void (async () => {
      if (!draft || !(await canDiscard()) || disposed) return;
      setEdits(null);
      setActiveSource(null);
      setShowOriginal(false);
      stop();
      setCurrent(draft);
      setRecord(null);
      setError("");
      setStatus("");
    })();
    return () => {
      disposed = true;
    };
  }, [draft?.nonce]);
  const kind = current?.kind ?? record?.kind ?? emptyKind;
  const providersFor = (task: AiKind) =>
    providers.filter((p) => isFastTranslation(p) === (task === "translate"));
  const selectProvider = (task: AiKind) => {
    const options = providersFor(task);
    if (task === "translate") return options[0];
    return (
      options.find((p) => p.id === providerId) ??
      options.find((p) => p.id === preferredProvider()) ??
      options[0]
    );
  };
  const availableProviders = providersFor(kind);
  const provider = selectProvider(kind);
  const send = async (force = false, selected?: AiDraft) => {
    const input =
      selected ??
      current ??
      (record
        ? {
            kind: record.kind,
            sources: record.sources,
            nonce: crypto.randomUUID(),
          }
        : null);
    if (!input || busy) return;
    const provider = selectProvider(input.kind);
    if (!provider) return;
    if (rememberOnSend && input.kind === "summarize") {
      rememberRoute(provider, true);
      setQuick(quickEnabled(provider));
    }
    if (!isFastTranslation(provider)) rememberProvider(provider.id);
    setCopied(false);
    setHistoryOpen(false);
    const id = crypto.randomUUID();
    request.current = id;
    setBusy(true);
    setError("");
    setRecord(null);
    setCurrent(input);
    setStatus(
      input.kind === "translate" ? "正在翻译选段…" : "正在整理选段要点…",
    );
    try {
      const result = await invoke<AiRecord>("ai_run", {
        request: {
          id,
          paper_id: paperId,
          provider_id: provider.id,
          kind: input.kind,
          sources: input.sources,
          expected_endpoint: provider.endpoint,
          expected_model: provider.model,
          allow_remote: !provider.local,
          force,
        },
      });
      if (!mounted.current || request.current !== id) return;
      setRecord(result);
      setStatus(
        result.cached
          ? "已读取本地缓存，本次没有发送请求。"
          : "结果已保存到本地。",
      );
      setHistory((old) =>
        [result, ...old.filter((r) => r.id !== result.id)].slice(0, 100),
      );
    } catch (e) {
      if (mounted.current && request.current === id) {
        setError(String(e));
        setStatus("");
      }
    } finally {
      if (mounted.current && request.current === id) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  const displayOutput =
    record && !showOriginal
      ? (record.edited_output ?? record.output)
      : record?.output;
  const displayWarnings =
    record && !showOriginal
      ? (record.edited_warnings ?? record.warnings)
      : record?.warnings;
  const saveEdit = async () => {
    if (!record || !edits) return;
    setSavingEdit(true);
    setError("");
    try {
      const result = await invoke<AiRecord>("ai_edit_record", {
        id: record.id,
        texts: edits,
        expectedEditedAt: record.edited_at,
      });
      if (!mounted.current) return;
      setRecord(result);
      setHistory((old) => old.map((r) => (r.id === result.id ? result : r)));
      setEdits(null);
      setShowOriginal(false);
      setStatus("本地修订已保存，模型原始结果仍保留。没有发送请求。");
    } catch (e) {
      if (mounted.current) setError(String(e));
    } finally {
      if (mounted.current) setSavingEdit(false);
    }
  };
  const exportResults = (format: string) =>
    void invoke<boolean>("export_paper", { id: paperId, format })
      .then((saved) => {
        if (mounted.current && saved)
          setStatus("文献信息、笔记与已保存的翻译/总结已导出。");
      })
      .catch((e) => {
        if (mounted.current) setError(String(e));
      });
  useEffect(() => {
    if (!provider) {
      setQuick(false);
      return;
    }
    setQuick(quickEnabled(provider));
    setRememberOnSend(false);
  }, [provider && routeKey(provider)]);
  useEffect(() => {
    if (
      !current ||
      current.nonce !== draft?.nonce ||
      !provider ||
      autoHandled.current === current.nonce ||
      edits
    )
      return;
    autoHandled.current = current.nonce;
    if (current.kind === "translate" || quickEnabled(provider))
      void send(false, current);
  }, [current?.nonce, provider && routeKey(provider)]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [current?.nonce, record?.id]);
  const sources = current?.sources ?? record?.sources ?? [];
  const charCount = sources.reduce((n, s) => n + [...s.quote].length, 0);
  const beginEdit = () => {
    if (!record) return;
    const output = record.edited_output ?? record.output;
    setEdits(
      record.kind === "translate"
        ? output.blocks.map((b) => b.translation)
        : output.points.map((p) => p.text),
    );
    setShowOriginal(false);
    if (menu.current) menu.current.open = false;
  };
  const chooseKind = async (next: AiKind) => {
    if (next === kind || busy || savingEdit || !(await canDiscard())) return;
    setEdits(null);
    setEmptyKind(next);
    if (!sources.length) return;
    const input = { kind: next, sources, nonce: crypto.randomUUID() };
    setCurrent(input);
    setRecord(null);
    setError("");
    setStatus("");
    const route = selectProvider(next);
    if (route && (next === "translate" || quickEnabled(route)))
      void send(false, input);
  };
  const copyResult = async () => {
    if (!record || !displayOutput) return;
    const text =
      record.kind === "translate"
        ? displayOutput.blocks.map((b) => b.translation).join("\n\n")
        : displayOutput.points
            .map((p, i) => `${i + 1}. ${p.text}`)
            .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError("无法写入剪贴板，请选择文字复制。");
    }
  };
  const receiver = provider ? modelDestination(provider) : "";
  const warningCount = displayWarnings?.length ?? 0;
  return (
    <aside className="ai-panel reading-assistant" aria-label="选段翻译与总结">
      <header className="assistant-heading">
        <div
          className="assistant-tabs"
          role="tablist"
          aria-label="阅读辅助模式"
        >
          <button
            role="tab"
            aria-selected={kind === "translate"}
            disabled={busy || savingEdit}
            onClick={() => chooseKind("translate")}
          >
            翻译
          </button>
          <button
            role="tab"
            aria-selected={kind === "summarize"}
            disabled={busy || savingEdit}
            onClick={() => chooseKind("summarize")}
          >
            总结
          </button>
          {onQuestion && (
            <button
              role="tab"
              aria-selected={false}
              title="针对当前原文提问"
              onClick={() => onQuestion(sources)}
            >
              提问
            </button>
          )}
        </div>
        <div className="assistant-controls">
          <button
            className={historyOpen ? "active" : ""}
            aria-label="查看翻译与总结历史"
            title="本地历史"
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            <Icon name="recent" size={17} />
          </button>
          <button
            aria-label="关闭译文与总结"
            title="关闭"
            onClick={async () => {
              if (!savingEdit && (await canDiscard())) onClose();
            }}
          >
            <Icon name="close" size={17} />
          </button>
        </div>
      </header>
      {historyOpen && (
        <div className="assistant-history">
          <label>
            本地历史
            <select
              aria-label="翻译总结历史"
              value={record?.id ?? ""}
              disabled={busy || savingEdit}
              onChange={async (e) => {
                const select = e.currentTarget;
                const id = select.value;
                if (!(await canDiscard())) {
                  select.value = record?.id ?? "";
                  return;
                }
                const item = history.find((r) => r.id === id);
                if (item) {
                  setEdits(null);
                  setShowOriginal(false);
                  setCurrent(null);
                  setRecord(item);
                  setError("");
                  setStatus("已读取本地历史。");
                  setHistoryOpen(false);
                }
              }}
            >
              <option value="">当前选段</option>
              {history.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.kind === "translate" ? "翻译" : "总结"} · 第{" "}
                  {item.sources[0].page + 1} 页 ·{" "}
                  {new Date(item.created).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          {!history.length && <p>暂无保存的结果</p>}
        </div>
      )}
      {mappingStatus && (
        <div className="mapping-status" role="status" aria-label="段落映射状态">
          <span>{mappingStatus}</span>
          {onPrepareMapping && (
            <button onClick={onPrepareMapping} title="加载段落">
              重试定位
            </button>
          )}
        </div>
      )}
      <div className="ai-panel-scroll" ref={scroller}>
        {sources.length > 0 && !(record?.kind === "translate" && !edits) && (
          <div className="selection-context">
            <button
              className="source-location"
              onClick={() => onLocate((record?.sources ?? sources)[0])}
            >
              第 {sources[0].page + 1} 页
              {sources.length > 1 ? `等 ${sources.length} 页` : ""} ↗
            </button>
            <span>{charCount} 字符</span>
            <span>{kind === "translate" ? "原文 → 简体中文" : "选段要点"}</span>
          </div>
        )}
        {record ? (
          <section
            className="ai-output"
            aria-label={
              record.kind === "translate" ? "选段译文" : "选段总结结果"
            }
          >
            {record.edited_output && (
              <div className="local-revision">
                <span>{showOriginal ? "模型原始结果" : "本地修订"}</span>
                <button
                  disabled={!!edits}
                  onClick={() => setShowOriginal(!showOriginal)}
                >
                  {showOriginal ? "查看本地修订" : "查看模型原始结果"}
                </button>
              </div>
            )}
            {edits ? (
              <div className="ai-local-editor">
                {edits.map((text, i) => (
                  <label key={i}>
                    {record.kind === "translate" ? "译文" : "要点"} {i + 1}
                    <textarea
                      autoFocus={i === 0}
                      aria-label={`本地修订 ${i + 1}`}
                      disabled={savingEdit}
                      value={text}
                      onChange={(e) =>
                        setEdits(
                          (old) =>
                            old?.map((v, j) =>
                              j === i ? e.target.value : v,
                            ) ?? null,
                        )
                      }
                    />
                  </label>
                ))}
                <div className="edit-actions">
                  <button
                    className="primary"
                    disabled={savingEdit}
                    onClick={() => void saveEdit()}
                  >
                    {savingEdit ? "保存中…" : "保存修订"}
                  </button>
                  <button
                    disabled={savingEdit}
                    onClick={async () => {
                      if (await canDiscard()) setEdits(null);
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : record.kind === "translate" ? (
              displayOutput!.blocks.map((block) => {
                const link = links.find(
                  (link) =>
                    link.record_id === record.id && link.source_id === block.id,
                );
                const source = record.sources.find(
                  (source) => source.id === block.id,
                );
                const locate = () => {
                  setActiveSource(block.id);
                  if (onLocateTranslation)
                    onLocateTranslation(record.id, block.id);
                  else if (source) onLocate(source);
                };
                return (
                  <div
                    className={`translation-block ${activeSource === block.id ? "linked-active" : ""}`}
                    key={block.id}
                    data-source-id={block.id}
                    data-record-id={record.id}
                    onClick={() => {
                      if (getSelection()?.isCollapsed !== false) locate();
                    }}
                  >
                    <div className="translation-anchor">
                      <button
                        className="source-location"
                        aria-label={`定位第 ${(source?.page ?? 0) + 1} 页原文段落`}
                        onClick={(event) => {
                          event.stopPropagation();
                          locate();
                        }}
                      >
                        第 {(source?.page ?? 0) + 1} 页 ↗
                      </button>
                      {link?.confidence === "low" && (
                        <small className="low-confidence">按页定位</small>
                      )}
                    </div>
                    <p>{block.translation}</p>
                  </div>
                );
              })
            ) : (
              <ol className="summary-points">
                {displayOutput!.points.map((point, i) => (
                  <li key={i}>
                    <p>{point.text}</p>
                    {point.evidence.map((e, j) => (
                      <details className="point-evidence" key={j}>
                        <summary>
                          原文依据 · 第{" "}
                          {(record.sources.find((s) => s.id === e.block_id)
                            ?.page ?? 0) + 1}{" "}
                          页
                        </summary>
                        <button
                          className="evidence-quote"
                          onClick={() => {
                            const source = record.sources.find(
                              (s) => s.id === e.block_id,
                            );
                            if (source) onLocate(source);
                          }}
                        >
                          “{e.quote}”<small>定位原文 ↗</small>
                        </button>
                      </details>
                    ))}
                  </li>
                ))}
              </ol>
            )}
            {warningCount > 0 && (
              <details className="check-warnings">
                <summary>{warningCount} 项待核对</summary>
                <ul className="ai-warnings">
                  {displayWarnings!.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
            {!edits && (
              <div className="result-actions">
                <button onClick={() => void copyResult()}>
                  <Icon name="copy" size={15} />
                  {copied ? "已复制" : "复制"}
                </button>
                <button onClick={beginEdit}>
                  <Icon name="edit" size={15} />
                  修订
                </button>
                <span>{record.cached ? "本地结果" : "已保存"}</span>
              </div>
            )}
          </section>
        ) : busy ? (
          <div className="assistant-loading" role="status">
            <span className="loading-dot" />
            {kind === "translate" ? "正在翻译选段…" : "正在整理选段要点…"}
            <div className="loading-lines">
              <i />
              <i />
              <i />
            </div>
          </div>
        ) : sources.length ? (
          <div className="assistant-ready">
            <h3>{kind === "translate" ? "翻译这段原文" : "总结这段原文"}</h3>
            <p className="source-preview">
              {sources.map((s) => s.quote).join("\n\n")}
            </p>
          </div>
        ) : (
          <div className="ai-empty">
            <Icon name="translate" size={30} />
            <h3>选中一段，开始阅读</h3>
            <p>在论文中划选文字，再点“翻译选段”或“总结选段”。</p>
            {availableProviders.length === 0 && (
              <button onClick={onSettings}>连接处理模型</button>
            )}
          </div>
        )}
        {sources.length > 0 && (
          <details className="source-disclosure">
            <summary>原文与结果信息</summary>
            <section className="ai-sources" aria-label="选中原文">
              {sources.map((source, i) => (
                <div className="ai-source" key={source.id || i}>
                  <button
                    className="source-location"
                    onClick={() => onLocate(source)}
                  >
                    第 {source.page + 1} 页 · 定位原文 ↗
                  </button>
                  <p>{source.quote}</p>
                </div>
              ))}
            </section>
            {record && (
              <div className="result-details">
                <p>
                  {record.provider_name} · {record.model}
                </p>

                {record.kind === "translate" &&
                  displayOutput!.blocks.some(
                    (b) => b.uncertain_terms.length > 0,
                  ) && (
                    <p>
                      待核对术语：
                      {displayOutput!.blocks
                        .flatMap((b) => b.uncertain_terms)
                        .join("、")}
                    </p>
                  )}
              </div>
            )}
          </details>
        )}
        {error && <TaskFeedback error={error} />}
        {!busy &&
          status &&
          (!record ||
            ![
              "结果已保存到本地。",
              "已读取本地缓存，本次没有发送请求。",
              "已读取本地历史。",
            ].includes(status)) && (
            <p role="status" className="assistant-status">
              {status}
            </p>
          )}
      </div>
      <footer className="assistant-footer">
        <div className="assistant-model-row">
          {kind === "summarize" && (
            <select
              aria-label="选段处理模型"
              disabled={busy || !!edits || savingEdit}
              value={provider?.id ?? ""}
              onChange={(e) => {
                setProviderId(e.target.value);
                if (
                  availableProviders.some(
                    (item) =>
                      item.id === e.target.value && !isFastTranslation(item),
                  )
                )
                  rememberProvider(e.target.value);
                setStatus("");
              }}
            >
              <option value="" disabled>
                选择模型
              </option>
              {availableProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <details ref={menu} className="assistant-menu">
            <summary aria-label="更多阅读操作" title="更多操作">
              <Icon name="more" size={18} />
            </summary>
            <div className="assistant-menu-content">
              <button
                onClick={() => {
                  menu.current!.open = false;
                  onSettings();
                }}
              >
                模型设置
              </button>
              {record && (
                <button
                  disabled={busy || !!edits}
                  onClick={() => {
                    menu.current!.open = false;
                    void send(true);
                  }}
                >
                  重新生成{provider?.local ? "" : "（再次发送选段）"}
                </button>
              )}
              <button
                disabled={!history.length || busy || !!edits}
                onClick={() => exportResults("md")}
              >
                导出 Markdown
              </button>
              <button
                disabled={!history.length || busy || !!edits}
                onClick={() => exportResults("json")}
              >
                导出 JSON
              </button>
              {provider && <p className="send-scope">处理目标：{receiver}</p>}
              {provider && kind === "summarize" && (
                <label className="quick-setting">
                  <input
                    type="checkbox"
                    checked={quick}
                    onChange={(e) => {
                      rememberRoute(provider, e.target.checked);
                      setQuick(quickEnabled(provider));
                      setRememberOnSend(false);
                    }}
                  />
                  点击总结时直接发送
                </label>
              )}
            </div>
          </details>
        </div>
        {busy ? (
          <button className="assistant-stop" onClick={stop}>
            取消请求
          </button>
        ) : sources.length > 0 && !record ? (
          <>
            {provider && (
              <p className="send-scope">
                {provider.local ? "发送至本机服务" : "发送所选文字至"}{" "}
                <strong>{receiver}</strong>
              </p>
            )}
            {!provider &&
              (kind === "translate" ? (
                <p className="hint">
                  请安装本机翻译组件，或使用 Windows 离线翻译版。
                </p>
              ) : (
                <button className="text-action" onClick={onSettings}>
                  先连接一个模型
                </button>
              ))}
            {provider && kind === "summarize" && !quick && (
              <label className="remember-choice">
                <input
                  type="checkbox"
                  checked={rememberOnSend}
                  onChange={(e) => setRememberOnSend(e.target.checked)}
                />
                记住此模型，下次点击总结时直接发送
              </label>
            )}
            <button
              className="primary assistant-send"
              disabled={!provider || !!edits || charCount > 6000}
              onClick={() => void send(!!error)}
            >
              {error ? "重试" : `${kind === "translate" ? "翻译" : "总结"}选段`}
            </button>
          </>
        ) : null}
      </footer>
    </aside>
  );
}
