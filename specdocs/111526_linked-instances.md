# Linked instances (⌥D) — spec, 2026-11-15

Duplicate a node as a **linked instance** with ⌥D (Blender's linked
duplicate; Shift+D stays the plain duplicate). Every instance in a link
shows a link chip with the instance count beside its name ("🔗 2"), and
editing any instance's params or keyframes changes every instance the same
way. A wire into an instance's exposed param socket overrides that property
on that instance only — the existing wire > keyframe > stored precedence
already resolves per node, so the override needs no new engine code.

Design settled in Q&A with the owner (all eight recommendations accepted).

## 1. Model

- `NodeDataPayload.linkId?: string` — shared by every member of a link.
  Persisted (serialize/deserialize pass it through like `tint`; additive,
  no schema bump). A node with no `linkId`, or whose `linkId` no other node
  carries, is an ordinary node (no chip).
- Each member keeps its OWN full copy of the shared fields. The engine,
  saves, exported apps, AE / GLSL / Skia export all keep seeing ordinary
  nodes — nothing downstream learns about links (engine self-containment
  is untouched).
- **Shared:** `params`, `animation` (incl. virtual per-item tracks — ramp
  stops, merge layers, gradient points, spline anchors, expression
  channels), `exposedParams`, `controlParams`, `paramOverrides`,
  `linkedParams` (chain-locks).
- **Per instance:** id, position, wires, `name`, `bypassed`,
  `active`/`active2`, `tint`/`bold`, `frameId`, `uiWidth`/`uiHeight`,
  `clips` (two linked Video nodes can play different ranges),
  `controlGizmo`, `parentId`/`compositionId`.
- Exposure is shared, so instances stay the same shape (dynamic sockets
  from params — Merge layers, ramp stops — stay consistent too). Only the
  WIRED instance is overridden; an unwired exposed socket falls back to the
  shared stored / keyframed value.

## 2. Sync (src/state/linked-instances.ts)

`syncLinkedInstances(prev, next, opts)` runs inside EffectsApp's `setNodes`
wrapper, so EVERY write path is covered without touching it: param panel,
gizmos, overlays, timeline / graph editor keyframe edits, header dropdowns,
MCP / AI recipe edits, undo/redo.

- Fast path: no node in `next` has a `linkId` → return `next` untouched.
- Per link group with ≥ 2 members, diff each member against its `prev`
  version (same id, same `linkId`) by identity, per key: a param / animation
  / override key whose value changed (or vanished) becomes a patch entry.
  Array fields (`exposedParams`, `controlParams`) patch whole. The union of
  all members' patches applies to every member (later members win a
  same-key conflict — only reachable by a batch that edits two instances
  differently in one update).
- **Newcomers** (absent from `prev`, or whose `linkId` changed — paste,
  ⌥D, undo-restore) adopt the shared fields of an established member after
  the patches land. If no member is established (project load) nothing is
  touched.
- A receiver whose params changed re-resolves its sockets exactly like the
  param-panel path: resolvers called WITHOUT connectedTypes, and
  connectedTypes-retyping nodes (CONNECTED_TYPE_RETYPE_NODES) keep their
  sockets. Handles a receiver loses (`in:<x>`, `in:param:<p>`,
  `out:aux:<x>`, `out:primary`) are returned so EffectsApp drops their
  wires in a follow-up `setEdges` — the source instance's own path already
  handled its wires.
- Undo: the edit's one history entry restores every instance (the snapshot
  holds all of them).

## 3. Making and breaking links

- **⌥D** (`e.code === "KeyD"` — macOS turns ⌥D into "∂"): like Shift+D —
  wires between duplicated nodes kept, no outside wires, then the copies
  follow the cursor (G-move) until a click places them. Each linkable
  selected node links to its own copy; ⌥D on an already-linked node adds a
  member (2 → 3).
- **Not linkable** (⌥D duplicates them normally + a toast): groups,
  layers, zone shells/inputs (Iterate / Repeat / For Each), Simulation
  zone halves (anything carrying `zone_id`), group boundaries, terminal
  nodes (Output, SVG export…), Render Queue, frames, reroutes, Paint
  (strokes live in per-node GPU surfaces). Interiors of a group duplicated
  by ⌥D are plain copies.
- **Shift+D, context-menu Duplicate, Alt-drag** make independent copies
  (the copy drops `linkId`; for Alt-drag the in-place clone keeps the link
  and the dragged original leaves it, since the clone stands in for it).
- **Copy/paste keeps the link** — the way to move an instance into another
  layer. Copy strips `linkId` from a node whose link has < 2 members, so a
  stale lone id can't resurrect a link on paste; pasting into another
  project lands as a lone (unlinked) node.
- **Make unique** (chip menu, right-click menu, param panel): the node
  leaves the link; if only one member remains it leaves too.
- Deleting an instance just lowers the count.

## 4. UI

- **Chip** in the node header after the name: link glyph + total count.
  Tooltip: "Linked instance — N in project · M in this graph". Click opens
  a small menu: *Make unique*, *Select all instances* (selects the members
  in the current graph; a toast counts the ones elsewhere).
- The count is project-wide (all scopes and compositions) — an edit
  changes all of them wherever they are. Display fields `linkCount` /
  `linkHere` are computed in `scopedNodes` (never serialized).
- **Right-click node menu:** "Duplicate Linked ⌥D"; "Make Unique" when
  linked.
- **Param panel:** a "Linked · N instances" line above the params with a
  Make unique button.

## 5. Exported apps / live links

`buildExportManifest` emits `linkGroups` (reachable members, ≥ 2) and
dedupes controls: a controlled param shows once per link group. The live
viewer's session-value writer fans every write (controls, gizmos, presets,
undo) out to the written node's link siblings, so the app moves every
instance together like the editor does.

## 6. Milestones

1. Pure module + guard (`scripts/check-linked-instances.mts`, in the
   `check` chain + `check:linked-instances` alias).
2. EffectsApp wiring: setNodes wrapper, edge prune, ⌥D handler, plain
   duplicates drop links, copy strip, persistence.
3. UI: chip + menu, context menu, param panel line.
4. Live viewer / manifest fan-out.
5. Browser verification; devguide.

## 7. Not in this pass

- Linked groups/layers (a shared interior — structural sync, a separate
  feature).
- Per-instance time offset (use a Time Offset node).
