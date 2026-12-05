import { useEffect, useRef, type PointerEvent, type RefObject } from "react";

export function useTouchPdfSelection(
  viewer: RefObject<HTMLDivElement | null>,
  onSelection: (selection: Selection, range: Range) => void,
) {
  const active = useRef(false);
  const latest = useRef(onSelection);
  latest.current = onSelection;

  useEffect(() => {
    let frame = 0;
    let last: Range | null = null;
    const change = () => {
      if (!active.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const selection = document.getSelection();
        if (
          !selection ||
          selection.isCollapsed ||
          !selection.rangeCount ||
          !viewer.current?.contains(selection.anchorNode) ||
          !viewer.current.contains(selection.focusNode)
        ) {
          last = null;
          return;
        }
        const range = selection.getRangeAt(0);
        if (
          last &&
          last.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
          last.compareBoundaryPoints(Range.END_TO_END, range) === 0
        )
          return;
        last = range.cloneRange();
        latest.current(selection, range);
      });
    };
    const down = (event: globalThis.PointerEvent) => {
      active.current =
        event.pointerType !== "mouse" &&
        event.target instanceof Node &&
        !!viewer.current?.contains(event.target);
      last = null;
      cancelAnimationFrame(frame);
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("selectionchange", change);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("selectionchange", change);
      cancelAnimationFrame(frame);
    };
  }, [viewer]);

  return {
    touch: () => active.current,
    hover: (event: PointerEvent) =>
      event.pointerType === "mouse" && !event.buttons,
  };
}
