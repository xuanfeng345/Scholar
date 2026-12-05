import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  isManagedTranslation,
  type Provider,
  type PublicProvider,
} from "../ai";
import {
  rememberTaskProvider,
  taskProvider,
  type ModelTask,
} from "../readingPreferences";

const apiPresets = {
  gemini: {
    name: "Google Gemini API",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-4-hydrogen"],
  },
  kimi: {
    name: "Kimi API",
    base: "https://api.moonshot.ai/v1",
    models: ["kimi-k2-thinking"],
  },
  qwen: {
    name: "通义千问 API",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen4-max"],
  },
  zhipu: {
    name: "智谱 GLM API",
    base: "https://api.z.ai/api/paas/v4",
    models: ["glm-5.2", "glm-5.3-flash"],
  },
  minimax: {
    name: "MiniMax API",
    base: "https://api.minimax.io/v1",
    models: ["MiniMax-M2.7", "MiniMax-M3"],
  },
} as const;
type ApiPreset = keyof typeof apiPresets;
const apiIds = Object.keys(apiPresets) as ApiPreset[];
function apiId(id: string): id is ApiPreset {
  return apiIds.some((key) => key === id);
}
type Service =
  | "codex"
  | "openai"
  | "deepseek"
  | "custom"
  | OptionalPlugin
  | ApiPreset;
const optionalPlugins = {
  dsh: {
    name: "DSH · DeepSeek Harness",
    description: "调用已安装的 DSH 模型组件和 DeepSeek API",
    endpoint: "https://api.deepseek.com/chat/completions",
    path: "DSH Desktop 安装目录",
    example: "包含 resources 文件夹的 DSH Desktop 目录",
  },
  claude_code: {
    name: "Claude Code",
    description: "调用本机 Claude Code 登录",
    endpoint: "claude-code://local",
    path: "Claude Code 程序路径",
    example: "留空自动检测 claude.exe",
  },
  antigravity: {
    name: "Google Antigravity",
    description: "通过官方 SDK 和 Gemini API 密钥接入",
    endpoint: "https://generativelanguage.googleapis.com",
    path: "Antigravity Python 程序路径",
    example: "安装了 google-antigravity 的环境中的 python.exe",
  },
  pi_anthropic: {
    name: "Claude API（Pi）",
    description: "通过内置 Pi 连接 Anthropic，使用 Anthropic API 密钥",
    endpoint: "https://api.anthropic.com/v1/messages",
    path: "",
    example: "",
  },
  pi_openrouter: {
    name: "OpenRouter（Pi）",
    description: "用一个 OpenRouter API 密钥选择多家模型",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    path: "",
    example: "",
  },
} as const;
type OptionalPlugin = keyof typeof optionalPlugins;
function pluginId(value: string): value is OptionalPlugin {
  return Object.prototype.hasOwnProperty.call(optionalPlugins, value);
}

const choices: { id: Service; name: string; description: string }[] = [
  { id: "codex", name: "Codex 订阅", description: "使用本机已登录的 ChatGPT" },
  {
    id: "openai",
    name: "OpenAI API",
    description: "GPT 模型 · 使用 OpenAI API 密钥",
  },
  { id: "deepseek", name: "DeepSeek", description: "使用 DeepSeek API 密钥" },
  ...apiIds.map((id) => ({
    id,
    name: apiPresets[id].name,
    description: "使用厂商 API 密钥",
  })),
  ...Object.entries(optionalPlugins).map(([id, plugin]) => ({
    id: id as OptionalPlugin,
    ...plugin,
  })),
  {
    id: "custom",
    name: "自定义服务",
    description: "学校接口、本机模型或其他兼容服务",
  },
];
const models: Record<Exclude<Service, ApiPreset>, string[]> = {
  codex: ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.1-terra"],
  openai: ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.1-terra"],
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  custom: [],
  dsh: ["deepseek-v4-flash", "deepseek-v4-pro"],
  claude_code: ["sonnet", "opus"],
  antigravity: [],
  pi_anthropic: ["claude-haiku-4-5", "claude-sonnet-4-6"],
  pi_openrouter: [
    "openai/gpt-oss-120b",
    "deepseek/deepseek-v4-flash",
    "anthropic/claude-sonnet-4.6",
  ],
};
const serviceGroup = (id: Service) =>
  id === "codex" || id === "claude_code"
    ? "账号登录"
    : id === "dsh" || id === "antigravity"
      ? "外部组件"
      : id === "custom"
        ? "其他"
        : "API 密钥";
