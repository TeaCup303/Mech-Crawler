import { SURFACE_CONFIG } from "./surface_config.js";
import { TERRAIN_CONFIG } from "../terrain/terrain_config.js";
import {
    createBlockCache,
    findFloorDirectlyBelow,
    sampleColumnFloorAndCeiling
} from "../terrain/probes.js";
import { normalize } from "../locomotion/vector.js";

const FACE_NORMALS = {
    North: { x: 0, y: 0, z: -1 },
    South: { x: 0, y: 0, z: 1 },
    East: { x: 1, y: 0, z: 0 },
    West: { x: -1, y: 0, z: 0 },
    Up: { x: 0, y: 1, z: 0 },
    Down: { x: 0, y: -1, z: 0 }
};

function cross(a, b) {
    return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x
    };
}

/**
 * Classifies any 3D unit surface normal into FLOOR, SLOPE, WALL, or CEILING
 * based on tilt angle relative to World Up (0, 1, 0).
 */
export function classifySurfaceNormal(normal) {
    const clampedY = Math.max(-1, Math.min(1, normal.y));
    const tiltDeg = Math.acos(clampedY) * (180 / Math.PI);

    let kind = "CEILING";
    if (tiltDeg <= SURFACE_CONFIG.FLOOR_MAX_ANGLE_DEG) {
        kind = "FLOOR";
    } else if (tiltDeg <= SURFACE_CONFIG.SLOPE_MAX_ANGLE_DEG) {
        kind = "SLOPE";
    } else if (tiltDeg <= SURFACE_CONFIG.WALL_MAX_ANGLE_DEG) {
        kind = "WALL";
    }

    return { kind, tiltDeg };
}

/**
 * Estimates smooth 3D terrain normal across discrete voxel hills/stairs
 * using a dual-ring central-difference tangent cross product.
 */
export function detectFloorSurface(cache, pos, forward2D) {
    const anchor = findFloorDirectlyBelow(cache, pos, 8);
    if (!anchor.found) {
        return { found: false };
    }

    const distToFloor = pos.y - anchor.surfaceY;
    if (distToFloor > SURFACE_CONFIG.FLOOR_SCAN_RANGE) {
        return { found: false };
    }

    const fLen = Math.hypot(forward2D.x, forward2D.z);
    const fx = fLen > 0.001 ? forward2D.x / fLen : 0;
    const fz = fLen > 0.001 ? forward2D.z / fLen : 1;
    // Right vector in Minecraft world space (+X East, +Z South): R = (-fz, fx) so R x F = +Y
    const rx = -fz;
    const rz = fx;

    const refY = anchor.surfaceY;

    function sampleSlopeRing(radius) {
        const scanUp = Math.max(1.2, radius * 2.0);
        const scanDown = Math.max(1.5, radius * 2.2);
        const maxSlopeDelta = Math.max(0.55, radius * 1.15);

        const sF = sampleColumnFloorAndCeiling(
            cache,
            pos.x + fx * radius,
            refY,
            pos.z + fz * radius,
            scanUp,
            scanDown,
            true
        );
        const sB = sampleColumnFloorAndCeiling(
            cache,
            pos.x - fx * radius,
            refY,
            pos.z - fz * radius,
            scanUp,
            scanDown,
            true
        );
        const sR = sampleColumnFloorAndCeiling(
            cache,
            pos.x + rx * radius,
            refY,
            pos.z + rz * radius,
            scanUp,
            scanDown,
            true
        );
        const sL = sampleColumnFloorAndCeiling(
            cache,
            pos.x - rx * radius,
            refY,
            pos.z - rz * radius,
            scanUp,
            scanDown,
            true
        );

        const resolveH = (s) => {
            if (!s.found) return refY;
            const d = s.surfaceY - refY;
            return Math.abs(d) <= maxSlopeDelta ? s.surfaceY : refY;
        };

        const hF = resolveH(sF);
        const hB = resolveH(sB);
        const hR = resolveH(sR);
        const hL = resolveH(sL);

        const rawDf = (hF - hB) / (2 * radius);
        const rawDr = (hR - hL) / (2 * radius);

        return {
            df: Math.max(-1.0, Math.min(1.0, rawDf)),
            dr: Math.max(-1.0, Math.min(1.0, rawDr))
        };
    }

    const inner = sampleSlopeRing(SURFACE_CONFIG.SLOPE_SAMPLE_INNER);
    const outer = sampleSlopeRing(SURFACE_CONFIG.SLOPE_SAMPLE_OUTER);

    const slopeF = inner.df * 0.55 + outer.df * 0.45;
    const slopeR = inner.dr * 0.55 + outer.dr * 0.45;

    const tangentF = { x: fx, y: slopeF, z: fz };
    const tangentR = { x: rx, y: slopeR, z: rz };

    // N = tangentR x tangentF points UP (+Y) out of the terrain surface
    const normal = normalize(cross(tangentR, tangentF));
    const { kind, tiltDeg } = classifySurfaceNormal(normal);

    return {
        found: true,
        kind,
        tiltDeg,
        normal,
        distance: Math.max(0, distToFloor),
        contactPoint: {
            x: pos.x,
            y: anchor.surfaceY,
            z: pos.z
        }
    };
}

