import { useEffect, useRef, useState } from "react";
import { rememberSidebar, sidebarPreference } from "./readingPreferences";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WindowChrome } from "./components/WindowChrome";
import { StartupScreen } from "./components/StartupScreen";
import { DeleteDialog } from "./components/DeleteDialog";
import { ModelSettings } from "./components/ModelSettings";
import { LocalModels } from "./components/LocalModels";
import { FirstRun } from "./components/FirstRun";
import { PaperDiscovery } from "./components/PaperDiscovery";
import { UpdateSettings, useAppUpdates } from "./components/AppUpdates";
import { Reader } from "./Reader";
import { confirmAction } from "./components/ConfirmationHost";
import { ZoteroWorkspace } from "./components/ZoteroWorkspace";
import {
  collectionPath,
  emptyZotero,
  type ZoteroConnection,
  type ZoteroSnapshot,
} from "./zotero";
import { Icon } from "./components/Icon";
import type { Hit, Job, Note, Paper, Reading } from "./types";
type Theme = "light" | "dark" | "system";
function cachedTheme(): Theme {
  try {
    const value = localStorage.getItem("scholar.theme");
    if (value === "light" || value === "dark" || value === "system")
      return value;
  } catch {}
  return "light";
}
export function App() {
  const [papers, setPapers] = useState<Paper[]>([]),
    [active, setActive] = useState<Paper | null>(null),
    [selected, setSelected] = useState<Paper | null>(null),
    [notes, setNotes] = useState<Note[]>([]),
    [showNotes, setShowNotes] = useState(false),
    [showDetails, setShowDetails] = useState(false),
    [editing, setEditing] = useState<Note | null>(null),
    [dirty, setDirty] = useState(false),
    [saved, setSaved] = useState(""),
    [filter, setFilter] = useState("所有文献"),
    [query, setQuery] = useState(""),
    [hits, setHits] = useState<Hit[] | null>(null),
    [theme, setTheme] = useState<Theme>(cachedTheme),
    [boot, setBoot] = useState(true),
    [bootProgress, setBootProgress] = useState(0),
    [fatal, setFatal] = useState(""),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [jobs, setJobs] = useState<Job[]>([]),
    [showJobs, setShowJobs] = useState(false),
    [target, setTarget] = useState<number | null>(null),
    [parser, setParser] = useState(false),
    [settings, setSettings] = useState(false),
    [library, setLibrary] = useState("");
  const [deletion, setDeletion] = useState<{
    papers: Paper[];
    all: boolean;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [settingsTab, setSettingsTab] = useState<
    "models" | "general" | "plugins" | "local"
  >("models");
  const [aiDirty, setAiDirty] = useState(false);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [discoveryTopic, setDiscoveryTopic] = useState<{
    topic: string;
    web: boolean;
  } | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupStep, setSetupStep] = useState(0);
  const [canChooseLibrary, setCanChooseLibrary] = useState(false);
  const settingsCloseButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (settings) settingsCloseButton.current?.focus();
  }, [settings]);
  const updates = useAppUpdates(!boot && !fatal && !setupOpen);
  const [zotero, setZotero] = useState<ZoteroSnapshot>(emptyZotero);
  const [zoteroConnection, setZoteroConnection] =
    useState<ZoteroConnection | null>(null);
  const [zoteroCollection, setZoteroCollection] = useState("");
  const [zoteroMode, setZoteroMode] = useState<"library" | "sync">("library");
  useEffect(() => {
    if (boot || fatal || setupOpen) return;
    let alive = true;
    void invoke<ZoteroSnapshot>("zotero_cached")
      .then((data) => {
        if (alive) setZotero(data);
      })
      .catch(fail);
    void invoke<ZoteroConnection>("zotero_status")
      .then((data) => {
        if (alive) setZoteroConnection(data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [boot, fatal, setupOpen]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 5000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const [readingPage, setReadingPage] = useState(0);
  const reading = useRef<{ id: string; data: Reading } | null>(null);
  const closing = useRef(false);
  const current = useRef({ dirty: dirty || aiDirty, editing });
  current.current = { dirty: dirty || aiDirty, editing };
  const detailOpen = useRef(showDetails);
  detailOpen.current = showDetails;
  const queryVersion = useRef(0);
  const bootAttempt = useRef(0);
  const fail = (e: unknown) => setError(String(e));
  const refresh = async () => {
    const data = await invoke<Paper[]>("list_papers");
    setPapers(data);
    if (!detailOpen.current)
      setSelected((p) => data.find((x) => x.id === p?.id) ?? null);
  };
  const start = async () => {
    const attempt = ++bootAttempt.current;
    setFatal("");
    setBoot(true);
    setBootProgress(0);
    const progress = new Channel<number>();
    progress.onmessage = (completed) => {
      if (bootAttempt.current === attempt) setBootProgress(completed);
    };
    try {
      const data = await invoke<{
        papers: Paper[];
        theme: Theme;
        library: string;
        parser_available: boolean;
        cleanup_warning: string | null;
        needs_setup: boolean;
        setup_step: number;
        can_choose_library: boolean;
      }>("bootstrap", { progress });
      if (bootAttempt.current !== attempt) return;
      setPapers(data.papers);
      setTheme(data.theme);
      setLibrary(data.library);
      setParser(data.parser_available);
      setSetupOpen(data.needs_setup);
      setSetupStep(data.setup_step ?? 0);
      setCanChooseLibrary(data.can_choose_library);
      if (data.cleanup_warning)
        setError(
          `上次清理未完成，副本已保留。关闭占用文件后重启重试：${data.cleanup_warning}`,
        );
      setBoot(false);
    } catch (e) {
      if (bootAttempt.current === attempt) setFatal(String(e));
    }
  };
  useEffect(() => {
    void start();
    let unlisten: (() => void) | undefined;
    let done = false;
    void listen<Job>("scholar:job", ({ payload }) => {
      if (done) return;
      setJobs((old) =>
        [payload, ...old.filter((j) => j.id !== payload.id)].slice(0, 50),
      );
      if (payload.state !== "running") void refresh().catch(fail);
    }).then((fn) => {
      if (done) fn();
      else unlisten = fn;
    });
    return () => {
      done = true;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const metadata = listen<string>("scholar:metadata", ({ payload }) => {
      if (disposed) return;
      void invoke<Paper[]>("list_papers")
        .then((data) => {
          if (disposed) return;
          const paper = data.find((x) => x.id === payload);
          if (!paper) return;
          const replace = (old: Paper | null) =>
            old?.id === payload ? paper : old;
          setPapers((rows) =>
            rows.map((row) => (row.id === payload ? paper : row)),
          );
          if (!detailOpen.current) setSelected(replace);
          setActive(replace);
        })
        .catch(fail);
    });
    void listen(
      "scholar:library-changed",
      () => void refresh().catch(fail),
    ).then((fn) => {
      if (disposed) fn();
      else stop = fn;
    });
    return () => {
      disposed = true;
      stop?.();
      void metadata.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    try {
      localStorage.setItem("scholar.theme", theme);
    } catch {}
    const apply = () => {
      document.documentElement.dataset.theme =
        theme === "system" ? (mq.matches ? "dark" : "light") : theme;
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    const version = ++queryVersion.current;
    if (!query.trim() || filter === "回收站") {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      void invoke<Hit[]>("search_library", { query })
        .then((data) => {
          if (version === queryVersion.current) setHits(data);
        })
        .catch(fail);
    }, 250);
    return () => clearTimeout(t);
  }, [query, papers, filter]);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (closing.current) return;
        event.preventDefault();
        if (current.current.dirty) {
          setError("当前内容尚未保存，请先保存或明确放弃编辑，再关闭窗口。");
          return;
        }
        try {
          if (reading.current) await invoke("save_reading", reading.current);
          closing.current = true;
          await getCurrentWindow().destroy();
        } catch (e) {
          closing.current = false;
          fail(e);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else stop = fn;
      })
      .catch(fail);
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);
  const canLeave = async () =>
    !current.current.dirty ||
    (await confirmAction("当前内容尚未保存。确认放弃这些编辑？"));
  const edit = async (note: Note) => {
    if (!(await canLeave())) return;
    setShowNotes(true);
    setEditing({ ...note });
    setDirty(false);
    setSaved("已保存");
  };
  const open = async (paper: Paper, page: number | null = null) => {
    if (!(await canLeave())) return;
    setActive(paper);
    setMessage("");
    setShowNotes(sidebarPreference("notes"));
    setShowDetails(false);
    setSelected(paper);
    setNotes([]);
    setEditing(null);
    setDirty(false);
    setTarget(page);
  };
  const persistNote = async (note: Note) => {
    const persisted = await invoke<Note>("save_annotation", {
      annotation: note,
    });
    setNotes((old) =>
      [...old.filter((n) => n.id !== persisted.id), persisted].sort(
        (a, b) => a.page - b.page || a.created - b.created,
      ),
    );
    return persisted;
  };
  const save = async (note: Note | null = editing) => {
    if (!note) return;
    setSaved("保存中…");
    try {
      const persisted = await persistNote(note);
      setEditing(persisted.deleted ? null : persisted);
      setDirty(false);
      setSaved("已保存");
    } catch (e) {
      setSaved("保存失败 · 编辑内容已保留");
      fail(e);
    }
  };
  const removeSelectedAnnotation = async (note: Note) => {
    const editingThisNote = editing?.id === note.id;
    if (editingThisNote && !(await canLeave())) return;
    await persistNote({ ...note, deleted: true });
    if (editingThisNote) {
      setEditing((currentNote) =>
        currentNote?.id === note.id ? null : currentNote,
      );
      setDirty(false);
    }
  };
  const importFiles = async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await invoke<{ imported: string[]; failures: string[] }>(
        "import_pdfs",
      );
      await refresh();
      if (result.failures.length) fail(result.failures.join("\n"));
      if (result.imported.length)
        setMessage(`已导入或定位 ${result.imported.length} 篇文献`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (current.current.dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.ctrlKey && e.key.toLowerCase() === "s" && current.current.editing) {
        e.preventDefault();
        void save(current.current.editing);
      }
      if (e.ctrlKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (!busy) void importFiles();
      }
    };
    window.addEventListener("beforeunload", before);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("beforeunload", before);
      window.removeEventListener("keydown", key);
    };
  }, [busy]);
  const update = async (paper: Paper) => {
    try {
      await invoke("update_paper", { paper });
      await refresh();
      if (active?.id === paper.id) setActive(paper);
      setShowNotes(false);
      setShowDetails(false);
      setMessage("文献信息已保存");
    } catch (e) {
      fail(e);
    }
  };
  const parse = async (paper: Paper) => {
    setShowJobs(true);
    try {
      await invoke("parse_paper", { id: paper.id });
      await refresh();
    } catch (e) {
      fail(e);
    }
  };
  const changeTheme = async (value: Theme) => {
    try {
      await invoke("set_theme", { theme: value });
      setTheme(value);
    } catch (e) {
      fail(e);
    }
  };
  const visible = papers.filter((p) =>
    filter === "回收站"
      ? p.deleted &&
        (!query.trim() ||
          `${p.title} ${p.authors} ${p.tags}`
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase()))
      : !p.deleted &&
        (filter === "所有文献" ||
          (filter === "最近阅读" && p.status !== "未读") ||
          filter === p.status ||
          filter === `集合:${p.collection}`),
  );
  const collections = [
    ...new Set(
      papers
        .filter((p) => !p.deleted)
        .map((p) => p.collection)
        .filter(Boolean),
    ),
  ];
  const askDelete = (items: Paper[], all = false) => {
    setDeleteError("");
    setDeletion({ papers: items, all });
  };
  const purge = async () => {
    if (!deletion || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const result = await invoke<{
        deleted: string[];
        cleanup_pending: boolean;
      }>("purge_papers", { ids: deletion.papers.map((p) => p.id) });
      if (reading.current && result.deleted.includes(reading.current.id))
        reading.current = null;
      await refresh();
      setShowDetails(false);
      setDeletion(null);
      setMessage(
        result.cleanup_pending
          ? "文献记录已删除。部分副本被占用，将在下次启动时继续清理。"
          : `已永久删除 ${result.deleted.length} 篇文献，来源文件未改动。`,
      );
    } catch (e) {
      setDeleteError(String(e));
    } finally {
      setDeleting(false);
    }
  };
  const running = jobs.filter((j) => j.state === "running").length;
  if (boot)
    return (
      <StartupScreen
        key={bootAttempt.current}
        completed={bootProgress}
        error={fatal}
        onRetry={() => void start()}
      />
    );
  if (setupOpen)
    return (
      <FirstRun
        theme={theme}
        library={library}
        initialStep={setupStep}
        canChooseLibrary={canChooseLibrary}
        onTheme={setTheme}
        onFinish={(discover) => {
          setSetupOpen(false);
          if (discover) setDiscoveryOpen(true);
        }}
      />
    );
  return (
    <div className="app workstation">
      <WindowChrome>
        <button
          className="brand"
          title="返回文献库"
          onClick={async () => {
            if (await canLeave()) {
              setActive(null);
              setEditing(null);
              setDirty(false);
            }
          }}
        >
          <span>Scholar</span>
        </button>
        <span className="appbar-divider" />
        <span className="appbar-title" data-tauri-drag-region>
          {active?.title ?? "文献库"}
        </span>
        <div className="appbar-end">
          {updates.release && (
            <button
              className="update-indicator"
              onClick={() => {
                setSettingsTab("general");
                setSettings(true);
              }}
            >
              有更新
            </button>
          )}
          <button onClick={() => setShowJobs(!showJobs)}>
            任务{running > 0 ? ` · ${running}` : ""}
          </button>
          <button
            title="切换浅色与深色"
            aria-label={theme === "dark" ? "切换为浅色主题" : "切换为深色主题"}
            onClick={() =>
              void changeTheme(theme === "dark" ? "light" : "dark")
            }
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={17} />
          </button>
          <button
            aria-label="设置"
            title="设置"
            onClick={() => setSettings(true)}
          >
            <Icon name="settings" size={17} />
          </button>
        </div>
      </WindowChrome>
      {error && (
        <div className="notice error" role="alert">
          <span>{error}</span>
          <button onClick={() => setError("")}>关闭</button>
        </div>
      )}
      {message && (
        <div className="notice" role="status">
          <span>{message}</span>
          <button onClick={() => setMessage("")}>关闭</button>
        </div>
      )}
      <main className="workspace">
        {active ? (
          <>
            <Reader
              key={active.id}
              onDiscover={(topic, web) => {
                setDiscoveryTopic({ topic, web });
                setDiscoveryOpen(true);
              }}
              onLocalSettings={() => {
                setSettingsTab("local");
                setSettings(true);
              }}
              onModelSettings={() => {
                setSettingsTab("models");
                setSettings(true);
              }}
              onAiDirty={setAiDirty}
              canLeaveAi={async () =>
                !aiDirty ||
                (await confirmAction("本地修订尚未保存，确认放弃这些编辑？"))
              }
              onOpenAi={() => setShowNotes(false)}
              paper={active}
              notes={notes}
              targetPage={target}
              onPage={setReadingPage}
              onReading={(data) => {
                reading.current = { id: active.id, data };
              }}
              onNotes={setNotes}
              onRemoveAnnotation={removeSelectedAnnotation}
              notesOpen={showNotes}
              onToggleNotes={() => {
                rememberSidebar("notes", !showNotes);
                setShowNotes(!showNotes);
              }}
              onEdit={edit}
              onError={fail}
              onBack={async () => {
                if (await canLeave()) {
                  setActive(null);
                  setEditing(null);
                  setDirty(false);
                  void refresh();
                }
              }}
            />
            {showNotes && (
              <aside className="notes-panel">
                <div className="panel-heading">
                  <h2>
                    批注 <span>{notes.filter((n) => !n.deleted).length}</span>
                  </h2>
                  <button
                    aria-label="关闭批注面板"
                    onClick={() => {
                      rememberSidebar("notes", false);
                      setShowNotes(false);
                    }}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>
                <button
                  className="wide subtle"
                  onClick={async () => {
                    if (!(await canLeave())) return;
                    setEditing({
                      id: "",
                      paper_id: active.id,
                      page: readingPage,
                      quads: [],
                      quote: "",
                      body: "",
                      color: "yellow",
                      revision: 0,
                      created: 0,
                      updated: 0,
                      deleted: false,
                    });
                    setDirty(true);
                    setSaved("未保存");
                  }}
                >
                  ＋ 添加页笔记
                </button>
                {editing ? (
                  <div className="note-editor">
                    <div className="note-location">
                      第 {editing.page + 1} 页 ·{" "}
                      {editing.quads.length ? "文字批注" : "页笔记"}
                    </div>
                    {editing.quote && <blockquote>{editing.quote}</blockquote>}
                    <label>
                      笔记
                      <textarea
                        autoFocus
                        value={editing.body}
                        placeholder="记录你的判断、问题或阅读笔记…"
                        onChange={(e) => {
                          setEditing({ ...editing, body: e.target.value });
                          setDirty(true);
                          setSaved("未保存");
                        }}
                      />
                    </label>
                    <div className="note-actions">
                      <button className="primary" onClick={() => void save()}>
                        保存笔记
                      </button>
                      <button
                        onClick={async () => {
                          if (await canLeave()) {
                            setEditing(null);
                            setDirty(false);
                          }
                        }}
                      >
                        返回列表
                      </button>
                      {editing.id && (
                        <button
                          className="danger"
                          onClick={() =>
                            void save({ ...editing, deleted: true })
                          }
                        >
                          移除
                        </button>
                      )}
                    </div>
                    <small
                      className={
                        saved.startsWith("保存失败") ? "danger" : "muted"
                      }
                      aria-live="polite"
                    >
                      {saved}
                    </small>
                  </div>
                ) : (
                  <>
                    <div className="note-list">
                      {notes
                        .filter((n) => !n.deleted)
                        .map((n) => (
                          <button
                            className="note-card"
                            key={n.id}
                            onClick={() => {
                              setTarget(n.page);
                              edit(n);
                            }}
                          >
                            <span className={`note-dot ${n.color}`} />
                            <small>第 {n.page + 1} 页</small>
                            <p>{n.quote || "页笔记"}</p>
                            {n.body && <div>{n.body}</div>}
                          </button>
                        ))}
                      {!notes.some((n) => !n.deleted) && (
                        <div className="empty-notes">
                          <span>❝</span>
                          <h3>让阅读留下痕迹</h3>
                          <p>
                            选择论文中的文字添加高亮，
                            <br />
                            或为页面写下笔记。
                          </p>
                        </div>
                      )}
                    </div>
                    {notes.some((n) => n.deleted) && (
                      <button
                        className="wide subtle"
                        onClick={() => {
                          const n = notes.filter((n) => n.deleted).at(-1);
                          if (n) void save({ ...n, deleted: false });
                        }}
                      >
                        撤销最近移除
                      </button>
                    )}
                  </>
                )}
                <div className="notes-bottom">
                  <button
                    disabled={
                      !parser ||
                      jobs.some(
                        (j) => j.id === active.id && j.state === "running",
                      )
                    }
                    onClick={() => void parse(active)}
                  >
                    {active.indexed ? "重新建立全文索引" : "建立全文索引"}
                  </button>
                  <div>
                    <button
                      onClick={() =>
                        void invoke<boolean>("export_paper", {
                          id: active.id,
                          format: "md",
                        })
                          .then((ok) => ok && setMessage("Markdown 已导出"))
                          .catch(fail)
                      }
                    >
                      导出 Markdown
                    </button>
                    <button
                      onClick={() =>
                        void invoke<boolean>("export_paper", {
                          id: active.id,
                          format: "json",
                        })
                          .then((ok) => ok && setMessage("JSON 已导出"))
                          .catch(fail)
                      }
                    >
                      JSON
                    </button>
                  </div>
                </div>
              </aside>
            )}
          </>
        ) : (
          <>
            <nav className="library-nav">
              <p className="nav-label">文献</p>
              {["所有文献", "最近阅读", "未读", "阅读中", "已读", "回收站"].map(
                (label, i) => (
                  <button
                    className={filter === label ? "active" : ""}
                    key={label}
                    onClick={() => {
                      setFilter(label);
                      setQuery("");
                    }}
                  >
                    <span className="nav-icon">
                      <Icon
                        name={
                          [
                            "library",
                            "recent",
                            "unread",
                            "reading",
                            "done",
                            "trash",
                          ][i]
                        }
                        size={17}
                      />
                    </span>
                    {label}
                    <small>
                      {
                        papers.filter((p) =>
                          label === "回收站"
                            ? p.deleted
                            : !p.deleted &&
                              (label === "所有文献" ||
                                label === p.status ||
                                (label === "最近阅读" && p.status !== "未读")),
                        ).length
                      }
                    </small>
                  </button>
                ),
              )}
              <div className="nav-section zotero-nav">
                <p className="nav-label">Zotero</p>
                <button
                  className={
                    filter === "Zotero" &&
                    !zoteroCollection &&
                    zoteroMode === "library"
                      ? "active"
                      : ""
                  }
                  onClick={() => {
                    setFilter("Zotero");
                    setZoteroCollection("");
                    setZoteroMode("library");
                    setShowDetails(false);
                    setQuery("");
                  }}
                >
                  <span className="nav-icon">
                    <Icon name="library" size={17} />
                  </span>
                  我的 Zotero 文献
                  <small>{zotero.items.filter((i) => !i.missing).length}</small>
                </button>
                <details className="zotero-collections">
                  <summary>
                    Zotero 集合 <small>{zotero.collections.length}</small>
                  </summary>
                  {[...zotero.collections]
                    .sort((a, b) =>
                      collectionPath(a, zotero.collections).localeCompare(
                        collectionPath(b, zotero.collections),
                      ),
                    )
                    .map((c) => (
                      <button
                        key={c.key}
                        title={collectionPath(c, zotero.collections)}
                        className={
                          filter === "Zotero" && zoteroCollection === c.key
                            ? "active"
                            : ""
                        }
                        onClick={() => {
                          setFilter("Zotero");
                          setZoteroCollection(c.key);
                          setZoteroMode("library");
                          setShowDetails(false);
                          setQuery("");
                        }}
                      >
                        <Icon name="folder" size={15} />
                        <span>{collectionPath(c, zotero.collections)}</span>
                      </button>
                    ))}
                  {!zotero.collections.length && (
                    <p className="hint">刷新后显示集合</p>
                  )}
                </details>
                <button
                  className={
                    filter === "Zotero" && zoteroMode === "sync" ? "active" : ""
                  }
                  onClick={() => {
                    setFilter("Zotero");
                    setZoteroMode("sync");
                    setZoteroCollection("");
                    setShowDetails(false);
                    setQuery("");
                  }}
                >
                  <span className="nav-icon">
                    <Icon name="recent" size={17} />
                  </span>
                  最近同步
                </button>
              </div>
              <div className="nav-section">
                <p className="nav-label">集合</p>
                {collections.map((c) => (
                  <button
                    className={filter === `集合:${c}` ? "active" : ""}
                    key={c}
                    onClick={() => {
                      setFilter(`集合:${c}`);
                      setQuery("");
                    }}
                  >
                    <span className="nav-icon">
                      <Icon name="folder" size={17} />
                    </span>
                    {c}
                  </button>
                ))}
                {!collections.length && (
                  <p className="hint empty-collection">暂无集合</p>
                )}
              </div>
              <div className="nav-foot">
                <button
                  type="button"
                  className="nav-local"
                  title="在文件资源管理器中打开文献库"
                  onClick={() => void invoke("open_library_folder").catch(fail)}
                >
                  <Icon name="folder" size={16} />
                  本地文献库
                </button>
              </div>
            </nav>
            <section className="library">
              {filter === "Zotero" ? (
                <ZoteroWorkspace
                  snapshot={zotero}
                  connection={zoteroConnection}
                  collection={zoteroCollection}
                  mode={zoteroMode}
                  onSnapshot={setZotero}
                  onConnection={setZoteroConnection}
                  onOpen={open}
                  onChanged={refresh}
                />
              ) : (
                <>
                  <div className="library-heading">
                    <div>
                      <h1>
                        {filter.startsWith("集合:") ? filter.slice(3) : filter}
                      </h1>
                      {filter === "回收站" && (
                        <p className="section-description">
                          文献可恢复；永久删除会同时移除批注与阅读记录。
                        </p>
                      )}
                    </div>
                    {filter === "回收站" ? (
                      <button
                        className="trash-clear"
                        disabled={!papers.some((p) => p.deleted)}
                        onClick={() =>
                          askDelete(
                            papers.filter((p) => p.deleted),
                            true,
                          )
                        }
                      >
                        <Icon name="trash" size={16} />
                        清空回收站
                      </button>
                    ) : (
                      <div className="discovery-actions">
                        <button onClick={() => setDiscoveryOpen(true)}>
                          发现论文
                        </button>
                        <button
                          className="primary import"
                          disabled={busy}
                          onClick={() => void importFiles()}
                        >
                          {busy ? "正在导入…" : "＋ 导入 PDF"}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="search-bar">
                    <span>⌕</span>
                    <input
                      aria-label="搜索文献与笔记"
                      placeholder={
                        filter === "回收站"
                          ? "搜索回收站中的标题、作者与标签…"
                          : "搜索标题、作者、全文与笔记…"
                      }
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                      <button onClick={() => setQuery("")}>清除</button>
                    )}
                    <span className="search-hint">本地检索</span>
                  </div>
                  <div className="table-caption">
                    <span>
                      {hits && filter !== "回收站"
                        ? `${hits.length} 条搜索结果`
                        : `${visible.length} 篇文献`}
                    </span>
                    <select
                      aria-label="文献排序"
                      onChange={(e) => {
                        const sort = e.target.value;
                        setPapers((old) =>
                          [...old].sort((a, b) =>
                            sort === "title"
                              ? a.title.localeCompare(b.title)
                              : sort === "year"
                                ? b.year.localeCompare(a.year)
                                : b.updated - a.updated,
                          ),
                        );
                      }}
                    >
                      <option value="recent">最近更新</option>
                      <option value="title">标题</option>
                      <option value="year">年份</option>
                    </select>
                  </div>
                  {hits && filter !== "回收站" ? (
                    <div className="search-results">
                      {hits.map((h, i) => {
                        const p = papers.find((p) => p.id === h.paper_id);
                        return (
                          p && (
                            <button
                              key={i}
                              onClick={() =>
                                open(p, h.page >= 0 ? h.page : null)
                              }
                            >
                              <span className="result-source">
                                {h.source === "metadata"
                                  ? "文献信息"
                                  : h.source === "body"
                                    ? `正文 · 第 ${h.page + 1} 页`
                                    : `笔记 · 第 ${h.page + 1} 页`}
                              </span>
                              <h3>{p.title}</h3>
                              <p>{h.excerpt}</p>
                            </button>
                          )
                        );
                      })}
                      {!hits.length && (
                        <p className="hint">
                          没有匹配结果。未建立全文索引的论文仅搜索文献信息与笔记。
                        </p>
                      )}
                    </div>
                  ) : visible.length ? (
                    <div className="paper-table">
                      <div className="table-head">
                        <span>论文标题 / 作者</span>
                        <span>年份</span>
                        <span>状态</span>
                        <span>{filter === "回收站" ? "操作" : "大小"}</span>
                      </div>
                      {visible.map((p) => (
                        <div
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (
                              e.target === e.currentTarget &&
                              (e.key === "Enter" || e.key === " ")
                            ) {
                              e.preventDefault();
                              setSelected({ ...p });
                              setShowDetails(true);
                            }
                          }}
                          key={p.id}
                          className={`paper-row ${selected?.id === p.id ? "selected" : ""}`}
                          onClick={() => {
                            setSelected({ ...p });
                            setShowDetails(true);
                          }}
                          onDoubleClick={() => !p.deleted && open(p)}
                        >
                          <div className="paper-title">
                            <span className="pdf-icon">PDF</span>
                            <div>
                              <strong>{p.title}</strong>
                              <small>
                                {p.authors || "作者未填写"}
                                {p.collection ? ` · ${p.collection}` : ""}
                              </small>
                              <small className="source-label">
                                {p.zotero
                                  ? "Zotero 关联文献"
                                  : p.external
                                    ? "外部关联文献"
                                    : "Scholar 本地文献"}
                              </small>
                            </div>
                          </div>
                          <span>{p.year || "—"}</span>
                          <span>
                            <i
                              className={`status-badge ${p.status === "已读" ? "done" : p.status === "阅读中" ? "reading" : ""}`}
                            >
                              {p.status}
                            </i>
                          </span>
                          {p.deleted ? (
                            <span
                              className="trash-actions"
                              onClick={(e) => e.stopPropagation()}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <button
                                onClick={() =>
                                  void update({ ...p, deleted: false })
                                }
                              >
                                恢复
                              </button>
                              <button
                                className="danger"
                                onClick={() => askDelete([p])}
                              >
                                永久删除
                              </button>
                            </span>
                          ) : (
                            <span className="muted">
                              {(p.size / 1048576).toFixed(1)} MB
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="library-empty">
                      <h2>
                        {filter === "回收站"
                          ? "回收站为空"
                          : "导入你的第一篇论文"}
                      </h2>
                      <p>
                        {filter === "回收站"
                          ? "移入回收站的文献会保留在本地，直到你选择恢复或永久删除。"
                          : "选择本地 PDF，或将文件拖入窗口。"}
                      </p>
                      {filter !== "回收站" && (
                        <button
                          className="primary"
                          onClick={() => void importFiles()}
                          disabled={busy}
                        >
                          选择本地 PDF
                        </button>
                      )}
                    </div>
                  )}
                  <footer className="library-footer">
                    <span>
                      {papers.filter((p) => !p.deleted).length} 篇文献 ·{" "}
                      {papers.filter((p) => p.indexed && !p.deleted).length}{" "}
                      篇全文已索引
                    </span>
                    <span>
                      <i className="tiny-dot" />
                      本地保存
                    </span>
                  </footer>
                </>
              )}
            </section>
            {showDetails && filter !== "Zotero" && (
              <aside className="details">
                <div className="panel-heading">
                  <h2>文献信息</h2>
                  <button
                    aria-label="关闭文献信息"
                    onClick={() => setShowDetails(false)}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>
                {selected ? (
                  <div className="details-body">
                    <div className="detail-heading">
                      <span className="pdf-icon">PDF</span>
                      <h3>{selected.title}</h3>
                    </div>
                    <label>
                      标题
                      <input
                        value={selected.title}
                        onChange={(e) =>
                          setSelected({ ...selected, title: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      作者
                      <input
                        value={selected.authors}
                        onChange={(e) =>
                          setSelected({ ...selected, authors: e.target.value })
                        }
                      />
                    </label>
                    <div className="field-row">
                      <label>
                        年份
                        <input
                          value={selected.year}
                          onChange={(e) =>
                            setSelected({ ...selected, year: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        阅读状态
                        <select
                          value={selected.status}
                          onChange={(e) =>
                            setSelected({ ...selected, status: e.target.value })
                          }
                        >
                          {["未读", "阅读中", "已读"].map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label>
                      集合
                      <input
                        value={selected.collection}
                        onChange={(e) =>
                          setSelected({
                            ...selected,
                            collection: e.target.value,
                          })
                        }
                        placeholder="例如：研究方法"
                      />
                    </label>
                    <label>
                      标签
                      <input
                        value={selected.tags}
                        onChange={(e) =>
                          setSelected({ ...selected, tags: e.target.value })
                        }
                        placeholder="以空格或逗号分隔"
                      />
                    </label>
                    <button
                      className="wide"
                      onClick={() => void update(selected)}
                    >
                      保存文献信息
                    </button>
                    {selected.deleted ? (
                      <button
                        className="wide primary"
                        onClick={() =>
                          void update({ ...selected, deleted: false })
                        }
                      >
                        从回收站恢复
                      </button>
                    ) : (
                      <>
                        <button
                          className="wide primary"
                          onClick={() => open(selected)}
                        >
                          打开论文 →
                        </button>
                        <button
                          className="wide subtle"
                          disabled={!parser}
                          onClick={() => void parse(selected)}
                        >
                          建立全文索引
                        </button>
                        <button
                          className="wide subtle danger"
                          onClick={() =>
                            void update({ ...selected, deleted: true })
                          }
                        >
                          移入回收站
                        </button>
                      </>
                    )}
                    <p className="hint">
                      {selected.pages ? `${selected.pages} 页 · ` : ""}
                      {selected.indexed
                        ? "全文索引已就绪"
                        : "原文可直接阅读，全文索引尚未完成"}
                    </p>
                  </div>
                ) : (
                  <div className="empty-detail">
                    <span>▱</span>
                    <p>
                      选择一篇文献
                      <br />
                      查看与编辑详细信息
                    </p>
                  </div>
                )}
              </aside>
            )}
          </>
        )}
      </main>
      {showJobs && (
        <section className="jobs-popover">
          <div className="panel-heading">
            <h2>后台任务</h2>
            <button onClick={() => setShowJobs(false)}>关闭</button>
          </div>
          {jobs.length ? (
            jobs.map((j) => (
              <div className="job" key={j.id}>
                <strong>{j.stage}</strong>
                <div>
                  {j.state === "running"
                    ? j.total
                      ? `${j.done} / ${j.total}`
                      : "正在处理…"
                    : {
                        succeeded: "已完成",
                        failed: "失败",
                        canceled: "已取消",
                      }[j.state]}
                </div>
                {j.state === "running" && j.total !== null && (
                  <progress max={j.total || 1} value={j.done} />
                )}
                <small className="danger">{j.error}</small>
                {j.state === "running" && (
                  <button
                    onClick={() =>
                      void invoke("cancel_job", { id: j.id }).catch(fail)
                    }
                  >
                    {papers.some((p) => p.id === j.id)
                      ? "停止解析"
                      : "取消问答"}
                  </button>
                )}
                {j.state === "failed" && papers.some((p) => p.id === j.id) && (
                  <button
                    onClick={() => {
                      const p = papers.find((p) => p.id === j.id);
                      if (p) void parse(p);
                    }}
                  >
                    重试
                  </button>
                )}
              </div>
            ))
          ) : (
            <p className="hint">当前没有后台任务。</p>
          )}
        </section>
      )}
      {deletion && (
        <DeleteDialog
          papers={deletion.papers}
          all={deletion.all}
          busy={deleting}
          error={deleteError}
          onCancel={() => setDeletion(null)}
          onConfirm={() => void purge()}
        />
      )}
      {discoveryOpen && (
        <PaperDiscovery
          initialQuestion={discoveryTopic?.topic ?? query}
          initialSource={discoveryTopic?.web ? "deepseek" : "crossref"}
          initialQueries={discoveryTopic?.topic ?? ""}
          onClose={() => {
            setDiscoveryTopic(null);
            setDiscoveryOpen(false);
          }}
          onSettings={() => {
            setDiscoveryTopic(null);
            setDiscoveryOpen(false);
            setSettingsTab("models");
            setSettings(true);
          }}
          onOpenPaper={(id) => {
            void (async () => {
              const paper = (await invoke<Paper[]>("list_papers")).find(
                (candidate) => candidate.id === id && !candidate.deleted,
              );
              if (!paper) return;
              setDiscoveryTopic(null);
              setDiscoveryOpen(false);
              void open(paper);
            })().catch((reason) => setError(String(reason)));
          }}
        />
      )}
      {settings && (
        <div className="modal-backdrop">
          <section
            className="settings-modal workstation-settings"
            role="dialog"
            aria-modal="true"
            aria-label="设置"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setSettings(false);
                window.dispatchEvent(new Event("scholar:model-settings"));
              }
            }}
          >
            <div className="panel-heading">
              <h2>工作站设置</h2>
              <button
                ref={settingsCloseButton}
                onClick={() => {
                  setSettings(false);
                  window.dispatchEvent(new Event("scholar:model-settings"));
                }}
              >
                关闭
              </button>
            </div>
            <div className="workstation-settings-body">
              <div
                className="settings-tabs"
                role="tablist"
                aria-label="设置分类"
              >
                <button
                  role="tab"
                  aria-selected={settingsTab === "models"}
                  onClick={() => setSettingsTab("models")}
                >
                  模型连接
                </button>
                <button
                  role="tab"
                  aria-selected={settingsTab === "local"}
                  onClick={() => setSettingsTab("local")}
                >
                  离线翻译
                </button>
                <button
                  role="tab"
                  aria-selected={settingsTab === "plugins"}
                  onClick={() => setSettingsTab("plugins")}
                >
                  插件库
                </button>
                <button
                  role="tab"
                  aria-selected={settingsTab === "general"}
                  onClick={() => setSettingsTab("general")}
                >
                  常规
                </button>
              </div>
              <div className="workstation-settings-content" key={settingsTab}>
                {settingsTab === "general" && (
                  <>
                    <label>
                      界面主题
                      <select
                        value={theme}
                        onChange={(e) =>
                          void changeTheme(e.target.value as Theme)
                        }
                      >
                        <option value="system">跟随系统</option>
                        <option value="light">浅色</option>
                        <option value="dark">深色</option>
                      </select>
                    </label>
                    <label>
                      当前本地文献库<code>{library}</code>
                    </label>
                    <button
                      onClick={() =>
                        void invoke("open_library_folder").catch(fail)
                      }
                    >
                      打开文献库文件夹
                    </button>
                    <button
                      onClick={async () => {
                        if (!(await canLeave())) return;
                        setSettings(false);
                        setSetupOpen(true);
                      }}
                    >
                      重新打开首次设置
                    </button>

                    <button
                      onClick={() =>
                        void invoke<string>("backup_database")
                          .then((path) =>
                            setMessage(`数据库快照已保存：${path}`),
                          )
                          .catch(fail)
                      }
                    >
                      创建数据库快照
                    </button>
                    <p className="hint">
                      快照包含文献信息与笔记，不含 PDF
                      原件。完整备份需要同时复制 papers 文件夹。
                    </p>
                    <UpdateSettings
                      updates={updates}
                      beforeInstall={async (version) => {
                        if (busy || running || !(await canLeave()))
                          return false;
                        if (
                          !(await confirmAction(
                            `Scholar 将备份数据库并退出以安装 ${version}。`,
                            {
                              title: "安装更新",
                              label: "备份并安装",
                            },
                          ))
                        )
                          return false;
                        if (reading.current)
                          await invoke("save_reading", reading.current);
                        return true;
                      }}
                    />
                  </>
                )}
                {settingsTab === "models" && (
                  <ModelSettings onLocal={() => setSettingsTab("local")} />
                )}
                {settingsTab === "local" && <LocalModels />}
                {settingsTab === "plugins" && <ModelSettings library />}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
