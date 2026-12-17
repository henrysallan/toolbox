// Translation classes — which image-producing nodes can be fused into one
// GLSL Expression, and how (spec 091626_graph-to-glsl.md §1).
//
// This is agent guidance, deliberately kept OUT of the engine: nothing in
// src/engine imports it, exported apps never ship it, and a wrong class is a
// one-line data fix here rather than a node-file edit. The gate
// (scripts/check-glsl-translation.mts) fails when a visible node that emits
// an image (primary or aux) has no entry, so "unclassified" cannot happen
// silently — planTranslation still treats an unknown type as `opaque` and
// says so in its warnings.
//
// Classes:
//   pure       f(uv, params, inputs sampled at the SAME uv). Fuses by
//              composition — one hoisted helper per node.
//   gather     samples its inputs at OTHER uvs (displace: 1 tap, sharpen: 9,
//              blur: radius-driven). Fuses when the upstream is a function
//              (re-evaluate it at the offset uv) or a wired u_ sampler.
//   multipass  separable / pyramid / iterative on the GPU. A one-pass form
//              is an APPROXIMATION and the node doc must say which.
//   compiled   the engine already emits GLSL for it (SDF chain, Merge
//              stack). The agent should port the generated source.
//   stateful   feedback across frames (accumulators, simulations, video).
//              glsl-expression has no self-texture (081426 M3 unbuilt).
//   opaque     CPU / geometry / 3D / ML / element layout. Never fused;
//              its output becomes a wired input of the fused node.
//
// `taps` is the gather cost hint (evaluations of the upstream per pixel);
// "param" means it follows a radius-like param and the planner assumes 9.
// `time` marks nodes that read the clock without saying so in facts.reads.

export type TranslationClass =
  | "pure"
  | "gather"
  | "multipass"
  | "compiled"
  | "stateful"
  | "opaque";

export interface TranslationEntry {
  class: TranslationClass;
  // Slug under docs/nodes/ (e.g. "displace" → docs/nodes/displace.md).
  // Required by the gate for pure | gather | multipass once the node's doc
  // has been authored (M3); until then the planner points the agent at
  // get_node_source instead.
  doc?: string;
  taps?: number | "param";
  time?: boolean;
  // One sentence the planner echoes next to the node — the thing the agent
  // must know before reading anything else.
  note?: string;
}

export const FUSABLE_CLASSES: ReadonlySet<TranslationClass> = new Set([
  "pure",
  "gather",
  "multipass",
  "compiled",
]);

// Socket types that may cross the region boundary into the fused node.
// Image-like wires take one of the four `u_a..u_d` samplers; channel-like
// wires drive a GLSL channel socket (`<glsl>:in:<channelName>`) so the
// producer keeps driving the value at eval time.
export const IMAGE_LIKE_SOCKETS: ReadonlySet<string> = new Set(["image", "mask", "uv"]);
export const CHANNEL_LIKE_SOCKETS: ReadonlySet<string> = new Set([
  "scalar",
  "vec4",
  "color_ramp",
]);

