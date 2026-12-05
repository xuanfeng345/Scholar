import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";

interface Status {
  version: string;
  configured: boolean;
  portable: boolean;
  automatic: boolean;
}
interface Release {
  version: string;
  notes: string;
  ready: boolean;
}
interface Progress {
  received: number;
  total: number | null;
}
const interval = 6 * 60 * 60 * 1000;

export function useAppUpdates(active: boolean) {
  const [status, setStatus] = useState<Status | null>(null);
  const [release, setRelease] = useState<Release | null>(null);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const busy = useRef(false);
  const preference = useRef(false);
  const checkRef = useRef<(background: boolean) => void>(() => {});

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    void invoke<Status>("update_status")
      .then((result) => {
        if (disposed) return;
        preference.current = result.automatic;
        setStatus(result);
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason));
      });
    return () => {
      disposed = true;
    };
  }, [active]);

  useEffect(() => {
    if (!active || !status?.automatic) return;
    const first = window.setTimeout(() => checkRef.current(true), 9000);
    const repeat = window.setInterval(() => checkRef.current(true), interval);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(repeat);
    };
  }, [active, status?.automatic]);

  const prepare = async (background: boolean) => {
    if (
      busy.current ||
      !status?.configured ||
      (background && !preference.current)
    )
      return;
    busy.current = true;
    if (!background) {
      setPending("正在检查更新…");
      setMessage("");
      setError("");
    }
    try {
      const available = await invoke<Release | null>("check_update", {
        background,
      });
      if (background && !preference.current) return;
      setRelease(available);
      if (!available) {
        if (!background) setMessage("当前已是最新版本。");
        return;
      }
      if (status.portable || available.ready) return;
      setPending("正在后台下载更新…");
      const progress = new Channel<Progress>();
      progress.onmessage = ({ received, total }) => {
        if (total)
          setPending(
            `正在后台下载更新… ${Math.min(100, Math.floor((100 * received) / total))}%`,
          );
      };
      await invoke("download_update", { version: available.version, progress });
      setRelease({ ...available, ready: true });
      setError("");
    } catch (reason) {
      if (!background) setError(String(reason));
    } finally {
      busy.current = false;
      setPending("");
    }
  };
  checkRef.current = (background) => {
    void prepare(background);
  };

  const changeAutomatic = async (enabled: boolean) => {
    if (!status) return;
    preference.current = enabled;
    setStatus({ ...status, automatic: enabled });
    try {
      await invoke("set_automatic_updates", { enabled });
    } catch (reason) {
      preference.current = status.automatic;
      setStatus(status);
      setError(String(reason));
    }
  };

  const install = async (
    beforeInstall: (version: string) => Promise<boolean>,
  ) => {
    if (busy.current || !release) return;
    busy.current = true;
    setError("");
    try {
      if (status?.portable) {
        await invoke("open_updates_page");
      } else if (release.ready && (await beforeInstall(release.version))) {
        setPending("正在备份数据库并启动安装…");
        await invoke("install_update", { version: release.version });
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      busy.current = false;
      setPending("");
    }
  };
  return {
    status,
    release,
    pending,
    message,
    error,
    check: () => void prepare(false),
    changeAutomatic,
    install,
  };
}

export function UpdateSettings({
  updates,
  beforeInstall,
}: {
  updates: ReturnType<typeof useAppUpdates>;
  beforeInstall: (version: string) => Promise<boolean>;
}) {
  const { status, release, pending, message, error } = updates;
  return (
    <section
      className="update-settings"
      aria-labelledby="update-settings-title"
    >
      <h3 id="update-settings-title">
        软件更新{status ? ` · ${status.version}` : ""}
      </h3>
      {status?.configured ? (
        <>
          <label className="update-toggle">
            <input
              type="checkbox"
              checked={status.automatic}
              onChange={(event) =>
                void updates.changeAutomatic(event.currentTarget.checked)
              }
            />
            后台检查更新
          </label>
          {status.portable && (
            <p className="hint">便携版从发布页下载完整版本。</p>
          )}
          {release && (
            <div>
              <p>
                可用版本 {release.version}
                {release.ready ? " · 已下载并验证签名" : ""}
              </p>
              {release.notes && (
                <details>
                  <summary>更新说明</summary>
                  <p>{release.notes}</p>
                </details>
              )}
            </div>
          )}
          <div className="update-actions">
            <button disabled={!!pending} onClick={updates.check}>
              {release && !release.ready && !status.portable
                ? "重新检查并下载"
                : "检查更新"}
            </button>
            {(release?.ready || (status.portable && release)) && (
              <button
                className="primary"
                disabled={!!pending}
                onClick={() => void updates.install(beforeInstall)}
              >
                {status.portable ? "打开发行页" : "安装更新"}
              </button>
            )}
          </div>
        </>
      ) : (
        status && <p className="hint">此构建尚未配置正式更新渠道。</p>
      )}
      {(pending || message) && (
        <p role="status" className="hint">
          {pending || message}
        </p>
      )}
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
    </section>
  );
}
