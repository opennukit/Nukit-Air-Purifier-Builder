import type { Millimeters } from "@/domain/units";

// #######################################
// Tempest Shared Leaf
// #######################################

// Topology-agnostic foundation: the input-model types, the wall vocabulary, and
// the family-independent sizing/cord/normalization helpers. This module imports
// NOTHING from model/sandwich/quad — it is the leaf both plan modules and the
// derived model build on top of, so there is no runtime import cycle between
// model.ts and the per-topology plans (sandwich.ts / quad.ts).

// #######################################
// Tempest Input Model
// #######################################

// ##############################
// Filter Arrangements
// ##############################

export type TempestHorizontalFilterSize = {
  readonly footprintWidth: Millimeters;
  readonly footprintDepth: Millimeters;
  readonly thickness: Millimeters;
};

export type TempestTowerFilterSize = {
  readonly faceWidth: Millimeters;
  readonly faceHeight: Millimeters;
  readonly thickness: Millimeters;
};

export type TempestFilterArrangement =
  | {
      readonly type: "single-horizontal-top-filter";
      readonly filter: TempestHorizontalFilterSize;
    }
  | {
      readonly type: "dual-horizontal-sandwich";
      readonly filter: TempestHorizontalFilterSize;
    }
  | {
      readonly type: "four-side-filter-tower";
      readonly filter: TempestTowerFilterSize;
      // A fifth filter on the bottom face (square filters only): adds a downward
      // intake filter holder under the air chamber, fed through the feet gap.
      readonly bottomFilter: boolean;
      // Length of the four corner feet that lift the box, in mm (0 = no feet).
      readonly feetLength: Millimeters;
    };

// ##############################
// Fan and Opening Settings
// ##############################

export type TempestWall = "front" | "back" | "left" | "right";

export type TempestWallMap<T> = {
  readonly front: T;
  readonly back: T;
  readonly left: T;
  readonly right: T;
};

// Wall normals, the sandwich cord, and the quad wall rect all run in-plane.
// Primitives and fanPatternCut genuinely need the full set of three.
export type TempestPlanarAxis = "x" | "y";
export type TempestExtrudeAxis = "x" | "y" | "z";

export type TempestFanCountRequest =
  | {
      readonly type: "automatic";
    }
  | {
      readonly type: "fixed";
      readonly count: number;
    };

export type TempestFanOpening =
  | {
      readonly type: "plain";
    }
  | {
      readonly type: "honeycomb";
      readonly hexFlatToFlat: Millimeters;
      readonly ribThickness: Millimeters;
      // false: clip partial hexes to the bore; true: keep only whole cells.
      readonly fullCellsOnly: boolean;
    };

// The 4-filter tower's top exhaust style: the default N×N grid of PC-fan cutouts,
// or a single central hole for a box/exhaust fan with up to two rings of screw
// holes (matches tempest-builder.html's "box/exhaust").
export type TempestTowerTopExhaust = "fan-grid" | "box-exhaust";

// One ring of evenly-spaced screw holes around the box/exhaust hole. radius is
// from the hole centre; screwHoles<=0 or screwDiameter<=0 or radius<=0 skips it.
export type TempestBoxExhaustRing = {
  readonly screwHoles: number;
  readonly screwDiameter: Millimeters;
  readonly radius: Millimeters;
};

// Resolved box/exhaust top: a central fan hole plus two screw-hole rings. Values
// here are already resolved (auto defaults expanded), so the geometry uses them
// directly.
export type TempestBoxExhaust = {
  readonly fanHoleSize: Millimeters;
  readonly ringOne: TempestBoxExhaustRing;
  readonly ringTwo: TempestBoxExhaustRing;
};

export type TempestFanSettings = {
  readonly diameter: Millimeters;
  readonly screwHoleDiameter: Millimeters;
  readonly wallRequests: TempestWallMap<TempestFanCountRequest>;
  readonly opening: TempestFanOpening;
  // Two-filter sandwich only: how many rows of wall fans to stack across the fan
  // chamber. Omitted means one. Capped at what the chamber width fits, so a stale
  // request on a narrow chamber falls back rather than overlapping a filter.
  readonly wallFanRows?: number;
  // Tower-only: toggles the top-panel fan grid. "automatic" (or omitted) keeps
  // the grid; a fixed count of 0 removes the top fans. Ignored by horizontal
  // layouts, which use wallRequests instead.
  readonly topFans?: TempestFanCountRequest;
  // Tower-only: a matching fan grid on the bottom plate, mirroring topFans. On when
  // "automatic" or a fixed count > 0; omitted or a fixed count of 0 leaves the
  // bottom solid. Forced off by Box/Exhaust and by the bottom filter (they are
  // mutually exclusive with bottom fans).
  readonly bottomFans?: TempestFanCountRequest;
  // Single-horizontal-top-filter ("One side") only: a fan grid on the solid plate
  // opposite the filter (the "Back" fan placement — that plate stands as the back
  // vertical wall in the printed/displayed pose). "automatic" fills a grid; omitted
  // or a fixed count of 0 leaves the plate solid. Ignored by every other layout.
  readonly bottomPlateFans?: TempestFanCountRequest;
  // Tower-only; defaults to "fan-grid" when omitted, and ignored by horizontal layouts.
  readonly topExhaust?: TempestTowerTopExhaust;
  // Tower box/exhaust geometry; only used when topExhaust === "box-exhaust".
  readonly boxExhaust: TempestBoxExhaust;
};

