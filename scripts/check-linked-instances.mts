// check-linked-instances: guards the pure half of linked instances (⌥D —
// specdocs/111526_linked-instances.md): syncLinkedInstances' per-key patch
// union, newcomer adoption, per-instance fields staying put, socket refresh
// + lost-handle reporting on receivers, and the make / break helpers
// (duplicateLinked, makeUnique, linksForClipboard, dropLinks).
//
//   npx tsx scripts/check-linked-instances.mts
/* eslint-disable @typescript-eslint/no-explicit-any */

const g = globalThis as any;
const stub = () => ({ getContext: () => null, style: {}, addEventListener() {} });
g.window ??= g;
g.self ??= g;
g.document ??= { createElement: stub, createElementNS: stub, fonts: { add() {}, forEach() {} }, body: { appendChild() {} }, addEventListener() {} };
g.navigator ??= { userAgent: "node" };
g.HTMLCanvasElement ??= class {};
g.OffscreenCanvas ??= class { getContext() { return null; } };
g.WebGL2RenderingContext ??= class {};

const { registerAllNodes } = await import("@/nodes/index");
registerAllNodes();
const { makeInstanceNode, makeLayerNodes } = await import("@/state/graph-ops");
const L = await import("@/state/linked-instances");

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const mk = (type: string, id: string, extra: Record<string, unknown> = {}): any => {
  const n: any = makeInstanceNode(type, { x: 0, y: 0 });
  return { ...n, id, data: { ...n.data, ...extra } };
};
const setParam = (n: any, k: string, v: unknown): any => ({
  ...n,
  data: { ...n.data, params: { ...n.data.params, [k]: v } },
});
const byId = (ns: any[], id: string) => ns.find((n) => n.id === id);

// --- fast path ---------------------------------------------------------------
{
  const a = mk("blur", "a");
  const b = mk("blur", "b");
  const prev = [a, b];
  const next = [setParam(a, "radius", 9), b];
  const res = L.syncLinkedInstances(prev, next);
  check("no links → same array back", res.nodes === next && res.lostHandles.length === 0);
}

// --- basic param + per-instance fields ---------------------------------------
{
  const a = mk("blur", "a", { linkId: "L1", name: "Blur A", bypassed: false, tint: "#ff0000" });
  const b = mk("blur", "b", { linkId: "L1", name: "Blur B", bypassed: true });
  const c = mk("blur", "c");
  const prev = [a, b, c];
  const a2 = setParam(a, "radius", 42);
  const next = [a2, b, c];
  const res = L.syncLinkedInstances(prev, next);
  const B = byId(res.nodes, "b");
  check("edited param reaches the other member", B.data.params.radius === 42);
  check("edited member keeps its identity", byId(res.nodes, "a") === a2);
  check("unlinked node untouched", byId(res.nodes, "c") === c);
  check(
    "per-instance fields stay put",
    B.data.name === "Blur B" && B.data.bypassed === true && B.data.tint === undefined
  );
  // A no-op follow-up (position-only change) must not churn.
  const moved = { ...a2, position: { x: 5, y: 5 } };
  const res2 = L.syncLinkedInstances(res.nodes, [moved, B, c]);
  check("position-only update → no sync", res2.nodes.length === 3 && byId(res2.nodes, "b") === B);
}

// --- animation add + delete, overrides, exposure -----------------------------
{
  const a = mk("blur", "a", { linkId: "L1" });
  const b = mk("blur", "b", { linkId: "L1" });
  const block = { animated: true, keyframes: [{ tick: 0, value: 1 }] };
  const b2 = { ...b, data: { ...b.data, animation: { radius: block }, exposedParams: ["radius"], paramOverrides: { radius: { max: 500 } } } };
  const r1 = L.syncLinkedInstances([a, b], [a, b2]);
  const A1 = byId(r1.nodes, "a");
  check("keyframe track reaches the other member", A1.data.animation?.radius === block);
  check("exposure is shared", JSON.stringify(A1.data.exposedParams) === '["radius"]');
  check("slider range override is shared", A1.data.paramOverrides?.radius?.max === 500);
  // Un-expose + drop the track on A: B loses both, and B's param socket is lost.
  const A2 = { ...A1, data: { ...A1.data, animation: {}, exposedParams: [] } };
  const B1 = byId(r1.nodes, "b");
  const r2 = L.syncLinkedInstances(r1.nodes, [A2, B1]);
  const B2 = byId(r2.nodes, "b");
  check("track deletion propagates", !("radius" in (B2.data.animation ?? {})));
  check("un-expose propagates", (B2.data.exposedParams ?? []).length === 0);
  check(
    "receiver reports its lost param socket",
    r2.lostHandles.some((h) => h.nodeId === "b" && h.handle === "in:param:radius"),
    JSON.stringify(r2.lostHandles)
  );
  const edges: any[] = [
    { id: "e1", source: "x", sourceHandle: "out:primary", target: "b", targetHandle: "in:param:radius" },
    { id: "e2", source: "x", sourceHandle: "out:primary", target: "b", targetHandle: "in:image" },
  ];
  const pruned = L.pruneLostHandleEdges(edges, r2.lostHandles);
  check("prune drops only the dead wire", pruned.length === 1 && pruned[0].id === "e2");
  check("prune with nothing lost → same array", L.pruneLostHandleEdges(edges, []) === edges);
}

