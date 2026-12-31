import type { Millimeters } from "@/domain/units";

// #######################################
// Wall Fan Rows
// #######################################
//
// How rows of wall fans stack across a two-filter fan chamber. Shared by the 3D-print
// model and the laser and hand cut panels, so every fabrication method places the
// same rows for the same chamber.

// Center to center distance between adjacent fans: the fan plus the 10 mm gap that
// neighbors along a wall also keep.
const FAN_ROW_GAP_MM = 10;

function rowPitch(fanDiameter: Millimeters): Millimeters {
  return fanDiameter + FAN_ROW_GAP_MM;
}

// The most rows a chamber fits. `headroom` is the clearance one row gets beyond the
// fan itself (both sides together). Never below one, so a chamber set narrower than
// the fan keeps the single row it has always had.
export function maxFanRows(chamberDepth: Millimeters, fanDiameter: Millimeters, headroom: Millimeters): number {
  const stack = chamberDepth - headroom - fanDiameter;
  return Math.max(1, Math.floor(1 + stack / rowPitch(fanDiameter)));
}

// The rows to build for a request, capped at what fits.
export function fanRowsToBuild(requested: number, maximum: number): number {
  return Number.isFinite(requested) ? Math.min(maximum, Math.max(1, Math.floor(requested))) : 1;
}

// Row centers as offsets from the chamber midline, lowest first. Each row takes an
// equal share of the chamber, but never closer together than the minimum pitch.
export function fanRowOffsets(rows: number, chamberDepth: Millimeters, fanDiameter: Millimeters): readonly Millimeters[] {
  if (rows <= 1) {
    return [0];
  }
  const pitch = Math.max(rowPitch(fanDiameter), chamberDepth / rows);
  return Array.from({ length: rows }, (_, row) => (row - (rows - 1) / 2) * pitch);
}