// ##############################
// Print Structure Settings
// ##############################

export type TempestFrameSettings = {
  readonly wallThickness: Millimeters;
  readonly outsideFlangeThickness: Millimeters;
  readonly rim: Millimeters;
  readonly chamferSize: Millimeters;
  readonly towerCornerPostChamfer: Millimeters;
  // Clearance added around the MEASURED filter so it slides into its cavity
  // instead of press-fitting; deliberately separate from the measurement so
  // users enter the filter's real size and the box adds the play itself.
  // Width/length add it per side (plain walls); the thickness pocket adds it
  // once — see filterPocketThickness.
  readonly filterFitClearance: Millimeters;
};

// The pocket a filter's THICKNESS sits in: the measured thickness plus the fit
// clearance ONCE — not per side. Both thickness faces seal against flanges, so
// every millimeter of slack here is an air-bypass path around the filter; one
// clearance is just enough to slide in without wedging. Every topology must
// take the pocket from here: the sandwich once inlined the bare thickness and
// printed press-fit pockets while the tower had the clearance.
export function filterPocketThickness(
  filterThickness: Millimeters,
  frame: Pick<TempestFrameSettings, "filterFitClearance">,
): Millimeters {
  return filterThickness + frame.filterFitClearance;
}

export type TempestFilterSlotSettings = {
  readonly wall: TempestWall;
  readonly clearance: Millimeters;
  readonly endMargin: Millimeters;
};

export type TempestCordPassThrough =
  | {
      readonly type: "none";
    }
  | {
      readonly type: "wall";
      readonly diameter: Millimeters;
      readonly wall: TempestWall;
      readonly side: "left" | "center" | "right";
      readonly cornerOffset: Millimeters;
      // Four-side tower only: route the cord down through the bottom plate (into the
      // feet standoff) instead of the top plate. `wall`/`side` still pick the corner.
      readonly towerBottomExit?: boolean;
    };

// The shipped cord hole: an 8 mm bore hugging the right corner of the right
// wall. The raw purifier settings expose only the diameter as a user choice;
// the placement is fixed.
export const defaultTempestCordPassThrough = {
  type: "wall",
  diameter: 10,
  wall: "right",
  side: "center",
  cornerOffset: 17,
} as const satisfies TempestCordPassThrough;

// Shared cord/fan overlap rule for the sandwich walls, used by BOTH the fan-row
// repack (sandwich.ts) and the residual-collision detector (cordFanCollision.ts) so
// the warning and the geometry can never drift apart.
export const SANDWICH_CORD_FAN_CLEARANCE_MM: Millimeters = 1;

export function sandwichCordFanReach(cordDiameter: Millimeters, fanDiameter: Millimeters): Millimeters {
  return cordDiameter / 2 + fanDiameter / 2 + SANDWICH_CORD_FAN_CLEARANCE_MM;
}

// A cord's along-wall position mapped into the local frame the fan positions use for
// that wall: front and right run with the cord, back and left mirror across the wall
// length (the geometry rotates those two walls by pi).
export function sandwichCordWallLocalPos(
  wall: TempestWall,
  cordPositionAlongWall: Millimeters,
  boxWidth: Millimeters,
  boxDepth: Millimeters,
): Millimeters {
  return wall === "front" || wall === "right" ? cordPositionAlongWall : (wall === "back" ? boxWidth : boxDepth) - cordPositionAlongWall;
}

export type TempestAlignmentPinSettings =
  | {
      readonly type: "disabled";
    }
  | {
      readonly type: "enabled";
      readonly diameter: Millimeters;
      readonly holeDepth: Millimeters;
      readonly spacing: Millimeters;
    };

// The cut filament piece is shorter than the combined hole depth so the seam
// can close fully with glue in the holes; the holes themselves stay holeDepth
// deep on each side.
export const PIN_GLUE_ROOM_MM: Millimeters = 2;

