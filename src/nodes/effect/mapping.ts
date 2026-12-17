import type { NodeDefinition, UvValue } from "@/engine/types";
import {
  disposePlaceholderTex,
  getPlaceholderTex,
} from "@/engine/placeholder-tex";

// Blender's Mapping node for UV fields: Location / Rotation / Scale applied to
// the (u, v) a UV-aware node samples at. Chain it like Blender —
// Texture Coordinate (or nothing: unwired reads the default UVs) → Mapping →
// Noise / Gradient / Voronoi / Image Source `UV`.
//
// Types (Blender's, minus Normal):
//   point   : out = pivot + R·S·(v − pivot) + L   — moves the COORDINATES,
//             so the pattern goes the other way (scale 2 = pattern half size)
//   texture : the exact inverse of point          — moves the PATTERN
//             (scale 2 = twice as big, +x location = slides right)
//   vector  : out = R·S·v                         — no pivot, no location,
//             for direction fields (curl noise, flow vectors)
//
// Two departures from Blender, both for a 2D canvas:
//   - `pivot` (default the centre). Blender rotates/scales about the origin,
//     which here is the bottom-left corner; pivot 0, 0 is Blender exactly.
//   - `rigid` conjugates the rotation by the canvas aspect so it turns
//     rigidly in pixels. uv01 is a per-axis fraction, so a raw rotation
//     shears on a non-square canvas (what Blender does with Generated
//     coords on a non-square plane). Off = Blender's raw math.
const MAPPING_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_vecIn;
uniform int u_hasIn;        // 0 = default v_uv, 1 = UV texture, 2 = constant
uniform vec2 u_const;
uniform int u_type;         // 0 = point, 1 = texture, 2 = vector
uniform vec2 u_location;
uniform float u_rotation;   // radians, counter-clockwise (uv01 is Y-up)
uniform vec2 u_scale;
uniform vec2 u_pivot;
uniform float u_aspect;     // W/H when rigid, 1 otherwise
out vec4 outColor;

vec2 rotRigid(vec2 p, float a) {
  p.x *= u_aspect;
  float c = cos(a);
  float s = sin(a);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  p.x /= u_aspect;
  return p;
}

