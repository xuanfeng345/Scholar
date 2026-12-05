import { useEffect, useState, type CSSProperties } from "react";
import { WindowChrome } from "./WindowChrome";
import "./startup.css";

const phases = [
  "初始化本地文献库",
  "检查待清理的文件",
  "读取设置",
  "读取文献列表",
];
const revealAfterMs = 200;

export function StartupScreen({
  completed,
  error,
  onRetry,
}: {
  completed: number;
  error: string;
  onRetry: () => void;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), revealAfterMs);
    return () => window.clearTimeout(timer);
  }, []);
  if (!error && !visible) return null;

  return (
    <div className="app workstation">
      {error && <WindowChrome />}
      <main className="startup-screen">
        {error ? (
          <div className="boot-error" role="alert">
            <h1>无法打开本地文献库</h1>
            <pre>{error}</pre>
            <button onClick={onRetry}>重试</button>
          </div>
        ) : (
          <div
            className="startup-mark"
            style={
              {
                "--startup-completion": `${(completed / phases.length) * 100}%`,
              } as CSSProperties
            }
          >
            <h1>
              Scholar<span aria-hidden="true">Scholar</span>
            </h1>
            <div
              className="startup-track"
              role="progressbar"
              aria-label="启动进度"
              aria-valuemin={0}
              aria-valuemax={phases.length}
              aria-valuenow={completed}
              aria-valuetext={phases[completed] ?? "正在打开工作区"}
            >
              <span />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
