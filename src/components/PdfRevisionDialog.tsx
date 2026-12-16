import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isFastTranslation, modelDestination, type PublicProvider } from "../ai";
import type { PdfAnchor, PdfArtifact } from "./TranslatedPdf";
import type { Quad } from "../types";
import { PdfRevisionPreview } from "./PdfRevisionPreview";
import { suggestedModel } from "../readingPreferences";

interface Preview {
  draft_id: string;
  token: string;
  target: Quad[];
  preserved: boolean;
}

interface Suggestion {
  translation: string;
  evidence_page: number;
  evidence: string;
}

function discard(preview: Preview | null) {
  if (preview)
    void invoke("discard_pdf_revision", { draftId: preview.draft_id }).catch(
      () => {},
    );
}

interface Props {
  paperId: string;
  artifact: PdfArtifact;
  anchor: PdfAnchor;
  onClose: () => void;
  onSaved: (artifact: PdfArtifact) => void;
}

export function PdfRevisionDialog({
  paperId,
  artifact,
  anchor,
  onClose,
  onSaved,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const activePreview = useRef<Preview | null>(null);
  const reviewJob = useRef<string | null>(null);
  const alive = useRef(false);
  const title = useId();
  const [original, setOriginal] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [visible, setVisible] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  const [busy, setBusy] = useState<"preview" | "save" | "review" | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [providers, setProviders] = useState<PublicProvider[] | null>(null);
  const [providerId, setProviderId] = useState("");
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [error, setError] = useState("");
  const provider = providers?.find((item) => item.id === providerId);
  const context = {
    id: paperId,
    revision: artifact.revision,
    page: anchor.page,
    anchorId: anchor.id,
  };

  useEffect(() => {
    alive.current = true;
    let mounted = true;
    dialog.current?.showModal();
    void invoke<string>("inspect_pdf_paragraph", {
      id: paperId,
      revision: artifact.revision,
      page: anchor.page,
      anchorId: anchor.id,
    })
      .then((value) => {
        if (mounted) {
          setOriginal(value);
          setText(value);
        }
      })
      .catch((error) => {
        if (mounted) setError(String(error));
      });
    return () => {
      mounted = false;
      alive.current = false;
      discard(activePreview.current);
      activePreview.current = null;
      const job = reviewJob.current;
      reviewJob.current = null;
      if (job) void invoke("ai_cancel", { id: job }).catch(() => {});
    };
  }, [paperId, artifact.revision, anchor.id, anchor.page]);

  const change = (value: string) => {
    setText(value);
    setError("");
    discard(activePreview.current);
    activePreview.current = null;
    setPreview(null);
    setVisible(false);
    setSuggestion(null);
  };
  const openReview = async () => {
    setReviewOpen(true);
    setError("");
    try {
      const list = (await invoke<PublicProvider[]>("ai_providers"))
        .filter((item) => !isFastTranslation(item));
      if (!alive.current) return;
      setProviders(list);
      setProviderId((current) => list.some((item) => item.id === current)
        ? current : suggestedModel(list, "question"));
    } catch (error) {
      if (alive.current) setError(String(error));
    }
  };
  const review = async () => {
    if (!provider || !text.trim() || reviewJob.current) return;
    const job = crypto.randomUUID();
    reviewJob.current = job;
    setBusy("review");
    setError("");
    setSuggestion(null);
    try {
      const output = await invoke<Suggestion>("review_pdf_paragraph", {
        request: {
          id: paperId, revision: artifact.revision, page: anchor.page,
          anchor_id: anchor.id, text, job, provider_id: provider.id,
          expected_endpoint: provider.endpoint, expected_model: provider.model,
          expected_transport: provider.transport,
        },
      });
      if (reviewJob.current === job) setSuggestion(output);
    } catch (error) {
      if (reviewJob.current === job) setError(String(error));
    } finally {
      if (reviewJob.current === job) {
        reviewJob.current = null;
        setBusy(null);
      }
    }
  };
  const buildPreview = async () => {
    setBusy("preview");
    setError("");
    try {
      const result = await invoke<Preview>("preview_pdf_revision", {
        ...context,
        text,
      });
      if (!alive.current) {
        discard(result);
        return;
      }
      activePreview.current = result;
      setFullPage(false);
      setPreview(result);
    } catch (error) {
      if (alive.current) setError(String(error));
    } finally {
      if (alive.current) setBusy(null);
    }
  };
  const save = async () => {
    if (!preview) return;
    setBusy("save");
    setError("");
    try {
      const result = await invoke<PdfArtifact>("save_pdf_revision", {
        id: paperId,
        draftId: preview.draft_id,
      });
      activePreview.current = null;
      if (alive.current) onSaved(result);
      else
        void invoke("close_document", { token: result.token }).catch(() => {});
    } catch (error) {
      if (alive.current) setError(String(error));
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      className="pdf-revision-dialog delete-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (busy !== "save") onClose();
      }}
    >
      <header className="pdf-revision-header">
        <h2 id={title}>编辑译文</h2>
        <button onClick={onClose} disabled={busy === "save"}>
          关闭
        </button>
      </header>
      <div className="pdf-revision-body">
        <div className="pdf-revision-form" aria-busy={busy !== null}>
          <label>
            译文{" "}
            <span className="pdf-revision-page">第 {anchor.page + 1} 页</span>
            <textarea
              autoFocus
              value={text}
              maxLength={6000}
              disabled={original === null || busy !== null}
              onChange={(event) => change(event.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="notice">
              {error}
            </p>
          )}
          {original === null && !error && <p role="status">正在读取译文…</p>}
          {reviewOpen && (
            <div className="pdf-revision-review">
              {providers === null && !error && <span role="status">正在读取模型…</span>}
              {providers && !provider && <span>请先在模型连接中添加联网模型。</span>}
              {provider && (
                <>
                  <div className="pdf-revision-review-controls">
                    <select aria-label="校对模型" value={providerId} disabled={busy !== null}
                      onChange={(event) => { setProviderId(event.target.value); setSuggestion(null); }}>
                      {providers?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                    <button onClick={() => void review()} disabled={!text.trim() || busy !== null}>
                      {busy === "review" ? "正在校对…" : "发送并校对"}
                    </button>
                  </div>
                  <small>本段原译文及相关原文片段将发送至 {modelDestination(provider)}。</small>
                </>
              )}
              {suggestion && (
                <div className="pdf-revision-suggestion">
                  <p>{suggestion.translation === text.trim() ? "模型建议保留当前译文。" : suggestion.translation}</p>
                  <div className="pdf-revision-review-controls">
                    <details>
                      <summary>原文依据 · 第 {suggestion.evidence_page} 页</summary>
                      <blockquote>{suggestion.evidence}</blockquote>
                    </details>
                    {suggestion.translation !== text.trim() && (
                      <button onClick={() => change(suggestion.translation)} disabled={busy !== null}>采用建议</button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <section className="pdf-revision-preview" aria-label="PDF 预览">
          <div className="pdf-revision-viewbar">
            <span>
              {busy === "preview" ? "正在排版…" : preview ? "修订后" : "修订前"}
              {preview && <small> · {preview.preserved ? "沿用原排版" : "已重新排版"}</small>}
            </span>
            <button
              type="button"
              onClick={() => setFullPage((value) => !value)}
            >
              {fullPage ? "查看段落" : "查看整页"}
            </button>
          </div>
          <PdfRevisionPreview
            key={preview?.token ?? artifact.token}
            token={preview?.token ?? artifact.token}
            page={anchor.page}
            quads={preview?.target ?? anchor.target}
            fullPage={fullPage}
            onRendered={() => {
              if (preview) setVisible(true);
            }}
          />
        </section>
      </div>
      <footer className="dialog-actions">
        {!reviewOpen && (
          <button onClick={() => void openReview()} disabled={original === null || busy !== null}>
            AI 校对
          </button>
        )}
        <button
          onClick={() => void buildPreview()}
          disabled={
            busy !== null ||
            original === null ||
            !text.trim() ||
            text === original ||
            !!preview
          }
        >
          预览修订
        </button>
        <button
          className="primary"
          onClick={() => void save()}
          disabled={!visible || busy !== null}
        >
          保存修订
        </button>
      </footer>
    </dialog>
  );
}