void main() {
  vec2 v;
  if (u_hasIn == 1) v = texture(u_vecIn, v_uv).rg;
  else if (u_hasIn == 2) v = u_const;
  else v = v_uv;

  vec2 o;
  if (u_type == 1) {
    o = u_pivot + rotRigid(v - u_pivot - u_location, -u_rotation) / u_scale;
  } else if (u_type == 2) {
    o = rotRigid(v * u_scale, u_rotation);
  } else {
    o = u_pivot + rotRigid((v - u_pivot) * u_scale, u_rotation) + u_location;
  }
  outColor = vec4(o, 0.0, 1.0);
}`;

const TYPES = ["point", "texture", "vector"] as const;

function typeToInt(t: string): number {
  if (t === "texture") return 1;
  if (t === "vector") return 2;
  return 0;
}

// Texture mode divides by scale; keep the sign so a negative scale still
// mirrors, and floor the magnitude so 0 stays finite in the RGBA16F field
// (max 65504): 1e-3 keeps |out| near 500 instead of overflowing to inf.
const MIN_SCALE = 1e-3;
function safeScale(s: number): number {
  if (!Number.isFinite(s)) return 1;
  if (Math.abs(s) < MIN_SCALE) return s < 0 ? -MIN_SCALE : MIN_SCALE;
  return s;
}

const placeholderKey = (nodeId: string) => `mapping:${nodeId}:zero`;

const notVector = (p: Record<string, unknown>) => p.type !== "vector";

export const mappingNode: NodeDefinition = {
  type: "mapping",
  name: "Mapping",
  category: "image",
  subcategory: "modifier",
  description:
    "Blender-style Mapping for UV fields: translate, rotate and scale the coordinates a UV-aware node (Noise, Gradient, Voronoi, Image Source) samples at, as Point, Texture or Vector.",
  facts: {
    space: {
      "param:location_x": "uv01",
      "param:location_y": "uv01",
      "param:pivot_x": "uv01",
      "param:pivot_y": "uv01",
    },
    gotchas: [
      "type=point moves the coordinates, so the pattern moves the opposite way (scale 2 = half-size pattern); type=texture is its exact inverse; type=vector ignores location and pivot.",
      "Unwired vector reads the default v_uv, so Texture Coordinate is optional; a wired image is read as UV from its R/G (map a Noise domain warp); a wired scalar broadcasts to both axes.",
      "rotation is degrees, counter-clockwise (uv01 is Y-up), about pivot; pivot 0,0 is Blender's origin. rigid=true turns it rigidly in pixels; false shears on non-square canvases like Blender.",
      "The output is a half-float UV field: precision falls with magnitude (~1/2048 near 1, ~1/128 near 10), so large location/scale values quantize the sampled pattern.",
      "The uv output only lands on uv sockets (generator UV inputs, Math mode=uv, another Mapping); there is no uv→image coercion, so it cannot feed GLSL Expression or Merge.",
    ],
  },
  backend: "webgl2",
  inputs: [{ name: "vector", label: "Vector", type: "uv", required: false }],
  params: [
    {
      name: "type",
      label: "Type",
      type: "enum",
      options: TYPES as unknown as string[],
      default: "point",
    },
    {
      name: "location_x",
      label: "Location X",
      type: "scalar",
      min: -10,
      max: 10,
      step: 0.001,
      default: 0,
      visibleIf: notVector,
    },
    {
      name: "location_y",
      label: "Location Y",
      type: "scalar",
      min: -10,
      max: 10,
      step: 0.001,
      default: 0,
      visibleIf: notVector,
    },
    {
      name: "rotation",
      label: "Rotation",
      type: "scalar",
      min: -360,
      max: 360,
      step: 0.1,
      default: 0,
    },
    {
      name: "scale_x",
      label: "Scale X",
      type: "scalar",
      min: -10,
      max: 10,
      step: 0.001,
      default: 1,
    },
    {
      name: "scale_y",
      label: "Scale Y",
      type: "scalar",
      min: -10,
      max: 10,
      step: 0.001,
      default: 1,
    },
    {
      name: "pivot_x",
      label: "Pivot X",
      type: "scalar",
      min: -1,
      max: 2,
      step: 0.001,
      default: 0.5,
      visibleIf: notVector,
    },
    {
      name: "pivot_y",
      label: "Pivot Y",
      type: "scalar",
      min: -1,
      max: 2,
      step: 0.001,
      default: 0.5,
      visibleIf: notVector,
    },
    {
      name: "rigid",
      label: "Rigid rotation",
      type: "boolean",
      default: true,
    },
  ],
  primaryOutput: "uv",
  auxOutputs: [],
  linkedPairs: [{ a: "scale_x", b: "scale_y" }],
  headerControl: { paramName: "type" },
  // The universal mask only post-processes image primaries (evaluator.ts),
  // so on a uv output it would be a socket that silently does nothing.
  noMaskInput: true,

  compute({ inputs, params, ctx, nodeId }) {
    const output = ctx.allocUv();
    const prog = ctx.getShader("mapping/fs", MAPPING_FS);

    const vecIn = inputs.vector;
    let hasIn = 0;
    let inTex: WebGLTexture = getPlaceholderTex(
      ctx.gl,
      ctx.state,
      placeholderKey(nodeId)
    );
    let constVal: [number, number] = [0, 0];
    if (vecIn?.kind === "uv") {
      hasIn = 1;
      inTex = (vecIn as UvValue).texture;
    } else if (vecIn?.kind === "scalar") {
      hasIn = 2;
      constVal = [vecIn.value, vecIn.value];
    }

    const num = (k: string, d: number) => {
      const v = params[k];
      return typeof v === "number" && Number.isFinite(v) ? v : d;
    };
    const type = typeToInt((params.type as string) ?? "point");
    const rotation = (num("rotation", 0) * Math.PI) / 180;
    const aspect = params.rigid === false ? 1 : ctx.width / ctx.height;

    ctx.drawFullscreen(prog, output, (gl) => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, inTex);
      gl.uniform1i(gl.getUniformLocation(prog, "u_vecIn"), 0);
      gl.uniform1i(gl.getUniformLocation(prog, "u_hasIn"), hasIn);
      gl.uniform2f(
        gl.getUniformLocation(prog, "u_const"),
        constVal[0],
        constVal[1]
      );
      gl.uniform1i(gl.getUniformLocation(prog, "u_type"), type);
      gl.uniform2f(
        gl.getUniformLocation(prog, "u_location"),
        num("location_x", 0),
        num("location_y", 0)
      );
      gl.uniform1f(gl.getUniformLocation(prog, "u_rotation"), rotation);
      gl.uniform2f(
        gl.getUniformLocation(prog, "u_scale"),
        safeScale(num("scale_x", 1)),
        safeScale(num("scale_y", 1))
      );
      gl.uniform2f(
        gl.getUniformLocation(prog, "u_pivot"),
        num("pivot_x", 0.5),
        num("pivot_y", 0.5)
      );
      gl.uniform1f(
        gl.getUniformLocation(prog, "u_aspect"),
        Number.isFinite(aspect) && aspect > 0 ? aspect : 1
      );
    });

    return { primary: output };
  },

  dispose(ctx, nodeId) {
    disposePlaceholderTex(ctx.gl, ctx.state, placeholderKey(nodeId));
  },
};
