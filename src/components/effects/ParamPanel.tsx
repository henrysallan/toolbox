"use client";

import type { Edge, Node } from "@xyflow/react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ownerWindow,
  usePanelWindow,
} from "@/components/effects/layout/panel-window";
import { useOptionHeld } from "@/state/option-key";
import { getNodeDef } from "@/engine/registry";
import { resolveWedgeBatchInfo } from "@/lib/wedge-batch";
import { paramSocketType } from "@/state/graph";
import { useClock } from "@/state/playback-clock";
import type { NodeDataPayload } from "@/state/graph";
import type { ParamDef, RenderQueueItem, SocketType } from "@/engine/types";
import {
  attrNameSuggestions,
  isAttrNameInvalid,
  readUpstreamAttrNames,
} from "@/components/effects/attr-name-source";
import {
  GROUP_INPUT_TYPE,
  GROUP_OUTPUT_TYPE,
  GROUP_TYPE,
  LAYER_TYPE,
  isFixedBoundary,
  readBoundarySockets,
  readInputValues,
  readReservedSockets,
  resolveOutputBoundarySockets,
  type GroupSocketSpec,
} from "@/engine/groups";
import { listGroupShellControls } from "@/state/graph-ops";
import { linkIdOf } from "@/state/linked-instances";
import { LinkGlyph, dispatchLinkAction, linkTooltip } from "./LinkChip";
import {
  isSkiaExportTarget,
  nonSkiaLayerMembers,
  readLayerTarget,
} from "@/engine/skia/layer-target";
import type { SkiaExportReport } from "@/lib/skia-export/editor";
import { SKIA_ANIMATION_MODES, isSkiaAnimationMode, type SkiaAnimationMode } from "@/lib/skia-export/animation-modes";
import { fuzzyScoreFields } from "@/lib/fuzzy-search";
import { liveGizmoKind } from "@/lib/live-gizmo";
import { isFileParamType } from "@/lib/export-manifest";
import { evalNumExpr } from "@/lib/num-expr";
import { EXPORT_PARAMS } from "@/nodes/output/output";
import {
  describeVideoExport,
  effectiveVideoPreset,
  getVideoPreset,
  resolveVideoExportSettings,
} from "@/lib/export-presets";
import { resolveExportResolution } from "@/lib/export";
import { platform } from "@/lib/platform";
import { SVG_STYLE_PARAMS } from "@/nodes/output/svg-export";
import { colorForSocket } from "./socketColor";
import {
  AspectLock,
  RES_PRESETS,
  ResField,
  useAspectLock,
} from "./res-controls";
import LoadGrid from "./LoadGrid";
import LiveLinkSettings, {
  type LiveLinkSettingsProps,
} from "./LiveLinkSettings";
import ImageGeneratePanel from "./ImageGeneratePanel";
import BgRemovePanel from "./BgRemovePanel";
import SegmentPanel from "./SegmentPanel";
import DepthAnythingPanel from "./DepthAnythingPanel";
import DatamoshPanel from "./DatamoshPanel";
import ColorCorrectionPanel from "./ColorCorrectionPanel";
import TrackerPanel from "./TrackerPanel";
import { CC_BAR_PARAM_NAMES } from "@/nodes/effect/color-correction";
import RgbCurvesPanel from "./RgbCurvesPanel";
import AutoLayoutPanel from "./AutoLayoutPanel";
import { PaintBrushSection } from "./paint-editor/BrushEditor";
import { StaggerItem } from "./StaggerReveal";
import {
  diamondStateFor,
  evaluateKeyframesAt,
  findKeyframeAt,
  isKeyframable,
  removeKeyframeAt,
  upsertKeyframe,
  type KeyframeAnimationBlock,
} from "@/engine/keyframes";
import KeyframeDiamond from "./KeyframeDiamond";
import TrackVisibilityEye from "./TrackVisibilityEye";
import { Dropdown, ParamControl, menuItemStyle, type LayerAnimApi, type LayerIoApi, type RampIoApi } from "@/lib/param-controls";
import { animatedValueAt, parseMergeLayerKey, parseRampParamKey } from "@/engine/conventions";

// SVG styling param names, shared by the SVG Export node and the Output
// node's spline tap. The Output panel hides these until a spline is wired.
const SVG_STYLE_PARAM_NAMES = new Set(SVG_STYLE_PARAMS.map((p) => p.name));

// Expose / Control toggle glyphs. Referenced from public/ via CSS mask so the
// silhouette recolors to the button's `currentColor` (active/inactive states)
// AND edits to the source SVGs show up live — no inlined path data to keep in
// sync. ExposeSymbol is ~2.52:1, ControlSymbol is square.
function MaskGlyph({
  src,
  width,
  height,
}: {
  src: string;
  width: number;
  height: number;
}) {
  const mask = `url(${src}) no-repeat center / contain`;
  return (
    <span
      aria-hidden
      style={{
        display: "inline-block",
        width,
        height,
        backgroundColor: "currentColor",
        WebkitMask: mask,
        mask,
      }}
    />
  );
}

function ExposeIcon({ size = 9 }: { size?: number }) {
  return <MaskGlyph src="/ExposeSymbol.svg" width={size * (1060 / 420)} height={size} />;
}

function ControlIcon({ size = 11 }: { size?: number }) {
  return <MaskGlyph src="/ControlSymbol.svg" width={size} height={size} />;
}

// On/off switch pill — a rounded track with a knob that slides right and turns
// accent-blue when on. Used as a ParamDef group header's enable toggle (in
// place of a checkbox). Purely visual; the parent owns the click.
function SwitchPill({ on }: { on: boolean }) {
  return (
    <span
      style={{
        display: "inline-block",
        position: "relative",
        width: 26,
        height: 15,
        borderRadius: 999,
        boxSizing: "border-box",
        background: on ? "var(--tb-a-blue-500)" : "var(--tb-n-7)",
        border: `1px solid ${on ? "var(--tb-a-blue-500)" : "var(--tb-n-9)"}`,
        transition: "background 0.14s ease, border-color 0.14s ease",
      }}
    >
      <span
        style={{
          position: "absolute",
          top: 1,
          left: on ? 12 : 1,
          width: 11,
          height: 11,
          borderRadius: 999,
          background: on ? "#fff" : "var(--tb-n-13)",
          transition: "left 0.14s ease, background 0.14s ease",
        }}
      />
    </span>
  );
}

// Collapsible group header bar — a rounded rectangle holding the enable pill,
// the animator label, and (when there are options) a collapse chevron, all
// INSIDE the rectangle. Clicking the bar toggles collapse; the pill toggles
// the underlying boolean (and stops propagation so it doesn't also collapse).
function GroupHeader({
  label,
  enabled,
  onToggleEnabled,
  hasChildren,
  collapsed,
  onToggleCollapsed,
}: {
  label: string;
  enabled: boolean;
  onToggleEnabled: () => void;
  hasChildren: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  return (
    <div
      onClick={hasChildren ? onToggleCollapsed : undefined}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "5px 8px",
        background: "var(--tb-n-2)",
        border: "1px solid var(--tb-n-7)",
        borderRadius: 6,
        cursor: hasChildren ? "pointer" : "default",
        userSelect: "none",
      }}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleEnabled();
        }}
        aria-label={`Toggle ${label}`}
        aria-pressed={enabled}
        style={{
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: "pointer",
          display: "inline-flex",
          flexShrink: 0,
        }}
      >
        <SwitchPill on={enabled} />
      </button>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 11,
          color: enabled ? "var(--tb-n-16)" : "var(--tb-n-13)",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {label}
      </span>
      {hasChildren && (
        <svg
          width="9"
          height="9"
          viewBox="0 0 8 8"
          style={{
            flexShrink: 0,
            color: "var(--tb-n-13)",
            transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)",
            transition: "transform 0.12s ease",
          }}
        >
          <path
            d="M1 2.5 L4 5.5 L7 2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </div>
  );
}

// NOTE: Auto-keyframe on parameter edits (spec §2.2 / §2.3) is NOT done
// inside ParamRow. ParamRow keeps emitting raw `onChange(v)` for every
// edit; the auto-keyframe rule lives at the param-change call site
// (EffectsApp), which has the full undo/redo + tick context. EffectsApp
// should: if `animation[paramName]?.animated === true && !driven`, route
// the edit through `upsertKeyframe(block, ctx.tick, value)` instead of
// writing to `params[paramName]`.

interface Props {
  nodes: Node<NodeDataPayload>[];
  selectedId: string | null;
  // Which view the panel shows. "project" renders project-wide settings
  // (resolution, etc.); "node" renders params for the selected node;
  // "load" renders a grid of saved projects for the signed-in user.
  mode: "project" | "node" | "load";
  canvasRes: [number, number];
  onCanvasResChange: (res: [number, number]) => void;
  // Project frame rate — lives in Project Settings (moved here from the
  // timeline).
  fps: number;
  onFpsChange: (fps: number) => void;
  // Project tempo (beats/min) for the audio note-domain nodes
  // (080826_audio-nodes.md). Lives beside fps in Project Settings.
  bpm: number;
  onBpmChange: (bpm: number) => void;
  // Named live link row (092126_vanity-live-links.md). Optional so hosts
  // without a cloud project context (the designer preview) omit the row.
  liveLink?: LiveLinkSettingsProps;
  onParamChange: (
    nodeId: string,
    paramName: string,
    value: unknown,
    coalesceKey?: string
  ) => void;
  onToggleParamExposed: (nodeId: string, paramName: string) => void;
  // Toggles whether a param shows up as a knob in an exported app's control
  // panel. Independent of expose — both can be on; they answer different
  // questions (engine input socket vs end-user-app control).
  onToggleParamControl: (nodeId: string, paramName: string) => void;
  // Node-level Control toggle (091726_live-gizmos.md): ships the node's
  // on-canvas handles (transform / primitive / gradient gizmo) to the live
  // link, where visitors get a visibility toggle for them. Rendered in the
  // title bar, only for nodes lib/live-gizmo.ts deems eligible.
  onToggleNodeControlGizmo?: (nodeId: string) => void;
  // Triggers the Export App modal for the given output node. Surfaced here
  // (and on the Output node header) per spec §16. Called only when the
  // selected node has `defType === "output"`.
  onExportApp?: (nodeId: string) => void;
  // Convert an SVG Source node's paths into a new editable Spline Draw node
  // (bakes the SVG's transform + style). Surfaced as a button at the end of
  // the SVG Source params.
  onConvertToEditable?: (nodeId: string) => void;
  // Updates the user-defined slider range override for a single
  // scalar param. Pass `null` to clear the override (slider falls
  // back to the param def's defaults).
  onParamRangeChange?: (
    nodeId: string,
    paramName: string,
    override: { min?: number; max?: number; softMax?: number } | null
  ) => void;
  // Toggle the chain-link state for a `linkedPairs` entry. The pair key
  // is `${a}:${b}` matching the order in the node def. When linked,
  // editing either param proportionally updates the other.
  onToggleParamLink?: (nodeId: string, pairKey: string) => void;
  // Returns true when an exposed param currently has an incoming edge
  // driving it. The row is rendered read-only with a "driven" indicator.
  isParamDriven: (nodeId: string, paramName: string) => boolean;
  // Current playhead tick (integer). Used by the keyframe-diamond to
  // Lookup for the per-parameter animation block on a node. Returns
  // undefined when the parameter has no animation data yet.
  getAnimation?: (
    nodeId: string,
    paramName: string
  ) => KeyframeAnimationBlock | undefined;
  // Writes the animation block back. Pass `undefined` to delete the
  // entry entirely. Used for diamond clicks, right-click "disable", and
  // visibility-eye toggles (visibility folds in via this prop).
  onAnimationChange?: (
    nodeId: string,
    paramName: string,
    next: KeyframeAnimationBlock | undefined
  ) => void;
  // Move the playhead to an absolute tick. Wired to the keyframe-diamond
  // carets that jump to the prev/next keyframe on the parameter.
  onSeekTick?: (tick: number) => void;
  // Rename a node's display label. Surfaced for group shells (the name
  // feeds breadcrumbs and, later, the Layers editor).
  onRenameNode?: (nodeId: string, name: string) => void;
  // Group boundary socket editing — shown when a Group Input / Group
  // Output node is selected. Edge rewiring happens in graph-ops.
  onRenameGroupSocket?: (
    nodeId: string,
    oldName: string,
    newName: string
  ) => void;
  onRemoveGroupSocket?: (nodeId: string, name: string) => void;
  // Move a group boundary socket to another socket's position. Names,
  // not indices: the shell's input list filters reserved sockets so
  // display order isn't the stored array.
  onReorderGroupSockets?: (
    nodeId: string,
    fromName: string,
    toName: string
  ) => void;
  signedIn?: boolean;
  // Current user id (or null when signed out). Lets the load grid
  // flag public projects authored by the viewer as "you".
  currentUserId?: string | null;
  // Clicking a project thumbnail triggers load in the parent.
  onLoadProject?: (id: string) => void;
  // Opening a recent local .toolbox by path (desktop Local tab).
  onLoadLocal?: (path: string) => void;
  // Bumped by the parent after save/delete so LoadGrid refetches.
  loadRefreshKey?: number;
  // Active project id — needed by AI nodes (Image Generate) that
  // scope their per-(user,project,node) Supabase session row by it.
  projectId?: string | null;
  // Edge list — the Image Generate panel filters these to find its
  // connected ref_a/b/c inputs. Cheap pass-through; no per-node
  // pre-computation in EffectsApp.
  edges?: Edge[];
  // Read the upstream node's primary IMAGE output as a PNG Blob.
  // The Image Generate panel uses this at send-time to package its
  // ref inputs as input_image attachments for OpenAI.
  getRefImageBlob?: (sourceNodeId: string) => Promise<Blob | null>;
  // Deterministic offline frame-stepper — renders each requested frame
  // and hands back the named node's pixels. The Segment Anything panel
  // drives its per-frame bake through this.
  captureNodeFrames?: (
    sourceNodeId: string,
    frames: number[],
    onFrame: (frame: number, blob: Blob) => Promise<boolean | void>
  ) => Promise<void>;
  runTrackingSession?: (
    nodeId: string,
    dir: 1 | -1,
    n: number | "toEnd" | "toStart" | "regrab"
  ) => Promise<void>;
  cancelTrackingSession?: () => void;
  trackingBusy?: boolean;
  // Scene length in frames — convenience default for bake-range fields.
  sceneFrames?: number;
  // Live batch-render state for the Render Queue panel. Null when idle.
  // `nodeId` is the queue node running the batch (progress is ignored for
  // any other node); `activeItemId` is the row currently rendering (null
  // during the trailing zip step — every row reads as done);
  // `itemProgress` is the active row's 0..1 export progress, or null when
  // no fraction is known (indeterminate).
  queueRender?: {
    nodeId: string;
    activeItemId: string | null;
    itemProgress: number | null;
  } | null;
  // Select a node on the canvas (used by the Render Queue rows' settings
  // button to jump to the wired Output node's params).
  onSelectNode?: (nodeId: string) => void;
  // The last "Export for React Native Skia" attempt (EffectsApp) — listed
  // under the export button while its node is selected.
  skiaExportReport?: SkiaExportReport | null;
}

// Panel width (px) below which one-line param rows split into two lines.
// A single-line row spends ~300px on fixed furniture (90px label, eye,
// number field, keyframe diamond + carets, expose/control toggles), so
// under this width the slider track is squeezed to a few dozen pixels and
// dropdown labels ellipsis away to nothing. Two lines gives the control
// the full row width back.
const NARROW_PANEL_PX = 380;

// True when the panel is narrower than NARROW_PANEL_PX. Provided by
// ParamPanelShell so each ParamRow can pick its layout without running its
// own ResizeObserver.
const NarrowPanelContext = createContext(false);

// Fuzzy filter behind the params search field. A param matches on its label,
// its raw name (so `feather_px` is reachable by typing the underscore name
// even when the label reads "Feather"), or its group id — typing a group name
// pulls up everything under it.
//
// Declaration order is preserved rather than sorting by score: the panel's
// order and grouping are a map the user already knows, and re-ranking rows
// under a filter makes a familiar panel unrecognizable. With a handful of
// survivors, ranking buys nothing anyway.
function filterParamsByQuery(
  params: readonly ParamDef[],
  query: string
): ParamDef[] {
  const direct = new Set<ParamDef>();
  // Groups whose HEADER matched — the header alone is just an enable toggle,
  // so a hit on it means the user wants the params it gates.
  const wholeGroups = new Set<string>();
  // Groups with a surviving child — their header comes along for context, so
  // the match keeps its enable toggle and its indent.
  const groupsWithHit = new Set<string>();
  for (const p of params) {
    const fields = [
      { text: p.label ?? p.name, weight: 1 },
      { text: p.name, weight: 0.7 },
    ];
    if (p.group) fields.push({ text: p.group, weight: 0.5 });
    if (fuzzyScoreFields(query, fields) === null) continue;
    direct.add(p);
    if (!p.group) continue;
    if (p.groupHeader) wholeGroups.add(p.group);
    else groupsWithHit.add(p.group);
  }
  return params.filter((p) => {
    if (direct.has(p)) return true;
    if (!p.group) return false;
    return wholeGroups.has(p.group) || (!!p.groupHeader && groupsWithHit.has(p.group));
  });
}

