import { useEffect, useRef } from "react";
import type { Paper } from "../types";

export function DeleteDialog({
  papers,
  all,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  papers: Paper[];
  all: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => {
      ref.current?.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="delete-dialog"
      aria-labelledby="delete-heading"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <div className="delete-symbol">!</div>
      <h2 id="delete-heading">{all ? "清空回收站？" : "永久删除这篇文献？"}</h2>
      <p>
        将永久删除 {papers.length} 篇文献在 Scholar 中的 PDF
        副本、批注和阅读记录。此操作无法撤销。
      </p>
      <ul>
        {papers.slice(0, 3).map((p) => (
          <li key={p.id}>{p.title}</li>
        ))}
        {papers.length > 3 && <li>以及另外 {papers.length - 3} 篇文献</li>}
      </ul>
      <p className="hint">导入前的来源文件不受影响。已有备份需要单独管理。</p>
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button autoFocus disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button className="destructive" disabled={busy} onClick={onConfirm}>
          {busy ? "正在删除…" : all ? "清空回收站" : "永久删除"}
        </button>
      </div>
    </dialog>
  );
}
