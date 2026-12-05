import { useEffect, useRef, useState } from "react";

type Request = {
  message: string;
  title: string;
  label: string;
  resolve: (answer: boolean) => void;
  previous: HTMLElement | null;
};
let handler: ((request: Request) => void) | null = null;
export function confirmAction(
  message: string,
  options?: { title: string; label: string },
): Promise<boolean> {
  if (!handler) return Promise.resolve(false);
  return new Promise((resolve) =>
    handler?.({
      message,
      title: options?.title ?? "放弃未保存的更改？",
      label: options?.label ?? "放弃更改",
      resolve,
      previous:
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
    }),
  );
}
export function ConfirmationHost() {
  const [request, setRequest] = useState<Request | null>(null);
  const active = useRef<Request | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const finish = (answer: boolean) => {
    const current = active.current;
    active.current = null;
    dialog.current?.close();
    setRequest(null);
    current?.resolve(answer);
    current?.previous?.focus();
  };
  useEffect(() => {
    handler = (request) => {
      if (active.current) {
        request.resolve(false);
        return;
      }
      active.current = request;
      setRequest(request);
    };
    return () => {
      handler = null;
      active.current?.resolve(false);
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (request) dialog.current?.showModal();
  }, [request]);
  if (!request) return null;
  return (
    <dialog
      className="delete-dialog"
      ref={dialog}
      aria-labelledby="confirmation-title"
      onCancel={(event) => {
        event.preventDefault();
        finish(false);
      }}
    >
      <h2 id="confirmation-title">{request.title}</h2>
      <p>{request.message}</p>
      <div className="dialog-actions">
        <button autoFocus onClick={() => finish(false)}>
          取消
        </button>
        <button className="destructive" onClick={() => finish(true)}>
          {request.label}
        </button>
      </div>
    </dialog>
  );
}