// Scroll container for the whole panel — owns the single width measurement
// that drives the one-line / two-line row layout below.
function ParamPanelShell({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // clientWidth, not the observed border box: the panel's own 10px
    // padding is already excluded from what a row actually gets. No eager
    // first call — observe() delivers an initial observation itself.
    const ro = new ResizeObserver(() =>
      setNarrow(el.clientWidth < NARROW_PANEL_PX)
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <NarrowPanelContext.Provider value={narrow}>
      <div
        ref={ref}
        className="no-scrollbar"
        style={{
          height: "100%",
          width: "100%",
          overflowY: "auto",
          // Clip any sub-pixel horizontal overflow so a stray child can't
          // push the visible right edge inward and break the symmetry.
          overflowX: "hidden",
          padding: 10,
          boxSizing: "border-box",
          background: "var(--tb-n-0)",
          color: "var(--tb-n-16)",
          fontFamily: "var(--ui-font)",
          fontSize: 11,
        }}
      >
        {children}
      </div>
    </NarrowPanelContext.Provider>
  );
}

// Selection order for the multi-select stack: ids of the nodes React Flow
// flags `selected` in the current scope (hidden nodes belong to other
// scopes), earliest-selected first. Nodes still selected keep their slot;
// newly selected ones append in graph order, so a marquee lands in array
// order. Returns `prev` itself when nothing changed so the caller's state
// write is a no-op.
function reconcileSelectionOrder(
  prev: readonly string[],
  nodes: readonly Node<NodeDataPayload>[]
): readonly string[] {
  const now = new Set<string>();
  for (const n of nodes) if (n.selected && !n.hidden) now.add(n.id);
  const next = prev.filter((id) => now.has(id));
  const kept = new Set(next);
  for (const id of now) if (!kept.has(id)) next.push(id);
  if (next.length === prev.length && next.every((id, i) => id === prev[i])) {
    return prev;
  }
  return next;
}

// Memoized (export at the bottom); the memo removes the paused-interaction
// storms (canvas pointermove bumps, shell state). The clock-store
// subscription lives in NodeParamsBlock, so while PLAYING only the node
// blocks re-render per frame (keyframe diamonds track the playhead — the
// leaf-subscription follow-up fixes that).
//
// Multi-select: every node React Flow flags `selected` in the current scope
// gets its own NodeParamsBlock, stacked in the order the user selected them
// (reconcileSelectionOrder). `selectedId` — EffectsApp's primary selection —
// always leads, and is the whole stack for the programmatic selects (perf
// panel, render-queue jump) that set it without flagging the node.
function ParamPanel(props: Props) {
  const {
    nodes,
    selectedId,
    mode,
    canvasRes,
    onCanvasResChange,
    fps,
    onFpsChange,
    bpm,
    onBpmChange,
    liveLink,
    signedIn,
    currentUserId,
    onLoadProject,
    onLoadLocal,
    loadRefreshKey,
  } = props;

  // Selection order, adjusted during render (the same setState-in-render
  // pattern React documents for derived state): reconcile returns the
  // previous array itself when membership and order are unchanged, so the
  // write is a no-op except on a real selection change.
  const [selectionOrder, setSelectionOrder] = useState<readonly string[]>(
    []
  );
  const order = reconcileSelectionOrder(selectionOrder, nodes);
  if (order !== selectionOrder) setSelectionOrder(order);

  // Collapsed state for ParamDef groups (e.g. the Text node's per-character
  // animators), keyed `${nodeId}:${groupId}`. Default expanded; the header
  // caret toggles it. Purely UI — never touches stored params.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set()
  );
  const toggleGroup = useCallback(
    (key: string) =>
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    []
  );

  // Stack membership as ids. Referentially stable while the selection holds
  // (`order` is the state array itself when nothing changed), so handing it
  // to the memo'd blocks doesn't defeat the memo. Each block also reads it
  // to find its Option-linked-edit peers.
  const stackIds = useMemo<readonly string[]>(
    () =>
      !selectedId
        ? EMPTY_IDS
        : order.includes(selectedId)
        ? order
        : [selectedId, ...order],
    [order, selectedId]
  );
  const stack: Node<NodeDataPayload>[] = [];
  if (stackIds.length > 0) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const id of stackIds) {
      const n = byId.get(id);
      if (n) stack.push(n);
    }
  }
  const stacked = stack.length > 1;

  return (
    <ParamPanelShell>
      {mode === "project" ? (
        <ProjectSettings
          canvasRes={canvasRes}
          onCanvasResChange={onCanvasResChange}
          fps={fps}
          onFpsChange={onFpsChange}
          bpm={bpm}
          onBpmChange={onBpmChange}
          liveLink={liveLink}
        />
      ) : mode === "load" ? (
        <LoadGrid
          signedIn={!!signedIn}
          currentUserId={currentUserId ?? null}
          onLoad={(id) => onLoadProject?.(id)}
          onLoadLocal={onLoadLocal}
          refreshKey={loadRefreshKey}
        />
      ) : stack.length === 0 ? (
        <div style={{ color: "var(--tb-n-10)" }}>Select a node to edit parameters.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column" }}>
          {stack.map((node, i) => (
            <div key={node.id} style={i > 0 ? STACK_DIVIDER_STYLE : undefined}>
              <NodeParamsBlock
                {...props}
                node={node}
                stacked={stacked}
                stackIds={stackIds}
                collapsedGroups={collapsedGroups}
                toggleGroup={toggleGroup}
              />
            </div>
          ))}
        </div>
      )}
    </ParamPanelShell>
  );
}

const EMPTY_IDS: readonly string[] = [];

// Param types an Option-linked edit never copies across nodes: authored on
// the canvas or produced by the node itself (a tracker's results, a paint
// layer's bitmap — which also bypasses undo), so a value from another node
// is meaningless there.
const LINK_EXCLUDED_TYPES = new Set<ParamDef["type"]>([
  "paint",
  "spline_anchors",
  "track_data",
]);
// One other stacked node, pre-indexed for the per-row peer lookup.
interface LinkPeer {
  id: string;
  params: Map<string, ParamDef>;
  exposed: Set<string>;
}
const EMPTY_PEERS: readonly LinkPeer[] = [];

// Rule between stacked node blocks (multi-select).
const STACK_DIVIDER_STYLE: React.CSSProperties = {
  borderTop: "1px solid var(--tb-n-7)",
  marginTop: 14,
  paddingTop: 12,
};

// Node types whose block is a bespoke panel rather than the generic
// name-field + param-rows section. In a multi-select stack they get a
// caption with the node's name, since nothing else in the block says which
// node it belongs to (the generic section's header IS the name).
const CUSTOM_PANEL_TYPES = new Set<string>([
  "image-generate",
  "bg-remove",
  "segment-anything",
  "depth-anything",
  "datamosh",
  "color-correction",
  "rgb-curves",
  "autolayout",
  "render-queue",
  GROUP_INPUT_TYPE,
  GROUP_OUTPUT_TYPE,
]);
// Panels laid out as `height: 100%` of the shell (a flex column that fills
// the scroll box). In a stack there is no definite height to fill, so they
// get a fixed-height box; alone they own the shell as before.
const FULL_HEIGHT_PANEL_TYPES = new Set<string>(["image-generate", "rgb-curves"]);
const STACKED_FULL_HEIGHT_PX = 420;

type NodeParamsBlockProps = Props & {
  node: Node<NodeDataPayload>;
  // True when the block is one of several (multi-select) — adds the
  // caption / fixed-height treatment above.
  stacked: boolean;
  // Every node in the stack, this one included — the pool an Option-linked
  // edit fans out to (see linkPeers in the block).
  stackIds: readonly string[];
  // Group collapse state lives on the panel (keyed `${nodeId}:${groupId}`)
  // so it survives re-selecting a node; blocks are keyed by node id and
  // would lose it on remount.
  collapsedGroups: Set<string>;
  toggleGroup: (key: string) => void;
};

