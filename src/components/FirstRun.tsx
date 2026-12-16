import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ModelSettings } from "./ModelSettings";
import { LocalModels } from "./LocalModels";
import { WindowChrome } from "./WindowChrome";
import type { ZoteroConnection, ZoteroSnapshot } from "../zotero";
import "./first-run.css";

type Theme = "light" | "dark" | "system";
const steps = ["欢迎", "外观", "文献库", "Zotero", "模型", "阅读导览"];
const themes = [
  { id: "light", title: "浅色" },
  { id: "dark", title: "深色" },
  { id: "system", title: "跟随系统" },
] as const;
const headings = [
  "欢迎使用 Scholar",
  "选择你的阅读外观",
  "确认本地文献库",
  "连接 Zotero",
  "连接你的 AI 服务",
  "试试双 PDF 阅读",
];
const descriptions = [
  "发现论文、对照阅读、整理研究笔记。",
  "选择一个适合长时间阅读的主题。你随时可以在设置中更改。",
  "论文、批注和译文保存在下列目录，可离线访问。",
  "通过 Zotero 的本机接口读取文献与分类。",
  "联网检索和问答使用你的账号或 API。离线翻译只需下载语言包，均可稍后设置。",
  "点一下下面的示例句，另一侧会同步高亮。打开译文 PDF 后，也可以拖动分隔线调整阅读比例。",
];

function ThemePreview({ theme }: { theme: Theme }) {
  return (
    <span className={`setup-theme-preview ${theme}`} aria-hidden="true">
      <span />
      <i />
      <b />
      <em>
        <i />
        <i />
        <i />
      </em>
    </span>
  );
}

