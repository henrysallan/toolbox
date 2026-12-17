"use client";

// Linked-instance chip beside a node's name (⌥D —
// specdocs/111526_linked-instances.md §4): a link glyph + the project-wide
// instance count. Click opens a small menu — Make unique / Select all
// instances — dispatched as `effect-node-link` events that EffectsApp
// handles (the same window-event bridge the header param dropdown uses).
// The menu portals into the chip's own document so it isn't clipped by the
// node or scaled by the canvas zoom, and works in a popped-out panel.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function LinkGlyph({ size = 10 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M6.6 9.4a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.9.9" />
      <path d="M9.4 6.6a3 3 0 0 0-4.2 0L2.9 8.9a3 3 0 0 0 4.2 4.2l.9-.9" />
    </svg>
  );
}

export function linkTooltip(count: number, here: number | undefined): string {
  const elsewhere = count - (here ?? count);
  return (
    `Linked — editing this changes all ${count} instances` +
    (elsewhere > 0 ? ` (${elsewhere} in other graphs)` : "")
  );
}

export function dispatchLinkAction(
  id: string,
  action: "make-unique" | "select-all"
) {
  window.dispatchEvent(
    new CustomEvent("effect-node-link", { detail: { id, action } })
  );
}

export default function LinkChip({
  id,
  count,
  here,
}: {
  id: string;
  count: number;
  here?: number;
}) {
  const [hover, setHover] = useState(false);
  // `doc` is the chip's own document (a popped-out panel has its own), the
  // portal target — captured on open, never read off a ref during render.
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    doc: Document;
  } | null>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const doc = menu.doc;
    const onDown = (e: MouseEvent) => {
      const t = e.target as globalThis.Node | null;
      if (menuRef.current?.contains(t) || chipRef.current?.contains(t)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    doc.addEventListener("mousedown", onDown, true);
    doc.addEventListener("keydown", onKey);
    return () => {
      doc.removeEventListener("mousedown", onDown, true);
      doc.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const run = (action: "make-unique" | "select-all") => {
    setMenu(null);
    dispatchLinkAction(id, action);
  };

  const active = hover || !!menu;
  return (
    <>
      <button
        ref={chipRef}
        className="nodrag"
        data-link-chip="1"
        title={linkTooltip(count, here)}
        // nodrag + stopping POINTERdown is what holds on touch (same as the
        // header param dropdown).
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (menu) {
            setMenu(null);
            return;
          }
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({
            x: r.left,
            y: r.bottom + 4,
            doc: e.currentTarget.ownerDocument,
          });
        }}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 3,
          flexShrink: 0,
          height: 14,
          padding: "0 5px 0 4px",
          borderRadius: 999,
          background: active ? "var(--tb-n-9)" : "transparent",
          border: `1px solid ${active ? "var(--tb-a-blue-300)" : "var(--tb-n-10)"}`,
          color: active ? "var(--tb-a-blue-200)" : "var(--tb-n-14)",
          fontFamily: "inherit",
          fontSize: 9,
          fontWeight: 700,
          lineHeight: "12px",
          fontVariantNumeric: "tabular-nums",
          cursor: "pointer",
          transition:
            "background 100ms ease, color 100ms ease, border-color 100ms ease",
        }}
      >
        <LinkGlyph size={9} />
        {count}
      </button>
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            data-link-chip-menu="1"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              left: menu.x,
              top: menu.y,
              minWidth: 160,
              background: "var(--tb-n-3)",
              border: "1px solid var(--tb-n-7)",
              borderRadius: 4,
              boxShadow: "0 6px 20px rgba(0,0,0,0.5)",
              padding: 4,
              zIndex: 2000,
              fontFamily: "var(--ui-font)",
              fontSize: 11,
              color: "var(--tb-n-16)",
              userSelect: "none",
            }}
          >
            <div
              style={{
                padding: "4px 10px 6px",
                color: "var(--tb-n-13)",
                fontSize: 10,
                borderBottom: "1px solid var(--tb-n-7)",
                marginBottom: 4,
              }}
            >
              {count} linked instances
              {here !== undefined && here < count ? ` · ${here} here` : ""}
            </div>
            <MenuRow label="Make unique" onClick={() => run("make-unique")} />
            <MenuRow
              label="Select all instances"
              onClick={() => run("select-all")}
            />
          </div>,
          menu.doc.body
        )}
    </>
  );
}

function MenuRow({ label, onClick }: { label: string; onClick: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <div
      role="menuitem"
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        padding: "6px 10px",
        borderRadius: 3,
        cursor: "pointer",
        background: hover ? "var(--tb-n-6)" : "transparent",
      }}
    >
      {label}
    </div>
  );
}