const modelOptions = (service: Service) =>
  apiId(service) ? apiPresets[service].models : models[service];
function preset(service: Service): Provider {
  const plugin = pluginId(service) ? optionalPlugins[service] : null;
  return {
    id: "",
    name: choices.find((c) => c.id === service)!.name,
    endpoint:
      plugin?.endpoint ??
      (apiId(service)
        ? `${apiPresets[service].base}/chat/completions`
        : undefined) ??
      (service === "codex"
        ? "codex://local"
        : service === "openai"
          ? "https://api.openai.com/v1/chat/completions"
          : service === "deepseek"
            ? "https://api.deepseek.com/chat/completions"
            : ""),
    model: modelOptions(service)[0] ?? "",
    transport:
      service === "codex" || pluginId(service) ? service : "chat_completions",
    codex_path: "",
    json_mode: false,
    temperature: null,
  };
}
function infer(p: Provider): Service {
  if (p.transport === "codex" || pluginId(p.transport)) return p.transport;
  try {
    const h = new URL(p.endpoint).hostname;
    if (h === "api.openai.com") return "openai";
    if (h === "api.deepseek.com") return "deepseek";
    if (/^[a-z0-9.-]+\.maas\.aliyuncs\.com$/.test(h)) return "qwen";
    const api = apiIds.find(
      (id) => new URL(apiPresets[id].base).hostname === h,
    );
    if (api) return api;
  } catch {}
  return "custom";
}
function fields(p: PublicProvider): Provider {
  return {
    id: p.id,
    name: p.name,
    endpoint: p.endpoint,
    model: p.model,
    transport: p.transport ?? "chat_completions",
    codex_path: p.codex_path ?? "",
    runtime_path: p.runtime_path,
    json_mode: p.json_mode,
    temperature: p.temperature,
    max_output_tokens: p.max_output_tokens ?? null,
  };
}
export function ModelSettings({
  library = false,
  forSearch = false,
}: {
  library?: boolean;
  forSearch?: boolean;
}) {
  const firstService = library ? "pi_openrouter" : "codex";
  const [providers, setProviders] = useState<PublicProvider[]>([]),
    [draft, setDraft] = useState<Provider>(() => preset(firstService));
  const [key, setKey] = useState(""),
    [loading, setLoading] = useState(true),
    [clear, setClear] = useState(false),
    [busy, setBusy] = useState(false),
    [unsaved, setUnsaved] = useState(true),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [removing, setRemoving] = useState(false),
    [status, setStatus] = useState(""),
    [checking, setChecking] = useState(false),
    [customModel, setCustomModel] = useState(false);
  const [managed, setManaged] = useState<PublicProvider | null>(null);
  const [defaults, setDefaults] = useState(() => ({
    discovery: taskProvider("discovery"),
    question: taskProvider("question"),
  }));
  const [tested, setTested] = useState<Record<string, boolean>>(() => {
    try {
      return (
        JSON.parse(localStorage.getItem("scholar.model.tested") || "{}") ?? {}
      );
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("scholar.model.tested", JSON.stringify(tested));
    } catch {}
  }, [tested]);
  const testState = (id: string, ok: boolean) => {
    setTested((previous) => {
      const next = { ...previous };
      if (ok) next[id] = true;
      else delete next[id];
      return next;
    });
  };
  const service = infer(draft),
    codex = service === "codex";
  const plugin = pluginId(service) ? optionalPlugins[service] : null;
  const ownsLogin = codex || service === "claude_code";
  const needsKey = !ownsLogin && service !== "custom";
  const reload = () =>
    invoke<PublicProvider[]>("ai_providers").then((data) => {
      setManaged(data.find(isManagedTranslation) ?? null);
      const available = data.filter((p) => !isManagedTranslation(p));
      setProviders(available);
      return available;
    });
  const select = (p: Provider, saved = false) => {
    setDraft(p);
    setKey("");
    setClear(false);
    setUnsaved(!saved);
    setMessage("");
    setError("");
    setRemoving(false);
    setStatus("");
    setCustomModel(!modelOptions(infer(p)).some((model) => model === p.model));
  };
  useEffect(() => {
    let alive = true;
    void reload()
      .then((data) => {
        const saved = library
          ? data.find((p) => infer(p) === firstService)
          : data[0];
        if (alive)
          select(saved ? fields(saved) : preset(firstService), !!saved);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  const change = (patch: Partial<Provider>) => {
    setDraft((old) => ({ ...old, ...patch }));
    setUnsaved(true);
    setMessage("");
  };
  const check = async () => {
    setChecking(true);
    setStatus("");
    try {
      if (plugin) {
        setStatus(
          await invoke<string>("ai_plugin_status", {
            transport: service,
            path: draft.runtime_path ?? "",
          }),
        );
        return;
      }
      const r = await invoke<{
        installed: boolean;
        logged_in: boolean;
        message: string;
      }>("ai_codex_status", { path: draft.codex_path });
      setStatus(r.message);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setChecking(false);
    }
  };
  const browserLogin = async () => {
    setChecking(true);
    setStatus("等待在浏览器中完成授权…");
    try {
      setStatus(
        await invoke<string>("ai_browser_login", {
          transport: service,
          path: codex ? draft.codex_path : (draft.runtime_path ?? ""),
        }),
      );
    } catch (error) {
      setStatus(String(error));
    } finally {
      setChecking(false);
    }
  };
  const save = async (withTest = false) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let endpoint = draft.endpoint.trim().replace(/\/+$/, "");
      if (
        !codex &&
        !plugin &&
        endpoint &&
        !endpoint.endsWith("/chat/completions")
      )
        endpoint += "/chat/completions";
      const savedProfile = providers.find((p) => p.id === draft.id);
      if (
        needsKey &&
        !key.trim() &&
        (!clear || withTest) &&
        (!savedProfile?.has_credential ||
          savedProfile.endpoint !== endpoint ||
          clear)
      ) {
        throw new Error("请填写这个服务地址对应的 API 密钥。");
      }
      const normalized = { ...draft, endpoint };
      const id = await invoke<string>("ai_save_provider", {
        provider: normalized,
        apiKey: key || null,
        clearKey: clear,
      });
      testState(id, false);
      const saved = (await reload()).find((p) => p.id === id);
      setDraft(saved ? fields(saved) : { ...normalized, id });
      setKey("");
      setClear(false);
      setUnsaved(false);
      setMessage("配置已保存。");
      if (withTest) {
        setMessage("已保存，正在发送短文本测试…");
        try {
          setMessage(
            await invoke<string>("ai_test_provider", { providerId: id }),
          );
          testState(id, true);
        } catch (failure) {
          setMessage("配置已保存。");
          setError(String(failure));
        }
      }
    } catch (e) {
      setMessage("");
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const test = async (providerId = draft.id) => {
    setBusy(true);
    setMessage("正在测试连接，只发送短文本，请稍候…");
    setError("");
    try {
      setMessage(await invoke<string>("ai_test_provider", { providerId }));
      if (providerId !== managed?.id) testState(providerId, true);
    } catch (e) {
      testState(providerId, false);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await invoke("ai_remove_provider", { id: draft.id });
      testState(draft.id, false);
      await reload();
      select(preset(service));
      setMessage("配置已移除，已保存的译文和总结仍保留。");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const existing = providers.find((p) => p.id === draft.id);
  const chooseRuntime = async () => {
    const currentService = service;
    setBusy(true);
    try {
      const path = await invoke<string | null>("choose_runtime", {
        folder: currentService === "dsh",
      });
      if (path)
        change(
          currentService === "codex"
            ? { codex_path: path }
            : { runtime_path: path },
        );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="model-settings">
      <h3>{library ? "模型插件" : "模型连接"}</h3>
      <p className="hint">
        {library
          ? "选择一个内置插件。保存配置后可用于检索与问答。"
          : forSearch
            ? "连接一个模型，用于生成可编辑的论文检索式。"
            : "连接账号或保存 API 配置，并选择各项科研任务的默认模型。"}
      </p>
      {!forSearch && !library && managed && (
        <div className="codex-login">
          <p>已检测到本机快速翻译 · 离线英译简中</p>
          <button
            disabled={busy || loading || checking}
            onClick={() => void test(managed.id)}
          >
            测试本机翻译
          </button>
        </div>
      )}
      {!library && !forSearch && providers.length > 0 && (
        <div className="model-task-defaults">
          {(
            [
              ["discovery", "默认检索模型"],
              ["question", "默认问答模型"],
            ] as [ModelTask, string][]
          ).map(([task, label]) => (
            <label key={task}>
              {label}
              <select
                aria-label={label}
                value={
                  providers.some((p) => p.id === defaults[task])
                    ? defaults[task]
                    : ""
                }
                onChange={(event) => {
                  const id = event.target.value;
                  rememberTaskProvider(task, id);
                  setDefaults((current) => ({ ...current, [task]: id }));
                }}
              >
                <option value="">自动选择</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {providers.length > 0 && (
        <label>
          已保存的配置
          <select
            aria-label="已保存的配置"
            value={draft.id}
            disabled={busy || loading || checking}
            onChange={(e) => {
              const p = providers.find((p) => p.id === e.target.value);
              select(p ? fields(p) : preset(service), !!p);
            }}
          >
            <option value="">添加新配置</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {tested[p.id] ? " · 文本已通过" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="model-service">
        {draft.id ? (
          <strong>
            {choices.find((choice) => choice.id === service)?.name}
          </strong>
        ) : (
          <label>
            接入方式
            <select
              value={service}
              disabled={busy || loading || checking}
              onChange={(event) => {
                const choice = choices.find(
                  ({ id }) => id === event.target.value,
                );
                if (choice) select(preset(choice.id));
              }}
            >
              {["账号登录", "API 密钥", "外部组件", "其他"].map((group) => (
                <optgroup key={group} label={group}>
                  {choices
                    .filter(({ id }) => serviceGroup(id) === group)
                    .map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        <p className="hint">
          {choices.find((choice) => choice.id === service)?.description}
        </p>
      </div>
      <fieldset disabled={busy || loading || checking}>
        {plugin && (
          <div className="codex-login">
            {plugin.path && (
              <>
                <label>
                  {plugin.path}
                  <input
                    aria-label={plugin.path}
                    value={draft.runtime_path ?? ""}
                    placeholder={plugin.example}
                    spellCheck={false}
                    onChange={(event) =>
                      change({ runtime_path: event.target.value })
                    }
                  />
                </label>
                <button type="button" onClick={() => void chooseRuntime()}>
                  {service === "dsh" ? "选择安装目录" : "选择程序"}
                </button>
              </>
            )}
            {service === "antigravity" && (
              <p className="hint">
                可在独立 Python 环境安装 google-antigravity，再选择该环境的
                python.exe。
              </p>
            )}
            {service === "dsh" && (
              <p className="hint">
                复用 DSH Desktop 自带的文本模型组件。这里使用 DeepSeek API
                密钥。
              </p>
            )}
            {!ownsLogin && (
              <button disabled={checking} onClick={() => void check()}>
                {checking ? "检测中…" : "检测运行时"}
              </button>
            )}
            {!ownsLogin && status && <p role="status">{status}</p>}
          </div>
        )}
        {ownsLogin ? (
          <div className="codex-login">
            <p>
              {codex
                ? "通过本机 Codex 连接 ChatGPT 账号。"
                : "通过本机 Claude Code 连接 Claude 账号。"}
            </p>
            <button disabled={checking} onClick={() => void browserLogin()}>
              在浏览器登录
            </button>
            <button disabled={checking} onClick={() => void check()}>
              {checking ? "检测中…" : "检测本机登录"}
            </button>
            {status && <p role="status">{status}</p>}
          </div>
        ) : (
          !ownsLogin && (
            <>
              <label>
                API 密钥
                <input
                  aria-label="模型 API 密钥"
                  type="password"
                  autoComplete="new-password"
                  value={key}
                  placeholder={
                    existing?.has_credential
                      ? "已安全保存，留空保持原密钥"
                      : service === "custom"
                        ? "本机无认证服务可留空"
                        : "粘贴对应平台的 API Key"
                  }
                  onChange={(e) => {
                    setKey(e.target.value);
                    setUnsaved(true);
                  }}
                />
              </label>
              <p className="hint">
                {service === "openai"
                  ? "使用你在 OpenAI 平台创建的 API Key；订阅登录请选上方 Codex。"
                  : service === "deepseek"
                    ? "使用 DeepSeek 开放平台的 API Key，服务地址已经填好。"
                    : plugin
                      ? "密钥保存在本机；点击测试只发送一条短文本。"
                      : "支持 OpenAI 兼容接口；本机模型需要先启动对应服务。"}
              </p>
            </>
          )
        )}
        <label>
          选择模型
          <select
            aria-label="选择模型"
            value={customModel ? "custom" : draft.model}
            onChange={(e) => {
              const other = e.target.value === "custom";
              setCustomModel(other);
              change({ model: other ? "" : e.target.value });
            }}
          >
            {modelOptions(service).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            <option value="custom">填写其他模型</option>
          </select>
        </label>
        {(customModel || service === "custom") && (
          <label>
            模型名称
            <input
              aria-label="模型标识"
              value={draft.model}
              placeholder="填写服务或 Codex 中可用的模型名称"
              onChange={(e) => change({ model: e.target.value })}
            />
          </label>
        )}

        <details open={service === "custom"}>
          <summary>高级设置</summary>
          <label>
            配置名称
            <input
              aria-label="模型显示名称"
              value={draft.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </label>
          {codex ? (
            <div className="codex-login">
              <label>
                Codex 程序路径（可选）
                <input
                  aria-label="Codex 程序路径"
                  value={draft.codex_path}
                  placeholder="留空自动检测 codex.exe"
                  onChange={(e) => change({ codex_path: e.target.value })}
                />
              </label>
              <button type="button" onClick={() => void chooseRuntime()}>
                选择程序
              </button>
            </div>
          ) : (
            !plugin && (
              <>
                <label>
                  服务地址
                  <input
                    aria-label="模型 API 地址"
                    value={draft.endpoint.replace(/\/chat\/completions$/, "")}
                    placeholder="https://服务地址/v1"
                    spellCheck={false}
                    onChange={(e) => change({ endpoint: e.target.value })}
                  />
                </label>
                <p className="hint">
                  填写 Base URL 即可，程序会补上请求路径。远程需 HTTPS，本机可用
                  http://127.0.0.1:端口/v1。
                </p>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={draft.json_mode}
                    onChange={(e) => change({ json_mode: e.target.checked })}
                  />
                  启用服务的 JSON 模式
                </label>
                <label>
                  输出长度
                  <select
                    aria-label="模型输出长度"
                    value={draft.max_output_tokens ?? ""}
                    onChange={(event) =>
                      change({
                        max_output_tokens: event.target.value
                          ? Number(event.target.value)
                          : null,
                      })
                    }
                  >
                    <option value="">自动</option>
                    <option value="4096">精简</option>
                    <option value="8192">标准</option>
                    <option value="16384">长报告</option>
                    <option value="32768">更长</option>
                  </select>
                </label>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={draft.temperature !== null}
                    onChange={(e) =>
                      change({ temperature: e.target.checked ? 0.1 : null })
                    }
                  />
                  发送 temperature = 0.1（服务需支持）
                </label>
                {existing?.has_credential && (
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={clear}
                      onChange={(e) => {
                        setClear(e.target.checked);
                        setUnsaved(true);
                      }}
                    />
                    移除已保存的密钥
                  </label>
                )}
              </>
            )
          )}
          {plugin && existing?.has_credential && (
            <label className="check-label">
              <input
                type="checkbox"
                checked={clear}
                onChange={(e) => {
                  setClear(e.target.checked);
                  setUnsaved(true);
                }}
              />
              移除已保存的密钥
            </label>
          )}
        </details>
      </fieldset>
      <div className="model-actions">
        <button
          className="primary"
          disabled={busy || loading || checking}
          onClick={() => void (unsaved ? save(true) : test())}
        >
          {busy ? "处理中…" : unsaved ? "保存并测试" : "测试连接"}
        </button>
        {unsaved && (
          <button
            disabled={busy || loading || checking}
            onClick={() => void save()}
          >
            保存配置
          </button>
        )}
        {draft.id && (
          <button
            disabled={busy}
            className="danger"
            onClick={() => setRemoving(!removing)}
          >
            移除
          </button>
        )}
      </div>
      <p className="hint">
        连接测试只发送一条示例短文本，可能消耗少量对应服务额度。
      </p>
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="hint">
          {message}
        </p>
      )}
      {removing && (
        <div className="remove-provider">
          <p>移除配置和本地保存的 API 密钥？已有译文和研究记录可以继续查看。</p>
          <button onClick={() => setRemoving(false)}>取消</button>
          <button className="danger" onClick={() => void remove()}>
            确认移除
          </button>
        </div>
      )}
    </section>
  );
}
