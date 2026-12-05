import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { pdfRegionBounds } from "./TranslatedPdf";
import type { Quad } from "../types";

interface Props {
  token: string;
  page: number;
  quads: Quad[];
  fullPage: boolean;
  onRendered: () => void;
}

export function PdfRevisionPreview({
  token,
  page,
  quads,
  fullPage,
  onRendered,
}: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const callback = useRef(onRendered);
  callback.current = onRendered;
  const [status, setStatus] = useState("正在载入预览…");
  useEffect(() => {
    const box = frame.current;
    const surface = canvas.current;
    if (!box || !surface) return;
    let disposed = false;
    let loading: PDFDocumentLoadingTask | undefined;
    let rendering: RenderTask | undefined;
    let observer: ResizeObserver | undefined;
    setStatus("正在载入预览…");
    void (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (disposed) return;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const assets = new URL("/pdfjs/", location.href).href;
      loading = pdfjs.getDocument({
        url: convertFileSrc(token, "scholar-pdf"),
        cMapUrl: assets + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: assets + "standard_fonts/",
        wasmUrl: assets + "wasm/",
        enableXfa: false,
      });
      const document = await loading.promise;
      const original = await document.getPage(page + 1);
      if (disposed) return;
      const unit = original.getViewport({ scale: 1 });
      const region = fullPage ? null : pdfRegionBounds(quads, unit);
      const margin = 18;
      const left = region ? Math.max(0, region[0] - margin) : 0;
      const top = region ? Math.max(0, region[1] - margin) : 0;
      const width =
        (region ? Math.min(unit.width, region[2] + margin) : unit.width) - left;
      const height =
        (region ? Math.min(unit.height, region[3] + margin) : unit.height) -
        top;
      if (width <= 0 || height <= 0) throw new Error("无效的预览区域");

      let lastWidth = 0;
      let lastHeight = 0;
      const draw = () => {
        if (disposed) return;
        const availableWidth = box.clientWidth - 32;
        const availableHeight = box.clientHeight - 32;
        if (
          availableWidth < 1 ||
          availableHeight < 1 ||
          (lastWidth === availableWidth && lastHeight === availableHeight)
        )
          return;
        lastWidth = availableWidth;
        lastHeight = availableHeight;
        rendering?.cancel();
        const fit = Math.min(
          availableWidth / width,
          region ? 2.6 : availableHeight / height,
        );
        const density = Math.min(
          devicePixelRatio || 1,
          2.5,
          Math.sqrt(8_000_000 / (width * height)) / fit,
        );
        const scale = fit * density;
        surface.width = Math.ceil(width * scale);
        surface.height = Math.ceil(height * scale);
        surface.style.width = `${width * fit}px`;
        surface.style.height = `${height * fit}px`;
        const task = original.render({
          canvas: surface,
          viewport: original.getViewport({ scale }),
          transform: [1, 0, 0, 1, -left * scale, -top * scale],
        });
        rendering = task;
        void task.promise
          .then(() => {
            if (disposed || task !== rendering) return;
            setStatus("");
            callback.current();
          })
          .catch((error: unknown) => {
            if (
              !disposed &&
              task === rendering &&
              !(error instanceof pdfjs.RenderingCancelledException)
            )
              setStatus("无法显示 PDF 预览");
          });
      };
      observer = new ResizeObserver(draw);
      observer.observe(box);
      draw();
    })().catch(() => {
      if (!disposed) setStatus("无法显示 PDF 预览");
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      rendering?.cancel();
      void loading?.destroy().catch(() => {});
    };
  }, [token, page, quads, fullPage]);

  return (
    <div className="pdf-revision-canvas" ref={frame}>
      <canvas
        ref={canvas}
        aria-label={fullPage ? "整页 PDF 预览" : "段落 PDF 预览"}
        hidden={!!status}
      />
      {status && <p role="status">{status}</p>}
    </div>
  );
}
