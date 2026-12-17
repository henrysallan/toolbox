// Linked instances (⌥D) — specdocs/111526_linked-instances.md.
//
// Nodes sharing a `data.linkId` are instances of one node: editing any
// member's params / keyframes / exposure changes every member the same way.
// Each member keeps its OWN full copy of the shared fields, so the engine,
// saves, exported apps and every exporter keep seeing ordinary nodes; the
// only place links exist is here, in the editor's node-state setter
// (`syncLinkedInstances`), which copies a changed key from one member to the
// rest in the same update. Per-instance overrides need no code: a wire into
// one member's exposed param socket wins over the shared value there (wire >
// keyframe > stored resolves per node).
//
// Pure — no React, no editor state. Guarded by
// scripts/check-linked-instances.mts.

import type { Edge } from "@xyflow/react";
import { getNodeDef } from "@/engine/registry";
import { withMaskInput } from "@/engine/conventions";
import {
  GROUP_INPUT_TYPE,
  GROUP_OUTPUT_TYPE,
  GROUP_TYPE,
  ITERATE_FEED_TYPE,
  LAYER_TYPE,
  LAYER_XFORM_TYPE,
  isZoneInput,
  isZoneShell,
} from "@/engine/groups";
import { FRAME_TYPE, REROUTE_TYPE } from "@/engine/graph-helpers";
import { TIME_OFFSET_FEED_TYPE } from "@/engine/time-offset";
import {
  cloneSubgraph,
  expandWithDescendants,
  type GraphNode,
} from "@/state/graph-ops";

// ---------------------------------------------------------------------------
// What can be linked

// Structural / identity-bearing node types ⌥D duplicates as plain copies.
// Groups and layers would need a SHARED INTERIOR to be linked (structural
// sync — a separate feature); Paint's strokes live in per-node GPU surfaces;
// the rest are boundaries, eval-only helpers or one-per-graph sinks.
const UNLINKABLE_TYPES = new Set<string>([
  GROUP_TYPE,
  GROUP_INPUT_TYPE,
  GROUP_OUTPUT_TYPE,
  LAYER_TYPE,
  LAYER_XFORM_TYPE,
  ITERATE_FEED_TYPE,
  TIME_OFFSET_FEED_TYPE,
  FRAME_TYPE,
  REROUTE_TYPE,
  "render-queue",
  "paint",
  "simulation-start",
  "simulation-end",
]);

export function isLinkableNode(n: GraphNode): boolean {
  const t = n.data.defType;
  if (UNLINKABLE_TYPES.has(t) || isZoneShell(t) || isZoneInput(t)) return false;
  const def = getNodeDef(t);
  if (!def || def.terminal) return false;
  // Anything paired through a zone id (simulation halves and any future
  // zone kind) shares state by that id — two linked copies would fight
  // over one state blob.
  if (typeof n.data.params?.zone_id === "string") return false;
  return true;
}

export function newLinkId(): string {
  return `link-${Math.random().toString(36).slice(2, 10)}`;
}

export function linkIdOf(n: GraphNode): string | undefined {
  const id = n.data.linkId;
  return typeof id === "string" && id ? id : undefined;
}