export function FirstRun({
  theme,
  library,
  initialStep,
  canChooseLibrary,
  onTheme,
  onFinish,
}: {
  theme: Theme;
  library: string;
  initialStep: number;
  canChooseLibrary: boolean;
  onTheme: (theme: Theme) => void;
  onFinish: (discover: boolean) => void;
}) {
  const [localTab, setLocalTab] = useState(false);
  const [step, setStep] = useState(initialStep);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [checking, setChecking] = useState(false);
  const [connection, setConnection] = useState<ZoteroConnection | null>(null);
  const [tutorial, setTutorial] = useState<"original" | "translated" | null>(
    null,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  const go = (next: number) => {
    setError("");
    setStatus("");
    setStep(next);
  };
  const finish = async (discover: boolean) => {
    if (finished) return;
    setFinished(true);
    setError("");
    try {
      await invoke("finish_first_run", { theme });
      onFinish(discover);
    } catch (reason) {
      setError(String(reason));
      setFinished(false);
    }
  };
  const checkZotero = async (sync: boolean) => {
    setChecking(true);
    setError("");
    setStatus("");
    try {
      if (sync) {
        const snapshot = await invoke<ZoteroSnapshot>("zotero_sync");
        setStatus(`已读取 ${snapshot.items.length} 条文献。`);
      } else {
        setConnection(await invoke<ZoteroConnection>("zotero_status"));
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setChecking(false);
    }
  };
  const chooseLibrary = async () => {
    setChecking(true);
    setError("");
    try {
      if (await invoke<boolean>("choose_first_run_library", { theme })) {
        setFinished(true);
        setStatus("正在重新打开所选文献库…");
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="app workstation first-run">
      <WindowChrome>
        <span className="setup-window-name" data-tauri-drag-region="deep">
          Scholar
        </span>
      </WindowChrome>
      <main className={`setup-layout${step === 0 ? " setup-welcome" : ""}`}>
        <div className="setup-work">
          <nav className="setup-steps" aria-label="首次设置步骤">
            <ol>
              {steps.map((name, index) => (
                <li
                  key={name}
                  aria-current={index === step ? "step" : undefined}
                >
                  <button
                    onClick={() => go(index)}
                    disabled={index >= step || checking || finished}
                  >
                    {name}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <section
            className="setup-step"
            key={step}
            aria-labelledby="first-run-heading"
          >
            <div className="setup-intro">
              <h1 id="first-run-heading" tabIndex={-1} ref={heading}>
                {step === 0 ? (
                  <>
                    欢迎使用 <span>Scholar</span>
                  </>
                ) : (
                  headings[step]
                )}
              </h1>
              <p className="setup-description">{descriptions[step]}</p>
            </div>
            <div className="setup-content">
              {step === 0 && <div className="setup-hero" aria-hidden="true" />}

              {step === 1 && (
                <div
                  className="setup-theme-choices"
                  role="group"
                  aria-label="界面主题"
                >
                  {themes.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={theme === item.id}
                      onClick={() => onTheme(item.id)}
                    >
                      <ThemePreview theme={item.id} />
                      <span className="setup-theme-label">{item.title}</span>
                    </button>
                  ))}
                </div>
              )}
              {step === 2 && (
                <div className="setup-box">
                  <h2>文献库存放位置</h2>
                  <code>{library}</code>
                  {canChooseLibrary && (
                    <button
                      disabled={checking || finished}
                      onClick={() => void chooseLibrary()}
                    >
                      选择文件夹
                    </button>
                  )}
                  <button
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(library)
                        .then(() => setStatus("已复制文献库路径。"))
                        .catch((reason) => setError(String(reason)))
                    }
                  >
                    复制路径
                  </button>
                </div>
              )}
              {step === 3 && (
                <div className="setup-box">
                  <button
                    disabled={checking}
                    onClick={() => void checkZotero(false)}
                  >
                    {checking ? "正在连接…" : "检测 Zotero"}
                  </button>
                  {connection?.state === "connected" && (
                    <button
                      disabled={checking}
                      onClick={() => void checkZotero(true)}
                    >
                      读取文献列表
                    </button>
                  )}
                  {connection && <p role="status">{connection.message}</p>}
                </div>
              )}
              {step === 4 && (
                <div className="setup-model">
                  <div className="setup-model-tabs">
                    <button
                      aria-pressed={!localTab}
                      onClick={() => setLocalTab(false)}
                    >
                      模型连接
                    </button>
                    <button
                      aria-pressed={localTab}
                      onClick={() => setLocalTab(true)}
                    >
                      离线翻译
                    </button>
                  </div>
                  {localTab ? <LocalModels /> : <ModelSettings forSearch />}
                </div>
              )}
              {step === 5 && (
                <div className="setup-demo" aria-label="双 PDF 阅读示例">
                  <section>
                    <h2>原文</h2>
                    <button
                      aria-pressed={!!tutorial}
                      onClick={() => setTutorial("original")}
                    >
                      Measurements were repeated three times.
                    </button>
                    <p>The mean is reported in Figure 2.</p>
                  </section>
                  <section>
                    <h2>译文</h2>
                    <button
                      aria-pressed={!!tutorial}
                      onClick={() => setTutorial("translated")}
                    >
                      测量重复进行了三次。
                    </button>
                    <p>均值见图 2。</p>
                  </section>
                  {tutorial && (
                    <p role="status">
                      已从
                      {tutorial === "original"
                        ? "原文定位到译文"
                        : "译文定位到原文"}
                      。
                    </p>
                  )}
                </div>
              )}
              {status && <p role="status">{status}</p>}
            </div>
            {error && (
              <p className="setup-error" role="alert">
                {error}
              </p>
            )}
          </section>
          <footer className="setup-actions">
            <div>
              {step > 0 && (
                <button
                  disabled={checking || finished}
                  onClick={() => go(step - 1)}
                >
                  返回
                </button>
              )}
              <button
                className="setup-skip"
                disabled={checking || finished}
                onClick={() => void finish(false)}
              >
                跳过配置
              </button>
            </div>
            <div>
              {step >= 3 && step < steps.length - 1 && (
                <button
                  disabled={checking || finished}
                  onClick={() => go(step + 1)}
                >
                  稍后连接
                </button>
              )}
              {step === steps.length - 1 ? (
                <>
                  <button disabled={finished} onClick={() => void finish(true)}>
                    去发现论文
                  </button>
                  <button
                    className="primary"
                    disabled={finished}
                    onClick={() => void finish(false)}
                  >
                    进入工作区
                  </button>
                </>
              ) : (
                <button
                  className="primary"
                  disabled={checking || finished}
                  onClick={() => go(step + 1)}
                >
                  {step === 0 ? "开始设置" : "继续"}
                  <span className="setup-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              )}
            </div>
          </footer>
        </div>
      </main>
    </div>
  );
}