// One node's parameters — everything the panel shows for a single selected
// node. Keyed by node id at the call site, so per-node UI state (the search
// box) starts fresh on every node switch.
const NodeParamsBlock = memo(function NodeParamsBlock({
  node,
  stacked,
  stackIds,
  collapsedGroups,
  toggleGroup,
  nodes,
  canvasRes,
  fps,
  onParamChange,
  onConvertToEditable,
  onToggleParamExposed,
  onToggleParamControl,
  onToggleNodeControlGizmo,
  onExportApp,
  onParamRangeChange,
  onToggleParamLink,
  isParamDriven,
  getAnimation,
  onAnimationChange,
  onSeekTick,
  onRenameNode,
  onRenameGroupSocket,
  onRemoveGroupSocket,
  onReorderGroupSockets,
  signedIn,
  projectId,
  edges,
  getRefImageBlob,
  captureNodeFrames,
  runTrackingSession,
  cancelTrackingSession,
  trackingBusy,
  sceneFrames,
  queueRender,
  onSelectNode,
  skiaExportReport,
}: NodeParamsBlockProps) {

  // Clock read from the playback store (clock-store spec, step 3): drives
  // keyframe diamonds + animated readouts. Still a whole-panel re-render
  // per frame while playing — pushing this into the diamond/readout
  // leaves is the follow-up optimization.
  const currentTick = useClock((s) => s.tick);
  // `selected` keeps the body's original name: this block was the panel's
  // single-node render path before multi-select stacked it per node.
  const selected = node;
  const def = getNodeDef(selected.data.defType);

  // Is anything wired into the Output node's optional `spline` tap? Wired ⇒
  // the panel reveals the SVG styling rows and the "Export SVG →" action;
  // both are dead weight without a spline to write, and the export panel is
  // long enough already. Same gate as the on-node SVG button in
  // EffectNode.tsx.
  const outputSplineWired =
    def?.type === "output" &&
    (edges ?? []).some(
      (e) => e.target === selected.id && e.targetHandle === "in:spline"
    );

  // Params search box (right half of the title bar). Purely a view filter —
  // it never touches stored params, and a hidden param keeps its value.
  const [paramQuery, setParamQuery] = useState("");

  // Which params the panel would show with no search active. Hoisted out of
  // the render block below so the title bar can decide whether the node has
  // enough rows to be worth a search field.
  const exposedSet = new Set(selected?.data.exposedParams ?? []);
  const controlSet = new Set(selected?.data.controlParams ?? []);

  // Option-linked editing (multi-select). An edit started with Option held
  // — see ParamRow's `linkedEdit` — also lands on every OTHER stacked node
  // whose def carries a param with the same name AND type: two nodes'
  // "Stroke width" rows are one knob to the user, whatever their values.
  // Name alone isn't enough (a `mode` enum vs a `mode` scalar), and a
  // def-hidden peer param is internal, not the same knob. Peers whose
  // param is wire-driven are skipped: the stored value is inert while the
  // wire is connected and their own row is read-only.
  const linkPeers = useMemo(() => {
    if (stackIds.length < 2) return EMPTY_PEERS;
    const peers: LinkPeer[] = [];
    for (const id of stackIds) {
      if (id === selected.id) continue;
      const n = nodes.find((x) => x.id === id);
      const pdef = n ? getNodeDef(n.data.defType) : undefined;
      if (!n || !pdef) continue;
      peers.push({
        id,
        params: new Map(pdef.params.map((q) => [q.name, q])),
        exposed: new Set(n.data.exposedParams ?? []),
      });
    }
    return peers;
  }, [stackIds, nodes, selected.id]);
  // Tags the linkable rows while Option is down. Subscribed only when
  // there is someone to link to, so a single-node panel never re-renders
  // for the Alt-drag / Alt-cut shortcuts on the graph.
  const optionHeld = useOptionHeld(usePanelWindow(), linkPeers.length > 0);
  const linkTargetsFor = (p: ParamDef): string[] => {
    if (linkPeers.length === 0 || LINK_EXCLUDED_TYPES.has(p.type)) return [];
    const out: string[] = [];
    for (const peer of linkPeers) {
      const q = peer.params.get(p.name);
      if (!q || q.type !== p.type || q.hidden) continue;
      // Only an exposed param can be driven — same gate the row uses.
      if (peer.exposed.has(p.name) && isParamDriven(peer.id, p.name)) continue;
      out.push(peer.id);
    }
    return out;
  };
  // onChange for a row with `targets` link peers. A plain edit is the old
  // single-node write. A linked one writes this node and every peer under
  // ONE coalesce key: with the per-node default keys the writes would
  // alternate and mint an undo entry per drag frame, whereas a shared key
  // keeps the first snapshot, so the whole gesture across N nodes is one
  // ⌘Z. A peer enum with a static option list that lacks the value is
  // skipped rather than handed a value its dropdown can't show.
  const linkedChange =
    (p: ParamDef, targets: readonly string[]) =>
    (v: unknown, linked?: boolean) => {
      if (!linked || targets.length === 0) {
        onParamChange(selected.id, p.name, v);
        return;
      }
      const key = `param-linked:${p.name}:${[selected.id, ...targets].join(",")}`;
      onParamChange(selected.id, p.name, v, key);
      for (const id of targets) {
        if (p.type === "enum" && typeof v === "string") {
          const opts = linkPeers.find((pp) => pp.id === id)?.params.get(p.name)
            ?.options;
          if (opts && !opts.includes(v)) continue;
        }
        onParamChange(id, p.name, v, key);
      }
    };
  const linkedEditFor = (
    targets: readonly string[]
  ): { targets: number; hint: boolean } | undefined =>
    targets.length > 0 ? { targets: targets.length, hint: optionHeld } : undefined;

  const visibleParams =
    def
      ? def.params.filter((p) => {
          if (p.hidden) return false;
          // Always show exposed/controlled params so the user can reach
          // them to un-toggle, even when `visibleIf` would otherwise hide.
          if (exposedSet.has(p.name)) return true;
          if (controlSet.has(p.name)) return true;
          // Same rule for per-stop ramp exposures/controls — their
          // virtual names embed the owning param's name.
          if (p.type === "color_ramp") {
            for (const s of exposedSet) {
              if (parseRampParamKey(s)?.paramName === p.name) return true;
            }
            for (const s of controlSet) {
              if (parseRampParamKey(s)?.paramName === p.name) return true;
            }
          }
          // …and per-layer merge controls (mlayer:<param>:<layerId>).
          if (p.type === "merge_layers") {
            for (const s of controlSet) {
              if (parseMergeLayerKey(s)?.paramName === p.name) return true;
            }
          }
          // Output-only: the SVG styling rows stay out of sight until
          // the `spline` tap is wired. Deliberately AFTER the
          // exposed/controlled escape hatches above, so unwiring the
          // spline can't strand an exposure the user has to un-toggle.
          if (
            def.type === "output" &&
            !outputSplineWired &&
            SVG_STYLE_PARAM_NAMES.has(p.name)
          ) {
            return false;
          }
          return (
            p.visibleIf?.(selected.data.params, {
              // Resolved socket types (polymorphic nodes store the
              // resolveInputs result) — lets a row key off what's wired,
              // e.g. Filter Points' Z rows on a points3d input.
              inputTypes: Object.fromEntries(
                selected.data.inputs.map((i) => [i.name, i.type as SocketType])
              ),
              // Which input sockets have an edge — for rows that swap on
              // a static optional socket being connected (Instance
              // Transform's weight rows vs its noise input).
              wired: Object.fromEntries(
                (edges ?? [])
                  .filter(
                    (e) =>
                      e.target === selected.id &&
                      e.targetHandle?.startsWith("in:")
                  )
                  .map((e) => [e.targetHandle!.slice(3), true])
              ),
            }) ?? true
          );
        })
      : [];
  const searchQuery = paramQuery.trim();
  const searching = searchQuery.length > 0;
  const matchedParams = searching
    ? filterParamsByQuery(visibleParams, searchQuery)
    : visibleParams;

  const body = (
      selected.data.defType === "image-generate" ? (
        // Custom split-view UI for the AI Image Generate node. This
        // node owns the entire param panel — the standard property
        // list is bypassed in favour of the chat / thumbnails layout.
        //
        // `key={selected.id}` forces a fresh component instance each
        // time the user switches between Image Generate nodes. Two
        // problems it solves:
        //   1. Stale session state: without a remount, the in-flight
        //      loadSession() for the previous node can race with the
        //      new node's load and clobber the displayed chat.
        //   2. Stray local state (the prompt textarea, the signed-
        //      URL cache, expanded settings popover) bleeds across
        //      nodes. With the key, each node gets its own.
        <ImageGeneratePanel
          key={selected.id}
          node={selected}
          projectId={projectId ?? null}
          signedIn={!!signedIn}
          edges={edges ?? []}
          onParamChange={onParamChange}
          getRefImageBlob={getRefImageBlob}
        />
      ) : selected.data.defType === "bg-remove" ? (
        // Custom BG-remove panel: Bake button + status + live edge
        // params (feather, threshold). RVM models also get an in/out
        // range driven by the same captureNodeFrames stepper as
        // Segment / Depth. Same key trick as Image Generate keeps
        // state isolated per node instance.
        <BgRemovePanel
          key={selected.id}
          node={selected}
          edges={edges ?? []}
          getRefImageBlob={getRefImageBlob}
          captureNodeFrames={captureNodeFrames}
          sceneFrames={sceneFrames}
          onParamChange={onParamChange}
        />
      ) : selected.data.defType === "segment-anything" ? (
        // Segment Anything: dots status + bake range + Bake / Free Bake.
        // Dots themselves are placed on the canvas (SegmentDotsOverlay).
        <SegmentPanel
          key={selected.id}
          node={selected}
          edges={edges ?? []}
          getRefImageBlob={getRefImageBlob}
          captureNodeFrames={captureNodeFrames}
          fps={fps}
          sceneFrames={sceneFrames}
          onParamChange={onParamChange}
        />
      ) : selected.data.defType === "depth-anything" ? (
        // Depth Anything: model picker + output toggle + Preview / bake
        // range + Bake / Free Bake. Same offline frame-stepper as Segment.
        <DepthAnythingPanel
          key={selected.id}
          node={selected}
          edges={edges ?? []}
          getRefImageBlob={getRefImageBlob}
          captureNodeFrames={captureNodeFrames}
          sceneFrames={sceneFrames}
          onParamChange={onParamChange}
        />
      ) : selected.data.defType === "datamosh" ? (
        // Datamosh: bake two input clips into the node, drag them to overlap on
        // a mini-timeline, tune the flow params, then Mosh-bake the result.
        // Same offline frame-stepper as Depth/Segment, driven on both the input
        // upstreams (clip bakes) and the node itself (the mosh build).
        <DatamoshPanel
          key={selected.id}
          node={selected}
          edges={edges ?? []}
          captureNodeFrames={captureNodeFrames}
          sceneFrames={sceneFrames}
          onParamChange={onParamChange}
        />
      ) : selected.data.defType === "color-correction" ? (
        // DaVinci-style primaries panel (4 color wheels), then the grade bar
        // fields as standard param rows — same slider / keyframe-diamond /
        // expose chrome as every other node, wired to the same plumbing the
        // generic renderRow uses.
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Section label="color correction · primaries">
            <ColorCorrectionPanel node={selected} onParamChange={onParamChange} />
          </Section>
          <Section label="grade">
            {CC_BAR_PARAM_NAMES.map((name) => {
              const p = def?.params.find((pp) => pp.name === name);
              if (!p) return null;
              const isExposed = exposedSet.has(name);
              const linkTargets = linkTargetsFor(p);
              return (
                <ParamRow
                  key={`${selected.id}:${name}`}
                  param={p}
                  value={selected.data.params[name]}
                  allParams={selected.data.params}
                  onChange={linkedChange(p, linkTargets)}
                  linkedEdit={linkedEditFor(linkTargets)}
                  exposed={isExposed}
                  exposable={paramSocketType(p.type) !== null}
                  driven={isExposed && isParamDriven(selected.id, name)}
                  controlled={controlSet.has(name)}
                  controlSupported
                  onToggleExposed={() => onToggleParamExposed(selected.id, name)}
                  onToggleControl={() => onToggleParamControl(selected.id, name)}
                  rangeOverride={selected.data.paramOverrides?.[name]}
                  onRangeChange={
                    onParamRangeChange
                      ? (next) => onParamRangeChange(selected.id, name, next)
                      : undefined
                  }
                  animation={getAnimation?.(selected.id, name)}
                  currentTick={currentTick}
                  onSeekTick={onSeekTick}
                  keyframable={isKeyframable(p.type)}
                  onAnimationChange={
                    onAnimationChange
                      ? (next) => onAnimationChange(selected.id, name, next)
                      : undefined
                  }
                />
              );
            })}
          </Section>
        </div>
      ) : selected.data.defType === "rgb-curves" ? (
        // Full-panel resize-aware tone-curve editor. `key` resets the
        // editor's local UI state (active channel, selection) per node.
        <RgbCurvesPanel
          key={selected.id}
          node={selected}
          onParamChange={onParamChange}
        />
      ) : selected.data.defType === "autolayout" ? (
        // Figma-style auto-layout panel: direction icons, 3×3 alignment
        // grid, inline W/H sizing, gap/padding, fill, the per-item list,
        // and a collapsible canvas-placement block. Keyframable scalars
        // keep their diamonds.
        <AutoLayoutPanel
          key={selected.id}
          node={selected}
          onParamChange={onParamChange}
          currentTick={currentTick}
          getAnimation={getAnimation}
          onAnimationChange={onAnimationChange}
          onSeekTick={onSeekTick}
        />
      ) : selected.data.defType === "render-queue" ? (
        // Batch-render organizer: a reorderable list of the wired Output
        // nodes with inline filename / frame editing and a delivery picker.
        <RenderQueuePanel
          key={selected.id}
          node={selected}
          nodes={nodes}
          edges={edges ?? []}
          onParamChange={onParamChange}
          queueRender={queueRender ?? null}
          onSelectNode={onSelectNode}
        />
      ) : selected.data.defType === GROUP_INPUT_TYPE ||
        selected.data.defType === GROUP_OUTPUT_TYPE ? (
        // Boundary-node socket editor: rename / remove the group's
        // interface sockets. New sockets are added by wiring into the
        // dashed virtual port on the node itself.
        // Fixed boundaries (layer interiors) render read-only — their
        // interface is part of the layer contract. A Layer Output (a fixed
        // group-output) additionally gets its own export settings below.
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <GroupSocketsPanel
            key={selected.id}
            node={selected}
            isInput={selected.data.defType === GROUP_INPUT_TYPE}
            onRename={
              onRenameGroupSocket && !isFixedBoundary(selected.data.params)
                ? (o, n) => onRenameGroupSocket(selected.id, o, n)
                : undefined
            }
            onRemove={
              onRemoveGroupSocket && !isFixedBoundary(selected.data.params)
                ? (n) => onRemoveGroupSocket(selected.id, n)
                : undefined
            }
            onReorder={
              onReorderGroupSockets && !isFixedBoundary(selected.data.params)
                ? (from, to) => onReorderGroupSockets(selected.id, from, to)
                : undefined
            }
          />
          {selected.data.defType === GROUP_OUTPUT_TYPE &&
            isFixedBoundary(selected.data.params) && (
              <LayerOutputExportSettings
                node={selected}
                edges={edges ?? []}
                onParamChange={onParamChange}
                canvasRes={canvasRes}
                fps={fps}
              />
            )}
        </div>
      ) : def ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {(def.type === GROUP_TYPE || def.type === LAYER_TYPE) &&
            onRenameNode && (
              <Section label={def.type === LAYER_TYPE ? "layer" : "group"}>
                <NodeNameField
                  key={selected.id}
                  name={selected.data.name}
                  onCommit={(v) => onRenameNode(selected.id, v)}
                  title={def.type === LAYER_TYPE ? "Layer name" : "Group name"}
                />
              </Section>
            )}
          {def.type === LAYER_TYPE && (
            <LayerTargetSection
              layer={selected}
              nodes={nodes}
              onParamChange={onParamChange}
            />
          )}
          {(def.type === GROUP_TYPE || def.type === LAYER_TYPE) &&
            (() => {
              // The group/layer's interface, viewed from the shell — a
              // clean parameters list. Editing the interface (rename /
              // remove / add) happens on the interior Group/Layer Input /
              // Output nodes; here a socket renders as a widget when it
              // feeds an interior `in:param:` OR a widget-typed `in:`
              // (scalar/vec4/color — GLSL channels included). Widget
              // values live on the shell (`params.inputValues[name]`);
              // flatten substitutes them as the unwired default. When the
              // shell socket is wired from outside, the wire wins and the
              // widget reads as driven — same rule as exposed params. For
              // layers, the reserved fixed-interface sockets (stack /
              // content / backdrop / audio) are filtered out so only
              // user-minted inputs show, and the output-socket editor is
              // hidden (the layer's output interface is a fixed contract,
              // not user-editable).
              const groupInput = nodes.find(
                (n) =>
                  n.data.parentId === selected.id &&
                  n.data.defType === GROUP_INPUT_TYPE
              );
              const groupOutput = nodes.find(
                (n) =>
                  n.data.parentId === selected.id &&
                  n.data.defType === GROUP_OUTPUT_TYPE
              );
              const allEdges = edges ?? [];
              // Reserved fixed-interface sockets are empty for a plain
              // group and backdrop/etc. for a layer — filtering them keeps
              // the layer contract out of the editable-param list while
              // leaving group behavior unchanged. Same filter as
              // resolvePromotedParams.
              const reserved = new Set(
                groupInput ? readReservedSockets(groupInput.data.params) : []
              );
              const inputSockets = groupInput
                ? readBoundarySockets(groupInput.data.params).filter(
                    (s) => !reserved.has(s.name)
                  )
                : [];
              const shellControls = listGroupShellControls(
                selected,
                nodes,
                allEdges
              );
              const controlByName = new Map(
                shellControls.map((c) => [c.socketName, c])
              );
              return (
                <>
                  {groupInput && (
                    <Section
                      label={def.type === LAYER_TYPE ? "layer inputs" : "group inputs"}
                    >
                      {inputSockets.length === 0 ? (
                        <div style={{ color: "var(--tb-n-10)" }}>(no sockets yet)</div>
                      ) : (
                        <ReorderableSocketRows
                          sockets={inputSockets}
                          reserved={reserved}
                          onReorder={
                            onReorderGroupSockets &&
                            groupInput &&
                            !isFixedBoundary(groupInput.data.params)
                              ? (from, to) =>
                                  onReorderGroupSockets(groupInput.id, from, to)
                              : undefined
                          }
                          renderRow={(s) => {
                            const ctrl = controlByName.get(s.name);
                            const wired = allEdges.some(
                              (e) =>
                                e.target === selected.id &&
                                e.targetHandle === `in:${s.name}`
                            );
                            if (ctrl) {
                              const consumerNode = nodes.find(
                                (n) => n.id === ctrl.consumerNodeId
                              );
                              const stored = readInputValues(
                                selected.data.params
                              );
                              const paramConsumers = allEdges.filter(
                                (e) =>
                                  e.source === groupInput.id &&
                                  e.sourceHandle === `out:aux:${s.name}` &&
                                  e.targetHandle?.startsWith("in:param:")
                              );
                              const consumerParamName = (handle: string) =>
                                handle.slice("in:param:".length);
                              return (
                                <ParamRow
                                  param={ctrl.controlDef}
                                  value={ctrl.value}
                                  allParams={consumerNode?.data.params ?? {}}
                                  onChange={(v) => {
                                    onParamChange(
                                      selected.id,
                                      "inputValues",
                                      { ...stored, [s.name]: v },
                                      `param:${selected.id}:inputValues:${s.name}`
                                    );
                                    for (const c of paramConsumers) {
                                      const pname = consumerParamName(
                                        c.targetHandle!
                                      );
                                      const deep = nodes.find(
                                        (n) => n.id === c.target
                                      );
                                      const anim = deep?.data.animation?.[pname];
                                      if (anim?.animated) {
                                        onParamChange(c.target, pname, v);
                                      }
                                    }
                                  }}
                                  driven={wired}
                                  rangeOverride={
                                    ctrl.rangeOverride ??
                                    (ctrl.consumerParam
                                      ? consumerNode?.data.paramOverrides?.[
                                          ctrl.consumerParam
                                        ]
                                      : undefined)
                                  }
                                  onRangeChange={
                                    onParamRangeChange && ctrl.consumerParam
                                      ? (next) => {
                                          for (const c of paramConsumers) {
                                            onParamRangeChange(
                                              c.target,
                                              consumerParamName(
                                                c.targetHandle!
                                              ),
                                              next
                                            );
                                          }
                                        }
                                      : undefined
                                  }
                                  keyframable={
                                    !!ctrl.consumerParam &&
                                    isKeyframable(ctrl.controlDef.type)
                                  }
                                  animation={
                                    ctrl.consumerParam
                                      ? getAnimation?.(
                                          ctrl.consumerNodeId,
                                          ctrl.consumerParam
                                        )
                                      : undefined
                                  }
                                  currentTick={currentTick}
                                  onSeekTick={onSeekTick}
                                  onAnimationChange={
                                    onAnimationChange && ctrl.consumerParam
                                      ? (next) =>
                                          onAnimationChange(
                                            ctrl.consumerNodeId,
                                            ctrl.consumerParam!,
                                            next
                                          )
                                      : undefined
                                  }
                                />
                              );
                            }
                            return <GroupSocketRow spec={s} />;
                          }}
                        />
                      )}
                      <div style={{ color: "var(--tb-n-10)", fontSize: 10 }}>
                        Wire into the dashed “new socket” port on{" "}
                        {def.type === LAYER_TYPE ? "Layer Input" : "Group Input"}{" "}
                        to add one.
                      </div>
                    </Section>
                  )}
                  {def.type === GROUP_TYPE && groupOutput && (
                    <GroupSocketsPanel
                      key={groupOutput.id}
                      node={groupOutput}
                      isInput={false}
                      onReorder={
                        onReorderGroupSockets &&
                        !isFixedBoundary(groupOutput.data.params)
                          ? (from, to) =>
                              onReorderGroupSockets(groupOutput.id, from, to)
                          : undefined
                      }
                    />
                  )}
                </>
              );
            })()}
          {isSkiaExportTarget(def.type, selected.data.params) && (
            <SkiaExportAction
              nodeId={selected.id}
              report={
                skiaExportReport?.nodeId === selected.id ? skiaExportReport : null
              }
            />
          )}
          {def.type === "output" && onExportApp && (
            <button
              onClick={() => onExportApp(selected.id)}
              style={{
                background: "var(--tb-a-blue-900)",
                border: "1px solid var(--tb-a-blue-700)",
                color: "var(--tb-a-blue-200)",
                fontFamily: "inherit",
                fontSize: 11,
                padding: "6px 10px",
                borderRadius: 4,
                cursor: "pointer",
                textAlign: "center",
                letterSpacing: 0.3,
              }}
              title="Bundle this graph into a self-contained, runnable web app"
            >
              Export App →
            </button>
          )}
          {/* After Effects package (091926_after-effects-handoff.md §5.4) —
              EffectsApp's effect-node-export listener opens ExportAeModal. */}
          {def.type === "output" && (
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent("effect-node-export", {
                    detail: { id: selected.id, kind: "ae" },
                  })
                )
              }
              style={{
                background: "transparent",
                border: "1px solid var(--tb-n-9)",
                color: "var(--tb-n-16)",
                fontFamily: "inherit",
                fontSize: 11,
                padding: "6px 10px",
                borderRadius: 4,
                cursor: "pointer",
                textAlign: "center",
                letterSpacing: 0.3,
              }}
              title="Export an After Effects package: editable shape layers, masks and keyframes, with baked footage where AE has no equivalent"
            >
              Export to After Effects →
            </button>
          )}
          {/* Output's vector product: the same action as the node's on-canvas
              "SVG" button, surfaced next to the styling rows it uses. Only
              once the `spline` tap is wired — see outputSplineWired. */}
          {outputSplineWired && (
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent("effect-node-export", {
                    detail: { id: selected.id, kind: "svg" },
                  })
                )
              }
              style={{
                background: "var(--tb-a-blue-900)",
                border: "1px solid var(--tb-a-blue-700)",
                color: "var(--tb-a-blue-200)",
                fontFamily: "inherit",
                fontSize: 11,
                padding: "6px 10px",
                borderRadius: 4,
                cursor: "pointer",
                textAlign: "center",
                letterSpacing: 0.3,
              }}
              title={
                selected.data.params?.exportMode === "sequence"
                  ? "Save the spline wired into this Output as one .svg per frame over the export frame range (same range, fps and delivery as the image sequence)"
                  : "Save the spline wired into this Output at the current playhead as a standalone .svg (set export mode to Sequence for one .svg per frame)"
              }
            >
              {selected.data.params?.exportMode === "sequence"
                ? "Export SVG sequence →"
                : "Export SVG →"}
            </button>
          )}
          {def.type === "scene-render" && (
            <button
              onClick={() => {
                import("./scene-glb-export").then((m) =>
                  m.exportSceneGLB(selected.id)
                );
              }}
              style={{
                background: "var(--tb-a-blue-900)",
                border: "1px solid var(--tb-a-blue-700)",
                color: "var(--tb-a-blue-200)",
                fontFamily: "inherit",
                fontSize: 11,
                padding: "6px 10px",
                borderRadius: 4,
                cursor: "pointer",
                textAlign: "center",
                letterSpacing: 0.3,
              }}
              title="Export the 3D scene contents (meshes, materials, lights) as a GLB file"
            >
              Export GLB →
            </button>
          )}
          {def.type === "svg-export" && (
            <button
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent("effect-node-export", {
                    detail: { id: selected.id, kind: "svg" },
                  })
                )
              }
              style={{
                background: "var(--tb-a-blue-900)",
                border: "1px solid var(--tb-a-blue-700)",
                color: "var(--tb-a-blue-200)",
                fontFamily: "inherit",
                fontSize: 11,
                padding: "6px 10px",
                borderRadius: 4,
                cursor: "pointer",
                textAlign: "center",
                letterSpacing: 0.3,
              }}
              title="Save the wired spline at the current playhead as a standalone .svg"
            >
              Export SVG →
            </button>
          )}
          {/* Wedge batch readout: this Output has Wedge nodes upstream, so
              its Export/Render runs the whole range once per variation. */}
          {selected.data.defType === "output" && (
            <OutputWedgeReadout
              nodes={nodes}
              edges={edges ?? []}
              outputId={selected.id}
            />
          )}
          {/* Group shells have no def params — their name + interface
              sections above are the whole panel. */}
          {def.type === "tracker-point" && (
            <Section label="tracker">
              <TrackerPanel
                node={selected}
                onParamChange={onParamChange}
                runTrackingSession={runTrackingSession}
                cancelTrackingSession={cancelTrackingSession}
                trackingBusy={trackingBusy}
                sceneFrames={sceneFrames}
                canvasRes={canvasRes}
              />
            </Section>
          )}
          {def.type !== GROUP_TYPE && (
          <Section
            // The section header IS the node's title, in an editable box:
            // committing renames this instance only (data.name), which the
            // node header / breadcrumbs / Layers editor all read back.
            // Group + layer shells already carry their own name field
            // above, so they keep a plain text header here.
            // The title bar is split: name on the left, params search on the
            // right. `stretch` keeps the two fields the same height without
            // either one hard-coding it.
            header={
              <div
                style={{ display: "flex", alignItems: "stretch", gap: 6 }}
              >
                <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                  {onRenameNode && def.type !== LAYER_TYPE ? (
                    <NodeNameField
                      key={selected.id}
                      name={selected.data.name}
                      onCommit={(v) => onRenameNode(selected.id, v)}
                      style={{
                        height: "100%",
                        fontSize: 12,
                        fontWeight: 600,
                        letterSpacing: 0.3,
                        padding: "5px 9px",
                        // Rounder than a plain field — echoes the node header
                        // chip this title mirrors.
                        borderRadius: 8,
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        color: "var(--tb-n-11)",
                        textTransform: "uppercase",
                        letterSpacing: 1,
                        fontSize: 10,
                        padding: "6px 2px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {selected.data.name}
                    </div>
                  )}
                </div>
                {/* Node-level Control toggle (091726_live-gizmos.md): the
                    node's on-canvas handles ship to the live link as a
                    visibility row + overlay. Same emerald glyph and states
                    as the per-param control toggle, sized to the title
                    bar. Only eligible nodes get it — see lib/live-gizmo. */}
                {onToggleNodeControlGizmo && liveGizmoKind(def.type) && (
                  <button
                    type="button"
                    onClick={() => onToggleNodeControlGizmo(selected.id)}
                    title={
                      selected.data.controlGizmo
                        ? "Remove this node's on-canvas handles from the live link"
                        : "Show this node's on-canvas handles in the live link (visitors get a visibility toggle)"
                    }
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      alignSelf: "stretch",
                      width: 28,
                      flexShrink: 0,
                      padding: 0,
                      boxSizing: "border-box",
                      background: selected.data.controlGizmo
                        ? "var(--tb-a-emerald-800)"
                        : "transparent",
                      border: "1px solid var(--tb-n-7)",
                      color: selected.data.controlGizmo
                        ? "var(--tb-a-emerald-200)"
                        : "var(--tb-n-11)",
                      // Matches the two fields it sits between.
                      borderRadius: 8,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    <ControlIcon size={12} />
                  </button>
                )}
                {/* Always present, even on a two-param node: a field that
                    comes and goes with the node you clicked is harder to
                    trust than one that's always in the same place. */}
                <ParamSearchField
                  key={selected.id}
                  value={paramQuery}
                  onChange={setParamQuery}
                />
              </div>
            }
          >
          {/* Linked instances (111526 §4): say up front that an edit here
              spreads, with the way out. */}
          {(() => {
            const linkId = linkIdOf(selected);
            if (!linkId) return null;
            const total = nodes.filter((n) => linkIdOf(n) === linkId).length;
            if (total < 2) return null;
            return (
              <div
                title={linkTooltip(total, selected.data.linkHere)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 4px 4px 8px",
                  marginBottom: 8,
                  borderRadius: 6,
                  border: "1px solid var(--tb-n-7)",
                  background: "var(--tb-n-2)",
                  color: "var(--tb-n-13)",
                  fontSize: 11,
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    color: "var(--tb-a-blue-300)",
                  }}
                >
                  <LinkGlyph size={11} />
                </span>
                <span style={{ flex: "1 1 auto", minWidth: 0 }}>
                  Linked · {total} instances
                </span>
                <button
                  type="button"
                  onClick={() => dispatchLinkAction(selected.id, "make-unique")}
                  title="Unlink this instance — its params stay, later edits stop spreading"
                  style={{
                    background: "transparent",
                    border: "1px solid var(--tb-n-8)",
                    borderRadius: 4,
                    color: "var(--tb-n-15)",
                    fontFamily: "inherit",
                    fontSize: 10,
                    padding: "2px 7px",
                    cursor: "pointer",
                  }}
                >
                  Make unique
                </button>
              </div>
            );
          })()}
          {(() => {
            const visible = matchedParams;
            if (visible.length === 0) {
              return (
                <div style={{ color: "var(--tb-n-10)" }}>
                  {searching ? `(no params match "${searchQuery}")` : "(no parameters)"}
                </div>
              );
            }
            // One param's row element — shared by standalone rows, group
            // headers, and grouped children.
            const renderRow = (p: ParamDef) => {
              // Attribute-name picker + invalid tint: the wired input's
              // channel names (attr-name-source singleton, same read the
              // on-node field uses) feed a datalist, and a verified-wrong
              // name renders the field in the error tint.
              let attrSuggestions: string[] | undefined;
              let attrInvalid = false;
              if (p.suggestAttrsFrom) {
                const info = readUpstreamAttrNames(
                  selected.id,
                  p.suggestAttrsFrom
                );
                const includeBuiltins = !!p.suggestAttrsIncludeBuiltins;
                const builtinFilter = p.suggestAttrsBuiltinFilter;
                const suggestions = attrNameSuggestions(
                  info,
                  includeBuiltins,
                  builtinFilter,
                  !!p.suggestAttrsVectors
                );
                if (suggestions.length > 0) attrSuggestions = suggestions;
                const current = selected.data.params[p.name];
                attrInvalid = isAttrNameInvalid(
                  typeof current === "string" ? current : "",
                  info,
                  !!p.suggestAttrsRequire,
                  includeBuiltins,
                  builtinFilter
                );
              }
              const exposable = paramSocketType(p.type) !== null;
              const isExposed = exposedSet.has(p.name);
              const isControlled = controlSet.has(p.name);
              const driven = isExposed && isParamDriven(selected.id, p.name);
              // Param types the live viewer / exported app can't render as a
              // control. The shared ParamControl renders every type except
              // paint and spline_anchors (both edited on-canvas), so only
              // those two dim the toggle. Mirrors UNSUPPORTED_CONTROL_TYPES
              // in export-manifest.ts.
              const controlSupported =
                p.type !== "paint" &&
                p.type !== "spline_anchors" &&
                p.type !== "brush_settings" &&
                p.type !== "track_data" &&
                p.type !== "slot_labels";
              const override = selected.data.paramOverrides?.[p.name];
              // Resolve chain-link UI state for this param. A param can
              // appear in at most one pair (linked pairs are exclusive
              // by construction at the def level).
              const pair = def.linkedPairs?.find(
                (lp) => lp.a === p.name || lp.b === p.name
              );
              const pairKey = pair ? `${pair.a}:${pair.b}` : null;
              const linkInfo = pair && pairKey
                ? {
                    pairKey,
                    isLinked: !!selected.data.linkedParams?.[pairKey],
                    partnerName: pair.a === p.name ? pair.b : pair.a,
                  }
                : undefined;
              const linkTargets = linkTargetsFor(p);
              return (
                <ParamRow
                  param={p}
                  value={selected.data.params[p.name]}
                  allParams={selected.data.params}
                  attrSuggestions={attrSuggestions}
                  attrInvalid={attrInvalid}
                  onChange={linkedChange(p, linkTargets)}
                  linkedEdit={linkedEditFor(linkTargets)}
                  exposed={isExposed}
                  exposable={exposable}
                  driven={driven}
                  controlled={isControlled}
                  controlSupported={controlSupported}
                  onToggleExposed={
                    exposable
                      ? () => onToggleParamExposed(selected.id, p.name)
                      : undefined
                  }
                  // Merge layers control per LAYER (the toggle sits on
                  // each layer card — `layerIo` below), so the param-level
                  // control button hides for the stack itself.
                  onToggleControl={
                    p.type === "merge_layers"
                      ? undefined
                      : () => onToggleParamControl(selected.id, p.name)
                  }
                  rangeOverride={override}
                  onRangeChange={
                    onParamRangeChange
                      ? (next) =>
                          onParamRangeChange(selected.id, p.name, next)
                      : undefined
                  }
                  linkInfo={linkInfo}
                  onToggleLink={
                    linkInfo && onToggleParamLink
                      ? () => onToggleParamLink(selected.id, linkInfo.pairKey)
                      : undefined
                  }
                  animation={getAnimation?.(selected.id, p.name)}
                  currentTick={currentTick}
                  onSeekTick={onSeekTick}
                  keyframable={isKeyframable(p.type)}
                  onAnimationChange={
                    onAnimationChange
                      ? (next) =>
                          onAnimationChange(selected.id, p.name, next)
                      : undefined
                  }
                  layerAnim={
                    (p.type === "merge_layers" ||
                      p.type === "gradient_points" ||
                      p.type === "color_ramp" ||
                      // Expression channels — ch:<name> tracks.
                      (p.type === "expr_inputs" && !!p.channelSync)) &&
                    getAnimation &&
                    onAnimationChange
                      ? {
                          currentTick: currentTick ?? 0,
                          get: (key) => getAnimation(selected.id, key),
                          set: (key, next) =>
                            onAnimationChange(selected.id, key, next),
                        }
                      : undefined
                  }
                  rampIo={
                    p.type === "color_ramp"
                      ? {
                          isExposed: (key) => exposedSet.has(key),
                          isDriven: (key) => isParamDriven(selected.id, key),
                          toggleExposed: (key) =>
                            onToggleParamExposed(selected.id, key),
                          isControlled: (key) => controlSet.has(key),
                          toggleControl: (key) =>
                            onToggleParamControl(selected.id, key),
                        }
                      : undefined
                  }
                  layerIo={
                    p.type === "merge_layers"
                      ? {
                          isControlled: (key) => controlSet.has(key),
                          toggleControl: (key) =>
                            onToggleParamControl(selected.id, key),
                        }
                      : undefined
                  }
                />
              );
            };

            // Fold params sharing a `group` id into a collapsible unit headed
            // by the `groupHeader` param (the rest indent under it). Ungrouped
            // params render inline, preserving declaration order.
            type Unit =
              | { kind: "row"; p: ParamDef }
              | { kind: "group"; id: string; header: ParamDef | null; children: ParamDef[] };
            const units: Unit[] = [];
            const gIndex = new Map<string, number>();
            for (const p of visible) {
              if (p.group) {
                let idx = gIndex.get(p.group);
                if (idx == null) {
                  units.push({ kind: "group", id: p.group, header: null, children: [] });
                  idx = units.length - 1;
                  gIndex.set(p.group, idx);
                }
                const g = units[idx] as Extract<Unit, { kind: "group" }>;
                if (p.groupHeader) g.header = p;
                else g.children.push(p);
              } else {
                units.push({ kind: "row", p });
              }
            }

            return units.map((u, ui) => {
              if (u.kind === "row") {
                return (
                  <StaggerItem key={`${selected.id}:${u.p.name}`} index={ui}>
                    {renderRow(u.p)}
                  </StaggerItem>
                );
              }
              const gkey = `${selected.id}:${u.id}`;
              // A search overrides the collapse state: a hit hidden inside a
              // collapsed group reads as "no results". The user's own
              // collapse choice is untouched and comes back when the box
              // clears.
              const collapsed = !searching && collapsedGroups.has(gkey);
              const hasChildren = u.children.length > 0;
              const header = u.header;
              const enabled = header
                ? selected.data.params[header.name] === true
                : false;
              const headerLabel = header ? header.label ?? header.name : u.id;
              return (
                <StaggerItem key={`g:${selected.id}:${u.id}`} index={ui}>
                  <div>
                    {header && (
                      <GroupHeader
                        label={headerLabel}
                        enabled={enabled}
                        onToggleEnabled={() =>
                          onParamChange(selected.id, header.name, !enabled)
                        }
                        hasChildren={hasChildren}
                        collapsed={collapsed}
                        onToggleCollapsed={() => toggleGroup(gkey)}
                      />
                    )}
                    {hasChildren && !collapsed && (
                      <div
                        style={{
                          marginLeft: 6,
                          paddingLeft: 9,
                          borderLeft: "1px solid var(--tb-n-7)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 7,
                          marginTop: 6,
                        }}
                      >
                        {u.children.map((c) => (
                          <div key={`${selected.id}:${c.name}`}>{renderRow(c)}</div>
                        ))}
                      </div>
                    )}
                  </div>
                </StaggerItem>
              );
            });
          })()}
          {/* Output: "what you actually get" for the current export preset —
              the container / codec after the tier's substitutions, the
              encoder that runs, what plays it, a size estimate and the traps
              the exporter would otherwise only log (lib/export-presets.ts). */}
          {def.type === "output" && (
            <ExportSummary
              params={selected.data.params}
              canvasRes={canvasRes}
              fps={fps}
            />
          )}
          {/* Spline Draw: keyframe the whole path shape. The spline param is
              hidden (authored on-canvas), so this row is rendered explicitly
              rather than via the visible-params loop above. */}
          {def.type === "spline-draw" && (
            <PathAnimationRow
              animation={getAnimation?.(selected.id, "spline")}
              storedValue={selected.data.params.spline}
              currentTick={currentTick ?? 0}
              onAnimationChange={
                onAnimationChange
                  ? (next) => onAnimationChange(selected.id, "spline", next)
                  : undefined
              }
              onSeekTick={onSeekTick}
            />
          )}
          {/* Paint: brush preset chips + the Brush Editor window. The brush
              blob param is hidden (edited via the editor window / on-canvas
              tools), so this block is the panel surface for it. `key` resets
              the open/preset state per node instance. */}
          {def.type === "paint" && (
            <PaintBrushSection
              key={selected.id}
              node={selected}
              onParamChange={onParamChange}
            />
          )}
          {/* SVG Source: convert the imported paths into an editable Spline
              Draw node (bakes the current transform + copies stroke/fill). */}
          {def.type === "svg-source" && onConvertToEditable && (
            <button
              type="button"
              onClick={() => onConvertToEditable(selected.id)}
              disabled={
                !(
                  (selected.data.params.file as { subpaths?: unknown[] } | null)
                    ?.subpaths?.length
                )
              }
              style={{
                marginTop: 8,
                width: "100%",
                padding: "7px 10px",
                background: "color-mix(in srgb, var(--tb-a-blue-500) 12%, transparent)",
                border: "1px solid var(--tb-a-blue-500)",
                color: "var(--tb-a-blue-200)",
                borderRadius: 5,
                cursor: "pointer",
                fontFamily: "inherit",
                fontSize: 12,
              }}
              title="Create an editable Spline Draw node from this SVG"
            >
              Convert Editable
            </button>
          )}
          {/* Keyer sample mode: the drawn color selection. Colors are
              sampled on-canvas (KeyerSampleOverlay); this row shows the
              set as swatches — click one to remove it, Clear resets. */}
          {def.type === "keyer" &&
            selected.data.params.mode === "sample" && (
              <KeyerSamplesRow
                value={selected.data.params.sample_colors}
                onChange={(next) =>
                  onParamChange(selected.id, "sample_colors", next)
                }
              />
            )}
          </Section>
          )}
        </div>
      ) : null
  );
  if (!stacked) return body;
  return (
    <div>
      {CUSTOM_PANEL_TYPES.has(selected.data.defType) && (
        <div
          style={{
            color: "var(--tb-n-11)",
            textTransform: "uppercase",
            letterSpacing: 1,
            fontSize: 10,
            marginBottom: 10,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {selected.data.name}
        </div>
      )}
      {FULL_HEIGHT_PANEL_TYPES.has(selected.data.defType) ? (
        <div style={{ height: STACKED_FULL_HEIGHT_PX }}>{body}</div>
      ) : (
        body
      )}
    </div>
  );
});