/**
 * Scans 8 horizontal directions at two vertical tiers (body & upper tier) so
 * true multi-block walls/cliffs are detected and blended into a smooth 3D wall normal
 * (supporting both cardinal walls and 45-degree diagonal cliff walls), while ignoring 1-block steps.
 */
export function detectWallSurface(dimension, cache, pos, forward2D) {
    const fLen = Math.hypot(forward2D.x, forward2D.z);
    const fx = fLen > 0.001 ? forward2D.x / fLen : 0;
    const fz = fLen > 0.001 ? forward2D.z / fLen : 1;

    const maxRange = SURFACE_CONFIG.WALL_SCAN_RANGE;
    const anglesDeg = [0, 45, -45, 90, -90, 135, -135, 180];

    let sumNx = 0;
    let sumNy = 0;
    let sumNz = 0;
    let bestHit = null;
    let bestScore = -Infinity;

    for (const deg of anglesDeg) {
        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const dir = {
            x: fx * c - fz * s,
            y: 0,
            z: fx * s + fz * c
        };

        try {
            // Tier 1: body center level
            const hitLow = dimension.getBlockFromRay(
                { x: pos.x, y: pos.y + TERRAIN_CONFIG.ENTITY_HEIGHT * 0.5, z: pos.z },
                dir,
                {
                    maxDistance: maxRange,
                    includePassableBlocks: false,
                    includeLiquidBlocks: false
                }
            );
            if (!hitLow?.block) continue;

            const bx = hitLow.block.location.x;
            const by = hitLow.block.location.y;
            const bz = hitLow.block.location.z;

            // Verify this is an actual multi-block vertical wall (block above `by + 1` is also solid!)
            // rather than a 1-block walkable step
            const upperBlock = cache.getBlock(bx, by + 1, bz);
            if (!upperBlock.solid) continue;

            const faceNormal = FACE_NORMALS[hitLow.face] || {
                x: -dir.x,
                y: 0,
                z: -dir.z
            };
            const fl = hitLow.faceLocation || { x: 0.5, y: 0.5, z: 0.5 };
            const hitPt = {
                x: bx + fl.x,
                y: by + fl.y,
                z: bz + fl.z
            };
            const dist = Math.hypot(hitPt.x - pos.x, hitPt.z - pos.z);

            // Forward bias so walls in front of heading take priority over walls behind
            const forwardBias = deg === 0 ? 1.35 : Math.abs(deg) <= 45 ? 1.15 : 0.85;
            const weight = Math.max(0.1, maxRange - dist + 0.25) * forwardBias;

            sumNx += faceNormal.x * weight;
            sumNy += faceNormal.y * weight;
            sumNz += faceNormal.z * weight;

            if (weight > bestScore) {
                bestScore = weight;
                bestHit = { hitPt, dist, faceNormal };
            }
        } catch (e) {}
    }

    if (!bestHit) {
        return { found: false };
    }

    const blendedNormal = normalize({ x: sumNx, y: sumNy, z: sumNz });
    const normal =
        Math.hypot(blendedNormal.x, blendedNormal.y, blendedNormal.z) > 0.1
            ? blendedNormal
            : bestHit.faceNormal;
    const { kind, tiltDeg } = classifySurfaceNormal(normal);

    return {
        found: true,
        kind: kind === "WALL" ? "WALL" : "WALL",
        tiltDeg,
        normal,
        distance: bestHit.dist,
        contactPoint: bestHit.hitPt
    };
}

/**
 * Scans overhead blocks to detect flat or vaulted cave ceilings and estimate downward normal.
 */
