import { useEffect, useRef, useState, type ReactNode } from "react";
import { clampPanelWidth } from "../bilingual";
const KEY = "scholar.reading-panel-width";
export function ReadingSidebar({ children }: { children: ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(window.innerWidth - 30);
  const [width, setWidth] = useState(() => {
    try {
      const value = Number(localStorage.getItem(KEY));
      return value >= 280 && value <= 800 ? value : 380;
    } catch {
      return 380;
    }
  });
  const drag = useRef<{ x: number; width: number } | null>(null);
  const actual = clampPanelWidth(width, space);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, String(width));
    } catch {}
  }, [width]);
  useEffect(() => {
    const parent = slot.current?.parentElement;
    if (!parent) return;
    const measure = () => setSpace(parent.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="assistant-slot" ref={slot} style={{ width: actual }}>
      <div
        className="reading-divider"
        role="separator"
        tabIndex={0}
        aria-label="调整阅读辅助面板宽度"
        aria-orientation="vertical"
        aria-valuemin={280}
        aria-valuemax={clampPanelWidth(800, space)}
        aria-valuenow={actual}
        onPointerDown={(event) => {
          event.preventDefault();
          drag.current = { x: event.clientX, width: actual };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (drag.current)
            setWidth(
              clampPanelWidth(
                drag.current.width + drag.current.x - event.clientX,
                space,
              ),
            );
        }}
        onPointerUp={(event) => {
          drag.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          const next =
            event.key === "ArrowLeft"
              ? actual + 20
              : event.key === "ArrowRight"
                ? actual - 20
                : event.key === "Home"
                  ? 280
                  : event.key === "End"
                    ? 800
                    : null;
          if (next !== null) {
            event.preventDefault();
            setWidth(clampPanelWidth(next, space));
          }
        }}
        title="拖动调整宽度；方向键微调"
      />
      {children}
    </div>
  );
}