// --- dynamic sockets from params (Merge layers) ------------------------------
{
  const layers = [
    { id: "l1", mode: "normal", opacity: 1 },
    { id: "l2", mode: "normal", opacity: 1 },
  ];
  const a0 = mk("merge", "a", { linkId: "L2" });
  const b0 = mk("merge", "b", { linkId: "L2" });
  // Seed both with two layers through a sync (B adopts A as a newcomer).
  const a = (() => {
    const n = setParam(a0, "layers", layers);
    return L.syncLinkedInstances([], [n]).nodes[0];
  })();
  const seeded = L.syncLinkedInstances([a], [a, b0]);
  const B = byId(seeded.nodes, "b");
  check("newcomer adopts the established member's params", B.data.params.layers === layers);
  check(
    "newcomer's sockets re-resolve from the adopted params",
    B.data.inputs.some((i: any) => i.name === "layer:l2"),
    B.data.inputs.map((i: any) => i.name).join(",")
  );
  const A2 = setParam(a, "layers", [layers[0]]);
  const r = L.syncLinkedInstances(seeded.nodes, [A2, B]);
  const B2 = byId(r.nodes, "b");
  check("receiver drops the removed layer socket", !B2.data.inputs.some((i: any) => i.name === "layer:l2"));
  check(
    "lost layer + mask handles reported for the receiver only",
    r.lostHandles.length === 2 &&
      r.lostHandles.every((h) => h.nodeId === "b") &&
      r.lostHandles.some((h) => h.handle === "in:layer:l2") &&
      r.lostHandles.some((h) => h.handle === "in:mask:l2"),
    JSON.stringify(r.lostHandles)
  );
}

// --- two members edited in one update → union -------------------------------
{
  const a = mk("blur", "a", { linkId: "L1" });
  const b = mk("blur", "b", { linkId: "L1" });
  const r = L.syncLinkedInstances([a, b], [setParam(a, "radius", 3), setParam(b, "opacity", 0.5)]);
  const A = byId(r.nodes, "a");
  const B = byId(r.nodes, "b");
  check(
    "different keys edited on two members both land everywhere",
    A.data.params.radius === 3 && A.data.params.opacity === 0.5 && B.data.params.radius === 3 && B.data.params.opacity === 0.5
  );
}

// --- project load: no established member → untouched ------------------------
{
  const a = setParam(mk("blur", "a", { linkId: "L1" }), "radius", 1);
  const b = setParam(mk("blur", "b", { linkId: "L1" }), "radius", 2);
  const next = [a, b];
  const r = L.syncLinkedInstances([mk("blur", "old")], next);
  check("all-new group (load) left alone", r.nodes === next);
}

// --- re-linking counts as a newcomer -----------------------------------------
{
  const a = setParam(mk("blur", "a", { linkId: "L1" }), "radius", 7);
  const b = setParam(mk("blur", "b"), "radius", 1);
  const bLinked = { ...b, data: { ...b.data, linkId: "L1" } };
  const r = L.syncLinkedInstances([a, b], [a, bLinked]);
  check("node joining a link adopts its state", byId(r.nodes, "b").data.params.radius === 7);
}

// --- connectedTypes-retyping receivers keep their sockets --------------------
{
  const a = mk("transform", "a", { linkId: "L3" });
  const b = mk("transform", "b", { linkId: "L3" });
  const bRetyped = { ...b, data: { ...b.data, primaryOutput: "spline" } };
  const r = L.syncLinkedInstances([a, bRetyped], [setParam(a, "rotate", 0.25), bRetyped], {
    keepSockets: (t) => t === "transform",
  });
  const B = byId(r.nodes, "b");
  check("retyping receiver gets the param", B.data.params.rotate === 0.25);
  check("retyping receiver keeps its wired-in type", B.data.primaryOutput === "spline");
}

// --- linkability -------------------------------------------------------------
{
  check("blur is linkable", L.isLinkableNode(mk("blur", "x")));
  check("paint is not", !L.isLinkableNode(mk("paint", "x")));
  check("output is not", !L.isLinkableNode(mk("output", "x")));
  check("reroute is not", !L.isLinkableNode(mk("reroute", "x")));
  check("simulation start is not", !L.isLinkableNode(mk("simulation-start", "x")));
}

