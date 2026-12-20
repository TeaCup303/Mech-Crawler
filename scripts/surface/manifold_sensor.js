import { normalize } from "../locomotion/vector.js";

const FACE_NORMALS = {
    North: { x: 0, y: 0, z: -1 },
    South: { x: 0, y: 0, z: 1 },
    East: { x: 1, y: 0, z: 0 },
    West: { x: -1, y: 0, z: 0 },
    Up: { x: 0, y: 1, z: 0 },
    Down: { x: 0, y: -1, z: 0 }
};

function dot(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function parallelTransport(v, nFrom, nTo) {
    const u1 = normalize(nFrom);
    const u2 = normalize(nTo);
    const c = dot(u1, u2);
    let out = v;
    if (c > -0.995) {
        const k = dot(u2, v) / (1.0 + c);
        out = {
            x: v.x - k * (u1.x + u2.x),
            y: v.y - k * (u1.y + u2.y),
            z: v.z - k * (u1.z + u2.z)
        };
    }
    const d = dot(out, u2);
    return normalize({
        x: out.x - u2.x * d,
        y: out.y - u2.y * d,
        z: out.z - u2.z * d
    });
}

function isPointInsideSolid(cache, pt) {
    const bx = Math.floor(pt.x);
    const by = Math.floor(pt.y);
    const bz = Math.floor(pt.z);
    const entry = cache.getBlock(bx, by, bz);
    if (!entry.solid) return false;
    const topY = cache.getTopY(bx, by, bz, entry);
    const botY = cache.getBottomY(bx, by, bz, entry);
    return pt.y > botY + 0.005 && pt.y < topY - 0.005;
}

/**
 * Validated forward whisker raycast (rejects inside-solid origins and back-facing hits).
 */
export function castValidatedWhisker(dim, cache, origin, dir, maxDistance) {
    if (maxDistance <= 0.02) return null;
    const dLen = Math.hypot(dir.x, dir.y, dir.z);
    if (dLen < 0.001) return null;
    const nd = { x: dir.x / dLen, y: dir.y / dLen, z: dir.z / dLen };

    if (isPointInsideSolid(cache, origin)) {
        return null;
    }

    try {
        const hit = dim.getBlockFromRay(origin, nd, {
            maxDistance,
            includePassableBlocks: false,
            includeLiquidBlocks: false
        });
        if (!hit?.block) return null;

        const fn = FACE_NORMALS[hit.face];
        if (!fn || dot(fn, nd) > -0.05) return null;

        const b = hit.block.location;
        const fl = hit.faceLocation || { x: 0.5, y: 0.5, z: 0.5 };
        let px = b.x + fl.x;
        let py = b.y + fl.y;
        let pz = b.z + fl.z;

        if (hit.face === "Up") {
            const entry = cache.getBlock(b.x, b.y, b.z);
            py = entry.solid ? cache.getTopY(b.x, b.y, b.z, entry) : b.y + 1.0;
        } else if (hit.face === "Down") {
            const entry = cache.getBlock(b.x, b.y, b.z);
            py = entry.solid ? cache.getBottomY(b.x, b.y, b.z, entry) : b.y;
        } else if (hit.face === "East") {
            px = b.x + 1.0;
        } else if (hit.face === "West") {
            px = b.x;
        } else if (hit.face === "South") {
            pz = b.z + 1.0;
        } else if (hit.face === "North") {
            pz = b.z;
        }

        const dist = Math.hypot(px - origin.x, py - origin.y, pz - origin.z);
        return {
            point: { x: px, y: py, z: pz },
            normal: fn,
            face: hit.face,
            blockX: b.x,
            blockY: b.y,
            blockZ: b.z,
            distance: dist
        };
    } catch {
        return null;
    }
}

/**
 * Resolves an exposed push-out normal if `pt` happens to sit inside block `(bx, by, bz)`.
 */
function resolveInsideBlockNormal(cache, pt, bx, by, bz, botY, topY, fallbackNormal) {
    let bestDist = Infinity;
    let bestN = fallbackNormal;
    let bestQ = { x: pt.x, y: pt.y, z: pt.z };

    if (!cache.getBlock(bx, by + 1, bz).solid) {
        const d = Math.abs(topY - pt.y);
        if (d < bestDist) {
            bestDist = d;
            bestN = { x: 0, y: 1, z: 0 };
            bestQ = { x: pt.x, y: topY, z: pt.z };
        }
    }
    if (!cache.getBlock(bx, by - 1, bz).solid) {
        const d = Math.abs(pt.y - botY);
        if (d < bestDist) {
            bestDist = d;
            bestN = { x: 0, y: -1, z: 0 };
            bestQ = { x: pt.x, y: botY, z: pt.z };
        }
    }
    if (!cache.getBlock(bx + 1, by, bz).solid) {
        const d = Math.abs(bx + 1.0 - pt.x);
        if (d < bestDist) {
            bestDist = d;
            bestN = { x: 1, y: 0, z: 0 };
            bestQ = { x: bx + 1.0, y: pt.y, z: pt.z };
        }
    }
    if (!cache.getBlock(bx - 1, by, bz).solid) {
        const d = Math.abs(pt.x - bx);
        if (d < bestDist) {
            bestDist = d;
            bestN = { x: -1, y: 0, z: 0 };
            bestQ = { x: bx, y: pt.y, z: pt.z };
        }
    }
    if (!cache.getBlock(bx, by, bz + 1).solid) {
        const d = Math.abs(bz + 1.0 - pt.z);
        if (d < bestDist) {
            bestDist = d;
            bestN = { x: 0, y: 0, z: 1 };
            bestQ = { x: pt.x, y: pt.y, z: bz + 1.0 };
        }
    }
    if (!cache.getBlock(bx, by, bz - 1).solid) {
        const d = Math.abs(pt.z - bz);
        if (d < bestDist) {
            bestDist = d;
            bestN = { x: 0, y: 0, z: -1 };
            bestQ = { x: pt.x, y: pt.y, z: bz };
        }
    }

    return { point: bestQ, normal: bestN, distance: 0 };
}

/**
 * Exact 3D Euclidean Closest-Point Voxel Signed Distance Field (SDF) on `BlockCache`.
 *
 * Unlike axis-aligned raycasts (which ALL miss at 45° outside a 90° outer corner!),
 * `argmin ||pt - clamp(pt, BlockAABB)||` finds the exact closest face, edge, or corner
 * of the solid voxel union in O(1) cached integer lookups:
 * - On flat floors/walls/ceilings -> exact face point & pure cardinal normal.
 * - On ANY 90° outer edge (Roof -> Wall, Wall -> Adjacent Pillar Wall `ddddR -> T`,
 *   Ceiling -> Outer Wall) -> `Q` pins directly to the voxel edge line and `normal = normalize(pt - Q)`
 *   rotates continuously 0° -> 45° -> 90° around the corner with zero blind spots!
 */
export function queryClosestVoxelSDF(cache, pt, maxRadius, preferNormal) {
    const minBx = Math.floor(pt.x - maxRadius);
    const maxBx = Math.floor(pt.x + maxRadius);
    const minBy = Math.floor(pt.y - maxRadius);
    const maxBy = Math.floor(pt.y + maxRadius);
    const minBz = Math.floor(pt.z - maxRadius);
    const maxBz = Math.floor(pt.z + maxRadius);

    let bestScore = Infinity;
    let bestPoint = null;
    let bestNormal = null;
    let bestDist = Infinity;

    for (let bx = minBx; bx <= maxBx; bx++) {
        for (let by = minBy; by <= maxBy; by++) {
            for (let bz = minBz; bz <= maxBz; bz++) {
                const entry = cache.getBlock(bx, by, bz);
                if (!entry.solid) continue;

                const botY = cache.getBottomY(bx, by, bz, entry);
                const topY = cache.getTopY(bx, by, bz, entry);

                const qx = clamp(pt.x, bx, bx + 1.0);
                const qy = clamp(pt.y, botY, topY);
                const qz = clamp(pt.z, bz, bz + 1.0);

                const vx = pt.x - qx;
                const vy = pt.y - qy;
                const vz = pt.z - qz;
                const dist = Math.hypot(vx, vy, vz);
                if (dist > maxRadius) continue;

                let cn;
                let cq;
                if (dist < 0.0005) {
                    const resolved = resolveInsideBlockNormal(
                        cache,
                        pt,
                        bx,
                        by,
                        bz,
                        botY,
                        topY,
                        preferNormal
                    );
                    cn = resolved.normal;
                    cq = resolved.point;
                } else {
                    cn = { x: vx / dist, y: vy / dist, z: vz / dist };
                    cq = { x: qx, y: qy, z: qz };
                }

                // Ignore back-sides opposite to current adhesion hemisphere (> 115° flip)
                const align = dot(cn, preferNormal);
                if (align < -0.42) continue;

                // Subtle continuity bias prevents snapping back to the old face right after an inner-corner climb
                const score = dist * (1.0 - 0.14 * Math.max(0, align));
                if (score < bestScore) {
                    bestScore = score;
                    bestDist = dist;
                    bestPoint = cq;
                    bestNormal = cn;
                }
            }
        }
    }

    if (!bestPoint || !bestNormal) return null;

    // Cleanly snap pure flat-face normals (> 0.985) to eliminate floating-point micro-tilt,
    // while preserving exact continuous arc normals (0.0 .. 0.985) across all 90° outer corners!
    let snappedNormal = bestNormal;
    let isCornerArc = true;
    if (Math.abs(bestNormal.x) > 0.985) {
        snappedNormal = { x: Math.sign(bestNormal.x), y: 0, z: 0 };
        isCornerArc = false;
    } else if (Math.abs(bestNormal.y) > 0.985) {
        snappedNormal = { x: 0, y: Math.sign(bestNormal.y), z: 0 };
        isCornerArc = false;
    } else if (Math.abs(bestNormal.z) > 0.985) {
        snappedNormal = { x: 0, y: 0, z: Math.sign(bestNormal.z) };
        isCornerArc = false;
    }

    return {
        point: bestPoint,
        normal: snappedNormal,
        distance: bestDist,
        isCornerArc
    };
}

/**
 * Pivot-Centric 3D Surface Manifold Sensor (Inner-Whisker + Voxel Closest-Point SDF).
 */
export function senseSurfaceManifold(
    dim,
    cache,
    C,
    currentNormal,
    moveDir,
    hasInput,
    driveSpeed,
    metrics
) {
    const U = normalize(currentNormal || { x: 0, y: 1, z: 0 });
    const R1 = metrics.standoffForNormal(U);

    // --- IDLE MODE: Hold surface via Voxel SDF (even if paused at 45° right on an outer corner edge!) ---
    if (!hasInput) {
        const idleSdf = queryClosestVoxelSDF(cache, C, metrics.sdfSearchRadius, U);
        if (idleSdf) {
            const hn = idleSdf.normal;
            const r = metrics.standoffForNormal(hn);
            return {
                hasContact: true,
                isCornerOrbit: idleSdf.isCornerArc,
                committedNormal: hn,
                orientNormal: hn,
                targetThorax: {
                    x: idleSdf.point.x + hn.x * r,
                    y: idleSdf.point.y + hn.y * r,
                    z: idleSdf.point.z + hn.z * r
                },
                tangentDir: { x: 0, y: 0, z: 0 }
            };
        }

        return {
            hasContact: false,
            isCornerOrbit: false,
            committedNormal: { x: 0, y: 1, z: 0 },
            orientNormal: { x: 0, y: 1, z: 0 },
            targetThorax: C,
            tangentDir: { x: 0, y: 0, z: 0 }
        };
    }

    // Ensure moveDir `F` lies cleanly in U's tangent plane
    const mDotU = dot(moveDir, U);
    const F = normalize({
        x: moveDir.x - U.x * mDotU,
        y: moveDir.y - U.y * mDotU,
        z: moveDir.z - U.z * mDotU
    });

    // --- 1. FORWARD WHISKERS: Detect Inner 90° Corners & Scale-Dependent Step-Over ---
    // Dual-tier (Thorax + Lower Shin) with ZERO dead-zone so small scales (0.2) always trigger 1-block climbs!
    const fwdHitHigh = castValidatedWhisker(dim, cache, C, F, metrics.forwardReach);
    const shinOrigin = {
        x: C.x - U.x * (R1 * 0.52),
        y: C.y - U.y * (R1 * 0.52),
        z: C.z - U.z * (R1 * 0.52)
    };
    const fwdHitLow = castValidatedWhisker(dim, cache, shinOrigin, F, metrics.forwardReach);

    let fwdHit = null;
    if (fwdHitHigh && dot(fwdHitHigh.normal, F) < -0.35) {
        fwdHit = fwdHitHigh;
    }
    if (
        fwdHitLow &&
        dot(fwdHitLow.normal, F) < -0.35 &&
        (!fwdHit || fwdHitLow.distance < fwdHit.distance)
    ) {
        fwdHit = fwdHitLow;
    }

    if (fwdHit) {
        const N2 = fwdHit.normal;

        // Scale-dependent Step-Over Check on Floor:
        // s = 0.2 -> stepOverLimit = 0.21m (climbs 1-block and 0.5-slab faces as true walls!)
        // s = 1.0 -> stepOverLimit = 1.05m (steps smoothly over 1-block ledges without tilting 90°!)
        if (U.y > 0.65 && Math.abs(N2.y) < 0.35) {
            const curSdf = queryClosestVoxelSDF(cache, C, metrics.sdfSearchRadius, U);
            const refFloorY = curSdf ? curSdf.point.y : C.y - R1;
            const hitEntry = cache.getBlock(fwdHit.blockX, fwdHit.blockY, fwdHit.blockZ);
            const blockTopY = hitEntry.solid
                ? cache.getTopY(fwdHit.blockX, fwdHit.blockY, fwdHit.blockZ, hitEntry)
                : fwdHit.blockY + 1.0;
            const stepRise = blockTopY - refFloorY;
            const aboveSolid = cache.getBlock(fwdHit.blockX, fwdHit.blockY + 1, fwdHit.blockZ).solid;

            if (!aboveSolid && stepRise > 0.02 && stepRise <= metrics.stepOverLimit) {
                const upNorm = { x: 0, y: 1, z: 0 };
                const rFloor = metrics.standoffForNormal(upNorm);
                const stepTarget = {
                    x: fwdHit.point.x - N2.x * Math.max(0.25, 0.45 * metrics.scale),
                    y: blockTopY + rFloor,
                    z: fwdHit.point.z - N2.z * Math.max(0.25, 0.45 * metrics.scale)
                };
                const climbTangent = normalize({
                    x: F.x,
                    y: clamp(stepRise / Math.max(0.30, fwdHit.distance), 0.40, 1.20),
                    z: F.z
                });
                return {
                    hasContact: true,
                    isCornerOrbit: true,
                    committedNormal: upNorm,
                    orientNormal: upNorm,
                    targetThorax: stepTarget,
                    tangentDir: climbTangent
                };
            }
        }

        // True 90° Inner Corner (Floor->Wall, Wall->Ceiling, Ceiling->Wall, Wall->Inner Wall)!
        // Climb direction along N2 is the projection of +U onto N2's tangent plane.
        const R2 = metrics.standoffForNormal(N2);
        const uDotN2 = dot(U, N2);
        let climbDir = normalize({
            x: U.x - N2.x * uDotN2,
            y: U.y - N2.y * uDotN2,
            z: U.z - N2.z * uDotN2
        });
        if (Math.hypot(climbDir.x, climbDir.y, climbDir.z) < 0.1) {
            climbDir = { x: 0, y: 1, z: 0 };
        }

        // Compute targetThorax relative to C's own tangent position (never yanked downward by shinOrigin!)
        const distAlongN2 = dot(
            {
                x: C.x - fwdHit.point.x,
                y: C.y - fwdHit.point.y,
                z: C.z - fwdHit.point.z
            },
            N2
        );
        const pushN2 = R2 - distAlongN2;
        const advanceClimb = Math.max(0.18, 0.42 * metrics.scale);

        const targetThorax = {
            x: C.x + N2.x * pushN2 + climbDir.x * advanceClimb,
            y: C.y + N2.y * pushN2 + climbDir.y * advanceClimb,
            z: C.z + N2.z * pushN2 + climbDir.z * advanceClimb
        };

        const blendNorm = normalize({
            x: U.x * 0.28 + N2.x * 0.72,
            y: U.y * 0.28 + N2.y * 0.72,
            z: U.z * 0.28 + N2.z * 0.72
        });

        return {
            hasContact: true,
            isCornerOrbit: true,
            committedNormal: N2,
            orientNormal: blendNorm,
            targetThorax,
            tangentDir: climbDir
        };
    }

    // --- 2. CONTINUOUS SURFACE & OUTER 90° CORNER ORBIT via VOXEL SDF ---
    // Probe ahead at C_probe = C + F * stepLookahead:
    // - On flat ground/wall/ceiling: Q sits directly beneath C_probe -> pure tangent motion.
    // - Past ANY outer edge (Roof -> Wall descent, Wall -> Pillar Wall `ddddR -> T`, Ceiling -> Outer Wall):
    //   Q pins to the exact voxel edge line and N_sdf rotates smoothly around the quarter-circle!
    const probePt = {
        x: C.x + F.x * metrics.stepLookahead,
        y: C.y + F.y * metrics.stepLookahead,
        z: C.z + F.z * metrics.stepLookahead
    };

    let sdf = queryClosestVoxelSDF(cache, probePt, metrics.sdfSearchRadius, U);
    if (!sdf) {
        sdf = queryClosestVoxelSDF(cache, C, metrics.sdfSearchRadius, U);
    }

    if (sdf) {
        const N_sdf = sdf.normal;
        const R_target = metrics.standoffForNormal(N_sdf);
        const targetThorax = {
            x: sdf.point.x + N_sdf.x * R_target,
            y: sdf.point.y + N_sdf.y * R_target,
            z: sdf.point.z + N_sdf.z * R_target
        };

        // Parallel-transport F from U onto N_sdf so velocity curves around the outer edge into the new wall!
        const curvedTangent = parallelTransport(F, U, N_sdf);
        const isOrbiting = sdf.isCornerArc || dot(U, N_sdf) < 0.96;

        return {
            hasContact: true,
            isCornerOrbit: isOrbiting,
            committedNormal: N_sdf,
            orientNormal: N_sdf,
            targetThorax,
            tangentDir: curvedTangent
        };
    }

    // --- 3. GENUINELY NO BLOCKS WITHIN SDF RADIUS: Airborne! ---
    return {
        hasContact: false,
        isCornerOrbit: false,
        committedNormal: { x: 0, y: 1, z: 0 },
        orientNormal: { x: 0, y: 1, z: 0 },
        targetThorax: C,
        tangentDir: F
    };
}
