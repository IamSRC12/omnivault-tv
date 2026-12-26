import { useState } from "react";
import { AlertTriangle, Pause, Play, X } from "lucide-react";
import { Bar, Btn, Ltr, Modal, Toggle } from "@/components/ui";
import { createStore, go, toast } from "@/lib/store";
import { theme } from "@/lib/theme";
import { bump, children, copy, countOf, destroy, get, moveNode, pathOf, pathString, sizeOf, uniqueName } from "@/lib/vfs";
import { fmtDate, fmtSize, fmtTime } from "@/lib/util";

export type Choice = "overwrite" | "skip" | "both" | "newer";
export interface Job {
  id: number;
  op: "copy" | "move";
  ids: string[];
  dest: string;
  source: string;
  index: number;
  status: "running" | "paused" | "conflict" | "error" | "done";
  total: number;
  discovered: number;
  copied: number;
  itemDone: number;
  bytesTotal: number;
  bytesDone: number;
  applyAll?: Choice;
  choice?: Choice;
  retried: string[];
  skipped: number;
}

export const jobs = createStore<{ list: Job[] }>({ list: [] });
let jid = 1;
let timer: number | null = null;
const patch = (id: number, p: Partial<Job>) => jobs.set((s) => ({ list: s.list.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
const rate = (j: Job) => Math.max(95e6, j.bytesTotal / 14);

export function startJob(op: Job["op"], ids: string[], dest: string) {
  ids = ids.filter((id) => get(id) && !get(id)!.traversal);
  if (!ids.length) return toast("Nothing to transfer");
  if (ids.some((id) => pathOf(dest).some((n) => n.id === id))) return toast("Cannot copy a folder into itself");
  const source = get(ids[0])!.parent!;
  if (op === "move" && source === dest) return toast("Source and destination are the same folder");
  const job: Job = {
    id: jid++, op, ids, dest, source, index: 0, status: "running",
    total: ids.reduce((a, i) => a + Math.max(1, countOf(i)), 0),
    discovered: 0, copied: 0, itemDone: 0,
    bytesTotal: ids.reduce((a, i) => a + sizeOf(i), 0), bytesDone: 0, retried: [], skipped: 0,
  };
  jobs.set((s) => ({ list: [...s.list, job] }));
  if (!timer) timer = window.setInterval(tick, 100);
}

function finish(j: Job) {
  jobs.set((s) => ({ list: s.list.filter((x) => x.id !== j.id) }));
  toast(
    `${j.op === "copy" ? "Copied" : "Moved"} ${j.copied.toLocaleString()} item${j.copied === 1 ? "" : "s"}${j.skipped ? ` · ${j.skipped} skipped` : ""}`,
    [
      ...(j.op === "copy" ? [{ label: "Copy Again", run: () => startJob("copy", j.ids, j.dest) }] : []),
      { label: "Return to Source Folder", run: () => go("Files", { dir: j.source }) },
    ],
  );
}

function tick() {
  const list = jobs.get().list;
  if (!list.length) {
    clearInterval(timer!);
    timer = null;
    return;
  }
  for (const j of list) {
    if (j.status !== "running") continue;
    const discovered = Math.min(j.total, j.discovered + Math.max(1, Math.ceil(j.total / 22)));
    const id = j.ids[j.index];
    if (id === undefined) {
      finish({ ...j, discovered });
      continue;
    }
    const n = get(id);
    if (!n) {
      patch(j.id, { index: j.index + 1, discovered });
      continue;
    }
    if (n.note === "locked" && !j.retried.includes(id)) {
      patch(j.id, { status: "error", discovered });
      continue;
    }
    const existing = children(j.dest).find((c) => c.name === n.name);
    const choice = j.choice ?? j.applyAll;
    if (existing && !choice) {
      patch(j.id, { status: "conflict", discovered });
      continue;
    }
    const size = sizeOf(id);
    const skip = existing && (choice === "skip" || (choice === "newer" && existing.mtime >= n.mtime));
    const itemDone = j.itemDone + rate(j) * 0.1;
    const count = Math.max(1, countOf(id));
    if (!skip && itemDone < size) {
      patch(j.id, { discovered, itemDone, bytesDone: Math.min(j.bytesTotal, j.bytesDone + rate(j) * 0.1), copied: j.ids.slice(0, j.index).reduce((a, i) => a + Math.max(1, countOf(i)), 0) - j.skipped + Math.floor(count * (itemDone / size)) });
      continue;
    }
    let copied = j.copied;
    if (!skip) {
      let name = n.name;
      if (existing) {
        if (choice === "both" || existing.id === id) name = uniqueName(j.dest, n.name);
        else destroy(existing.id);
      }
      copied = j.ids.slice(0, j.index).reduce((a, i) => a + Math.max(1, countOf(i)), 0) - j.skipped + count;
      if (j.op === "copy") copy(id, j.dest, name);
      else moveNode(id, j.dest, name);
      bump();
    }
    patch(j.id, { index: j.index + 1, discovered, itemDone: 0, choice: undefined, copied, skipped: j.skipped + (skip ? count : 0) });
  }
}

export function JobsPanel() {
  const { list } = jobs.use();
  const { units, dateFormat, remote } = theme.use();
  const [all, setAll] = useState(false);
  const conflict = list.find((j) => j.status === "conflict");
  const src = conflict && get(conflict.ids[conflict.index]);
  const dst = conflict && src && children(conflict.dest).find((c) => c.name === src.name);
  const resolve = (c: Choice) => conflict && patch(conflict.id, { status: "running", choice: c, applyAll: all ? c : undefined });
  return (
    <>
      {list.length > 0 && (
        <div className="pointer-events-auto absolute bottom-6 z-20 w-[25.71rem] space-y-2" style={{ right: remote ? '16.5rem' : '1.7rem' }}>
          {list.map((j) => {
            const scanning = j.discovered < j.total;
            const eta = (j.bytesTotal - j.bytesDone) / rate(j);
            const name = get(j.ids[j.index])?.name;
            return (
              <div key={j.id} className="card !bg-solid p-4 shadow-2xl" role="status">
                <div className="flex items-center justify-between text-[0.96rem] font-bold">
                  <span>{j.op === "copy" ? "Copying" : "Moving"} → {get(j.dest)?.name}</span>
                  <span className="mono text-accent">{Math.round((j.bytesDone / Math.max(1, j.bytesTotal)) * 100)}%</span>
                </div>
                <div className="mono mt-1 text-[0.86rem] text-ink2">
                  {j.copied.toLocaleString()} {j.op === "copy" ? "copied" : "moved"} {scanning ? `(scanning… ${j.discovered.toLocaleString()} found)` : `of ${j.total.toLocaleString()} · ETA ${fmtTime(eta)}`}
                </div>
                <Bar className="my-2" segments={[{ pct: (j.bytesDone / Math.max(1, j.bytesTotal)) * 100 }]} />
                <div className="truncate text-[0.82rem] text-muted"><Ltr>{name}</Ltr> · {fmtSize(rate(j), units)}/s</div>
                {j.status === "error" && (
                  <div className="mt-2 flex items-center gap-2 text-[0.86rem] text-accent">
                    <AlertTriangle size={14} /> File is locked by another process
                  </div>
                )}
                <div className="mt-2 flex gap-2">
                  {j.status === "error" ? (
                    <>
                      <Btn sm onClick={() => patch(j.id, { status: "running", retried: [...j.retried, j.ids[j.index]] })}>Retry</Btn>
                      <Btn sm onClick={() => patch(j.id, { status: "running", index: j.index + 1, skipped: j.skipped + 1 })}>Skip</Btn>
                    </>
                  ) : (
                    <Btn sm onClick={() => patch(j.id, { status: j.status === "paused" ? "running" : "paused" })}>
                      {j.status === "paused" ? <><Play size={13} /> Resume</> : <><Pause size={13} /> Pause</>}
                    </Btn>
                  )}
                  <Btn sm onClick={() => { jobs.set((s) => ({ list: s.list.filter((x) => x.id !== j.id) })); toast("Transfer cancelled — completed items kept"); }}>
                    <X size={13} /> Cancel
                  </Btn>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {conflict && src && dst && (
        <Modal title="File already exists" sub={<Ltr>{pathString(conflict.dest)}/{src.name}</Ltr>} onClose={() => resolve("skip")} width={600}>
          <div className="grid grid-cols-2 gap-3">
            {[["Source", src], ["Destination", dst]].map(([l, n]) => {
              const x = n as typeof src;
              return (
                <div key={l as string} className="rounded-xl border border-line p-3">
                  <div className="text-[0.86rem] text-muted">{l as string}</div>
                  <div className="mono mt-1 text-[1rem]">{fmtSize(sizeOf(x.id), units)}</div>
                  <div className="text-[0.89rem] text-ink2">{fmtDate(x.mtime, dateFormat)}</div>
                </div>
              );
            })}
          </div>
          <div className="my-2">
            <Toggle label="Apply to All" desc="Use this choice for every remaining conflict" on={all} onChange={setAll} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Btn data-autofocus kind="solid" onClick={() => resolve("both")}>Keep Both</Btn>
            <Btn onClick={() => resolve("overwrite")}>Overwrite</Btn>
            <Btn onClick={() => resolve("skip")}>Skip</Btn>
            <Btn onClick={() => resolve("newer")}>Keep Newer</Btn>
          </div>
        </Modal>
      )}
    </>
  );
}