export const TRANSLATION_CLASSES: Record<string, TranslationEntry> = {
  // ---- generators -----------------------------------------------------------
  "solid-color": { class: "pure", note: "One color() channel; alpha comes from the param, straight." },
  gradient: { class: "pure", note: "uv01 Y-UP already (the one node whose space matches v_uv); multipoint mode is a weighted sum over its points." },
  noise: { class: "pure", doc: "noise", note: "Port ONLY the branch `type` selects from NOISE_FS (11 algorithms); fBm/contrast/colorA-B wrap it. Looping uses loopEvolutionOffset — a circle in noise space, not a linear time." },
  lyapunov: { class: "pure", note: "Per-pixel iteration inside the shader; port LYAPUNOV_FS as is." },
  "texture-coordinate": { class: "pure", note: "Emits uv as RG; downstream consumers read it as a per-pixel warp." },
  mapping: { class: "pure", note: "Affine remap of a uv field (v_uv when unwired): port MAPPING_FS's point/texture/vector branch as a vec2 helper and feed its result to the consumer's uv." },
  "shape-cells": { class: "pure", time: true, note: "Grid of parametric shapes per cell — port SHAPE_CELLS_FS; the cell hash is the seed." },
  "image-source": { class: "opaque", note: "A texture. Wire it into u_a..u_d." },
  paint: { class: "opaque", note: "User-painted texture. Wire it in." },
  "image-generate": { class: "opaque", note: "Model-generated texture. Wire it in." },
  "video-source": { class: "stateful", note: "Decoded frames. Wire it in; time is the video's, not u_time." },
  "webcam-source": { class: "stateful", note: "Live capture. Wire it in." },
  "cube-3d-test": { class: "opaque" },
  text: { class: "opaque", note: "CPU rasterized glyphs. Wire the image in." },
  "audio-spectral": { class: "stateful", note: "FFT history texture. Wire it in." },
  "scene-render": { class: "opaque", note: "three.js render. Wire it in." },
  "ambient-occlusion-3d": { class: "opaque" },
  frame: { class: "opaque" },
  autolayout: { class: "opaque" },

  // ---- spline / point rasters (opaque: geometry in, pixels out) -------------
  circle: { class: "opaque", note: "Its aux:image is a CPU raster of a spline; if the graph only needs the disc, an SDF circle (compiled class) is the fusable equivalent." },
  rectangle: { class: "opaque" },
  line: { class: "opaque" },
  spiral: { class: "opaque" },
  cross: { class: "opaque" },
  polygon: { class: "opaque" },
  star: { class: "opaque" },
  arc: { class: "opaque" },
  wave: { class: "opaque" },
  arrow: { class: "opaque" },
  "spline-draw": { class: "opaque" },
  "svg-source": { class: "opaque" },
  cursor: { class: "stateful" },
  "image-trace": { class: "opaque" },
  "bezier-handles": { class: "opaque" },
  "spline-stroke": { class: "opaque" },
  "spline-fill": { class: "opaque" },
  "rasterize-spline": { class: "opaque", note: "Spline → pixels on the CPU/GPU raster path; wire its image in." },
  "spline-boolean": { class: "opaque" },
  "spline-morph": { class: "opaque" },
  "copy-to-points": { class: "opaque" },
  "points-on-path": { class: "opaque" },
  "point-labels": { class: "opaque" },
  "diffusion-curves": { class: "opaque", note: "Spline-seeded Jacobi relaxation — geometry in AND iterative." },
  "spline-flow-field": { class: "opaque" },
  "group-pick": { class: "opaque" },
  "bento-slice": { class: "opaque", note: "CPU slicing layout." },
  "adaptive-pixelate": { class: "multipass", taps: 4, note: "Quadtree passes; the fused form is a fixed-depth approximation." },
  "object-tracker": { class: "stateful" },
  "tracker-point": { class: "stateful" },
  "hand-tracker": { class: "stateful" },

  // ---- per-pixel color / tone (pure) ---------------------------------------
  "color-ramp": { class: "pure", note: "Declare a ramp() channel seeded from the node's stops; sample it with the same input channel (luma/r/g/b/a) the node uses. Ramp interpolation SPACE matters (091626_ramp-space-interp) — match `interp`/`space`." },
  posterize: { class: "pure" },
  threshold: { class: "pure" },
  "color-correction": { class: "pure" },
  "rgb-curves": { class: "pure", note: "One curve() channel per curve the node has (master + R/G/B); seed each from its points." },
  lut: { class: "opaque", note: "The .cube data lives in a param, unreachable from a GLSL channel; wire the node's OUTPUT in instead." },
  "color-space-transform": { class: "pure", note: "Port the matching matrices/transfer functions from color-space.ts." },
  keyer: { class: "pure", taps: 1, note: "Key + despill are per pixel; matte softening, if enabled, is a gather." },
  dither: { class: "pure", note: "Ordered/Bayer modes are pure; error-diffusion modes run on the CPU and do NOT translate — check `algorithm` first." },
  merge: { class: "pure", note: "Per-pixel blend of layers in order (straight-alpha over). Blend formulas are in BLEND_FS; each layer is an image input, so a 3-layer Merge alone uses 3 of the 4 samplers." },
  "sksl-shader": { class: "opaque", note: "Rendered by Skia (CanvasKit), not the engine's GL. Wire its image in; porting it to GLSL is a manual SkSL rewrite (Y-down pixel coords, premultiplied return)." },
  "skia-noise": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `noise` node it mirrors (same params) instead." },
  "skia-color-ramp": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `color-ramp` node it mirrors (same params) instead." },
  "skia-shape-cells": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `shape-cells` node it mirrors (same params) instead." },
  "skia-lyapunov": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `lyapunov` node it mirrors (same params) instead." },
  "skia-texture-coordinate": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, use the `texture-coordinate` node it mirrors instead." },
  "skia-canvas": { class: "opaque", note: "Renders a Skia scene IR with CanvasKit (paths, groups, filters), not the engine's GL. Wire its image in." },
  "skia-transform": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `transform` node it mirrors (same params) instead." },
  "skia-mirror": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `mirror` node it mirrors (same params) instead." },
  "skia-polar-coords": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `polar-coords` node it mirrors (same params) instead." },
  "skia-pixelate": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `pixelate` node it mirrors (same params) instead." },
  "skia-array": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `array` node it mirrors (same params) instead." },
  "skia-merge": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `merge` node it mirrors (same `layers` param, same blend formulas) instead." },
  "skia-displace": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `displace` node it mirrors (same params) instead." },
  "skia-chromatic-aberration": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `chromatic-aberration` node it mirrors (same params) instead." },
  "skia-sharpen": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `sharpen` node it mirrors (same params) instead." },
  "skia-edge-detect": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `edge-detect` node it mirrors (same params) instead." },
  "skia-bevel-emboss": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `bevel-emboss` node it mirrors (same params) instead." },
  "skia-vector-field": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `vector-field` node it mirrors (same params) instead." },
  "skia-flow-blur": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `flow-blur` node it mirrors (same params) instead." },
  "skia-kuwahara": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `kuwahara` node it mirrors (same params) instead." },
  "skia-solid-color": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `solid-color` node it mirrors (same params) instead." },
  "skia-gradient": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `gradient` node it mirrors (same params) instead." },
  "skia-color-correction": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `color-correction` node it mirrors (same params) instead." },
  "skia-rgb-curves": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `rgb-curves` node it mirrors (same params) instead." },
  "skia-posterize": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `posterize` node it mirrors (same params) instead." },
  "skia-threshold": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `threshold` node it mirrors (same params) instead." },
  "skia-color-space-transform": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `color-space-transform` node it mirrors (same params) instead." },
  "skia-keyer": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `keyer` node it mirrors (same params) instead." },
  "skia-dither": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running the fused SkSL. To fuse into GLSL, port the `dither` node it mirrors (same params) instead." },
  "skia-sdf-rasterize": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running SkSL generated from the SDF tree. To fuse into GLSL, use the `sdf-rasterize` node it mirrors (same params) instead." },
  "skia-sdf-to-mask": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running SkSL generated from the SDF tree. To fuse into GLSL, use the `sdf-to-mask` node it mirrors (same params) instead." },
  "skia-sdf-to-distance-image": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running SkSL generated from the SDF tree. To fuse into GLSL, use the `sdf-to-distance-image` node it mirrors (same params) instead." },
  "skia-sdf-bevel": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running SkSL generated from the SDF tree. To fuse into GLSL, use the `sdf-bevel` node it mirrors (same params) instead." },
  "skia-sdf-shade": { class: "opaque", note: "Skia-layer node: its preview is CanvasKit running SkSL generated from the SDF tree. To fuse into GLSL, use the `sdf-shade` node it mirrors (same params) instead." },
  "skia-image": { class: "opaque", note: "Skia-layer Image Source: its preview is CanvasKit drawing the file. To fuse into GLSL, use the `image-source` node it mirrors (same params) instead." },
  "glsl-expression": { class: "pure", note: "Already GLSL. Inline its body as a helper: rename its u_a..u_d to whatever you wired, re-declare its channels (names must not collide), keep its own helpers hoisted." },

  // ---- warps / inverse samplers (pure, 1 tap at a transformed uv) ----------
  transform: { class: "pure", taps: 1, note: "Inverse-sample: compute the source uv from the output uv (TRANSFORM_FS), then evaluate the upstream there. Rotation is degrees in the param, radians in the shader." },
  mirror: { class: "gather", taps: "param", note: "Image path reads the upstream once per copy (2–4 in the axis modes, up to 2× the wedge count in radial/kaleidoscope) and composites them source-over." },
  "polar-coords": { class: "pure", taps: 1 },
  pixelate: { class: "pure", taps: 1, note: "Quantize uv to the cell grid (aspect-aware), then evaluate upstream at the cell center." },
  array: { class: "gather", taps: 4, note: "Image pass: each pixel reads only its own cell — one instance tap plus up to three modulator taps (scale / position / rotation)." },

  // ---- gathers -------------------------------------------------------------
  displace: { class: "gather", doc: "displace", taps: 1, note: "Image branch only. Reads the map at v_uv, offsets in uv01 units (NOT canvas01), then samples the source once. Wrap mode matters at the edges." },
  "advect-image": { class: "gather", taps: 1, note: "Backward advection by a velocity image — one offset tap; the `steps` param multiplies taps." },
  "chromatic-aberration": { class: "gather", taps: 3, note: "Three taps (R,G,B) at radially scaled uvs." },
  sharpen: { class: "gather", taps: 9 },
  "edge-detect": { class: "gather", taps: 9 },
  "bevel-emboss": { class: "gather", taps: 9 },
  "vector-field": { class: "gather", taps: 4, note: "Image source: gradient from 4 taps. SDF source is the compiled class (buildVectorFieldSdfFS)." },
  "flow-obstacle": { class: "gather", taps: 4 },
  "flow-blur": { class: "gather", taps: "param", note: "Line-integral convolution along the flow: `steps` taps per side." },
  kuwahara: { class: "gather", taps: "param", note: "Radius² samples across 4 (or 8 anisotropic) sectors." },
  "liquid-glass": { class: "multipass", taps: 4 },
  "lens-flare": { class: "multipass", taps: 1, note: "Mostly per-pixel math; the ghost/streak passes are the multipass part." },
  stipple: { class: "multipass", taps: "param" },

  // ---- multipass (approximate in one pass, say so) --------------------------
  blur: { class: "multipass", doc: "blur", taps: "param", note: "Separable gaussian with radius-driven pass count. One-pass form: fixed N taps along both axes (N² evaluations) — keep the node instead when the upstream is itself a gather." },
  bloom: { class: "multipass", taps: "param", note: "Threshold → pyramid blur → add. One-pass form approximates the pyramid with a few wide taps." },
  "image-flow-field": { class: "multipass", taps: 9, note: "Structure tensor (gauss → tensor → eigen) — three passes." },
  "flow-bilateral": { class: "multipass", taps: "param", note: "Iterated bilateral along/across flow." },
  "shock-filter": { class: "multipass", taps: 9, note: "Iterated; `iterations` is the pass count." },
  "line-art": { class: "multipass", taps: 9, note: "Five passes (lum → FDoG across/along → threshold → combine)." },
  grain: { class: "multipass", taps: 1, note: "The `classic` mode is a pure hash-noise overlay; film/plate modes add blur passes." },
  ascii: { class: "multipass", taps: 1, note: "Cell average (downsample) + glyph atlas lookup; the atlas is a CPU texture — the fused form keeps the atlas as a wired input or draws glyphs procedurally." },
  datamosh: { class: "stateful" },

  // ---- SDF pipeline (compiled — the engine emits this GLSL already) ----------
  "sdf-rasterize": { class: "compiled", note: "compileSdf(root, mode) emits the fragment body; uniforms are the shape params. Fusable by pasting that body with values inlined." },
  "sdf-shade": { class: "compiled" },
  "sdf-bevel": { class: "compiled" },
  "sdf-to-mask": { class: "compiled" },
  "sdf-to-distance-image": { class: "compiled" },
  // The tree a consumer compiles: sdf / position values are ASTs, not
  // pictures, so they join the consumer's region (the planner follows a
  // `compiled` producer across any socket type) and never cross a frontier.
  "sdf-circle": { class: "compiled", note: "SDF tree leaf — compileSdf inlines it into the consumer's shader (length(p − c) − r)." },
  "sdf-rectangle": { class: "compiled", note: "SDF tree leaf — rectSdf(p, c, size/2, corner)." },
  "sdf-polygon": { class: "compiled", note: "SDF tree leaf — polySdf (a bound: distance to the edge lines, sharp outside corners). A wired sides_field is a per-pixel scalar field." },
  "sdf-star": { class: "compiled", note: "SDF tree leaf — starSdf(p − c, r, points, sharpness)." },
  "sdf-triangle": { class: "compiled", note: "SDF tree leaf — triSdf (exact)." },
  "sdf-line-segment": { class: "compiled", note: "SDF tree leaf — segSdf: a capsule of radius `thickness`." },
  "sdf-union": { class: "compiled", note: "min(a, b) over every wired slot, left fold." },
  "sdf-intersection": { class: "compiled", note: "max(a, b)." },
  "sdf-subtraction": { class: "compiled", note: "max(a, −b)." },
  "sdf-smooth-union": { class: "compiled", note: "smin(a, b, k)." },
  "sdf-smooth-intersection": { class: "compiled", note: "smax(a, b, k)." },
  "sdf-smooth-subtraction": { class: "compiled", note: "smax(a, −b, k)." },
  "sdf-morph": { class: "compiled", note: "mix(a, b, t); an unwired side passes the other through." },
  "sdf-round": { class: "compiled", note: "d − r." },
  "sdf-onion": { class: "compiled", note: "abs(d) − thickness." },
  "sdf-displace": { class: "compiled", note: "d + (field.r − 0.5)·2·amount, the field sampled at the canvas-UV p — its image is a sampler input of the fused shader." },
  "sdf-material": { class: "compiled", note: "Colour only (the Surf pipeline); distance-only consumers read straight through it." },
  "sdf-translate": { class: "compiled", note: "Position node: the sample point p − t (the shape moves by +t)." },
  "sdf-rotate": { class: "compiled", note: "Position node: p rotated by −angle about the pivot (the shape turns by +angle, degrees in the param, radians in the AST)." },
  "sdf-scale": { class: "compiled", note: "Position node: c + (p − c)/s; distances are NOT rescaled, so edges, round and onion downstream scale with s." },
  "sdf-repeat": { class: "compiled", note: "Position node: tile fold (posRepeat / posRepeatBounded), optional per-cell jitter." },
  "sdf-mirror": { class: "compiled", note: "Position node: abs() fold about the center on x / y / both." },
  "sdf-polar": { class: "compiled", note: "Position node: N-fold angular fold (posPolar)." },
  "sdf-twist": { class: "compiled", note: "Position node: spiral fold (posTwist)." },
  "sdf-spline": { class: "opaque", note: "Its distance loops over a segment texture flattened on the CPU per eval — not closed-form GLSL. Its consumer cannot fuse; render the chain and wire the image in." },
  "sdf-from-image": { class: "opaque", note: "JFA distance transform of an image, computed per eval (multi-pass). Its consumer cannot fuse; render the chain and wire the image in." },

  // ---- stateful (no feedback texture in glsl-expression) --------------------
  "simulation-start": { class: "stateful" },
  "simulation-end": { class: "stateful" },
  "particles-to-image": { class: "stateful" },
  "reaction-diffusion": { class: "stateful" },
  "swift-hohenberg": { class: "stateful" },
  "watercolor-ink": { class: "stateful" },
  physarum: { class: "stateful" },
  "fluid-simulator": { class: "stateful" },
  trails: { class: "stateful" },
  "behavioral-growth": { class: "stateful" },
  voronoi: { class: "opaque", note: "Cell geometry is computed on the CPU (readbacks); a pure Worley/cellular noise is the usual GLSL stand-in — an approximation, not a port." },

  // ---- ML / capture -----------------------------------------------------------
  "bg-remove": { class: "opaque" },
  "segment-anything": { class: "opaque" },
  "depth-anything": { class: "opaque" },
};

const UNCLASSIFIED: TranslationEntry = {
  class: "opaque",
  note: "Not in the translation table — treated as opaque (wired input).",
};

export function translationEntry(type: string): TranslationEntry {
  return TRANSLATION_CLASSES[type] ?? UNCLASSIFIED;
}

export function isClassified(type: string): boolean {
  return type in TRANSLATION_CLASSES;
}