// --- duplicateLinked ---------------------------------------------------------
{
  const a = mk("blur", "a");
  const b = mk("circle", "b");
  const edges: any[] = [
    { id: "e1", source: "b", sourceHandle: "out:primary", target: "a", targetHandle: "in:image" },
    { id: "e2", source: "z", sourceHandle: "out:primary", target: "b", targetHandle: "in:mask" },
  ];
  const d = L.duplicateLinked([a, b], edges, ["a", "b"], { x: 32, y: 32 });
  const ca: any = d.clones.find((c: any) => c.id === d.idMap.get("a"));
  const cb: any = d.clones.find((c: any) => c.id === d.idMap.get("b"));
  check("two linkable nodes → two links", d.linked === 2 && d.unlinkable === 0);
  check(
    "each clone shares a fresh id with its original",
    !!ca?.data.linkId && ca.data.linkId === d.originalLinks.get("a") && cb?.data.linkId === d.originalLinks.get("b") && ca.data.linkId !== cb.data.linkId
  );
  check("internal wire kept, outside wire dropped", d.cloneEdges.length === 1 && d.cloneEdges[0].target === ca.id);
  const stamped = L.stampLinks([a, b], d.originalLinks);
  check("stampLinks writes the originals", byId(stamped, "a").data.linkId === ca.data.linkId);

  // Already linked → the copy joins, the original isn't re-stamped.
  const linkedA = { ...a, data: { ...a.data, linkId: "L9" } };
  const d2 = L.duplicateLinked([linkedA], [], ["a"], { x: 0, y: 0 });
  check("⌥D on a linked node adds a member", d2.clones[0].data.linkId === "L9" && d2.originalLinks.size === 0);

  // Structural selection: a layer copies plainly, interiors included.
  const { layer: shell, groupInput, groupOutput } = makeLayerNodes("Layer", { x: 0, y: 0 });
  const inner = mk("blur", "inner", { linkId: "L7", parentId: shell.id });
  const all: any[] = [shell, groupInput, groupOutput, inner];
  const d3 = L.duplicateLinked(all, [], [shell.id], { x: 0, y: 0 });
  check("layer counts as unlinkable", d3.unlinkable === 1 && d3.linked === 0);
  check(
    "interior copies drop their link",
    d3.clones.length === 4 && d3.clones.every((c: any) => !c.data.linkId),
    `${d3.clones.length} clones`
  );
}

// --- make unique / clipboard / plain duplicates ------------------------------
{
  const n3 = ["a", "b", "c"].map((id) => mk("blur", id, { linkId: "L1" }));
  const u1 = L.makeUnique(n3, "a");
  check("make unique of 3 → the other two stay linked", !byId(u1, "a").data.linkId && byId(u1, "b").data.linkId === "L1" && byId(u1, "c").data.linkId === "L1");
  const u2 = L.makeUnique(u1, "b");
  check("make unique leaving one → the last one unlinks too", !byId(u2, "b").data.linkId && !byId(u2, "c").data.linkId);
  check("make unique on an unlinked node → same array", L.makeUnique(u2, "a") === u2);

  const lone = mk("blur", "lone", { linkId: "L5" });
  const pair = [mk("blur", "p1", { linkId: "L6" }), mk("blur", "p2", { linkId: "L6" })];
  const frag = L.linksForClipboard([lone, pair[0]], [lone, ...pair]);
  check("copy strips a lone link id", !byId(frag, "lone").data.linkId);
  check("copy keeps a live link id", byId(frag, "p1").data.linkId === "L6");
  const plain = L.dropLinks(pair);
  check("plain duplicate drops links", plain.every((n: any) => !("linkId" in n.data)));
  check("dropLinks on unlinked → same array", L.dropLinks(plain) === plain);

  // Plain copies: links among the batch survive under a fresh id, a lone one drops.
  const batch = [
    mk("blur", "q1", { linkId: "L8" }),
    mk("blur", "q2", { linkId: "L8" }),
    mk("blur", "q3", { linkId: "L1" }),
  ];
  const rem = L.remintLinks(batch);
  const q1 = byId(rem, "q1").data.linkId;
  check(
    "remint keeps in-batch links under a fresh id",
    !!q1 && q1 !== "L8" && byId(rem, "q2").data.linkId === q1,
    String(q1)
  );
  check("remint drops a link with one node in the batch", !("linkId" in byId(rem, "q3").data));
  const remOnly = L.remintLinks([...pair, mk("blur", "p3", { linkId: "L6" })], new Set(["p3"]));
  check(
    "remint limited to `only` leaves the rest alone",
    byId(remOnly, "p1").data.linkId === "L6" && !byId(remOnly, "p3").data.linkId
  );

  const counts = L.linkCounts([...n3, lone]);
  check("linkCounts counts members", counts.get("L1") === 3 && counts.get("L5") === 1);
}

if (failures === 0) console.log("\nALL GREEN ✅");
process.exit(failures ? 1 : 0);
