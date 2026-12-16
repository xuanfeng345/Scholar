import { invoke } from "@tauri-apps/api/core";
export interface LocalModel {
  id: string;
  name: string;
  bytes: number;
  installed_bytes: number | null;
  code: string;
  files: string[];
  installed: boolean;
  runtime: boolean;
  bundled: boolean;
  partial: number;
}
export interface ModelProgress {
  id: string;
  job: string;
  stage: "start" | "download" | "retry" | "verify" | "import" | "prepare";
  done: number;
  total: number;
}
export interface LocalCatalog {
  models: LocalModel[];
  progress: ModelProgress | null;
  last_error: string | null;
}
export const localModels = () => invoke<LocalCatalog>("local_models");
export const refreshModels = () =>
  window.dispatchEvent(new Event("scholar:model-settings"));
export function bytesLabel(bytes: number) {
  return bytes >= 1e9
    ? (bytes / 1e9).toFixed(2) + " GB"
    : (bytes / 1e6).toFixed(1) + " MB";
}
