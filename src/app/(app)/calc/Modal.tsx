"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import s from "./calc.module.css";

// Portalled to the body: .panel has overflow + backdrop-filter, which would clip a fixed dialog.
export function Modal({ title, busy, onClose, footer, children }: { title: string; busy?: boolean; onClose: () => void; footer?: React.ReactNode; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, busy]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className={s.overlay} onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={s.dialog}>
        <div className={s.dialogHead}>
          <h3>{title}</h3>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className={s.close}>×</button>
        </div>
        <div className={s.dialogBody}>{children}</div>
        {footer && <div className={s.dialogFoot}>{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