// Keyer sample-mode selection row: the sampled color set as removable
// swatches. Sampling itself happens on the canvas (KeyerSampleOverlay) —
// this row is the manager (inspect / prune / clear). Takes the raw param
// value and narrows here: inlining the Array.isArray ternary at the call
// site made the React Compiler skip ParamPanel ("existing memoization
// could not be preserved").
function KeyerSamplesRow({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (next: string[]) => void;
}) {
  const colors = Array.isArray(value)
    ? value.filter((c): c is string => typeof c === "string")
    : [];
  return (
    <div
      style={{
        padding: 8,
        background: "var(--tb-n-1)",
        border: "1px solid var(--tb-n-5)",
        borderRadius: 4,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <span style={{ color: "var(--tb-n-15)" }}>
          sampled colors ({colors.length})
        </span>
        {colors.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            style={{
              background: "none",
              border: "1px solid var(--tb-n-9)",
              color: "var(--tb-n-13)",
              borderRadius: 4,
              padding: "2px 8px",
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: 11,
            }}
            title="Remove all sampled colors"
          >
            clear
          </button>
        )}
      </div>
      {colors.length === 0 ? (
        <div style={{ color: "var(--tb-n-10)" }}>
          Drag across the canvas to sample the colors to key out.
        </div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {colors.map((c, i) => (
            <button
              key={`${c}:${i}`}
              type="button"
              onClick={() => onChange(colors.filter((_, j) => j !== i))}
              style={{
                width: 16,
                height: 16,
                borderRadius: 3,
                border: "1px solid color-mix(in srgb, var(--tb-lift) 25%, transparent)",
                background: c,
                cursor: "pointer",
                padding: 0,
              }}
              title={`${c} — click to remove`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// Exported for ProjectSettingsPopover — the gear chip in a Parameters
// panel's header shows this same panel as a floating popover.
export function ProjectSettings({
  canvasRes,
  onCanvasResChange,
  fps,
  onFpsChange,
  bpm,
  onBpmChange,
  liveLink,
}: {
  canvasRes: [number, number];
  onCanvasResChange: (res: [number, number]) => void;
  fps: number;
  onFpsChange: (fps: number) => void;
  bpm: number;
  onBpmChange: (bpm: number) => void;
  liveLink?: LiveLinkSettingsProps;
}) {
  const resKey = `${canvasRes[0]}×${canvasRes[1]}`;
  const isPreset = RES_PRESETS.some((r) => `${r.w}×${r.h}` === resKey);
  const aspect = useAspectLock(canvasRes, onCanvasResChange);

  // Same controls as the file-name dropdown's resolution row (res-controls)
  // — scrub-to-type fields, aspect-lock chain, preset select — laid out as
  // labelled inspector rows matching the param rows' label column.
  return (
    <Section label="project settings">
      <div
        style={{
          maxWidth: 440,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <SettingRow label="resolution">
          <ResField
            label="Width"
            value={canvasRes[0]}
            onGestureStart={aspect.snapRatio}
            onCommit={aspect.applyWidth}
          />
          <AspectLock locked={aspect.locked} onToggle={aspect.toggle} />
          <ResField
            label="Height"
            value={canvasRes[1]}
            onGestureStart={aspect.snapRatio}
            onCommit={aspect.applyHeight}
          />
          <Dropdown
            value={isPreset ? resKey : "__custom__"}
            options={[
              // Only offered as a readout of the current off-preset
              // size; picking it is a no-op below.
              ...(isPreset ? [] : [{ value: "__custom__", label: "custom" }]),
              ...RES_PRESETS.map((r) => ({
                value: `${r.w}×${r.h}`,
                label: r.label,
              })),
            ]}
            onChange={(v) => {
              if (v === "__custom__") return;
              const [w, h] = v.split("×").map(Number);
              onCanvasResChange([w, h]);
            }}
            title="Resolution preset"
            style={{
              flex: 1,
              minWidth: 0,
              height: 30,
              borderRadius: 10,
              padding: "0 10px",
              color: "var(--tb-n-16)",
            }}
          />
        </SettingRow>
        <SettingRow label="frame rate">
          <ResField
            label="Frame rate"
            value={fps}
            min={1}
            max={240}
            perPx={1}
            onCommit={onFpsChange}
          />
          <span style={{ color: "var(--tb-n-10)" }}>fps</span>
        </SettingRow>
        <SettingRow label="tempo">
          <ResField
            label="Tempo"
            value={bpm}
            min={20}
            max={999}
            perPx={1}
            onCommit={onBpmChange}
          />
          <span style={{ color: "var(--tb-n-10)" }}>bpm</span>
        </SettingRow>
        {liveLink && (
          // Top-aligned: the row grows (URL preview, Save / Cancel, an
          // error line) and the label should stay level with the toggle.
          <SettingRow label="live link" align="flex-start">
            <div style={{ flex: 1, minWidth: 0 }}>
              <LiveLinkSettings {...liveLink} />
            </div>
          </SettingRow>
        )}
      </div>
    </Section>
  );
}

// Labelled Project Settings row: fixed label column (same 90px as the
// param rows') with the control cluster beside it.
function SettingRow({
  label,
  children,
  align = "center",
}: {
  label: string;
  children: ReactNode;
  align?: "center" | "flex-start";
}) {
  return (
    <div style={{ display: "flex", alignItems: align, gap: 6 }}>
      <span
        style={{
          flex: "0 0 90px",
          color: "var(--tb-n-12)",
          // Level with the first line of a top-aligned multi-line control.
          paddingTop: align === "flex-start" ? 1 : 0,
        }}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function ResInput({
  value,
  onCommit,
  min = 16,
  max = 8192,
  width = 72,
  title,
  style,
}: {
  value: number;
  onCommit: (n: number) => void;
  min?: number;
  max?: number;
  width?: number;
  title?: string;
  style?: React.CSSProperties;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);
  const commit = () => {
    const p = evalNumExpr(draft); // plain numbers or math: "1920/2", "24*8"
    const n = p === null ? NaN : Math.round(p);
    if (!Number.isFinite(n) || n < min || n > max) {
      setDraft(String(value));
      return;
    }
    setDraft(String(n));
    if (n !== value) onCommit(n);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        else if (e.key === "Escape") {
          setDraft(String(value));
          (e.target as HTMLInputElement).blur();
        }
      }}
      title={title}
      style={{
        width,
        background: "var(--tb-n-0)",
        border: "1px solid var(--tb-n-7)",
        color: "var(--tb-n-16)",
        fontFamily: "inherit",
        fontSize: 11,
        padding: "2px 4px",
        ...style,
      }}
    />
  );
}

// Editable node display name — commit on blur / Enter, Escape reverts.
// Used for group shells and as the params section's title box; the name
// feeds the node header, breadcrumbs, and the Layers editor. Renaming is
// per-instance — it writes `data.name` on this node only.
function NodeNameField({
  name,
  onCommit,
  title = "Node name — renames this node only",
  style,
}: {
  name: string;
  onCommit: (name: string) => void;
  title?: string;
  style?: React.CSSProperties;
}) {
  const [draft, setDraft] = useState(name);
  // An external rename (undo, Layers editor, frame-label chip) has to win
  // over a stale draft from a previous mount of the same node.
  const [lastName, setLastName] = useState(name);
  if (name !== lastName) {
    setLastName(name);
    setDraft(name);
  }
  return (
    <input
      type="text"
      value={draft}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const v = draft.trim();
        if (v && v !== name) onCommit(v);
        else setDraft(name);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setDraft(name);
          (e.target as HTMLInputElement).blur();
        }
      }}
      title={title}
      style={{
        background: "var(--tb-n-0)",
        border: "1px solid var(--tb-n-7)",
        color: "var(--tb-n-16)",
        fontFamily: "inherit",
        fontSize: 11,
        padding: "4px 6px",
        borderRadius: 4,
        boxSizing: "border-box",
        width: "100%",
        ...style,
      }}
    />
  );
}

// Params search box — the right half of the panel's title bar. Filters the
// rows below as you type (fuzzy, see filterParamsByQuery); Escape clears,
// then blurs. Narrow panels give it less room so the node name, which is the
// thing you read to know where you are, keeps the majority of the bar.
function ParamSearchField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const narrow = useContext(NarrowPanelContext);
  const ref = useRef<HTMLInputElement | null>(null);
  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        flex: `0 1 ${narrow ? 108 : 148}px`,
        minWidth: 0,
      }}
    >
      <input
        ref={ref}
        type="text"
        value={value}
        spellCheck={false}
        placeholder="filter…"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Don't let Escape bubble out to the canvas (deselect) while
          // there's still a filter to clear.
          e.stopPropagation();
          if (value) onChange("");
          else ref.current?.blur();
        }}
        title="Filter parameters by name"
        style={{
          width: "100%",
          background: "var(--tb-n-0)",
          border: "1px solid var(--tb-n-7)",
          color: "var(--tb-n-16)",
          fontFamily: "inherit",
          fontSize: 11,
          // Room on the right for the clear button.
          padding: value ? "5px 20px 5px 8px" : "5px 8px",
          // Matches the name field it sits beside.
          borderRadius: 8,
          boxSizing: "border-box",
          minWidth: 0,
        }}
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            onChange("");
            ref.current?.focus();
          }}
          title="Clear filter"
          style={{
            position: "absolute",
            right: 4,
            top: "50%",
            transform: "translateY(-50%)",
            width: 14,
            height: 14,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "transparent",
            border: "none",
            borderRadius: 3,
            color: "var(--tb-n-11)",
            cursor: "pointer",
            fontFamily: "inherit",
            fontSize: 11,
            lineHeight: 1,
            padding: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

// One row of the boundary-socket editor: colored type dot, editable
// name (commit on blur / Enter), and a remove button that also drops
// the edges wired into the socket on both faces of the boundary.
function GroupSocketRow({
  spec,
  onRename,
  onRemove,
}: {
  spec: GroupSocketSpec;
  onRename?: (oldName: string, newName: string) => void;
  onRemove?: (name: string) => void;
}) {
  const [draft, setDraft] = useState(spec.name);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <span
        title={spec.type}
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          background: colorForSocket(spec.type),
          flexShrink: 0,
        }}
      />
      {onRename ? (
        <input
          type="text"
          value={draft}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const v = draft.trim();
            if (v && v !== spec.name) onRename(spec.name, v);
            else setDraft(spec.name);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setDraft(spec.name);
              (e.target as HTMLInputElement).blur();
            }
          }}
          title="Socket name"
          style={{
            flex: 1,
            minWidth: 0,
            background: "var(--tb-n-0)",
            border: "1px solid var(--tb-n-7)",
            color: "var(--tb-n-16)",
            fontFamily: "inherit",
            fontSize: 11,
            padding: "3px 6px",
            borderRadius: 4,
            boxSizing: "border-box",
          }}
        />
      ) : (
        // No rename here (the group shell's view) — names are edited on
        // the Group Input / Group Output nodes inside the group.
        <span
          style={{
            flex: 1,
            minWidth: 0,
            color: "var(--tb-n-13)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {spec.name}
        </span>
      )}
      {/* Type label only in the boundary-node editor view; the shell's
          read-only list keeps just dot + name (the dot still carries
          the type via color + tooltip). */}
      {onRename && (
        <span style={{ color: "var(--tb-n-10)", fontSize: 9, flexShrink: 0 }}>
          {spec.type}
        </span>
      )}
      {onRemove && (
        <button
          onClick={() => onRemove(spec.name)}
          title="Remove socket (disconnects its wires)"
          style={{
            background: "transparent",
            border: "1px solid var(--tb-n-9)",
            color: "var(--tb-n-12)",
            borderRadius: 4,
            width: 18,
            height: 18,
            lineHeight: "16px",
            fontSize: 11,
            padding: 0,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

// Six-dot grip for group-socket reorder, matching the merge-layer /
// auto-layout handle.
function SocketGripIcon() {
  return (
    <svg width={10} height={14} viewBox="0 0 10 14" fill="currentColor">
      {[3, 7].map((cx) =>
        [3, 7, 11].map((cy) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={1.1} />
        ))
      )}
    </svg>
  );
}

// Drag-to-reorder wrapper for a list of group sockets. The grip is the
// only draggable target so name inputs and param widgets stay usable.
// `onReorder` is by socket name so a filtered list (the group shell
// hides reserved sockets) still maps onto the stored array.
function ReorderableSocketRows({
  sockets,
  reserved,
  onReorder,
  renderRow,
}: {
  sockets: GroupSocketSpec[];
  reserved: Set<string>;
  onReorder?: (fromName: string, toName: string) => void;
  renderRow: (spec: GroupSocketSpec) => ReactNode;
}) {
  const [dragName, setDragName] = useState<string | null>(null);
  const [overName, setOverName] = useState<string | null>(null);
  const showHandles = !!onReorder && sockets.length > 1;

  if (!showHandles) {
    return (
      <>
        {sockets.map((s) => (
          <div key={s.name}>{renderRow(s)}</div>
        ))}
      </>
    );
  }

  return (
    <>
      {sockets.map((s) => {
        const canDrag = !reserved.has(s.name);
        const dropping = overName === s.name && dragName !== null && dragName !== s.name;
        return (
          <div
            key={s.name}
            onDragOver={(e) => {
              if (!dragName) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (overName !== s.name) setOverName(s.name);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragName && dragName !== s.name) onReorder?.(dragName, s.name);
              setDragName(null);
              setOverName(null);
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              borderRadius: 4,
              outline: dropping ? "1px solid var(--tb-n-10)" : undefined,
              opacity: dragName === s.name ? 0.45 : 1,
            }}
          >
            {canDrag ? (
              <span
                title="Drag to reorder"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", s.name);
                  setDragName(s.name);
                }}
                onDragEnd={() => {
                  setDragName(null);
                  setOverName(null);
                }}
                style={{
                  cursor: dragName === s.name ? "grabbing" : "grab",
                  color: "var(--tb-n-10)",
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  touchAction: "none",
                }}
              >
                <SocketGripIcon />
              </span>
            ) : (
              <span style={{ width: 10, flexShrink: 0 }} />
            )}
            <div style={{ flex: 1, minWidth: 0 }}>{renderRow(s)}</div>
          </div>
        );
      })}
    </>
  );
}

// Param-panel body for a selected Group Input / Group Output node.
// Lists the group's interface sockets on that side for rename / remove /
// reorder; adding happens on the canvas by wiring into the node's dashed
// virtual port.
function GroupSocketsPanel({
  node,
  isInput,
  onRename,
  onRemove,
  onReorder,
}: {
  node: Node<NodeDataPayload>;
  isInput: boolean;
  onRename?: (oldName: string, newName: string) => void;
  onRemove?: (name: string) => void;
  onReorder?: (fromName: string, toName: string) => void;
}) {
  // Outputs go through the resolver so a fixed (layer) boundary's
  // back-filled sockets are listed too — this panel must agree with the
  // handles the node actually renders.
  const sockets = isInput
    ? readBoundarySockets(node.data.params)
    : resolveOutputBoundarySockets(node.data.params);
  // Reserved sockets (a layer's `backdrop`) are part of the fixed
  // interface — shown read-only, no rename/remove/reorder-as-source.
  const reserved = new Set(readReservedSockets(node.data.params));
  return (
    <Section label={isInput ? "group inputs" : "group outputs"}>
      {sockets.length === 0 ? (
        <div style={{ color: "var(--tb-n-10)" }}>(no sockets yet)</div>
      ) : (
        <ReorderableSocketRows
          sockets={sockets}
          reserved={reserved}
          onReorder={onReorder}
          renderRow={(s) => (
            <GroupSocketRow
              spec={s}
              onRename={reserved.has(s.name) ? undefined : onRename}
              onRemove={reserved.has(s.name) ? undefined : onRemove}
            />
          )}
        />
      )}
      <div style={{ color: "var(--tb-n-10)", fontSize: 10 }}>
        Wire into the dashed “new socket” port on the node to add one.
      </div>
    </Section>
  );
}

// Export settings for a Layer Output (the fixed `group-output` inside a
// layer). It carries its own independent copy of the composition Output's
// export config on the node instance, so a layer can be rendered in a
// different form than the comp. We render the canonical EXPORT_PARAMS list
// as plain rows — export config isn't scene animation, so no keyframe /
// expose affordances. (EXPORT_PARAMS rather than the whole Output def:
// the SVG styling rows are appended there, and here they're gated on the
// layer's own spline tap instead — see below.) Values + visibleIf
// evaluate against defaults-merged params so a layer saved before this
// feature (missing keys) still renders a complete, correct panel; the
// first edit materializes the real key. See
// specdocs/archive/071526_layer-output-export-settings.md.
function LayerOutputExportSettings({
  node,
  edges,
  onParamChange,
  canvasRes,
  fps,
}: {
  node: Node<NodeDataPayload>;
  edges: Edge[];
  onParamChange: (nodeId: string, paramName: string, value: unknown) => void;
  canvasRes: [number, number];
  fps: number;
}) {
  // The layer's vector tap — the third fixed boundary socket. Wired ⇒ this
  // panel grows the SVG styling rows and an "Export SVG →" action, exactly
  // like the composition Output's. Same gate as the on-node SVG button.
  const splineWired = edges.some(
    (e) => e.target === node.id && e.targetHandle === "in:spline"
  );
  const params = splineWired
    ? [...EXPORT_PARAMS, ...SVG_STYLE_PARAMS]
    : EXPORT_PARAMS;
  // Defaults always cover the SVG rows: a layer created before the tap
  // existed has none of those keys stored, and an unset row must still
  // render its default rather than `undefined`.
  const defaults: Record<string, unknown> = {};
  for (const p of EXPORT_PARAMS) defaults[p.name] = p.default;
  for (const p of SVG_STYLE_PARAMS) defaults[p.name] = p.default;
  const merged = { ...defaults, ...node.data.params };
  // The preset row must show what the EXPORTER will use: a layer saved with
  // the raw encoder rows but no preset is Custom, not the default preset the
  // defaults-merge above would suggest (lib/export-presets.ts).
  merged.videoPreset = effectiveVideoPreset(node.data.params);
  const visible = params.filter(
    (p) => !p.hidden && (p.visibleIf?.(merged) ?? true)
  );
  return (
    <Section label="export · settings">
      {visible.map((p) => (
        <ParamRow
          key={p.name}
          param={p}
          value={merged[p.name]}
          allParams={merged}
          onChange={(v) => onParamChange(node.id, p.name, v)}
        />
      ))}
      <ExportSummary params={merged} canvasRes={canvasRes} fps={fps} />
      {splineWired && (
        <button
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("effect-node-export", {
                detail: { id: node.id, kind: "svg" },
              })
            )
          }
          style={{
            background: "var(--tb-a-blue-900)",
            border: "1px solid var(--tb-a-blue-700)",
            color: "var(--tb-a-blue-200)",
            fontFamily: "inherit",
            fontSize: 11,
            padding: "6px 10px",
            borderRadius: 4,
            cursor: "pointer",
            textAlign: "center",
            letterSpacing: 0.3,
          }}
          title={
            merged.exportMode === "sequence"
              ? "Save the spline wired into this Layer Output as one .svg per frame over the export frame range (same range, fps and delivery as the image sequence)"
              : "Save the spline wired into this Layer Output at the current playhead as a standalone .svg (set export mode to Sequence for one .svg per frame)"
          }
        >
          {merged.exportMode === "sequence"
            ? "Export SVG sequence →"
            : "Export SVG →"}
        </button>
      )}
    </Section>
  );
}

