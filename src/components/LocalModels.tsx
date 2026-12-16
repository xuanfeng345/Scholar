import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "./Icon";
import {
  bytesLabel,
  localModels,
  refreshModels,
  type LocalCatalog,
  type LocalModel,
  type ModelProgress,
} from "../localModels";

const stages = {
  start: "准备下载",
  download: "下载中",
  retry: "网络中断，正在重连…",
  verify: "校验文件",
  import: "导入并校验",
  prepare: "准备语言包",
};

const note = (m: LocalModel) =>
  m.bundled
    ? "已安装 · 旧版"
    : m.installed
      ? "已安装"
      : m.partial
        ? bytesLabel(m.partial) + " / " + bytesLabel(m.bytes)
        : "下载 " + bytesLabel(m.bytes);

export function LocalModels() {
  const [data, setData] = useState<LocalCatalog | null>(null);
  const [progress, setProgress] = useState<ModelProgress | null>(null);
  const [details, setDetails] = useState("");
  const [removing, setRemoving] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [other, setOther] = useState("");
  const reload = async () => {
    const next = await localModels();
    setData(next);
    setOther((current) =>
      next.progress && next.progress.id !== "firefox"
        ? next.progress.id
        : current ||
          next.models.find(
            (m) => m.id !== "firefox" && (m.installed || m.partial),
          )?.id ||
          "zh-Hant",
    );
    setProgress(next.progress);
    if (next.last_error && !next.progress) setError(next.last_error);
  };
  useEffect(() => {
    const started = listen<ModelProgress>(
      "scholar:model-progress",
      ({ payload }) => {
        if (payload.id !== "firefox") setOther(payload.id);
        setProgress(payload);
      },
    );
    const finished = listen<{ id: string; error?: string }>(
      "scholar:model-finished",
      ({ payload }) => {
        setProgress(null);
        if (payload.error) setError(payload.error);
        void reload().catch((reason) => setError(String(reason)));
      },
    );
    void reload().catch((reason) => setError(String(reason)));
    return () => {
      for (const sub of [started, finished])
        void sub.then((dispose) => dispose()).catch(() => {});
    };
  }, []);
  const run = async (action: () => Promise<string | undefined>) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const message = await action();
      if (message) setNotice(message);
    } catch (reason) {
      setError(String(reason));
    } finally {
      await reload().catch((reason) => setError(String(reason)));
      setBusy(false);
      refreshModels();
    }
  };
  const install = (model: LocalModel, importFile = false) =>
    run(async () => {
      const success = await invoke<boolean>("install_local_model", {
        id: model.id,
        job: crypto.randomUUID(),
        importFile,
      });
      if (!success) return;
      setDetails("");
      return model.name + " 已就绪";
    });
  const remove = (m: LocalModel) =>
    run(async () => {
      await invoke("remove_local_model", { id: m.id });
      setRemoving("");
      setDetails("");
      return m.installed
        ? "已移除语言包，译文和笔记仍保留"
        : "已清理未完成的下载";
    });
  const locked = busy || !!progress;
  const feedback = error || notice;
  return (
    <section className="local-catalog" aria-busy={!data}>
      <header>
        <h3>离线翻译</h3>
        <p className="hint">
          从英文翻译到下列语言。语言包按需下载，翻译时无需联网或 API 密钥。
        </p>
      </header>
      {!data && !error && <p role="status">正在检查语言包…</p>}
      {feedback && (
        <p
          role={error ? "alert" : "status"}
          className={error ? "model-feedback danger" : "model-feedback"}
        >
          {feedback}
        </p>
      )}
      {data &&
        ["firefox", other].map((code, index) => (
          <section className="model-family language-family" key={index}>
            {index === 0 ? (
              <h4>段落、全文与双 PDF</h4>
            ) : (
              <div className="language-picker">
                <h4>其他双 PDF 译文语言</h4>
                <select
                  aria-label="更多译文语言"
                  value={other}
                  disabled={locked}
                  onChange={(e) => {
                    setDetails("");
                    setRemoving("");
                    setNotice("");
                    setOther(e.target.value);
                  }}
                >
                  {data.models
                    .filter((m) => m.id !== "firefox")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                        {m.installed
                          ? " · 已安装"
                          : m.partial
                            ? " · 可继续"
                            : ""}
                      </option>
                    ))}
                </select>
              </div>
            )}
            {data.models
              .filter((m) => m.id === code)
              .map((m) => {
                const active = progress?.id === m.id ? progress : null;
                const expanded = details === m.id;
                const measurable =
                  active &&
                  active.stage !== "prepare" &&
                  active.stage !== "start";
                const label = m.partial > 0 ? "继续下载" : "下载";
                return (
                  <div className="local-row" key={m.id}>
                    <div className="local-summary">
                      <button
                        className="model-detail-toggle"
                        aria-expanded={expanded}
                        aria-label={m.name + " 详情"}
                        onClick={() => {
                          setDetails(expanded ? "" : m.id);
                          setRemoving("");
                        }}
                      >
                        <span>
                          <strong>{m.name}</strong>
                          <span className={m.installed ? "model-on" : ""}>
                            {note(m)}
                          </span>
                        </span>
                        <small>
                          {m.installed
                            ? m.installed_bytes === null
                              ? "已可离线使用"
                              : "磁盘占用 " + bytesLabel(m.installed_bytes)
                            : m.partial
                              ? "已保留下载进度"
                              : "Firefox Translations"}
                        </small>
                      </button>
                      <div className="local-controls">
                        {!m.runtime ? (
                          <span>需安装轻量翻译组件</span>
                        ) : active ? (
                          <button
                            disabled={active.stage === "prepare"}
                            onClick={() =>
                              void invoke("ai_cancel", {
                                id: active.job,
                              }).catch((e) => setError(String(e)))
                            }
                          >
                            {active.stage === "import" ? "停止导入" : "暂停"}
                          </button>
                        ) : !m.installed ? (
                          <button
                            aria-label={label + " " + m.name}
                            className={m.id === "firefox" ? "primary" : ""}
                            disabled={locked}
                            onClick={() => void install(m)}
                          >
                            {label}
                          </button>
                        ) : null}
                        <button
                          className="local-more"
                          aria-label={m.name + " 更多操作"}
                          aria-expanded={expanded}
                          onClick={() => {
                            setDetails(expanded ? "" : m.id);
                            setRemoving("");
                          }}
                        >
                          <Icon name="more" />
                        </button>
                      </div>
                    </div>
                    {active && (
                      <div className="model-transfer" role="status">
                        <progress
                          max={active.total}
                          value={measurable ? active.done : undefined}
                        />
                        <small>
                          {stages[active.stage]}
                          {measurable &&
                            " · " +
                              bytesLabel(active.done) +
                              " / " +
                              bytesLabel(active.total)}
                        </small>
                      </div>
                    )}
                    {expanded && !active && (
                      <div className="model-files">
                        <span>
                          Mozilla · MPL 2.0 · 下载量 {bytesLabel(m.bytes)}
                          {m.installed
                            ? " · 磁盘占用含加速缓存"
                            : m.id === "firefox"
                              ? " · 建议预留 350 MB 空间"
                              : " · 首次使用会生成加速缓存"}
                        </span>
                        {!m.installed && m.runtime && (
                          <>
                            <small>
                              选择包含 {m.files.length} 个 .zst
                              原始文件的文件夹。
                            </small>
                            <button
                              disabled={locked}
                              onClick={() => void install(m, true)}
                            >
                              从本地导入
                            </button>
                          </>
                        )}
                        {m.bundled && <small>沿用此前安装的语言包。</small>}
                        {!m.bundled &&
                          (m.installed || m.partial > 0) &&
                          (removing === m.id ? (
                            <div>
                              <span>
                                {m.installed
                                  ? "移除语言包？已有译文和笔记会保留。"
                                  : "清理下载进度？"}
                              </span>
                              <button
                                disabled={locked}
                                onClick={() => setRemoving("")}
                              >
                                取消
                              </button>
                              <button
                                className="danger"
                                disabled={locked}
                                onClick={() => void remove(m)}
                              >
                                确认移除
                              </button>
                            </div>
                          ) : (
                            <button
                              disabled={locked}
                              onClick={() => setRemoving(m.id)}
                            >
                              {m.installed ? "移除语言包" : "清理下载"}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })}
          </section>
        ))}
    </section>
  );
}