// Members per link id across the WHOLE array (every scope and composition —
// an edit changes all of them wherever they are).
export function linkCounts(nodes: readonly GraphNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const id = linkIdOf(n);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Sync

// Shared fields. Record fields diff + patch per key (two members edited in
// one update both land); list fields patch whole.
const RECORD_FIELDS = [
  "params",
  "animation",
  "paramOverrides",
  "linkedParams",
] as const;
const LIST_FIELDS = ["exposedParams", "controlParams"] as const;
type RecordField = (typeof RECORD_FIELDS)[number];
type ListField = (typeof LIST_FIELDS)[number];
type Rec = Record<string, unknown>;

const DELETE = Symbol("delete");
type Patch = {
  records: Map<RecordField, Map<string, unknown>>;
  lists: Map<ListField, string[] | undefined>;
};

function emptyPatch(): Patch {
  return { records: new Map(), lists: new Map() };
}

function patchIsEmpty(p: Patch): boolean {
  return p.records.size === 0 && p.lists.size === 0;
}

const hasOwn = (o: Rec, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function diffRecordInto(
  a: Rec | undefined,
  b: Rec | undefined,
  field: RecordField,
  patch: Patch
): void {
  if (a === b) return;
  const A = a ?? {};
  const B = b ?? {};
  let into = patch.records.get(field);
  const put = (k: string, v: unknown) => {
    if (!into) {
      into = new Map();
      patch.records.set(field, into);
    }
    into.set(k, v);
  };
  for (const k of Object.keys(B)) {
    if (!hasOwn(A, k) || A[k] !== B[k]) put(k, B[k]);
  }
  for (const k of Object.keys(A)) {
    if (!hasOwn(B, k)) put(k, DELETE);
  }
}

function sameList(a: readonly string[] | undefined, b: readonly string[] | undefined) {
  const A = a ?? [];
  const B = b ?? [];
  if (A === B) return true;
  if (A.length !== B.length) return false;
  for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) return false;
  return true;
}

// The shared-field difference that turns `from` into `to`.
function diffShared(from: GraphNode, to: GraphNode, patch: Patch): void {
  for (const f of RECORD_FIELDS) {
    diffRecordInto(from.data[f] as Rec | undefined, to.data[f] as Rec | undefined, f, patch);
  }
  for (const f of LIST_FIELDS) {
    const a = from.data[f] as string[] | undefined;
    const b = to.data[f] as string[] | undefined;
    if (a !== b && !sameList(a, b)) patch.lists.set(f, b);
  }
}

function applyRecord(cur: Rec | undefined, edits: Map<string, unknown>): Rec | undefined {
  let out: Rec | null = null;
  for (const [k, v] of edits) {
    const has = !!cur && hasOwn(cur, k);
    if (v === DELETE) {
      if (!has) continue;
      out ??= { ...cur };
      delete out[k];
    } else {
      if (has && cur![k] === v) continue;
      out ??= { ...(cur ?? {}) };
      out[k] = v;
    }
  }
  return out ?? cur;
}

// Returns the patched node, or the same object when the patch is a no-op
// for it.
function applyPatch(n: GraphNode, patch: Patch): GraphNode {
  let data: GraphNode["data"] | null = null;
  for (const [f, edits] of patch.records) {
    const cur = n.data[f] as Rec | undefined;
    const next = applyRecord(cur, edits);
    if (next !== cur) {
      data ??= { ...n.data };
      (data as Rec)[f] = next;
    }
  }
  for (const [f, list] of patch.lists) {
    if (!sameList(n.data[f] as string[] | undefined, list)) {
      data ??= { ...n.data };
      (data as Rec)[f] = list;
    }
  }
  return data ? { ...n, data } : n;
}

// Every handle id a node currently offers — what its wires can land on.
function handlesOf(n: GraphNode): Set<string> {
  const s = new Set<string>();
  for (const i of n.data.inputs ?? []) s.add(`in:${i.name}`);
  for (const p of n.data.exposedParams ?? []) s.add(`in:param:${p}`);
  for (const a of n.data.auxOutputs ?? []) s.add(`out:aux:${a.name}`);
  if (n.data.primaryOutput) s.add("out:primary");
  return s;
}

// Re-resolve a receiver's socket caches after its params changed, EXACTLY
// like EffectsApp's param-panel path: resolvers run without connectedTypes
// (a receiver's own wires are its business), a def without a resolver keeps
// its current cache, and connectedTypes-retyping nodes keep theirs entirely
// (re-resolving them without connectedTypes would reset them to rest type).
function refreshSocketsLikePanel(
  n: GraphNode,
  keepSockets: ((defType: string) => boolean) | undefined
): GraphNode {
  if (keepSockets?.(n.data.defType)) return n;
  const def = getNodeDef(n.data.defType);
  if (!def) return n;
  const p = n.data.params;
  const resolved = def.resolveInputs?.(p);
  const aux = def.resolveAuxOutputs?.(p);
  return {
    ...n,
    data: {
      ...n.data,
      primaryOutput: def.resolvePrimaryOutput?.(p) ?? n.data.primaryOutput,
      inputs: resolved
        ? withMaskInput(resolved, def).map((i) => ({
            name: i.name,
            label: i.label,
            type: i.type,
            hidden: i.hidden,
          }))
        : n.data.inputs,
      auxOutputs: aux
        ? aux.map((a) => ({
            name: a.name,
            label: a.label,
            type: a.type,
            disabled: a.disabled,
          }))
        : n.data.auxOutputs,
    },
  };
}

export interface LinkSyncOptions {
  // Node types whose socket caches follow their wires (connectedTypes), not
  // their params — EffectsApp's CONNECTED_TYPE_RETYPE_NODES.
  keepSockets?: (defType: string) => boolean;
}

export interface LinkSyncResult {
  nodes: GraphNode[];
  // Handles a RECEIVING member lost because a synced param removed the
  // socket (a Merge layer, a ramp-stop exposure, an un-exposed param). The
  // caller drops the wires on them; the edited member's own path already
  // handled its wires.
  lostHandles: { nodeId: string; handle: string }[];
}

// Bring every link group in `next` back into agreement after an update from
// `prev`. Members present in `prev` with the same linkId are ESTABLISHED:
// each one's per-key change since `prev` becomes a patch, and the union of
// patches lands on every member (a later member wins a same-key conflict).
// NEWCOMERS (pasted, ⌥D'd, undo-restored, or re-linked) adopt an established
// member's shared state; a group with no established member (project load)
// is left alone. `next` comes back untouched when nothing needed syncing.
export function syncLinkedInstances(
  prev: readonly GraphNode[],
  next: GraphNode[],
  opts: LinkSyncOptions = {}
): LinkSyncResult {
  const none: LinkSyncResult = { nodes: next, lostHandles: [] };
  if (prev === next) return none;

  let groups: Map<string, number[]> | null = null;
  for (let i = 0; i < next.length; i++) {
    const id = linkIdOf(next[i]);
    if (!id) continue;
    groups ??= new Map();
    const g = groups.get(id);
    if (g) g.push(i);
    else groups.set(id, [i]);
  }
  if (!groups) return none;

  let prevById: Map<string, GraphNode> | null = null;
  const prevOf = (id: string) => {
    prevById ??= new Map(prev.map((n) => [n.id, n]));
    return prevById.get(id);
  };

  let out: GraphNode[] | null = null;
  const lostHandles: { nodeId: string; handle: string }[] = [];

  for (const [linkId, idxs] of groups) {
    if (idxs.length < 2) continue;
    const established: number[] = [];
    const newcomers: number[] = [];
    const patch = emptyPatch();
    for (const i of idxs) {
      const cur = next[i];
      const old = prevOf(cur.id);
      if (old && linkIdOf(old) === linkId) {
        established.push(i);
        if (old !== cur) diffShared(old, cur, patch);
      } else {
        newcomers.push(i);
      }
    }
    if (established.length === 0) continue;
    if (patchIsEmpty(patch) && newcomers.length === 0) continue;

    const result = new Map<number, GraphNode>();
    if (!patchIsEmpty(patch)) {
      for (const i of established) result.set(i, applyPatch(next[i], patch));
    }
    if (newcomers.length > 0) {
      const ref = result.get(established[0]) ?? next[established[0]];
      for (const i of newcomers) {
        const adopt = emptyPatch();
        diffShared(next[i], ref, adopt);
        result.set(i, patchIsEmpty(adopt) ? next[i] : applyPatch(next[i], adopt));
      }
    }

    for (const [i, patched] of result) {
      const before = next[i];
      if (patched === before) continue;
      const final =
        patched.data.params !== before.data.params
          ? refreshSocketsLikePanel(patched, opts.keepSockets)
          : patched;
      const had = handlesOf(before);
      const has = handlesOf(final);
      for (const h of had) {
        if (!has.has(h)) lostHandles.push({ nodeId: final.id, handle: h });
      }
      out ??= next.slice();
      out[i] = final;
    }
  }

  return out ? { nodes: out, lostHandles } : none;
}

// Drop the wires that sat on handles a sync removed. Same array back when
// none matched.
export function pruneLostHandleEdges(
  edges: Edge[],
  lost: Iterable<{ nodeId: string; handle: string }>
): Edge[] {
  const dead = new Set<string>();
  for (const l of lost) dead.add(`${l.nodeId}|${l.handle}`);
  if (dead.size === 0) return edges;
  const kept = edges.filter(
    (e) =>
      !dead.has(`${e.target}|${e.targetHandle ?? ""}`) &&
      !dead.has(`${e.source}|${e.sourceHandle ?? ""}`)
  );
  return kept.length === edges.length ? edges : kept;
}

// ---------------------------------------------------------------------------
// Making and breaking links

function withoutLink(n: GraphNode): GraphNode {
  if (!("linkId" in n.data)) return n;
  const data = { ...n.data };
  delete data.linkId;
  return { ...n, data };
}

// Plain copies (Shift+D, context Duplicate, Alt-drag's dragged node,
// composition duplicate, library-preset insert, the AI duplicate op) never
// join the originals' links — but links AMONG the copied nodes survive among
// the copies (Blender's duplicate: shared data is copied once and the copies
// share the copy). So each distinct linkId in the batch maps to one fresh id;
// a link with a single node in the batch is dropped. `only` limits the remint
// to those node ids (Alt-drag remints the dragged originals in place).
export function remintLinks(
  nodes: GraphNode[],
  only?: ReadonlySet<string>
): GraphNode[] {
  const inBatch = (n: GraphNode) => !only || only.has(n.id);
  const sizes = new Map<string, number>();
  for (const n of nodes) {
    const id = inBatch(n) ? linkIdOf(n) : undefined;
    if (id) sizes.set(id, (sizes.get(id) ?? 0) + 1);
  }
  if (sizes.size === 0) return nodes;
  const fresh = new Map<string, string>();
  for (const [id, size] of sizes) if (size >= 2) fresh.set(id, newLinkId());
  return nodes.map((n) => {
    const id = inBatch(n) ? linkIdOf(n) : undefined;
    if (!id) return n;
    const to = fresh.get(id);
    return to ? { ...n, data: { ...n.data, linkId: to } } : withoutLink(n);
  });
}

// Strip every link from a batch.
export function dropLinks(nodes: GraphNode[]): GraphNode[] {
  let changed = false;
  const out = nodes.map((n) => {
    const m = withoutLink(n);
    if (m !== n) changed = true;
    return m;
  });
  return changed ? out : nodes;
}

// Copy keeps links (paste is how an instance moves into another layer), but
// a node whose link has < 2 members in the project is effectively unlinked —
// strip it so its stale id can't resurrect a link on paste.
export function linksForClipboard(
  fragment: GraphNode[],
  all: readonly GraphNode[]
): GraphNode[] {
  if (!fragment.some((n) => linkIdOf(n))) return fragment;
  const counts = linkCounts(all);
  return fragment.map((n) => {
    const id = linkIdOf(n);
    return id && (counts.get(id) ?? 0) < 2 ? withoutLink(n) : n;
  });
}

// Make unique: the node leaves its link; when that leaves a single member,
// it leaves too (a link of one is no link). Same array back if unlinked.
export function makeUnique(nodes: GraphNode[], nodeId: string): GraphNode[] {
  const target = nodes.find((n) => n.id === nodeId);
  const id = target && linkIdOf(target);
  if (!id) return nodes;
  const rest = nodes.filter((n) => n.id !== nodeId && linkIdOf(n) === id);
  const lone = rest.length === 1 ? rest[0].id : null;
  return nodes.map((n) => (n.id === nodeId || n.id === lone ? withoutLink(n) : n));
}

export interface LinkedDuplicate {
  // Fresh copies, top-level ones `selected` (cloneSubgraph's contract).
  clones: GraphNode[];
  cloneEdges: Edge[];
  idMap: Map<string, string>;
  // Originals that join a NEW link (they had no linkId) → the id to stamp
  // on them; the caller writes it in the same setNodes pass.
  originalLinks: Map<string, string>;
  // Selected nodes that couldn't be linked and were plain-copied.
  unlinkable: number;
  linked: number;
}

// ⌥D: duplicate the selection like Shift+D (wires between duplicated nodes
// kept, none from outside), linking each linkable selected node to its own
// copy. A node already in a link adds a member to it. Structural selections
// (groups, layers, zones…) and their interiors copy plainly.
export function duplicateLinked(
  nodes: GraphNode[],
  edges: Edge[],
  selectedIds: string[],
  offset: { x: number; y: number }
): LinkedDuplicate {
  const ids = expandWithDescendants(nodes, selectedIds);
  const { nodes: clones, edges: cloneEdges, idMap } = cloneSubgraph(
    nodes.filter((n) => ids.has(n.id)),
    edges,
    offset
  );
  const selected = new Set(selectedIds);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const cloneIdx = new Map(clones.map((c, i) => [c.id, i]));
  const originalLinks = new Map<string, string>();
  let unlinkable = 0;
  let linked = 0;
  for (const [origId, cloneId] of idMap) {
    const orig = byId.get(origId);
    const ci = cloneIdx.get(cloneId);
    if (!orig || ci === undefined) continue;
    // A node whose parent is duplicated with it is the interior of a
    // structural copy — plain.
    const interior = !!orig.data.parentId && ids.has(orig.data.parentId);
    if (selected.has(origId) && !interior && isLinkableNode(orig)) {
      const id = linkIdOf(orig) ?? originalLinks.get(origId) ?? newLinkId();
      if (!linkIdOf(orig)) originalLinks.set(origId, id);
      clones[ci] = { ...clones[ci], data: { ...clones[ci].data, linkId: id } };
      linked++;
    } else {
      clones[ci] = withoutLink(clones[ci]);
      if (selected.has(origId) && !interior) unlinkable++;
    }
  }
  return { clones, cloneEdges, idMap, originalLinks, unlinkable, linked };
}

// Stamp new link ids on originals (from duplicateLinked's originalLinks).
export function stampLinks(
  nodes: GraphNode[],
  links: ReadonlyMap<string, string>
): GraphNode[] {
  if (links.size === 0) return nodes;
  return nodes.map((n) => {
    const id = links.get(n.id);
    return id ? { ...n, data: { ...n.data, linkId: id } } : n;
  });
}
