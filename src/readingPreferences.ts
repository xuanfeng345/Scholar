import type { PublicProvider } from "./ai";

export function sidebarPreference(sidebar: "outline" | "notes"): boolean {
  try {
    const value = localStorage.getItem(`scholar.reading.sidebar.${sidebar}`);
    return value === null ? sidebar === "outline" : value === "open";
  } catch {
    return sidebar === "outline";
  }
}

export function rememberSidebar(sidebar: "outline" | "notes", open: boolean) {
  try {
    localStorage.setItem(
      `scholar.reading.sidebar.${sidebar}`,
      open ? "open" : "closed",
    );
  } catch {}
}

type Route = Pick<PublicProvider, "id" | "endpoint" | "model" | "transport">;
export function routeKey(provider: Route): string {
  return JSON.stringify([
    provider.id,
    provider.transport,
    provider.endpoint,
    provider.model,
  ]);
}
const CONSENTS = "scholar.reading.quick-routes";
export function quickEnabled(provider: Route): boolean {
  try {
    return JSON.parse(localStorage.getItem(CONSENTS) ?? "[]").includes(
      routeKey(provider),
    );
  } catch {
    return false;
  }
}
export function rememberRoute(provider: Route, enabled: boolean): void {
  try {
    const existing: unknown = JSON.parse(
      localStorage.getItem(CONSENTS) ?? "[]",
    );
    const entries = Array.isArray(existing)
      ? existing.filter(
          (v): v is string => typeof v === "string" && v !== routeKey(provider),
        )
      : [];
    if (enabled) entries.push(routeKey(provider));
    localStorage.setItem(CONSENTS, JSON.stringify(entries.slice(-24)));
  } catch {
    /* Preferences are optional; do not assume consent when storage fails. */
  }
}
export type ModelTask = "discovery" | "question";

export function taskProvider(task: ModelTask): string {
  try {
    return localStorage.getItem(`scholar.model.default.${task}`) ?? "";
  } catch {
    return "";
  }
}

export function rememberTaskProvider(task: ModelTask, id: string) {
  try {
    localStorage.setItem(`scholar.model.default.${task}`, id);
  } catch {}
}

export function preferredProvider(task?: ModelTask): string {
  try {
    return (
      (task ? taskProvider(task) : "") ||
      localStorage.getItem("scholar.reading.provider") ||
      ""
    );
  } catch {
    return "";
  }
}
export function rememberProvider(id: string): void {
  try {
    localStorage.setItem("scholar.reading.provider", id);
  } catch {
    /* optional */
  }
}
