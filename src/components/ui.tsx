import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { X } from "lucide-react";
import { cn } from "@/utils/cn";
import { focusFirst, useRemote } from "@/lib/dpad";

export function Layer({ children }: { children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setEl(document.getElementById("ov-layer")), []);
  return el ? createPortal(children, el) : null;
}

/** Focus-trapped scope that restores focus on close. */
function Scope({ children, onClose, className }: { children: ReactNode; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  useRemote("back", onClose);
  useEffect(() => {
    const t = setTimeout(() => ref.current && !ref.current.contains(document.activeElement) && focusFirst(ref.current), 30);
    const p = prev.current;
    return () => {
      clearTimeout(t);
      setTimeout(() => p?.isConnected && p.focus({ preventScroll: true }), 0);
    };
  }, []);
  return (
    <div ref={ref} data-scope className={cn("pointer-events-auto absolute inset-0", className)}>
      {children}
    </div>
  );
}

export function Modal({ title, sub, children, onClose, width = 620, footer }: { title: ReactNode; sub?: ReactNode; children: ReactNode; onClose: () => void; width?: number; footer?: ReactNode }) {
  return (
    <Layer>
      <Scope onClose={onClose} className="z-40 flex items-center justify-center bg-black/70 p-[2.2rem]">
        <div className="rise flex max-h-full flex-col overflow-hidden border border-line bg-solid shadow-2xl" style={{ width: `${(width / 14).toFixed(2)}rem`, maxWidth: "100%", borderRadius: "var(--radius)" }}>
          <div className="flex items-start justify-between gap-4 px-[1.7rem] pt-[1.4rem] pb-[0.85rem]">
            <div className="min-w-0">
              <h2 className="truncate text-[1.5rem] font-bold">{title}</h2>
              {sub && <div className="mt-0.5 text-[0.93rem] text-ink2">{sub}</div>}
            </div>
            <button className="btn sm" onClick={onClose} aria-label="Close">
              <X size={14} /> Back
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-[1.7rem] pt-1 pb-[1.4rem]">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-[1.7rem] py-[0.85rem]">{footer}</div>}
        </div>
      </Scope>
    </Layer>
  );
}

export function Screen({ children, onClose, className }: { children: ReactNode; onClose: () => void; className?: string }) {
  return (
    <Layer>
      <Scope onClose={onClose} className={cn("z-30 bg-canvas", className)}>
        {children}
      </Scope>
    </Layer>
  );
}

export function Btn({ children, className, on, kind, sm, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean; kind?: "primary" | "solid"; sm?: boolean }) {
  return (
    <button type="button" className={cn("btn", sm && "sm", kind, on && "on", className)} {...p}>
      {children}
    </button>
  );
}

export function Seg<T extends string | number>({ value, options, onChange, label }: { value: T; options: readonly (T | [T, string])[]; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {label && <span className="me-1 text-[0.93rem] text-ink2">{label}</span>}
      {options.map((o) => {
        const [v, l] = (Array.isArray(o) ? o : [o, String(o)]) as [T, string];
        return (
          <Btn key={String(v)} sm kind={v === value ? "solid" : undefined} onClick={() => onChange(v)}>
            {l}
          </Btn>
        );
      })}
    </div>
  );
}

export function Toggle({ label, desc, on, onChange }: { label: string; desc?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="f-row flex w-full items-center justify-between gap-4 rounded-xl px-3 py-2 text-start">
      <span className="min-w-0">
        <span className="block text-[1.04rem] font-semibold">{label}</span>
        {desc && <span className="block text-[0.86rem] text-muted">{desc}</span>}
      </span>
      <span className="relative h-[1.7rem] w-[3.14rem] shrink-0 rounded-full" style={{ background: on ? "var(--accent)" : "rgba(127,127,127,.35)" }}>
        <span className="absolute top-[0.21rem] h-[1.28rem] w-[1.28rem] rounded-full bg-white shadow" style={{ left: on ? "1.64rem" : "0.21rem", transition: "left .15s" }} />
      </span>
    </button>
  );
}

export function Bar({ segments, height = 6, className }: { segments: { pct: number; color?: string }[]; height?: number; className?: string }) {
  return (
    <div className={cn("flex w-full overflow-hidden rounded-full bg-fill", className)} style={{ height }} dir="ltr">
      {segments.map((s, i) => (
        <div key={i} style={{ width: `${s.pct}%`, background: s.color ?? "var(--accent)", transition: "width .25s linear" }} />
      ))}
    </div>
  );
}

export function QR({ value, size = 150 }: { value: string; size?: number }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    QRCode.toDataURL(value, { margin: 2, width: size * 2, color: { dark: "#000000", light: "#ffffff" } }).then(setSrc);
  }, [value, size]);
  return src ? <img src={src} alt={`QR code for ${value}`} width={size} height={size} className="rounded-xl bg-white" /> : <div style={{ width: size, height: size }} />;
}

export const Ltr = ({ children, className }: { children: ReactNode; className?: string }) => (
  <bdi dir="ltr" className={className}>
    {children}
  </bdi>
);

export function ActionMenu({ title, items, onClose }: { title: string; items: { label: string; icon?: ReactNode; run: () => void; disabled?: boolean }[]; onClose: () => void }) {
  useRemote("menu", onClose);
  return (
    <Modal title={title} onClose={onClose} width={440}>
      <div className="grid grid-cols-2 gap-1.5">
        {items.map((it) => (
          <button
            key={it.label}
            disabled={it.disabled}
            className="f-row flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-[1rem] font-semibold"
            onClick={() => {
              onClose();
              setTimeout(it.run, 20);
            }}
          >
            {it.icon}
            {it.label}
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function PinPad({ onSubmit, length = 4, error, auto = true }: { onSubmit: (pin: string) => void; length?: number; error?: string; auto?: boolean }) {
  const [pin, setPin] = useState("");
  const press = (d: string) => {
    if (d === "⌫") return setPin((p) => p.slice(0, -1));
    const next = (pin + d).slice(0, length);
    setPin(next);
    if (next.length === length) {
      setTimeout(() => {
        onSubmit(next);
        setPin("");
      }, 120);
    }
  };
  return (
    <div
      className="flex flex-col items-center gap-4"
      dir="ltr"
      onKeyDown={(e) => {
        if (/^\d$/.test(e.key)) press(e.key);
        if (e.key === "Backspace" && pin) {
          e.preventDefault();
          press("⌫");
        }
      }}
    >
      <div className="flex gap-3">
        {Array.from({ length }, (_, i) => (
          <div key={i} className="h-3.5 w-3.5 rounded-full border border-ink2" style={{ background: i < pin.length ? "var(--ink)" : "transparent" }} />
        ))}
      </div>
      <div className="min-h-4 text-[0.93rem] text-accent">{error}</div>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0"].map((d) => (
          <button key={d} data-autofocus={(auto && d === "1") || undefined} autoFocus={auto && d === "1"} className="btn mono h-[3.4rem] w-[4.5rem] !text-[1.28rem]" onClick={() => press(d)}>
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}
