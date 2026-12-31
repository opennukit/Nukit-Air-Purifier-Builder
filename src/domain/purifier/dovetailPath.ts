import type { Millimeters } from "@/domain/units";

// #######################################
// Dovetail Edge Path
// #######################################

export type DovetailShape = {
  readonly sizeMultiplier: number;
  readonly depthMultiplier: number;
  readonly taper: number;
};

// A point along the edge: u runs along it, v away from it.
export type EdgePathPoint = { readonly u: number; readonly v: number };

// Faithful port of boxes.py DoveTailJoint.__call__ (florianfesti/boxes). The
// path is turtle graphics: edge(d) goes forward d; corner(deg, r) rounds the
// turn with radius r. It runs in a local (u = along axis, v = outward) frame
// using boxes.py's exact math; the caller maps each vertex onto its own edge.
// polarity +1 = "d" (tails stick out), -1 = "D" counterpart (sockets cut in).
// radius is boxes.py's DoveTailSettings default (0.2 * thickness); kerf is applied
// to the whole outline separately, mirroring boxes.py's burn offset. Null when the
// edge is too short for a single tail.
export function dovetailPath(
  length: Millimeters,
  thickness: Millimeters,
  settings: DovetailShape,
  polarity: 1 | -1,
): readonly EdgePathPoint[] | null {
  const size = settings.sizeMultiplier * thickness;
  const depth = settings.depthMultiplier * thickness;
  const radius = Math.max(0.2 * thickness, 1e-4);
  const angle = settings.taper;
  const a = angle + 90;
  const alpha = Math.PI / 2 - (Math.PI * angle) / 180;
  const l1 = radius / Math.tan(alpha / 2);
  const diffx = (0.5 * depth) / Math.tan(alpha);
  const l2 = (0.5 * depth) / Math.sin(alpha);
  const sections = Math.floor(length / (size * 2));
  const leftover = length - sections * size * 2;
  if (sections === 0) {
    return null;
  }

  const path: EdgePathPoint[] = [];
  const p = polarity === 1 ? 1 : -1;
  let u = 0;
  let v = 0;
  let phi = 0; // heading in the local frame; 0 = along the edge axis
  const emit = (): void => {
    path.push({ u, v });
  };
  const edge = (distance: number): void => {
    u += distance * Math.cos(phi);
    v += distance * Math.sin(phi);
    emit();
  };
  const corner = (degrees: number, r: number): void => {
    const rad = (degrees * Math.PI) / 180;
    if (r > 1e-9 && Math.abs(rad) > 1e-9) {
      const side = Math.sign(rad);
      const cx = u + r * Math.cos(phi + (side * Math.PI) / 2);
      const cy = v + r * Math.sin(phi + (side * Math.PI) / 2);
      const a0 = Math.atan2(v - cy, u - cx);
      const steps = Math.max(2, Math.ceil(Math.abs(rad) / (Math.PI / 16)));
      for (let k = 1; k <= steps; k += 1) {
        const ang = a0 + rad * (k / steps);
        u = cx + r * Math.cos(ang);
        v = cy + r * Math.sin(ang);
        emit();
      }
    }
    phi += rad;
  };

  edge((size + leftover) / 2 + diffx - l1);
  for (let i = 0; i < sections; i += 1) {
    corner(-p * a, radius);
    edge(2 * (l2 - l1));
    corner(p * a, radius);
    edge(2 * (diffx - l1) + size);
    corner(p * a, radius);
    edge(2 * (l2 - l1));
    corner(-p * a, radius);
    if (i < sections - 1) {
      edge(2 * (diffx - l1) + size);
    }
  }
  edge((size + leftover) / 2 + diffx - l1);
  return path;
}
