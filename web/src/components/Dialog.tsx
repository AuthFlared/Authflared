import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button, IconButton } from "./ui";

export function Dialog({
  title,
  onClose,
  size = "default",
  children,
}: {
  title: string;
  onClose: () => void;
  size?: "default" | "wide" | "xl";
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]",
        ),
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, []);

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className={`dialog${size === "wide" ? " dialog-wide" : size === "xl" ? " dialog-xl" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
      >
        <div className="dialog-heading">
          <h2 id="dialog-title">{title}</h2>
          <IconButton label="Close dialog" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
        {children}
      </section>
    </div>
  );
}

export function DialogForm({
  description,
  onSubmit,
  onCancel,
  submitLabel,
  submitIcon,
  children,
}: {
  description: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  submitLabel: string;
  submitIcon: ReactNode;
  children: ReactNode;
}) {
  return (
    <form className="dialog-form" onSubmit={onSubmit}>
      <p>{description}</p>
      {children}
      <div className="dialog-actions">
        <Button variant="secondary" type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" icon={submitIcon}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function FormActions({
  submitLabel,
  submitIcon,
  busy,
  onCancel,
}: {
  submitLabel: string;
  submitIcon: ReactNode;
  busy?: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="dialog-actions">
      <Button variant="secondary" type="button" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" icon={submitIcon} loading={busy}>
        {submitLabel}
      </Button>
    </div>
  );
}
