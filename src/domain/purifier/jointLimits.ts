import { dovetailPath, type EdgePathPoint } from "@/domain/purifier/dovetailPath";

// #######################################
// Joint Setting Limits
// #######################################
//
// Finger and dovetail settings are each clamped to their own range, but some
// combinations of in-range values still describe a joint that cannot be cut: its
// outline folds back over itself. These limits keep to shapes that exist. All values
// are multiples of the material thickness, the kerf included.

// Material left between neighboring slots when "Finger play" is at its most.
const MIN_FINGER_LAND = 0.05;

// Finger play widens each slot into the space beside it, so at the full space
// neighboring slots meet and nothing is left between them.
export function limitFingerPlay(play: number, space: number): number {
  const most = Math.round((space - MIN_FINGER_LAND) * 10000) / 10000;
  return Math.min(play, most);
}

// The steepest taper, up to the one asked for, that this size and depth can hold.
// Tried on the real tooth shape rather than a formula, since how the rounded corners
// and the kerf interact decides it, so any taper that already cut cleanly is kept.
// Steps down a degree at a time; a square-sided joint (0) always fits.
export function limitDovetailTaper(taper: number, size: number, depth: number, kerf: number): number {
  let limited = taper;
  while (limited > 0 && dovetailFolds(limited, size, depth, kerf)) {
    limited = Math.max(0, Math.ceil(limited) - 1);
  }
  return limited;
}

// Whether a short run of tails or of their sockets crosses itself once cut.
function dovetailFolds(taper: number, size: number, depth: number, kerf: number): boolean {
  const shape = { sizeMultiplier: size, depthMultiplier: depth, taper };
  const threeTails = 6 * size + 1e-6;
  return ([1, -1] as const).some((polarity) => {
    const path = dovetailPath(threeTails, 1, shape, polarity) ?? [];
    return pathFolds(offsetPath([{ u: 0, v: 0 }, ...path], kerf));
  });
}

// The kerf offset the cut outline gets, along an open run of points. Null where the
// path turns straight back on itself or stands still, which has no offset at all.
function offsetPath(path: readonly EdgePathPoint[], distance: number): readonly EdgePathPoint[] | null {
  const normals: EdgePathPoint[] = [];
  for (let i = 1; i < path.length; i += 1) {
    const du = path[i].u - path[i - 1].u;
    const dv = path[i].v - path[i - 1].v;
    const length = Math.hypot(du, dv);
    if (length < 1e-9) {
      return null;
    }
    normals.push({ u: dv / length, v: -du / length });
  }
  const moved: EdgePathPoint[] = [];
  for (let i = 0; i < path.length; i += 1) {
    const before = normals[Math.max(0, i - 1)];
    const after = normals[Math.min(normals.length - 1, i)];
    const miter = 1 + before.u * after.u + before.v * after.v;
    if (miter < 1e-9) {
      return null;
    }
    moved.push({
      u: path[i].u + ((before.u + after.u) * distance) / miter,
      v: path[i].v + ((before.v + after.v) * distance) / miter,
    });
  }
  return moved;
}

function pathFolds(path: readonly EdgePathPoint[] | null): boolean {
  if (path === null) {
    return true;
  }
  const side = (a: EdgePathPoint, b: EdgePathPoint, c: EdgePathPoint): number =>
    (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);
  for (let i = 0; i + 1 < path.length; i += 1) {
    for (let j = i + 2; j + 1 < path.length; j += 1) {
      const [a, b, c, d] = [path[i], path[i + 1], path[j], path[j + 1]];
      if (side(a, b, c) * side(a, b, d) < -1e-12 && side(c, d, a) * side(c, d, b) < -1e-12) {
        return true;
      }
    }
  }
  return false;
}
