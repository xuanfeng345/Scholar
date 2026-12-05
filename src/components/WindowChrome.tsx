import { useEffect, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function WindowChrome({ children }: { children?: ReactNode }) {
  const [maximized, setMaximized] = useState(false);
  const [error, setError] = useState("");
  const win = getCurrentWindow();
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const update = () =>
      void win
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch((e) => setError(String(e)));
    update();
    void win.onResized(update).then((fn) => {
      if (disposed) fn();
      else stop = fn;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);
  const act = (operation: Promise<unknown>) =>
    void operation.catch((e) => setError(String(e)));
  return (
    <>
      <header className="appbar" data-tauri-drag-region>
        {children ?? (
          <span className="startup-brand" data-tauri-drag-region="deep">
            Scholar
          </span>
        )}
        <div className="window-controls">
          <button
            aria-label="最小化窗口"
            title="最小化"
            onClick={() => act(win.minimize())}
          >
            <svg viewBox="0 0 16 16">
              <path d="M3 8h10" />
            </svg>
          </button>
          <button
            aria-label={maximized ? "还原窗口" : "最大化窗口"}
            title={maximized ? "还原" : "最大化"}
            onClick={() => act(win.toggleMaximize())}
          >
            <svg viewBox="0 0 16 16">
              {maximized ? (
                <path d="M5 5V3h8v8h-2M3 5h8v8H3z" />
              ) : (
                <rect x="3.5" y="3.5" width="9" height="9" rx=".5" />
              )}
            </svg>
          </button>
          <button
            className="window-close"
            aria-label="关闭窗口"
            title="关闭"
            onClick={() => act(win.close())}
          >
            <svg viewBox="0 0 16 16">
              <path d="m3 3 10 10M13 3 3 13" />
            </svg>
          </button>
        </div>
      </header>
      {error && (
        <div role="alert" className="notice error">
          {error}
          <button onClick={() => setError("")}>关闭</button>
        </div>
      )}
    </>
  );
}