// "What you actually get" under the export rows (092126_export-presets-and-
// progress.md): the file the pipeline will really write for these settings
// — container, codec and chroma after the tier's substitutions, the encoder
// that runs, what plays it, a size estimate for the frame range — plus the
// warnings the exporter would otherwise only put in the log. Same
// describeVideoExport call exportVideo logs, so the panel and the log agree.
function ExportSummary({
  params,
  canvasRes,
  fps,
}: {
  params: Record<string, unknown>;
  canvasRes: [number, number];
  fps: number;
}) {
  if ((params.exportMode ?? "video") !== "video") return null;
  const settings = resolveVideoExportSettings(params);
  const preset = getVideoPreset(settings.preset);
  const [w, h] = resolveExportResolution(params, canvasRes, { even: true });
  const startFrame = Math.max(0, Math.round((params.startFrame as number) ?? 0));
  const endFrame =
    typeof params.endFrame === "number"
      ? Math.round(params.endFrame)
      : startFrame + ((params.videoFrames as number) ?? 240);
  const frames = Math.max(1, endFrame - startFrame);
  const exportFps =
    settings.tier === "fast"
      ? fps
      : Math.max(1, (params.videoFps as number) ?? fps);
  const plan = describeVideoExport(settings, {
    width: w,
    height: h,
    fps: exportFps,
    frames,
    nativeEncoder: platform.canEncodeNative,
  });
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "8px 10px",
        borderRadius: 4,
        background: "var(--tb-n-3)",
        border: "1px solid var(--tb-n-6)",
        color: "var(--tb-n-11)",
        fontSize: 11,
        lineHeight: 1.45,
      }}
    >
      <div
        style={{
          color: "var(--tb-n-10)",
          textTransform: "uppercase",
          letterSpacing: 1,
          fontSize: 9,
        }}
      >
        you get
      </div>
      {preset && <div style={{ color: "var(--tb-n-12)" }}>{preset.blurb}</div>}
      {plan.lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
      {plan.warnings.map((warning) => (
        <div key={warning} style={{ color: "var(--tb-a-amber-300, #f5c46b)" }}>
          ⚠ {warning}
        </div>
      ))}
    </div>
  );
}

