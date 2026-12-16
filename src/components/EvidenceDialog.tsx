import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PdfAnchor, PdfArtifact } from "./TranslatedPdf";
import { Icon } from "./Icon";

interface Props {
  paperId: string;
  artifact: PdfArtifact;
  anchor: PdfAnchor;
  onClose: () => void;
  onEdit: () => void;
}
const values = /([+−-]?\d+(?:\.\d+)?\s*[%％])/gu;
const normalize = (word: string) => word.normalize("NFKC").replace(/\s/g, "");
const percent = (text: string) => (text.match(values) ?? []).map(normalize);

export function EvidenceDialog({
  paperId,
  artifact,
  anchor,
  onClose,
  onEdit,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [target, setTarget] = useState(anchor.target_text?.trim() ?? "");
  const [failure, setFailure] = useState("");
  const [focus, setFocus] = useState("");
  const [copyState, setCopyState] = useState("复制原文");
  useEffect(() => {
    if (!focus || !dialog.current) return;
    // Scroll each column separately. The same value can be many lines
    // apart in the two languages, especially with inline equations.
    for (const column of dialog.current.querySelectorAll<HTMLElement>(
      ".proof-quotes section",
    )) {
      const mark = column.querySelector<HTMLElement>('mark[data-dim="false"]');
      if (!mark) continue;
      const y =
        mark.getBoundingClientRect().top - column.getBoundingClientRect().top;
      column.scrollTop += y - (column.clientHeight - mark.offsetHeight) * 0.45;
    }
  }, [focus, target]);
  const source = (anchor.source_text ?? "").replace(/\s+/g, " ").trim();
  const original = percent(source),
    translated = percent(target);
  const options = [...new Set([...original, ...translated])];
  const mismatch = target && original.join("|") !== translated.join("|");
  function textWithValues(text: string) {
    return text.split(values).map((piece, i) =>
      i % 2 === 0 ? (
        piece
      ) : (
        <mark
          key={i}
          data-dim={!!focus && normalize(piece) !== focus}
          onClick={() =>
            setFocus(normalize(piece) === focus ? "" : normalize(piece))
          }
        >
          {piece}
        </mark>
      ),
    );
  }
  useEffect(() => {
    let alive = true;
    dialog.current?.showModal();
    if (anchor.target_text?.trim()) return;
    void invoke<string>("inspect_pdf_paragraph", {
      id: paperId,
      revision: artifact.revision,
      page: anchor.page,
      anchorId: anchor.id,
      readOnly: true,
    })
      .then((text) => {
        if (alive) setTarget(text);
      })
      .catch((e) => {
        if (alive) setFailure(String(e));
      });
    return () => {
      alive = false;
    };
  }, [paperId, artifact.revision, anchor.page, anchor.id, anchor.target_text]);
  return (
    <dialog
      className="proof-dialog"
      ref={dialog}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={title}>核对原文</h2>
        <span>第 {anchor.page + 1} 页</span>
        <button aria-label="关闭原文核对" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {!!options.length && (
        <div className="proof-values" aria-label="段落中的百分比">
          {options.map((n) => (
            <button
              key={n}
              aria-pressed={focus === n}
              onClick={() => setFocus(focus === n ? "" : n)}
            >
              {n}
            </button>
          ))}
        </div>
      )}
      {mismatch && (
        <p role="status" className="proof-warning">
          两边的百分比或顺序有差异，请对照原文核实。
        </p>
      )}
      <div className="proof-quotes">
        <section>
          <h3>原文</h3>
          <p lang="en">{textWithValues(source)}</p>
        </section>
        <section>
          <h3>译文</h3>
          {failure ? (
            <p role="alert">{failure}</p>
          ) : target ? (
            <p>{textWithValues(target)}</p>
          ) : (
            <p role="status">读取译文段落…</p>
          )}
        </section>
      </div>
      <footer>
        <button
          onClick={() =>
            void navigator.clipboard
              .writeText(source)
              .then(() => setCopyState("已复制"))
              .catch(() => setCopyState("请手动复制原文"))
          }
        >
          <Icon name="copy" size={15} />
          {copyState}
        </button>
        <button className="primary" onClick={onEdit}>
          编辑译文
        </button>
      </footer>
    </dialog>
  );
}