export function detectCeilingSurface(dimension, pos, forward2D) {
    const maxRange = SURFACE_CONFIG.CEILING_SCAN_RANGE;
    const originY = pos.y + TERRAIN_CONFIG.ENTITY_HEIGHT * 0.80;

    const fLen = Math.hypot(forward2D.x, forward2D.z);
    const fx = fLen > 0.001 ? forward2D.x / fLen : 0;
    const fz = fLen > 0.001 ? forward2D.z / fLen : 1;
    const rx = -fz;
    const rz = fx;
    const d = 0.85;

    function castUp(ox, oz) {
        try {
            const hit = dimension.getBlockFromRay(
                { x: pos.x + ox, y: originY, z: pos.z + oz },
                { x: 0, y: 1, z: 0 },
                {
                    maxDistance: maxRange,
                    includePassableBlocks: false,
                    includeLiquidBlocks: false
                }
            );
            if (!hit?.block) return null;
            const by = hit.block.location.y;
            const fy = hit.faceLocation ? hit.faceLocation.y : 0;
            const localBottom = fy <= 0.02 || fy >= 0.98 ? 0.0 : Math.max(0.0, fy);
            const ceilY = by + localBottom;
            return {
                x: pos.x + ox,
                y: ceilY,
                z: pos.z + oz,
                dist: Math.max(0, ceilY - (pos.y + TERRAIN_CONFIG.ENTITY_HEIGHT))
            };
        } catch (e) {
            return null;
        }
    }

    const cCenter = castUp(0, 0);
    const cF = castUp(fx * d, fz * d);
    const cB = castUp(-fx * d, -fz * d);
    const cR = castUp(rx * d, rz * d);
    const cL = castUp(-rx * d, -rz * d);

    const hits = [cCenter, cF, cB, cR, cL].filter(Boolean);
    if (!cCenter && hits.length < 2) {
        return { found: false };
    }

    const primary = cCenter || hits[0];
    const hF = cF ? cF.y : primary.y;
    const hB = cB ? cB.y : primary.y;
    const hR = cR ? cR.y : primary.y;
    const hL = cL ? cL.y : primary.y;

    const slopeF = (hF - hB) / (2 * d);
    const slopeR = (hR - hL) / (2 * d);

    const tangentF = { x: fx, y: slopeF, z: fz };
    const tangentR = { x: rx, y: slopeR, z: rz };

    // Downward normal pointing out of the ceiling into the cave (-Y)
    const normal = normalize(cross(tangentF, tangentR));
    const { tiltDeg } = classifySurfaceNormal(normal);

    return {
        found: true,
        kind: "CEILING",
        tiltDeg,
        normal,
        distance: primary.dist,
        contactPoint: {
            x: primary.x,
            y: primary.y,
            z: primary.z
        }
    };
}

/**
 * Full 360-degree P3 Surface Detection pass around an entity.
 * Detects Floor/Slope, Wall, and Ceiling simultaneously, returning individual
 * surface contacts as well as the active primary surface normal.
 */
const NOT_FOUND_SURFACE = Object.freeze({ found: false });

export function scanSurfaces360(
    dimension,
    pos,
    forwardDir,
    preferredSurfaceMode = "AUTO_GROUND",
    existingCache = null,
    fullTelemetryScan = false
) {
    const cache = existingCache || createBlockCache(dimension);
    const forward2D = {
        x: forwardDir.x || 0,
        z: forwardDir.z || 0
    };

    // Fast-path: only execute the surface detectors actually needed for the active mode
    // unless `ANY_NEAREST` or `fullTelemetryScan` is requested!
    const needAll = fullTelemetryScan || preferredSurfaceMode === "ANY_NEAREST";
    const floor =
        needAll || preferredSurfaceMode === "AUTO_GROUND"
            ? detectFloorSurface(cache, pos, forward2D)
            : NOT_FOUND_SURFACE;
    const wall =
        needAll || preferredSurfaceMode === "WALL"
            ? detectWallSurface(dimension, cache, pos, forward2D)
            : NOT_FOUND_SURFACE;
    const ceiling =
        needAll || preferredSurfaceMode === "CEILING"
            ? detectCeilingSurface(dimension, pos, forward2D)
            : NOT_FOUND_SURFACE;

    let activeSurface = {
        found: false,
        kind: "AIRBORNE",
        tiltDeg: 0,
        normal: { x: 0, y: 1, z: 0 },
        distance: Infinity,
        contactPoint: pos
    };

    if (preferredSurfaceMode === "WALL" && wall.found) {
        activeSurface = wall;
    } else if (preferredSurfaceMode === "CEILING" && ceiling.found) {
        activeSurface = ceiling;
    } else if (preferredSurfaceMode === "ANY_NEAREST") {
        const candidates = [floor, wall, ceiling].filter((s) => s.found);
        if (candidates.length > 0) {
            candidates.sort((a, b) => a.distance - b.distance);
            activeSurface = candidates[0];
        }
    } else {
        // Default P2/P3 ground locomotion mode: align to floor/slope if grounded,
        // while keeping wall & ceiling detections live for P3 telemetry and P4 transitions!
        if (floor.found) {
            activeSurface = floor;
        }
    }

    return {
        cache,
        activeSurface,
        floor,
        wall,
        ceiling
    };
}