// A layer shell's Skia target (101326_skia-target.md §3.1). The param is
// hidden from the generic list — it is neither keyframable nor wireable —
// and rendered here as a plain pill. Switching is non-destructive, so a
// Skia layer lists the nodes already inside that have no Skia version.
function LayerTargetSection({
  layer,
  nodes,
  onParamChange,
}: {
  layer: Node<NodeDataPayload>;
  nodes: Node<NodeDataPayload>[];
  onParamChange: Props["onParamChange"];
}) {
  const param = getNodeDef(LAYER_TYPE)?.params.find((p) => p.name === "target");
  const target = readLayerTarget(layer.data.params);
  const strays = useMemo(
    () =>
      target === "skia"
        ? nonSkiaLayerMembers(
            nodes.map((n) => ({
              id: n.id,
              defType: n.data.defType,
              parentId: n.data.parentId,
              params: n.data.params,
              name: n.data.name,
            }))
          ).filter((m) => m.layer.id === layer.id)
        : [],
    [nodes, layer.id, target]
  );
  if (!param) return null;
  return (
    <Section label="target">
      <ParamRow
        param={param}
        value={target}
        onChange={(v) => onParamChange(layer.id, "target", v)}
      />
      {target === "skia" && (
        <div style={{ color: "var(--tb-n-10)", fontSize: 10, lineHeight: 1.45 }}>
          Skia layer: the add-node menu offers only nodes with a React Native
          Skia version, and the layer exports with the button below.
          {strays.length > 0 && (
            <div style={{ color: "var(--tb-a-amber-400)", marginTop: 4 }}>
              {strays.length} node{strays.length === 1 ? "" : "s"} inside{" "}
              {strays.length === 1 ? "has" : "have"} no Skia version and won’t
              export:{" "}
              {strays
                .slice(0, 6)
                .map((m) => m.node.name || m.node.defType)
                .join(", ")}
              {strays.length > 6 ? ", …" : ""}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

// The export's timeline shape, remembered per browser (a convenience: the
// default is "worklet" when storage is unavailable).
const SKIA_ANIMATION_STORAGE_KEY = "toolbox.skiaExport.animation";
function readSkiaAnimation(): SkiaAnimationMode {
  try {
    const v = window.localStorage.getItem(SKIA_ANIMATION_STORAGE_KEY);
    return isSkiaAnimationMode(v) ? v : "worklet";
  } catch {
    return "worklet";
  }
}

// "Export for React Native Skia →" on SkSL Shader / Skia Canvas nodes and
// Skia layers, with the timeline shape (spec §3.5) picked above it.
// EffectsApp's effect-node-export listener runs the export and downloads
// the zip; its report (problems / warnings of the last attempt on this
// node) is listed underneath.
function SkiaExportAction({
  nodeId,
  report,
}: {
  nodeId: string;
  report: SkiaExportReport | null;
}) {
  const [animation, setAnimation] = useState<SkiaAnimationMode>(readSkiaAnimation);
  const mode = SKIA_ANIMATION_MODES.find((m) => m.id === animation) ?? SKIA_ANIMATION_MODES[0];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 10, color: "var(--tb-n-10)" }}>
        <span>Animation</span>
        <Dropdown
          value={animation}
          options={SKIA_ANIMATION_MODES.map((m) => ({ value: m.id, label: m.label }))}
          onChange={(v) => {
            if (!isSkiaAnimationMode(v)) return;
            setAnimation(v);
            try {
              window.localStorage.setItem(SKIA_ANIMATION_STORAGE_KEY, v);
            } catch {
              // storage blocked — the choice lasts for this panel only
            }
          }}
          title={mode.hint}
          style={{ flex: 1 }}
        />
      </div>
      <div style={{ fontSize: 10, lineHeight: 1.45, color: "var(--tb-n-10)" }}>{mode.hint}</div>
      <button
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent("effect-node-export", {
              detail: { id: nodeId, kind: "skia", animation },
            })
          )
        }
        style={{
          background: "var(--tb-a-blue-900)",
          border: "1px solid var(--tb-a-blue-700)",
          color: "var(--tb-a-blue-200)",
          fontFamily: "inherit",
          fontSize: 11,
          padding: "6px 10px",
          borderRadius: 4,
          cursor: "pointer",
          textAlign: "center",
          letterSpacing: 0.3,
        }}
        title="Download a React Native Skia + Reanimated bundle (zip): the SkSL program, its keyframes in the animation shape above, and a ready-to-use component"
      >
        Export for React Native Skia →
      </button>
      {report && (report.problems.length > 0 || report.warnings.length > 0 || report.ok) && (
        <div style={{ fontSize: 10, lineHeight: 1.45, display: "flex", flexDirection: "column", gap: 3 }}>
          {report.ok && (
            <div style={{ color: "var(--tb-a-emerald-400)" }}>
              Exported {report.files ?? 0} files
              {report.animation ? ` (${SKIA_ANIMATION_MODES.find((m) => m.id === report.animation)?.label ?? report.animation})` : ""}.
            </div>
          )}
          {report.problems.map((p, i) => (
            <div key={`p${i}`} style={{ color: "var(--tb-a-red-400)" }}>
              • {p}
            </div>
          ))}
          {report.warnings.map((w, i) => (
            <div key={`w${i}`} style={{ color: "var(--tb-a-amber-400)" }}>
              • {w}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Section({
  label,
  header,
  children,
}: {
  label?: string;
  // Replaces the uppercase text header entirely — used by the params
  // section, whose header is an editable node-name field.
  header?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      {header ?? (
        <div
          style={{
            color: "var(--tb-n-11)",
            textTransform: "uppercase",
            letterSpacing: 1,
            fontSize: 10,
          }}
        >
          {label}
        </div>
      )}
      {children}
    </div>
  );
}

// "Export renders N variations" pill for Output nodes with Wedge nodes
// upstream. Its own memo()'d component (not a useMemo in the panel body) so
// the flatten+BFS walk only re-runs when the graph arrays actually change —
// per-tick panel re-renders during playback skip it entirely. Renders
// nothing when there's no batch (resolveWedgeBatchInfo fast-paths to 1 for
// wedge-free graphs).
const OutputWedgeReadout = memo(function OutputWedgeReadout({
  nodes,
  edges,
  outputId,
}: {
  nodes: Node<NodeDataPayload>[];
  edges: Edge[];
  outputId: string;
}) {
  const count = resolveWedgeBatchInfo(nodes, edges, outputId).count;
  if (count <= 1) return null;
  return (
    <div
      style={{
        color: "var(--tb-t-navy-l-1)",
        background: "var(--tb-t-violet-d-2)",
        border: "1px solid var(--tb-t-violet-d-3)",
        borderRadius: 4,
        padding: "5px 8px",
        fontSize: 10,
        letterSpacing: 0.3,
      }}
      title="Wedge nodes upstream — Export renders every variation with iterated filenames ({i} / {wedge:Name} tokens in Filename; auto _{i:3} suffix otherwise)"
    >
      Export renders {count} wedge variations
    </div>
  );
});

// Shared rounded "Load X" button — blue stroke, dark-blue fill, hover lift.
function RenderQueuePanel({
  node,
  nodes,
  edges,
  onParamChange,
  queueRender,
  onSelectNode,
}: {
  node: Node<NodeDataPayload>;
  nodes: Node<NodeDataPayload>[];
  edges: Edge[];
  onParamChange: (nodeId: string, paramName: string, value: unknown) => void;
  queueRender: {
    nodeId: string;
    activeItemId: string | null;
    itemProgress: number | null;
  } | null;
  onSelectNode?: (nodeId: string) => void;
}) {
  const items = (node.data.params.items as RenderQueueItem[]) ?? [];
  const delivery = (node.data.params.delivery as string) ?? "sequential";
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const outputFor = (item: RenderQueueItem): Node<NodeDataPayload> | null => {
    const edge = edges.find(
      (e) => e.target === node.id && e.targetHandle === `in:item:${item.id}`
    );
    return edge ? nodes.find((n) => n.id === edge.source) ?? null : null;
  };

  // ×N wedge-variation badge per row: an Output with Wedge nodes upstream
  // renders once per variation, so its row delivers N files. Cheap when the
  // graph has no wedges (resolveWedgeBatchInfo fast-paths to 1).
  const wedgeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const item of (node.data.params.items as RenderQueueItem[]) ?? []) {
      const edge = edges.find(
        (e) => e.target === node.id && e.targetHandle === `in:item:${item.id}`
      );
      const outId = edge?.source;
      if (outId && !m.has(outId)) {
        m.set(outId, resolveWedgeBatchInfo(nodes, edges, outId).count);
      }
    }
    return m;
  }, [node.data.params.items, node.id, nodes, edges]);

  const setItems = (next: RenderQueueItem[]) =>
    onParamChange(node.id, "items", next);
  const patchItem = (id: string, patch: Partial<RenderQueueItem>) =>
    setItems(items.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= items.length) return;
    const next = items.slice();
    const [m] = next.splice(from, 1);
    next.splice(to, 0, m);
    setItems(next);
  };

  const run = () =>
    window.dispatchEvent(
      new CustomEvent("effect-node-export", {
        detail: { id: node.id, kind: "queue" },
      })
    );
  const addSlot = () =>
    window.dispatchEvent(
      new CustomEvent("effect-node-toggle", {
        detail: { id: node.id, kind: "queueAddItem" },
      })
    );

  const deliveryLabels: Record<string, string> = {
    sequential: "Sequential downloads",
    zip: "Single .zip",
    folder: "Save to folder…",
  };
  // Batch progress scoped to THIS queue node — another Render Queue
  // node's run must not light up our rows.
  const qr = queueRender && queueRender.nodeId === node.id ? queueRender : null;

  // Where each row sits in the running batch: rows before the active one
  // are done (full bar), the active row shows its own export progress (or
  // an indeterminate dim fill), rows after are pending. `activeItemId ===
  // null` while rendering means the trailing zip step — everything's done.
  const activeIdx = qr?.activeItemId
    ? items.findIndex((it) => it.id === qr.activeItemId)
    : -1;
  const rowFill = (i: number): number | "indeterminate" => {
    if (!qr) return 0;
    if (qr.activeItemId === null) return 1;
    if (activeIdx === -1) return 0;
    if (i < activeIdx) return 1;
    if (i > activeIdx) return 0;
    return qr.itemProgress ?? "indeterminate";
  };

  const textInput: React.CSSProperties = {
    flex: 1,
    minWidth: 0,
    background: "var(--tb-n-0)",
    border: "1px solid var(--tb-n-7)",
    color: "var(--tb-n-16)",
    fontFamily: "inherit",
    fontSize: 11,
    borderRadius: 3,
    padding: "3px 6px",
  };
  const numInput: React.CSSProperties = {
    width: 56,
    flexShrink: 0,
    background: "var(--tb-n-0)",
    border: "1px solid var(--tb-n-7)",
    color: "var(--tb-n-16)",
    fontFamily: "inherit",
    fontSize: 11,
    borderRadius: 3,
    padding: "3px 6px",
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        style={{
          display: "flex",
          gap: 6,
          alignItems: "center",
          position: "relative",
        }}
      >
        <button
          onClick={run}
          style={{
            flex: 1,
            background: "var(--tb-a-blue-900)",
            border: "1px solid var(--tb-a-blue-700)",
            color: "var(--tb-a-blue-200)",
            fontFamily: "inherit",
            fontSize: 11,
            padding: "6px 10px",
            borderRadius: 999,
            cursor: "pointer",
            letterSpacing: 0.3,
          }}
          title="Render every queued Output in order"
        >
          Render Queue ▶
        </button>
        <button
          onClick={() => setSettingsOpen((v) => !v)}
          title={`Delivery: ${deliveryLabels[delivery] ?? delivery}`}
          style={{
            width: 28,
            height: 28,
            background: "var(--tb-n-3)",
            border: "1px solid var(--tb-n-9)",
            color: "var(--tb-n-13)",
            borderRadius: 4,
            cursor: "pointer",
            fontSize: 13,
          }}
        >
          ⚙
        </button>
        {settingsOpen && (
          <div
            style={{
              position: "absolute",
              top: "100%",
              right: 0,
              marginTop: 4,
              background: "var(--tb-n-1)",
              border: "1px solid var(--tb-n-5)",
              borderRadius: 4,
              padding: 4,
              zIndex: 1000,
              display: "flex",
              flexDirection: "column",
              minWidth: 180,
              boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
            }}
          >
            <div
              style={{
                color: "var(--tb-n-10)",
                fontSize: 9,
                textTransform: "uppercase",
                letterSpacing: 1,
                padding: "6px 8px 2px",
              }}
            >
              delivery
            </div>
            {(["sequential", "zip", "folder"] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => {
                  onParamChange(node.id, "delivery", mode);
                  setSettingsOpen(false);
                }}
                style={menuItemStyle(delivery === mode)}
              >
                {deliveryLabels[mode]}
              </button>
            ))}
          </div>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {items.length === 0 && (
          <div style={{ color: "var(--tb-n-10)" }}>(no slots — use + on node)</div>
        )}
        {items.map((item, i) => {
          const out = outputFor(item);
          const p = out?.data.params ?? {};
          const filename = (p.filename as string) ?? "";
          const frames = (p.videoFrames as number) ?? 240;
          const fill = rowFill(i);
          return (
            <div
              key={item.id}
              onDragOver={(e) => {
                if (dragIndex === null) return;
                e.preventDefault();
                setOverIndex(i);
              }}
              onDrop={() => {
                if (dragIndex !== null) move(dragIndex, i);
                setDragIndex(null);
                setOverIndex(null);
              }}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                padding: 8,
                border: `1px solid ${
                  overIndex === i && dragIndex !== null && dragIndex !== i
                    ? "var(--tb-n-10)"
                    : "var(--tb-n-7)"
                }`,
                borderRadius: 4,
                background: dragIndex === i ? "var(--tb-n-7)" : "var(--tb-n-5)",
              }}
            >
              {/* Line 1: drag · index · progress bar · jump-to-node · remove */}
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span
                  title="Drag to reorder"
                  draggable
                  onDragStart={() => setDragIndex(i)}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setOverIndex(null);
                  }}
                  style={{ cursor: "grab", color: "var(--tb-n-10)", fontSize: 13 }}
                >
                  ⠿
                </span>
                <span
                  style={{ color: "var(--tb-n-11)", fontSize: 10, minWidth: 14 }}
                >
                  {i + 1}
                </span>
                {out ? (
                  <div
                    title={
                      qr
                        ? fill === "indeterminate"
                          ? "Rendering…"
                          : `${Math.round(fill * 100)}%`
                        : "Idle"
                    }
                    style={{
                      flex: 1,
                      height: 10,
                      borderRadius: 999,
                      background: "var(--tb-n-0)",
                      border: "1px solid var(--tb-n-7)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width:
                          fill === "indeterminate"
                            ? "100%"
                            : `${fill * 100}%`,
                        height: "100%",
                        background: "var(--tb-a-blue-600)",
                        opacity: fill === "indeterminate" ? 0.45 : 1,
                        transition: "width 200ms",
                      }}
                    />
                  </div>
                ) : (
                  <span
                    style={{
                      flex: 1,
                      color: "var(--tb-n-11)",
                      fontSize: 11,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    (wire an Output node)
                  </span>
                )}
                {out && (wedgeCounts.get(out.id) ?? 1) > 1 && (
                  <span
                    title={`${wedgeCounts.get(out.id)} wedge variations — this row renders ${wedgeCounts.get(out.id)} files`}
                    style={{
                      color: "var(--tb-t-navy-l-1)",
                      background: "var(--tb-t-violet-d-2)",
                      border: "1px solid var(--tb-t-violet-d-3)",
                      borderRadius: 999,
                      fontSize: 9,
                      padding: "1px 6px",
                      flexShrink: 0,
                    }}
                  >
                    ×{wedgeCounts.get(out.id)}
                  </span>
                )}
                {out && (
                  <button
                    onClick={() => onSelectNode?.(out.id)}
                    title="Open this Output node's settings"
                    style={{
                      background: "transparent",
                      border: "1px solid var(--tb-n-9)",
                      color: "var(--tb-n-13)",
                      fontSize: 11,
                      lineHeight: 1,
                      padding: "1px 5px",
                      borderRadius: 3,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    ⚙
                  </button>
                )}
                <button
                  onClick={() =>
                    setItems(items.filter((x) => x.id !== item.id))
                  }
                  title="Remove slot"
                  style={{
                    background: "transparent",
                    border: "1px solid var(--tb-n-9)",
                    color: "var(--tb-n-13)",
                    fontSize: 12,
                    lineHeight: 1,
                    padding: "1px 6px",
                    borderRadius: 3,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  ×
                </button>
              </div>
              {/* Line 2: every setting on one row — filename · type · frame(s) */}
              {out && (
                <div
                  style={{ display: "flex", gap: 6, alignItems: "center" }}
                >
                  <input
                    value={filename}
                    placeholder="filename (auto)"
                    title="Output filename"
                    onChange={(e) =>
                      onParamChange(out.id, "filename", e.target.value)
                    }
                    style={textInput}
                  />
                  <Dropdown
                    value={item.kind}
                    options={[
                      { value: "video", label: "Video" },
                      { value: "image", label: "Image" },
                    ]}
                    onChange={(v) =>
                      patchItem(item.id, {
                        kind: v as "image" | "video",
                      })
                    }
                    title="Render as a video or a single image"
                    style={{ width: 76, flexShrink: 0 }}
                  />
                  {item.kind === "video" ? (
                    <ResInput
                      value={frames}
                      min={1}
                      max={1e9}
                      title="Frame count"
                      onCommit={(n) => onParamChange(out.id, "videoFrames", n)}
                      style={numInput}
                    />
                  ) : (
                    <ResInput
                      value={item.frame}
                      min={0}
                      max={1e9}
                      title="Frame to render"
                      onCommit={(n) => patchItem(item.id, { frame: n })}
                      style={numInput}
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}
        <button
          onClick={addSlot}
          style={{
            background: "var(--tb-n-3)",
            border: "1px dashed var(--tb-n-9)",
            color: "var(--tb-n-13)",
            fontFamily: "inherit",
            fontSize: 11,
            padding: "5px 10px",
            borderRadius: 4,
            cursor: "pointer",
          }}
        >
          + Add slot
        </button>
      </div>
    </div>
  );
}

// Compact "match the project aspect ratio to this source" action, nested
// inside the image/video load controls. Carries the source's pixel dims on
// a window event; EffectsApp owns the canvasRes change (keeps the current
// longest side, swings only the aspect). Hidden until a clip is loaded.
function KeyframeCaret({
  dir,
  disabled,
  onClick,
  title,
}: {
  dir: "prev" | "next";
  disabled: boolean;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onClick();
      }}
      style={{
        background: "transparent",
        border: "none",
        padding: 0,
        margin: 0,
        width: 11,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.25 : 0.7,
        lineHeight: 0,
        color: "var(--tb-n-13)",
      }}
    >
      <svg width="7" height="10" viewBox="0 0 7 10" fill="none">
        <path
          d={dir === "prev" ? "M5 1 L1 5 L5 9" : "M2 1 L6 5 L2 9"}
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

// Dedicated "Path Animation" row for the Spline Draw node: keyframes the
// whole spline shape (anchors lerp between keyframed states). It's just a
// label + the standard keyframe diamond / carets — the path itself is
// authored on-canvas, so there's no inline control. The diamond captures the
// spline *as shown at the playhead* (the interpolated value when between
// keyframes) so inserting a keyframe never introduces a jump.
function PathAnimationRow({
  animation,
  storedValue,
  currentTick,
  onAnimationChange,
  onSeekTick,
}: {
  animation?: KeyframeAnimationBlock;
  storedValue: unknown;
  currentTick: number;
  onAnimationChange?: (next: KeyframeAnimationBlock | undefined) => void;
  onSeekTick?: (tick: number) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (!menuRef.current) return;
      const target = e.target as globalThis.Node | null;
      if (target && menuRef.current.contains(target)) return;
      setMenuOpen(false);
    };
    // Whichever window this panel is in — module `window` is always
    // the main one (080226_panel-popout-windows.md §3).
    const win = ownerWindow(menuRef.current);
    win.addEventListener("mousedown", onDocDown);
    return () => win.removeEventListener("mousedown", onDocDown);
  }, [menuOpen]);

  const animated = !!animation?.animated;
  const diamondState = diamondStateFor(animation, currentTick);
  const captureValue =
    animation && animation.animated && animation.keyframes.length > 0
      ? evaluateKeyframesAt(animation, "spline_anchors", currentTick) ??
        storedValue
      : storedValue;
  const kfTicks = animation?.keyframes?.map((k) => k.tick) ?? [];
  const prevKfTick = kfTicks
    .filter((t) => t < currentTick)
    .reduce<number | null>((m, t) => (m === null || t > m ? t : m), null);
  const nextKfTick = kfTicks
    .filter((t) => t > currentTick)
    .reduce<number | null>((m, t) => (m === null || t < m ? t : m), null);
  const showCarets = !!onSeekTick;

  const handleDiamondClick = () => {
    if (!onAnimationChange) return;
    if (!animation || !animation.animated) {
      onAnimationChange({
        animated: true,
        trackVisible: true,
        keyframes: [
          { tick: currentTick, value: captureValue, easingOut: "easeInOut" },
        ],
      });
      return;
    }
    if (findKeyframeAt(animation, currentTick)) {
      onAnimationChange(removeKeyframeAt(animation, currentTick));
    } else {
      onAnimationChange(
        upsertKeyframe(animation, currentTick, captureValue, "easeInOut")
      );
    }
  };

  const handleDisableEnable = () => {
    if (!onAnimationChange) return;
    if (!animation) {
      onAnimationChange({ animated: true, trackVisible: true, keyframes: [] });
    } else {
      onAnimationChange({ ...animation, animated: !animation.animated });
    }
    setMenuOpen(false);
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "3px 0",
      }}
    >
      <span style={{ color: "var(--tb-n-12)", flex: 1, minWidth: 0 }}>
        Path Animation
      </span>
      <div style={{ display: "inline-flex", alignItems: "center", gap: 1 }}>
        {showCarets && (
          <KeyframeCaret
            dir="prev"
            disabled={prevKfTick === null}
            onClick={() => prevKfTick !== null && onSeekTick?.(prevKfTick)}
            title={
              prevKfTick === null
                ? "No earlier keyframe"
                : "Jump to previous keyframe"
            }
          />
        )}
        <div style={{ position: "relative", display: "inline-flex" }}>
          <KeyframeDiamond
            state={diamondState}
            onClick={handleDiamondClick}
            onContextMenu={() => setMenuOpen((v) => !v)}
            title={
              diamondState === "empty"
                ? "Animate the path"
                : diamondState === "red"
                  ? "Remove keyframe at playhead"
                  : "Insert keyframe at playhead"
            }
          />
          {menuOpen && (
            <div
              ref={menuRef}
              style={{
                position: "absolute",
                top: "100%",
                right: 0,
                marginTop: 4,
                background: "var(--tb-n-1)",
                border: "1px solid var(--tb-n-5)",
                borderRadius: 4,
                padding: 4,
                zIndex: 1000,
                display: "flex",
                flexDirection: "column",
                minWidth: 160,
                boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
              }}
            >
              <button onClick={handleDisableEnable} style={menuItemStyle()}>
                {animated ? "Disable animation" : "Enable animation"}
              </button>
            </div>
          )}
        </div>
        {showCarets && (
          <KeyframeCaret
            dir="next"
            disabled={nextKfTick === null}
            onClick={() => nextKfTick !== null && onSeekTick?.(nextKfTick)}
            title={
              nextKfTick === null
                ? "No later keyframe"
                : "Jump to next keyframe"
            }
          />
        )}
      </div>
    </div>
  );
}

// Image `file` param control. The engine consumes the raw ImageBitmap, so
// the file name is stashed on the bitmap object (ignored by the GL upload)
// rather than changing the value shape.
function ParamRow({
  param,
  value,
  allParams,
  attrSuggestions,
  attrInvalid,
  onChange,
  exposed,
  exposable,
  driven,
  controlled,
  controlSupported,
  onToggleExposed,
  onToggleControl,
  rangeOverride,
  onRangeChange,
  linkInfo,
  onToggleLink,
  animation,
  currentTick = 0,
  onSeekTick,
  keyframable = false,
  onAnimationChange,
  layerAnim,
  rampIo,
  layerIo,
  linkedEdit,
}: {
  param: ParamDef;
  value: unknown;
  // Full param object for the selected node — passed alongside the
  // single-param value so renderers that need cross-param context
  // (font_variations reading `custom_font.axes` from the same node)
  // can opt in without restructuring the whole row.
  allParams?: Record<string, unknown>;
  // Upstream channel names for `suggestAttrsFrom` params — rendered as a
  // datalist picker over the string input.
  attrSuggestions?: string[];
  // The typed name is verified wrong (reserved on a writer, or absent
  // upstream on a `suggestAttrsRequire` param) — the input renders in
  // the error tint.
  attrInvalid?: boolean;
  // `linked` is true when the edit belongs to an Option-linked gesture
  // (see `linkedEdit`); callers without link peers can ignore it.
  onChange: (v: unknown, linked?: boolean) => void;
  // Option-linked editing (multi-select stack): `targets` other selected
  // nodes carry this same param. Starting an edit with Option held —
  // pointerdown or keydown anywhere in the row, portaled popovers included
  // — arms the row, and every change until the next plain pointerdown on
  // the row's own DOM reports `linked: true`. `hint` (Option currently
  // down) shows the ⌥ ×N tag beside the label.
  linkedEdit?: { targets: number; hint: boolean };
  exposed?: boolean;
  exposable?: boolean;
  driven?: boolean;
  controlled?: boolean;
  controlSupported?: boolean;
  onToggleExposed?: () => void;
  onToggleControl?: () => void;
  // Per-instance slider range override (right-click → Edit range).
  // Each field falls back to the param def when undefined.
  rangeOverride?: { min?: number; max?: number; softMax?: number };
  onRangeChange?: (
    next: { min?: number; max?: number; softMax?: number } | null
  ) => void;
  // Chain-link UI state for this param (only set when the param is
  // half of a `linkedPairs` entry on the node def).
  linkInfo?: { pairKey: string; isLinked: boolean; partnerName: string };
  onToggleLink?: () => void;
  // Per-parameter keyframe animation block (spec §6.1). Undefined when
  // the parameter has never been keyframed.
  animation?: KeyframeAnimationBlock;
  // Current playhead tick — drives diamond state and insert/remove.
  currentTick?: number;
  // Jump the playhead to an absolute tick (prev/next keyframe carets).
  onSeekTick?: (tick: number) => void;
  // Whether this param's type can be keyframed at all (caller passes
  // isKeyframable(param.type)). When false, the eye and diamond are not
  // rendered, preserving the existing layout for unsupported types.
  keyframable?: boolean;
  // Emit a new animation block (or undefined to remove) for this param.
  // Auto-keyframe on edit must be implemented at the param-change call
  // site (EffectsApp), since ParamRow doesn't know `currentTick`
  // semantics deeply enough to insert without coordinating with undo
  // history. EffectsApp should: if `animation[paramName]?.animated ===
  // true && !driven`, route the edit through `upsertKeyframe(block,
  // ctx.tick, value)` instead of writing to `params[paramName]`.
  onAnimationChange?: (next: KeyframeAnimationBlock | undefined) => void;
  // Composite-param keyframing (merge layers) — see LayerAnimApi.
  layerAnim?: LayerAnimApi;
  // Per-stop expose/control toggles for color ramps — see RampIoApi.
  rampIo?: RampIoApi;
  // Per-layer control toggles for merge layers — see LayerIoApi.
  layerIo?: LayerIoApi;
}) {
  const label = param.label ?? param.name;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Option-linked edit state. Armed / disarmed by the gesture that starts
  // an edit, read when the control reports a change — a ref, since neither
  // needs a render. Sticky by design: the user holds Option to START
  // (Option-click a text field, release, type, Enter still links), and a
  // popover's follow-up clicks (the colour picker after an Option-click on
  // the swatch) don't need it held either.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const linkArmedRef = useRef(false);
  const linkable = !!linkedEdit && linkedEdit.targets > 0;
  const emitChange = (v: unknown) =>
    onChange(v, linkable && linkArmedRef.current);
  const onLinkPointerDown = linkable
    ? (e: React.PointerEvent) => {
        // React events bubble through portals, so this sees presses in the
        // row AND in any popover it portaled to <body>. Option anywhere
        // (re)arms. A plain press on the row's own DOM is a new gesture
        // and disarms; a plain press inside a portaled popover continues
        // the one that opened it, so it leaves the state alone.
        if (e.altKey) linkArmedRef.current = true;
        else if (rootRef.current?.contains(e.target as globalThis.Node))
          linkArmedRef.current = false;
      }
    : undefined;
  const onLinkKeyDown = linkable
    ? (e: React.KeyboardEvent) => {
        // Option+Enter links a typed value even when the field was
        // focused plainly. Plain keys never disarm — typing after an
        // Option-click is the normal flow.
        if (e.altKey) linkArmedRef.current = true;
      }
    : undefined;

  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (!menuRef.current) return;
      const target = e.target as globalThis.Node | null;
      if (target && menuRef.current.contains(target)) return;
      setMenuOpen(false);
    };
    // Whichever window this panel is in — module `window` is always
    // the main one (080226_panel-popout-windows.md §3).
    const win = ownerWindow(menuRef.current);
    win.addEventListener("mousedown", onDocDown);
    return () => win.removeEventListener("mousedown", onDocDown);
  }, [menuOpen]);

  const animated = !!animation?.animated;
  const diamondState = keyframable
    ? diamondStateFor(animation, currentTick)
    : "empty";

  // Animated readout: a keyframed param displays its evaluated value at the
  // playhead, so the control follows scrubbing/playback instead of freezing
  // at the stored constant. Driven params keep the stored value (the wire
  // wins over keyframes and the row is dimmed anyway). Edits round-trip:
  // autokey writes the edit as a keyframe at this same tick, so the evaluated
  // display equals what the user just set.
  const displayValue =
    keyframable && !driven
      ? animatedValueAt(animation, param.type, currentTick, value, param.alpha)
      : value;

  // Nearest keyframe ticks on either side of the playhead, for the carets.
  const kfTicks = animation?.keyframes?.map((k) => k.tick) ?? [];
  const prevKfTick = kfTicks
    .filter((t) => t < currentTick)
    .reduce<number | null>((m, t) => (m === null || t > m ? t : m), null);
  const nextKfTick = kfTicks
    .filter((t) => t > currentTick)
    .reduce<number | null>((m, t) => (m === null || t < m ? t : m), null);
  // Always present alongside the diamond (even before any keyframe exists);
  // each side just disables when there's nothing to jump to in that
  // direction.
  const showCarets = keyframable && !driven && !!onSeekTick;

  const handleDiamondClick = () => {
    if (!onAnimationChange) return;
    if (driven) return;
    if (!animation || !animation.animated) {
      // Enable: turn animation on and seed first keyframe at the
      // playhead with the parameter's current value.
      onAnimationChange({
        animated: true,
        trackVisible: true,
        keyframes: [
          { tick: currentTick, value: displayValue, easingOut: "easeInOut" },
        ],
      });
      return;
    }
    if (findKeyframeAt(animation, currentTick)) {
      onAnimationChange(removeKeyframeAt(animation, currentTick));
    } else {
      // Capture the evaluated value, not the stored constant — inserting a
      // key mid-segment must pin the curve's current value (same contract
      // as TrackEditor's toggleKeyAtPlayhead).
      onAnimationChange(
        upsertKeyframe(animation, currentTick, displayValue, "easeInOut")
      );
    }
  };

  const handleDisableEnable = () => {
    if (!onAnimationChange) return;
    if (!animation) {
      onAnimationChange({
        animated: true,
        trackVisible: true,
        keyframes: [],
      });
    } else {
      onAnimationChange({ ...animation, animated: !animation.animated });
    }
    setMenuOpen(false);
  };

  const handleColorSpace = (space: "oklab" | "rgb") => {
    if (!onAnimationChange) return;
    const base: KeyframeAnimationBlock = animation ?? {
      animated: false,
      trackVisible: true,
      keyframes: [],
    };
    onAnimationChange({ ...base, colorSpace: space });
    setMenuOpen(false);
  };

  const handleVisibilityClick = () => {
    if (!onAnimationChange || !animation) return;
    onAnimationChange({ ...animation, trackVisible: !animation.trackVisible });
  };

  // Single-line param types collapse label + control + keyframe diamond +
  // expose/control onto ONE row (half the height). Multi-line controls
  // (text areas, paint, font/file pickers, ramps, curves) keep the stacked
  // header so they aren't crushed against the label.
  //
  // Below NARROW_PANEL_PX that single row leaves the control only a few
  // dozen pixels, so inline params fall back to the stacked two-line form
  // (label on top, control + diamond underneath) with tighter spacing than
  // the natively-stacked rows.
  const narrowPanel = useContext(NarrowPanelContext);
  const inlineCapable = isInlineParam(param);
  const inline = inlineCapable && !narrowPanel;
  const wrapped = inlineCapable && narrowPanel;
  // File controls suppress their header label (the "Load …" button is
  // self-describing), so they collapse onto a single snug row with the
  // expose/control toggle on the right — no empty header eating height.
  const labelSuppressed =
    param.type === "file" ||
    param.type === "video_file" ||
    param.type === "image_sequence" ||
    param.type === "model_file" ||
    param.type === "lut_file" ||
    param.type === "csv_file";

  // Inline rows cap the label at a fixed column; wrapped rows give it the
  // whole first line. Both ellipsis rather than wrap, so a long name never
  // pushes the row past the two lines it's budgeted.
  const labelTruncates = inline || wrapped;
  const labelEl = (
    <span
      title={labelTruncates ? label : undefined}
      style={{
        color: "var(--tb-n-12)",
        display: labelTruncates ? "flex" : "inline-flex",
        alignItems: "center",
        gap: 6,
        ...(inline
          ? { flex: "0 0 90px", minWidth: 0 }
          : wrapped
          ? { flex: "1 1 auto", minWidth: 0 }
          : {}),
      }}
    >
      <span
        style={
          labelTruncates
            ? {
                flex: "1 1 auto",
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }
            : undefined
        }
      >
        {label}
      </span>
      {linkable && linkedEdit.hint && (
        <span
          title={`Option-edit: also sets this parameter on ${
            linkedEdit.targets
          } other selected node${linkedEdit.targets === 1 ? "" : "s"}`}
          style={{
            color: "var(--tb-a-yellow-400)",
            fontSize: 9,
            fontWeight: 600,
            letterSpacing: 0.5,
            whiteSpace: "nowrap",
            flexShrink: 0,
          }}
        >
          ⌥ ×{linkedEdit.targets + 1}
        </span>
      )}
      {linkInfo && onToggleLink && (
        <button
          onClick={onToggleLink}
          title={
            linkInfo.isLinked
              ? `Unlink from ${linkInfo.partnerName}`
              : `Link with ${linkInfo.partnerName} (preserve ratio)`
          }
          style={{
            background: "transparent",
            border: "none",
            padding: 0,
            margin: 0,
            cursor: "pointer",
            color: linkInfo.isLinked ? "var(--tb-a-yellow-400)" : "var(--tb-n-10)",
            display: "inline-flex",
            alignItems: "center",
            lineHeight: 1,
            flexShrink: 0,
          }}
        >
          <ChainIcon linked={linkInfo.isLinked} />
        </button>
      )}
      {driven && (
        <span
          title="Driven by a connected input — stored value is ignored while connected"
          style={{
            color: "var(--tb-a-blue-300)",
            fontSize: 9,
            textTransform: "uppercase",
            letterSpacing: 0.5,
            flexShrink: 0,
          }}
        >
          driven
        </span>
      )}
    </span>
  );

  const exposeControlEl = (
    <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
      {exposable && onToggleExposed && (
        <button
          onClick={onToggleExposed}
          title={
            exposed
              ? "Remove the input socket for this parameter"
              : "Add an input socket for this parameter on the node"
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: exposed ? "var(--tb-a-blue-900)" : "transparent",
            border: "1px solid var(--tb-n-7)",
            color: exposed ? "var(--tb-a-blue-200)" : "var(--tb-n-11)",
            width: 18,
            height: 18,
            padding: 0,
            boxSizing: "border-box",
            borderRadius: 3,
            cursor: "pointer",
            fontFamily: "inherit",
          }}
        >
          <ExposeIcon size={5} />
        </button>
      )}
      {onToggleControl && (
        <button
          onClick={onToggleControl}
          title={
            !controlSupported
              ? "This param type can't be rendered in an exported app — toggling has no effect"
              : isFileParamType(param.type)
              ? controlled
                ? "Stop offering this file as a picker in the live link — the saved asset ships bundled instead"
                : "Offer this file as a picker in the live link's panel (off = the saved asset ships bundled)"
              : controlled
              ? "Remove this knob from the exported app's control panel"
              : "Show this param as a knob in the exported app's control panel"
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: controlled ? "var(--tb-a-emerald-800)" : "transparent",
            border: "1px solid var(--tb-n-7)",
            color: controlled
              ? "var(--tb-a-emerald-200)"
              : controlSupported
              ? "var(--tb-n-11)"
              : "var(--tb-n-9)",
            width: 18,
            height: 18,
            padding: 0,
            boxSizing: "border-box",
            borderRadius: 3,
            cursor: "pointer",
            fontFamily: "inherit",
            opacity: controlSupported ? 1 : 0.6,
          }}
        >
          <ControlIcon size={11} />
        </button>
      )}
    </div>
  );

  const eyeEl = keyframable ? (
    <TrackVisibilityEye
      visible={animation?.trackVisible ?? false}
      enabled={animated}
      onClick={handleVisibilityClick}
      title={
        !animated
          ? "Track visibility — enable animation to use"
          : animation?.trackVisible
          ? "Hide track in Track Editor"
          : "Show track in Track Editor"
      }
    />
  ) : null;

  const controlEl = (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        opacity: driven ? 0.5 : 1,
        pointerEvents: driven ? "none" : "auto",
      }}
    >
      <ParamControl
        param={param}
        value={displayValue}
        allParams={allParams}
        attrSuggestions={attrSuggestions}
        attrInvalid={attrInvalid}
        onChange={emitChange}
        rangeOverride={rangeOverride}
        onRangeChange={onRangeChange}
        layerAnim={layerAnim}
        rampIo={rampIo}
        layerIo={layerIo}
      />
    </div>
  );

  const diamondEl = keyframable ? (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 1 }}>
      {showCarets && (
        <KeyframeCaret
          dir="prev"
          disabled={prevKfTick === null}
          onClick={() => prevKfTick !== null && onSeekTick?.(prevKfTick)}
          title={
            prevKfTick === null
              ? "No earlier keyframe"
              : "Jump to previous keyframe"
          }
        />
      )}
      <div style={{ position: "relative", display: "inline-flex" }}>
      <KeyframeDiamond
        state={diamondState}
        disabled={driven}
        onClick={handleDiamondClick}
        onContextMenu={() => setMenuOpen((v) => !v)}
        title={
          driven
            ? "wired — disconnect to use keyframes"
            : diamondState === "empty"
            ? "Animate this parameter"
            : diamondState === "red"
            ? "Remove keyframe at playhead"
            : "Insert keyframe at playhead"
        }
      />
      {menuOpen && (
        <div
          ref={menuRef}
          style={{
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: 4,
            background: "var(--tb-n-1)",
            border: "1px solid var(--tb-n-5)",
            borderRadius: 4,
            padding: 4,
            zIndex: 1000,
            display: "flex",
            flexDirection: "column",
            minWidth: 160,
            boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
          }}
        >
          <button onClick={handleDisableEnable} style={menuItemStyle()}>
            {animated ? "Disable animation" : "Enable animation"}
          </button>
          {param.type === "color" && (
            <>
              <div
                style={{
                  color: "var(--tb-n-10)",
                  fontSize: 9,
                  textTransform: "uppercase",
                  letterSpacing: 1,
                  padding: "6px 8px 2px",
                }}
              >
                color space
              </div>
              <button
                onClick={() => handleColorSpace("oklab")}
                style={menuItemStyle(
                  (animation?.colorSpace ?? "oklab") === "oklab"
                )}
              >
                OKLab
              </button>
              <button
                onClick={() => handleColorSpace("rgb")}
                style={menuItemStyle(animation?.colorSpace === "rgb")}
              >
                RGB-linear
              </button>
            </>
          )}
        </div>
      )}
      </div>
      {showCarets && (
        <KeyframeCaret
          dir="next"
          disabled={nextKfTick === null}
          onClick={() => nextKfTick !== null && onSeekTick?.(nextKfTick)}
          title={
            nextKfTick === null ? "No later keyframe" : "Jump to next keyframe"
          }
        />
      )}
    </div>
  ) : null;

  return (
    <div
      ref={rootRef}
      onPointerDownCapture={onLinkPointerDown}
      onKeyDownCapture={onLinkKeyDown}
      style={{
        // Inline rows are a single line — trim the vertical padding so the
        // whole row is shorter. Wrapped rows are the same compact control,
        // just on two lines, so they keep the tight padding too. Natively
        // stacked (multi-line) rows keep the roomier padding their taller
        // controls need.
        padding: inline || labelSuppressed || wrapped ? "5px 10px" : 10,
        boxSizing: "border-box",
        width: "100%",
        background: "var(--tb-n-1)",
        border: `1px solid ${driven ? "var(--tb-a-slate-700)" : "var(--tb-n-3)"}`,
        // Softer than the 4px it used to carry, so the card doesn't read
        // squarer than the bar sliders sitting inside it.
        borderRadius: 7,
      }}
    >
      {inline || labelSuppressed ? (
        // Single snug row. Label-suppressed file controls reuse this so
        // the module hugs the button instead of stacking under an empty
        // header; controlEl's flex:1 pushes the expose toggle to the right.
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            position: "relative",
          }}
        >
          {!labelSuppressed && labelEl}
          {eyeEl}
          {controlEl}
          {diamondEl}
          {exposeControlEl}
        </div>
      ) : (
        <>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 6,
              marginBottom: wrapped ? 4 : 8,
            }}
          >
            {labelEl}
            {exposeControlEl}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              position: "relative",
            }}
          >
            {eyeEl}
            {controlEl}
            {diamondEl}
          </div>
        </>
      )}
    </div>
  );
}

