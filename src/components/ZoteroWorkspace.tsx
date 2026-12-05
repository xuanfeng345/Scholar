import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Paper } from "../types";
import {
  collectionPath,
  inCollection,
  type ZoteroAttachment,
  type ZoteroConnection,
  type ZoteroItem,
  type ZoteroSnapshot,
} from "../zotero";
import { Icon } from "./Icon";
import { confirmAction } from "./ConfirmationHost";

export function ZoteroWorkspace({
  snapshot,
  connection,
  collection,
  mode,
  onSnapshot,
  onConnection,
  onOpen,
  onChanged,
}: {
  snapshot: ZoteroSnapshot;
  connection: ZoteroConnection | null;
  collection: string;
  mode: "library" | "sync";
  onSnapshot: (data: ZoteroSnapshot) => void;
  onConnection: (data: ZoteroConnection) => void;
  onOpen: (paper: Paper) => void;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false),
    [opening, setOpening] = useState(""),
    [query, setQuery] = useState("");
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [selected, setSelected] = useState<ZoteroItem | null>(null);
  const [limit, setLimit] = useState(100);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setLimit(100);
  }, [collection, query]);
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const status = await invoke<ZoteroConnection>("zotero_status");
      onConnection(status);
      if (status.state !== "connected") {
        if (mounted.current) setError(status.message);
        return;
      }
      const data = await invoke<ZoteroSnapshot>("zotero_sync");
      onSnapshot(data);
      await onChanged();
      if (mounted.current) {
        setSelected(
          (old) => data.items.find((item) => item.key === old?.key) ?? null,
        );
        setMessage(
          `刷新完成 · ${data.items.filter((i) => !i.missing).length} 篇文献，PDF 未复制`,
        );
      }
    } catch (error) {
      if (mounted.current) setError(String(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const reloadCache = async () => {
    const data = await invoke<ZoteroSnapshot>("zotero_cached");
    onSnapshot(data);
    if (mounted.current)
      setSelected(
        (old) => data.items.find((item) => item.key === old?.key) ?? null,
      );
  };
  const open = async (item: ZoteroItem, attachment: ZoteroAttachment) => {
    if (!snapshot.server_id || opening) return;
    setOpening(attachment.key);
    setError("");
    try {
      const paper = await invoke<Paper>("zotero_open_attachment", {
        serverId: snapshot.server_id,
        itemKey: item.key,
        attachmentKey: attachment.key,
      });
      await reloadCache();
      await onChanged();
      onOpen(paper);
    } catch (error) {
      if (mounted.current) setError(String(error));
    } finally {
      if (mounted.current) setOpening("");
    }
  };
  const action = async (
    command: string,
    args: Record<string, unknown>,
    success = "",
  ) => {
    if (opening) return;
    setOpening(command);
    setError("");
    try {
      await invoke(command, args);
      await reloadCache();
      await onChanged();
      if (mounted.current) setMessage(success);
    } catch (error) {
      if (mounted.current) setError(String(error));
    } finally {
      if (mounted.current) setOpening("");
    }
  };
  const selectedCollection = snapshot.collections.find(
    (c) => c.key === collection,
  );
  const items = snapshot.items.filter(
    (item) =>
      inCollection(item, collection, snapshot.collections) &&
      (!query.trim() ||
        `${item.title} ${item.authors} ${item.year} ${item.doi} ${item.tags.join(" ")}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())),
  );
  const sameDatabase =
    !connection?.server_id ||
    !snapshot.server_id ||
    connection.server_id === snapshot.server_id;
  return (
    <div className="zotero-workspace">
      <div className="library-heading">
        <div>
          <h1>
            {mode === "sync"
              ? "最近同步"
              : selectedCollection
                ? selectedCollection.name
                : "我的 Zotero 文献"}
          </h1>
          <p className="section-description">
            {selectedCollection
              ? collectionPath(selectedCollection, snapshot.collections)
              : "Zotero 管理文献，Scholar 保存阅读、批注与翻译"}
          </p>
        </div>
        <button
          className="primary"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {busy
            ? "正在刷新…"
            : snapshot.last_sync
              ? "刷新 Zotero"
              : "读取 Zotero 文献"}
        </button>
      </div>
      <div
        className={`zotero-connection ${connection?.state === "connected" ? "connected" : ""}`}
        role="status"
        aria-label="Zotero 连接状态"
      >
        <i className="tiny-dot" />
        <span>
          {connection?.state === "connected"
            ? "Zotero 已连接"
            : connection?.state === "disabled"
              ? "本地 API 未开启"
              : connection?.state === "legacy"
                ? "数据库身份能力不足"
                : "Zotero 未连接"}
        </span>
        <small>
          {connection?.api_version ? `API ${connection.api_version} · ` : ""}
          只读 · 不需要云端 Key
        </small>
        {snapshot.last_sync > 0 && (
          <small>
            上次刷新 {new Date(snapshot.last_sync).toLocaleString()}
          </small>
        )}
      </div>
      {connection && connection.state !== "connected" && (
        <div className="zotero-guide">
          <p>{connection.message}</p>
          <p>
            启动 Zotero，在「设置 → 高级」开启「允许此计算机上的其他应用程序与
            Zotero 通信」，然后点击刷新。已有缓存和可用附件仍可离线阅读。
          </p>
        </div>
      )}
      {!sameDatabase && (
        <p className="zotero-guide">
          检测到另一个 Zotero
          数据库；这里保留上次文献库的缓存。点击刷新将显示当前库，两个库的关联不会混用。
        </p>
      )}
      {error && (
        <p className="zotero-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="zotero-message" role="status">
          {message}
        </p>
      )}
      {mode === "sync" && (
        <div className="zotero-guide">
          <p>
            最近一次成功刷新：
            {snapshot.last_sync
              ? new Date(snapshot.last_sync).toLocaleString()
              : "尚未同步"}
            。
          </p>
          <p>
            缓存 {snapshot.items.length} 篇文献、{snapshot.collections.length}{" "}
            个集合，其中 {snapshot.items.filter((i) => i.missing).length} 篇在
            Zotero 当前版本中已移除。刷新只更新来源元数据，保留 Scholar
            的批注和翻译。
          </p>
        </div>
      )}
      <div className="search-bar">
        <Icon name="search" size={16} />
        <input
          aria-label="搜索 Zotero 缓存"
          placeholder="搜索标题、作者、DOI 与标签…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && <button onClick={() => setQuery("")}>清除</button>}
        <span className="search-hint">本地缓存</span>
      </div>
      <div className="zotero-content">
        <div className="zotero-items">
          <div className="table-caption">
            {items.length} 篇文献 · Zotero 关联来源
          </div>
          {items.slice(0, limit).map((item) => (
            <button
              key={item.key}
              className={`zotero-item ${selected?.key === item.key ? "selected" : ""}`}
              onClick={() => setSelected(item)}
              onDoubleClick={() => {
                const file = item.attachments.find((a) => !a.detached);
                if (file && !item.missing) void open(item, file);
              }}
            >
              <span className="pdf-icon">
                {item.attachments.length ? "PDF" : "文献"}
              </span>
              <div>
                <strong>{item.title || "无标题文献"}</strong>
                <small>
                  {item.authors || "作者未填写"}
                  {item.year ? ` · ${item.year}` : ""}
                </small>
                <small className="source-label">
                  Zotero 关联文献
                  {item.missing
                    ? " · 来源已移除"
                    : item.attachments.length
                      ? ` · ${item.attachments.length} 个 PDF 附件`
                      : " · 暂无 PDF 附件"}
                </small>
              </div>
            </button>
          ))}
          {items.length > limit && (
            <button
              className="zotero-load-more"
              onClick={() => setLimit((n) => n + 100)}
            >
              显示更多文献
            </button>
          )}
          {!items.length && (
            <div className="library-empty">
              <Icon name="library" size={30} />
              <p>
                {snapshot.last_sync
                  ? "没有匹配的 Zotero 文献"
                  : "从 Zotero 读取文献，无需重复导入 PDF"}
              </p>
            </div>
          )}
        </div>
        {selected && (
          <aside className="zotero-detail" aria-label="Zotero 文献信息">
            <div className="zotero-detail-heading">
              <strong>文献信息</strong>
              <button
                aria-label="关闭 Zotero 详情"
                onClick={() => setSelected(null)}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
            <h2>{selected.title}</h2>
            <p>{selected.authors}</p>
            <dl>
              <dt>年份</dt>
              <dd>{selected.year || "—"}</dd>
              <dt>DOI</dt>
              <dd>{selected.doi || "—"}</dd>
              <dt>来源</dt>
              <dd>Zotero · 只读关联</dd>
            </dl>
            {selected.tags.length > 0 && (
              <p className="hint">{selected.tags.join(" · ")}</p>
            )}
            {selected.abstract_text && (
              <details>
                <summary>摘要</summary>
                <p className="zotero-abstract">{selected.abstract_text}</p>
              </details>
            )}
            <button
              className="wide"
              disabled={!sameDatabase || connection?.state !== "connected"}
              onClick={() =>
                void action("zotero_open_original", {
                  serverId: snapshot.server_id,
                  itemKey: selected.key,
                })
              }
            >
              打开 Zotero 原始条目 ↗
            </button>
            <h3>PDF 附件</h3>
            {selected.attachments.map((file) => (
              <div className="zotero-file" key={file.key}>
                <strong>{file.title || "PDF 附件"}</strong>
                <small>
                  {file.detached
                    ? "已解除关联，阅读记录仍保留"
                    : file.paper_id
                      ? file.managed_copy
                        ? "已关联 · Scholar 独立副本"
                        : "已关联 · 原位读取"
                      : "首次打开时校验本机 PDF"}
                </small>
                <button
                  className="wide primary"
                  disabled={!!opening || selected.missing}
                  onClick={() => void open(selected, file)}
                >
                  {opening === file.key
                    ? "正在校验附件…"
                    : file.detached
                      ? "重新关联并打开"
                      : "打开 PDF"}
                </button>
                {file.paper_id && !file.detached && (
                  <div className="zotero-file-actions">
                    <button
                      disabled={!!opening}
                      onClick={() =>
                        void action(
                          "zotero_create_copy",
                          { paperId: file.paper_id },
                          "独立副本已保存到 Scholar；Zotero 原文件保持不变。",
                        )
                      }
                    >
                      创建独立副本
                    </button>
                    <button
                      disabled={!!opening}
                      onClick={async () => {
                        if (
                          await confirmAction(
                            "解除此 PDF 的 Zotero 关联？不会删除 Zotero 原件，Scholar 阅读记录和翻译仍保留。",
                            { title: "解除 Zotero 关联？", label: "解除关联" },
                          )
                        )
                          void action(
                            "zotero_unlink",
                            {
                              serverId: snapshot.server_id,
                              attachmentKey: file.key,
                            },
                            "关联已解除，源文件和阅读记录保留。",
                          );
                      }}
                    >
                      解除关联
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!selected.attachments.length && (
              <p className="hint">
                请先在 Zotero 中为此条目添加本机 PDF，再刷新。
              </p>
            )}
          </aside>
        )}
      </div>
      <footer className="library-footer">
        <span>Zotero</span>
      </footer>
    </div>
  );
}