export function alignmentPinPieceLength(holeDepth: Millimeters): Millimeters {
  return 2 * holeDepth - PIN_GLUE_ROOM_MM;
}

export type TempestPrintBedVolume = {
  readonly width: Millimeters;
  readonly depth: Millimeters;
  readonly height: Millimeters;
};

export type TempestChunkIndex = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type TempestRenderTarget =
  | {
      readonly type: "assembly";
    }
  | {
      readonly type: "chunk";
      readonly chunkIndex: TempestChunkIndex;
      readonly moveToOrigin: boolean;
    };

export type TempestSettings = {
  readonly arrangement: TempestFilterArrangement;
  readonly fan: TempestFanSettings;
  readonly frame: TempestFrameSettings;
  // One-side "panel" only (single filter + a Back fan grid): the chamber depth
  // between the inside filter flange and the inside back wall. When omitted, the
  // one-side box height is driven by the fan diameter (the original wall-mount).
  readonly oneSidePanelDepth?: Millimeters;
  // Two-filter sandwich only: manual override for the gap between the two inside
  // filter flanges (where the fans sit), so oversized fan gaskets fit. When omitted,
  // the gap is fan-diameter driven.
  readonly twoFilterChamberDepth?: Millimeters;
  readonly filterSlot: TempestFilterSlotSettings;
  readonly cordPassThrough: TempestCordPassThrough;
  readonly alignmentPins: TempestAlignmentPinSettings;
  // Deboss each seam with a two-letter code (both chunk letters) on the inner
  // wall so glued pieces are easy to match. Only affects split (multi-chunk) prints.
  readonly chunkLabels: boolean;
  readonly printBed: TempestPrintBedVolume;
  readonly renderTarget: TempestRenderTarget;
};

// #######################################
// Shared Fan Sizing
// #######################################

// Keep these in step with the bodyDepth column of fanSpecs in
// domain/purifier/fans.ts, which the laser corner clearance reads. They are
// deliberately not imported: this module is the leaf the plan modules build on
// and it takes a raw diameter, including ones outside the fan catalog.
export function tempestFanBodyDepth(fanDiameter: Millimeters): Millimeters {
  if (fanDiameter === 120) {
    return 25;
  }
  if (fanDiameter === 140) {
    return 27;
  }
  return fanDiameter * FAN_BODY_DEPTH_RATIO;
}

export function tempestFanScrewPitch(fanDiameter: Millimeters): Millimeters {
  if (fanDiameter === 120) {
    return 105;
  }
  if (fanDiameter === 140) {
    return 125;
  }
  return fanDiameter * FAN_SCREW_PITCH_RATIO;
}

export function fanSpacing(fanDiameter: Millimeters): Millimeters {
  return fanDiameter + FAN_TO_FAN_GAP_MM;
}

// #######################################
// Shared Cord Helpers
// #######################################

export function horizontalCordOffset(settings: TempestSettings): Millimeters {
  if (settings.cordPassThrough.type === "none") {
    return 0;
  }
  return Math.max(settings.cordPassThrough.diameter / 2 + settings.frame.wallThickness + CORD_WALL_MARGIN_MM, settings.cordPassThrough.cornerOffset);
}

export function cordPositionAlongWall(wallLength: Millimeters, side: "left" | "center" | "right", offset: Millimeters): Millimeters {
  if (side === "center") {
    return wallLength / 2;
  }
  return side === "left" ? offset : wallLength - offset;
}

// #######################################
// Shared Numeric Normalization
// #######################################

export function finiteNonNegativeInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

// #######################################
// Wall Vocabulary
// #######################################

export const tempestWalls: readonly TempestWall[] = ["front", "back", "left", "right"];

// Builds a TempestWallMap by applying `build` to each wall. The key IS the wall,
// so consumers index by wall name rather than searching a positional array.
export function mapTempestWalls<T>(build: (wall: TempestWall) => T): TempestWallMap<T> {
  return {
    front: build("front"),
    back: build("back"),
    left: build("left"),
    right: build("right"),
  };
}

// #######################################
// Constants
// #######################################

// Shared fan sizing (family-specific spacing lives in sandwich.ts / quad.ts).
const FAN_TO_FAN_GAP_MM = 10; // minimum gap between adjacent fans (center spacing = diameter + this)
const FAN_BODY_DEPTH_RATIO = 0.19; // fallback body depth = diameter * this (off the 120/140 lookup)
const FAN_SCREW_PITCH_RATIO = 0.85; // fallback screw pitch = diameter * this (off the 120/140 lookup)

// Cord hole placement.
const CORD_WALL_MARGIN_MM = 1; // extra clearance past the wall when offsetting the cord hole from a corner