// Param types whose control is a single line — these collapse onto one
// row with the label, keyframe diamond, and expose/control buttons. Wide /
// multi-line controls (file & font pickers, paint canvas, multiline text,
// ramps, curves, merge layers) keep the stacked header so they have room.
function isInlineParam(param: ParamDef): boolean {
  switch (param.type) {
    case "scalar":
    case "vec2":
    case "vec3":
    case "vec4":
    case "color":
    case "boolean":
    case "enum":
      return true;
    case "string":
      // Single-line text inputs collapse; multiline text areas don't.
      return !param.multiline;
    default:
      return false;
  }
}

// --- color conversions (hex <-> rgb <-> hsl) -----------------------------
// HSL here is the conventional UI scale: H 0–360, S/L 0–100.

function ChainIcon({ linked }: { linked: boolean }) {
  // Two-link chain. When `linked`, the gap between halves closes; when
  // unlinked, a small break separates them. 11px so it sits beside the
  // 11px label text without overpowering it.
  if (linked) {
    return (
      <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
        <path
          d="M5 3.5h-1a2 2 0 0 0 0 4h1M7 8.5h1a2 2 0 0 0 0-4h-1"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M4.25 6h3.5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
      <path
        d="M5 3h-1.5a2.2 2.2 0 0 0 0 4.4h.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M7 9h1.5a2.2 2.2 0 0 0 0-4.4h-.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default memo(ParamPanel);
