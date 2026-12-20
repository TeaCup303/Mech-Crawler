import { TERRAIN_CONFIG } from "../terrain/terrain_config.js";
import { findFloorDirectlyBelow } from "../terrain/probes.js";
import { isBoxClearAt, probeWallInDirection } from "./transition.js";
import { normalize } from "../locomotion/vector.js";
import { LOCOMOTION_MODES } from "../modes/mode_config.js";

const FACE_NORMALS = {
    North: { x: 0, y: 0, z: -1 },
    South: { x: 0, y: 0, z: 1 },
    East: { x: 1, y: 0, z: 0 },
    West: { x: -1, y: 0, z: 0 },
    Up: { x: 0, y: 1, z: 0 },
    Down: { x: 0, y: -1, z: 0 }
};

export function detectWaterAt(cache, x, refY, z) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const startBy = Math.floor(refY + 2.5);
    const endBy = Math.floor(refY - 5.0);

    let topWaterBy = null;
    for (let by = startBy; by >= endBy; by--) {
        const e = cache.getBlock(bx, by, bz);
        if (e.liquid) {
            if (topWaterBy === null) topWaterBy = by;
        } else if (topWaterBy !== null) {
            const bedY = e.solid ? cache.getTopY(bx, by, bz, e) : by + 1.0;
            const waterTopY = topWaterBy + 1.0;
            const depth = waterTopY - bedY;
            if (depth >= 0.95) {
                return { inWater: true, waterTopY, bedY, depth };
            }
            return { inWater: false };
        }
    }

    if (topWaterBy !== null) {
        return {
            inWater: true,
            waterTopY: topWaterBy + 1.0,
            bedY: endBy,
            depth: topWaterBy + 1.0 - endBy
        };
    }

    return { inWater: false };
}

export function classifyGoalSurface(cache, goal) {
    const bx = Math.floor(goal.x);
    const bz = Math.floor(goal.z);
    const hasY = typeof goal.y === "number" && Number.isFinite(goal.y);
    if (!hasY) {
        return {
            surfaceType: "GROUND",
            attachPos: goal,
            normal: { x: 0, y: 1, z: 0 }
        };
    }

    const clickedBy =
        typeof goal.blockY === "number" ? goal.blockY : Math.floor(goal.y - 0.5);

    const goalEntry = cache.getBlock(bx, Math.floor(goal.y), bz);
    if (goalEntry.liquid) {
        return {
            surfaceType: "WATER",
            attachPos: { x: goal.x, y: goal.y, z: goal.z },
            normal: { x: 0, y: 1, z: 0 }
        };
    }

    const standoffCeil =
        TERRAIN_CONFIG.ENTITY_HEIGHT +
        (LOCOMOTION_MODES.CEILING_CRAWL.ceilingStandoff || 0.28);

    if (goal.face === "Down") {
        const ceilBottomY = cache.getBottomY(
            bx,
            clickedBy,
            bz,
            cache.getBlock(bx, clickedBy, bz)
        );
        return {
            surfaceType: "CEILING",
            ceilBottomY,
            blockY: clickedBy,
            attachPos: {
                x: bx + 0.5,
                y: ceilBottomY - standoffCeil,
                z: bz + 0.5
            },
            normal: { x: 0, y: -1, z: 0 }
        };
    }

    const below1 = cache.getBlock(bx, clickedBy - 1, bz);
    const below2 = cache.getBlock(bx, clickedBy - 2, bz);
    const above1 = cache.getBlock(bx, clickedBy + 1, bz);
    // Explicit vertical wall side-face target (multi-block wall above OR multi-block sheer drop below)
    if (
        (above1.solid || (below1.solid && below2.solid)) &&
        (goal.face === "North" ||
            goal.face === "South" ||
            goal.face === "East" ||
            goal.face === "West")
    ) {
        const wn = FACE_NORMALS[goal.face];
        const standoffWall = TERRAIN_CONFIG.WALL_STANDOFF || 1.45;
        const faceCenter = {
            x: bx + 0.5 + wn.x * (0.5 + standoffWall),
            y: clickedBy + 0.5 - TERRAIN_CONFIG.ENTITY_HEIGHT * 0.5,
            z: bz + 0.5 + wn.z * (0.5 + standoffWall)
        };
        const floorUnderWall = findFloorDirectlyBelow(cache, faceCenter, 24);
        if (
            !floorUnderWall.found ||
            faceCenter.y - floorUnderWall.surfaceY >= TERRAIN_CONFIG.HOVER_HEIGHT + 0.4
        ) {
            return {
                surfaceType: "WALL",
                attachPos: faceCenter,
                normal: wn
            };
        }
    }

    if (
        !below1.solid &&
        !below1.liquid &&
        !below2.solid &&
        !below2.liquid &&
        (goal.face !== "Up" || above1.solid)
    ) {
        const floorCheck = findFloorDirectlyBelow(
            cache,
            { x: bx + 0.5, y: clickedBy - 0.5, z: bz + 0.5 },
            24
        );
        const gapToFloor = floorCheck.found
            ? clickedBy - floorCheck.surfaceY
            : 10;
        if (gapToFloor >= Math.max(2.2, TERRAIN_CONFIG.CLEARANCE_HEIGHT + 0.5)) {
            const ceilBottomY = cache.getBottomY(
                bx,
                clickedBy,
                bz,
                cache.getBlock(bx, clickedBy, bz)
            );
            return {
                surfaceType: "CEILING",
                ceilBottomY,
                blockY: clickedBy,
                attachPos: {
                    x: bx + 0.5,
                    y: ceilBottomY - standoffCeil,
                    z: bz + 0.5
                },
                normal: { x: 0, y: -1, z: 0 }
            };
        }
    }

    return {
        surfaceType: "GROUND",
        attachPos: { x: goal.x, y: goal.y, z: goal.z },
        normal: { x: 0, y: 1, z: 0 }
    };
}

/**
 * Samples the lowest exposed ceiling underside near `refCeilY` at (x, z).
 */
export function sampleCeilingUndersideAt(
    cache,
    x,
    refCeilY,
    z,
    maxDownStep = 2.5,
    maxUpStep = 2.5
) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const minBy = Math.floor(refCeilY - maxDownStep);
    const maxBy = Math.floor(refCeilY + maxUpStep);

    for (let by = minBy; by <= maxBy; by++) {
        const entry = cache.getBlock(bx, by, bz);
        if (!entry.solid) continue;

        const below = cache.getBlock(bx, by - 1, bz);
        if (below.solid) continue;

        const below2 = cache.getBlock(bx, by - 2, bz);
        if (below2.solid && cache.getTopY(bx, by - 2, bz, below2) > by - 1.05) {
            return { found: false, hitWall: true, ceilY: by };
        }

        const bottomY = cache.getBottomY(bx, by, bz, entry);
        return { found: true, hitWall: false, ceilY: bottomY, blockY: by };
    }

    // Check if column is solid wall/corbel across the expected air space below ceiling
    const checkWallBy = Math.floor(refCeilY - 1.2);
    if (
        cache.getBlock(bx, checkWallBy, bz).solid &&
        cache.getBlock(bx, checkWallBy - 1, bz).solid
    ) {
        return { found: false, hitWall: true, ceilY: refCeilY };
    }

    return { found: false, hitWall: false, ceilY: refCeilY };
}

export function isEntityAttachedToCeiling(cache, pos) {
    // Check 3-block local ceiling cache FIRST (0 C++ raycasts on open sky / exterior walls!)
    const ceilStandoff = LOCOMOTION_MODES.CEILING_CRAWL.ceilingStandoff || 0.68;
    const expectedCeilY = pos.y + TERRAIN_CONFIG.ENTITY_HEIGHT + ceilStandoff;
    const c = sampleCeilingUndersideAt(cache, pos.x, expectedCeilY, pos.z, 1.3, 1.5);
    if (
        !c.found ||
        c.ceilY - (pos.y + TERRAIN_CONFIG.ENTITY_HEIGHT) > ceilStandoff + 0.75
    ) {
        return { attached: false };
    }

    const floor = findFloorDirectlyBelow(cache, pos, 24);
    if (floor.found && pos.y - floor.surfaceY < TERRAIN_CONFIG.HOVER_HEIGHT + 0.55) {
        return { attached: false };
    }

    return { attached: true, ceilY: c.ceilY };
}

/**
 * Interior Connecting-Wall Bridge Finder!
 * Scans radially in 24 directions from `ceilingOrigin` while tracing continuous overhead ceiling blocks.
 * Guarantees:
 * 1) `mountPoint` and `basePoint` are strictly INSIDE the cave underneath an actual ceiling block
 *    (so it NEVER wanders out through an open arch/doorway onto exterior mountain slopes!).
 * 2) Handles corbelled cave arches (stepping back inward until a clear vertical climb shaft exists from floor to ceiling!).
 * 3) Rewards wide interior walls over narrow doorway corners.
 */
export function findCeilingBridgeWall(
    cache,
    entityPos,
    ceilingOrigin,
    startCeilY
) {
    const numRays = 24;
    const maxRadius = 18.0;
    const stepR = 0.70;
    const standoff = TERRAIN_CONFIG.WALL_STANDOFF || 1.50;
    const ceilOffset =
        TERRAIN_CONFIG.ENTITY_HEIGHT +
        (LOCOMOTION_MODES.CEILING_CRAWL.ceilingStandoff || 0.68);
    const boxHalfW = Math.max(0.36, TERRAIN_CONFIG.ENTITY_HALF_WIDTH - 0.06);
    const boxH = Math.max(0.74, TERRAIN_CONFIG.ENTITY_HEIGHT - 0.06);

    let bestCandidate = null;
    let bestScore = Infinity;

    for (let i = 0; i < numRays; i++) {
        const angle = (i / numRays) * Math.PI * 2;
        const dx = Math.cos(angle);
        const dz = Math.sin(angle);

        let runningCeilY = startCeilY;

        for (let r = 0.8; r <= maxRadius; r += stepR) {
            const sx = ceilingOrigin.x + dx * r;
            const sz = ceilingOrigin.z + dz * r;

            const sample = sampleCeilingUndersideAt(
                cache,
                sx,
                runningCeilY,
                sz,
                2.5,
                2.5
            );

            if (sample.hitWall) {
                const wallBx = Math.floor(sx);
                const wallBz = Math.floor(sz);

                // Back off inward toward the cave interior to find a clean vertical climb column
                // that STILL has the cave ceiling directly above it (handles corbelled arches!)
                let chosen = null;
                for (const backDist of [standoff + 0.12, standoff + 0.55, standoff + 1.00]) {
                    if (r - backDist < 0.2) continue;
                    const mx = sx - dx * backDist;
                    const mz = sz - dz * backDist;

                    // MUST still have cave ceiling directly overhead at (mx, mz)!
                    const mountCeil = sampleCeilingUndersideAt(
                        cache,
                        mx,
                        runningCeilY,
                        mz,
                        3.0,
                        2.5
                    );
                    if (!mountCeil.found) continue;

                    const mountY = mountCeil.ceilY - ceilOffset - 0.06;
                    const floorAtMount = findFloorDirectlyBelow(
                        cache,
                        { x: mx, y: mountY, z: mz },
                        28
                    );
                    if (!floorAtMount.found) continue;

                    const climbHeight = mountCeil.ceilY - floorAtMount.surfaceY;
                    if (climbHeight < TERRAIN_CONFIG.CLEARANCE_HEIGHT + 0.9) continue;

                    // Verify top mount box AND mid-shaft box are clear (no blocking overhang halfway up the shaft!)
                    if (!isBoxClearAt(cache, mx, mountY, mz, boxHalfW, boxH)) continue;
                    const midY = (floorAtMount.surfaceY + TERRAIN_CONFIG.HOVER_HEIGHT + mountY) * 0.5;
                    if (!isBoxClearAt(cache, mx, midY, mz, boxHalfW, boxH)) continue;

                    // Verify there actually IS a solid wall behind this shaft
                    const wallMidCheck = probeWallInDirection(
                        cache,
                        mx,
                        midY,
                        mz,
                        { x: dx, z: dz },
                        standoff + 1.35
                    );
                    if (!wallMidCheck.found) continue;

                    // Bonus preference if wall is a wide flat interior wall (neighbor wall blocks also solid!)
                    const midBy = Math.floor(midY + 0.3);
                    const perpX = Math.round(-dz);
                    const perpZ = Math.round(dx);
                    const leftSolid = cache.getBlock(
                        wallBx + perpX,
                        midBy,
                        wallBz + perpZ
                    ).solid;
                    const rightSolid = cache.getBlock(
                        wallBx - perpX,
                        midBy,
                        wallBz - perpZ
                    ).solid;
                    const flatWallBonus = leftSolid && rightSolid ? -1.8 : 0.0;

                    chosen = {
                        mx,
                        mz,
                        mountY,
                        mountCeilY: mountCeil.ceilY,
                        floorY: floorAtMount.surfaceY,
                        wallNormal: wallMidCheck.normal,
                        wallDir: { x: dx, z: dz },
                        flatWallBonus
                    };
                    break;
                }

                if (chosen) {
                    const distFromEntity = Math.hypot(
                        entityPos.x - chosen.mx,
                        entityPos.z - chosen.mz
                    );
                    const distToCeilGoal = Math.hypot(
                        ceilingOrigin.x - chosen.mx,
                        ceilingOrigin.z - chosen.mz
                    );
                    const score =
                        distFromEntity + distToCeilGoal * 0.95 + chosen.flatWallBonus;

                    if (score < bestScore) {
                        bestScore = score;
                        bestCandidate = {
                            found: true,
                            basePoint: {
                                x: chosen.mx,
                                y: chosen.floorY,
                                z: chosen.mz
                            },
                            mountPoint: {
                                x: chosen.mx,
                                y: chosen.mountY,
                                z: chosen.mz
                            },
                            wallNormal: chosen.wallNormal,
                            wallDir: chosen.wallDir,
                            floorY: chosen.floorY,
                            ceilY: chosen.mountCeilY
                        };
                    }
                }
                break;
            }

            if (!sample.found) {
                // Ceiling arch opened to empty sky along this ray -> abort ray!
                break;
            }

            runningCeilY = sample.ceilY;
        }
    }

    return bestCandidate || { found: false };
}

/**
 * Generates an explicit vertical interior Wall-Climb rollout from current `pos` up the chosen
 * interior cave wall shaft (`bridgeWall.mountPoint`) while maintaining surface-relative wall standoff,
 * AND appends the upcoming `CEILING_CRAWL` preview nodes so the full Floor->Wall->Ceiling line is visible!
 */
export function planInteriorWallToCeilingRollout(
    cache,
    startPos,
    bridgeWall,
    ceilingGoalPos,
    maxClimbSteps = 8
) {
    const standoff = TERRAIN_CONFIG.WALL_STANDOFF || 1.50;
    const ds = 0.80;
    const boxHalfW = Math.max(0.37, TERRAIN_CONFIG.ENTITY_HALF_WIDTH - 0.05);
    const boxH = Math.max(0.75, TERRAIN_CONFIG.ENTITY_HEIGHT - 0.05);
    const nodes = [
        {
            x: startPos.x,
            y: startPos.y,
            z: startPos.z,
            floorY: startPos.y,
            coreFloorY: startPos.y,
            ceilingY: bridgeWall.ceilY,
            minSafeY: -Infinity,
            maxSafeY: bridgeWall.mountPoint.y + 0.1,
            ceilingClamped: false,
            surfaceNormal: bridgeWall.wallNormal,
            kind: "START",
            isStep: false,
            isKnee: false,
            stepIndex: 0
        }
    ];

    let cx = startPos.x;
    let cy = startPos.y;
    let cz = startPos.z;
    const targetMountY = bridgeWall.mountPoint.y;

    for (let s = 1; s <= maxClimbSteps; s++) {
        if (cy >= targetMountY - 0.12) break;

        const nextY = Math.min(targetMountY, cy + ds);
        // Pull gently toward shaft X/Z while keeping 0.78m standoff from any corbelled wall blocks at `nextY`
        let candX = cx + (bridgeWall.mountPoint.x - cx) * 0.45;
        let candZ = cz + (bridgeWall.mountPoint.z - cz) * 0.45;
        let activeNormal = bridgeWall.wallNormal;

        const wall = probeWallInDirection(
            cache,
            candX,
            nextY,
            candZ,
            bridgeWall.wallDir,
            standoff + 1.35
        );
        if (wall.found) {
            activeNormal = wall.normal;
            const adjust = standoff - wall.distance;
            const adjX =
                candX + activeNormal.x * Math.max(-0.40, Math.min(0.55, adjust));
            const adjZ =
                candZ + activeNormal.z * Math.max(-0.40, Math.min(0.55, adjust));
            if (isBoxClearAt(cache, adjX, nextY, adjZ, boxHalfW, boxH)) {
                candX = adjX;
                candZ = adjZ;
            }
        }

        if (!isBoxClearAt(cache, candX, nextY, candZ, boxHalfW, boxH)) {
            // Corbel block jutting out from wall -> step inward away from wall along `activeNormal`!
            const stepInX = candX + activeNormal.x * 0.65;
            const stepInZ = candZ + activeNormal.z * 0.65;
            if (isBoxClearAt(cache, stepInX, nextY, stepInZ, boxHalfW, boxH)) {
                candX = stepInX;
                candZ = stepInZ;
            } else {
                break;
            }
        }

        cx = candX;
        cy = nextY;
        cz = candZ;

        nodes.push({
            x: cx,
            y: cy,
            z: cz,
            floorY: cy,
            coreFloorY: cy,
            ceilingY: bridgeWall.ceilY,
            minSafeY: -Infinity,
            maxSafeY: targetMountY + 0.1,
            ceilingClamped: false,
            surfaceNormal: activeNormal,
            kind: "WALL_CLIMB",
            isStep: true,
            isKnee: false,
            stepIndex: nodes.length
        });
    }

    // Append ceiling crawl preview nodes from the top of the wall straight to the Diamond Block!
    if (cy >= targetMountY - 0.8) {
        const ceilPreview = planCeilingCrawlRollout(
            cache,
            { x: cx, y: cy, z: cz },
            bridgeWall.ceilY,
            ceilingGoalPos,
            6
        );
        for (let i = 1; i < ceilPreview.nodes.length; i++) {
            const cn = ceilPreview.nodes[i];
            cn.stepIndex = nodes.length;
            nodes.push(cn);
        }
    }

    return {
        startFootprint: {
            found: true,
            supportFloorY: startPos.y,
            coreMaxFloorY: startPos.y,
            ceilingY: bridgeWall.ceilY,
            minSafeY: -Infinity,
            maxSafeY: targetMountY + 0.15,
            targetY: targetMountY,
            ceilingClamped: false,
            macroGrid: []
        },
        anchorFound: true,
        anchorSurfaceY: bridgeWall.floorY,
        wallModeActive: true,
        nodes,
        terminalState: "CONTINUING",
        primaryState: nodes[1]?.kind || "WALL_CLIMB",
        blockedMarker: null,
        chosenDetourSide: 0,
        pitchDeg: 90
    };
}

export function planCeilingCrawlRollout(
    cache,
    startPos,
    startCeilY,
    targetPos,
    maxSteps = 12
) {
    const stride = 0.85;
    const ceilOffset =
        TERRAIN_CONFIG.ENTITY_HEIGHT +
        (LOCOMOTION_MODES.CEILING_CRAWL.ceilingStandoff || 0.68);
    const r = Math.max(0.36, TERRAIN_CONFIG.ENTITY_HALF_WIDTH * 0.85);
    const boxHalfW = Math.max(0.38, TERRAIN_CONFIG.ENTITY_HALF_WIDTH - 0.05);
    const boxH = Math.max(0.75, TERRAIN_CONFIG.ENTITY_HEIGHT - 0.05);

    const rawNodes = [
        {
            x: startPos.x,
            y: startPos.y,
            z: startPos.z,
            floorY: startPos.y,
            coreFloorY: startPos.y,
            ceilingY: startCeilY,
            minSafeY: -Infinity,
            maxSafeY: startCeilY - TERRAIN_CONFIG.ENTITY_HEIGHT - 0.08,
            ceilingClamped: true,
            surfaceNormal: { x: 0, y: -1, z: 0 },
            kind: "START",
            isStep: false,
            isKnee: false,
            stepIndex: 0
        }
    ];

    let cx = startPos.x;
    let cz = startPos.z;
    let currCeilY = startCeilY;
    let terminalState = "CONTINUING";

    for (let stepIdx = 1; stepIdx <= maxSteps; stepIdx++) {
        const dx = targetPos.x - cx;
        const dz = targetPos.z - cz;
        const rem = Math.hypot(dx, dz);
        if (rem <= 0.08) {
            terminalState = "GOAL_REACHED";
            break;
        }

        const dir = { x: dx / rem, z: dz / rem };
        const stepLen = Math.min(rem, stride);
        const nx = cx + dir.x * stepLen;
        const nz = cz + dir.z * stepLen;

        const c0 = sampleCeilingUndersideAt(cache, nx, currCeilY, nz, 2.5, 2.5);
        if (!c0.found) {
            terminalState = c0.hitWall ? "BLOCKED_WALL" : "BLOCKED_CLIFF";
            break;
        }

        const corners = [
            sampleCeilingUndersideAt(cache, nx + r, c0.ceilY, nz + r, 2.0, 2.2),
            sampleCeilingUndersideAt(cache, nx + r, c0.ceilY, nz - r, 2.0, 2.2),
            sampleCeilingUndersideAt(cache, nx - r, c0.ceilY, nz + r, 2.0, 2.2),
            sampleCeilingUndersideAt(cache, nx - r, c0.ceilY, nz - r, 2.0, 2.2)
        ];

        let minCeilY = c0.ceilY;
        for (const c of corners) {
            if (c.found && c.ceilY < minCeilY) {
                minCeilY = c.ceilY;
            }
        }

        const cFR = corners[0].found ? corners[0].ceilY : c0.ceilY;
        const cBL = corners[3].found ? corners[3].ceilY : c0.ceilY;
        const slopeDiag = (cFR - cBL) / (2.8 * r);
        const ceilNormal = normalize({
            x: slopeDiag * 0.35,
            y: -1.0,
            z: slopeDiag * 0.35
        });

        let targetY = minCeilY - ceilOffset;
        if (!isBoxClearAt(cache, nx, targetY, nz, boxHalfW, boxH)) {
            if (isBoxClearAt(cache, nx, targetY - 0.45, nz, boxHalfW, boxH)) {
                targetY -= 0.45;
            } else {
                terminalState = "BLOCKED_WALL";
                break;
            }
        }

        rawNodes.push({
            x: nx,
            y: targetY,
            z: nz,
            floorY: targetY,
            coreFloorY: targetY,
            ceilingY: minCeilY,
            minSafeY: -Infinity,
            maxSafeY: minCeilY - TERRAIN_CONFIG.ENTITY_HEIGHT - 0.08,
            ceilingClamped: true,
            surfaceNormal: ceilNormal,
            kind: "CEILING_CRAWL",
            isStep: true,
            isKnee: false,
            stepIndex: stepIdx
        });

        cx = nx;
        cz = nz;
        currCeilY = c0.ceilY;
    }

    const maxDropPerStep = 0.52;
    for (let i = rawNodes.length - 2; i >= 1; i--) {
        const next = rawNodes[i + 1];
        const curr = rawNodes[i];
        if (next.y < curr.y - 0.05) {
            const preDuck = next.y + maxDropPerStep;
            if (
                preDuck < curr.y &&
                isBoxClearAt(cache, curr.x, preDuck, curr.z, boxHalfW, boxH)
            ) {
                curr.y = preDuck;
            }
        }
        if (next.maxSafeY < curr.y - 0.05) {
            const lipDuck = next.maxSafeY - 0.05;
            if (isBoxClearAt(cache, curr.x, lipDuck, curr.z, boxHalfW, boxH)) {
                curr.y = Math.min(curr.y, lipDuck);
            }
        }
    }

    return {
        startFootprint: {
            found: true,
            supportFloorY: startPos.y,
            coreMaxFloorY: startPos.y,
            ceilingY: startCeilY,
            minSafeY: -Infinity,
            maxSafeY: startCeilY - TERRAIN_CONFIG.ENTITY_HEIGHT - 0.08,
            targetY: startCeilY - ceilOffset,
            ceilingClamped: true,
            macroGrid: []
        },
        anchorFound: true,
        anchorSurfaceY: startPos.y,
        wallModeActive: true,
        nodes: rawNodes,
        terminalState,
        primaryState: "CEILING_CRAWL",
        blockedMarker: null,
        chosenDetourSide: 0,
        pitchDeg: 0
    };
}

/**
 * Ultra-fast O(1) voxel-cached wall plane probe (~4-6 block lookups, 0 raycasts!).
 * Computes exact analytical plane distance `(pos - facePlane) · normal` instead of quantized
 * ray-march steps so lateral wall standoff is completely free of sawtooth oscillation.
 */
export function probeWallFast(
    cache,
    x,
    y,
    z,
    dirXZ,
    maxDist = (TERRAIN_CONFIG.WALL_STANDOFF || 1.45) + 1.30
) {
    const dLen = Math.hypot(dirXZ.x, dirXZ.z);
    if (dLen < 0.001) return { found: false };
    const dx = dirXZ.x / dLen;
    const dz = dirXZ.z / dLen;

    const byLow = Math.floor(y + 0.20);
    const byHigh = Math.floor(y + TERRAIN_CONFIG.ENTITY_HEIGHT * 0.72);
    let lastBx = null;
    let lastBz = null;

    for (let d = 0.20; d <= maxDist; d += 0.46) {
        const sx = x + dx * d;
        const sz = z + dz * d;
        const bx = Math.floor(sx);
        const bz = Math.floor(sz);
        if (bx === lastBx && bz === lastBz) continue;
        lastBx = bx;
        lastBz = bz;

        let hitBy = null;
        const eLow = cache.getBlock(bx, byLow, bz);
        if (eLow.solid && y + 0.20 < cache.getTopY(bx, byLow, bz, eLow)) {
            hitBy = byLow;
        } else {
            const eHigh = cache.getBlock(bx, byHigh, bz);
            if (eHigh.solid) {
                hitBy = byHigh;
            }
        }
        if (hitBy === null) continue;

        // Require at least a 2-block vertical structure so tiny 1-block ground bumps aren't treated as walls
        if (
            !cache.getBlock(bx, hitBy + 1, bz).solid &&
            !cache.getBlock(bx, hitBy - 1, bz).solid
        ) {
            continue;
        }

        const openWest = !cache.getBlock(bx - 1, hitBy, bz).solid;
        const openEast = !cache.getBlock(bx + 1, hitBy, bz).solid;
        const openNorth = !cache.getBlock(bx, hitBy, bz - 1).solid;
        const openSouth = !cache.getBlock(bx, hitBy, bz + 1).solid;

        let nx = 0;
        let nz = 0;
        let contactX = sx;
        let contactZ = sz;

        if (dx > 0.12 && openWest) {
            nx -= 1;
            contactX = bx;
        } else if (dx < -0.12 && openEast) {
            nx += 1;
            contactX = bx + 1;
        }

        if (dz > 0.12 && openNorth) {
            nz -= 1;
            contactZ = bz;
        } else if (dz < -0.12 && openSouth) {
            nz += 1;
            contactZ = bz + 1;
        }

        if (nx === 0 && nz === 0) {
            if (openWest && dx >= 0) { nx = -1; contactX = bx; }
            else if (openEast && dx <= 0) { nx = 1; contactX = bx + 1; }
            else if (openNorth && dz >= 0) { nz = -1; contactZ = bz; }
            else if (openSouth && dz <= 0) { nz = 1; contactZ = bz + 1; }
            else { nx = -dx; nz = -dz; }
        }

        const normal = normalize({ x: nx, y: 0, z: nz });
        const exactDist = Math.max(
            0.05,
            (x - contactX) * normal.x + (z - contactZ) * normal.z
        );

        return {
            found: true,
            distance: exactDist,
            contactX,
            contactZ,
            normal,
            bx,
            by: hitBy,
            bz
        };
    }

    return { found: false };
}

const CARDINAL_WALL_DIRS = [
    { x: 1, z: 0 },
    { x: -1, z: 0 },
    { x: 0, z: 1 },
    { x: 0, z: -1 }
];

const DIAGONAL_WALL_DIRS = [
    { x: Math.SQRT1_2, z: Math.SQRT1_2 },
    { x: Math.SQRT1_2, z: -Math.SQRT1_2 },
    { x: -Math.SQRT1_2, z: Math.SQRT1_2 },
    { x: -Math.SQRT1_2, z: -Math.SQRT1_2 }
];

/**
 * Fast O(1) detector (~6-14 cached block lookups, 0 C++ raycasts!) checking whether the entity
 * is currently elevated off the ground floor and clinging to a vertical wall.
 */
export function detectAttachedWallAt(cache, pos, hintNormal = null) {
    const bx0 = Math.floor(pos.x);
    const bz0 = Math.floor(pos.z);
    const startBy = Math.floor(pos.y + 0.25);
    const minGroundCheckBy = Math.floor(pos.y - TERRAIN_CONFIG.HOVER_HEIGHT - 0.60);

    // Quick local floor check directly under `pos`: if normal walkable ground is within hover range, not wall-attached!
    for (let by = startBy; by >= minGroundCheckBy; by--) {
        const e = cache.getBlock(bx0, by, bz0);
        if (!e.solid) continue;
        if (cache.getBlock(bx0, by + 1, bz0).solid && by + 1 <= startBy) continue;
        const topY = cache.getTopY(bx0, by, bz0, e);
        if (topY <= pos.y + 0.35 && pos.y - topY < TERRAIN_CONFIG.HOVER_HEIGHT + 0.55) {
            return { attached: false, floorY: topY };
        }
    }

    const maxReach = (TERRAIN_CONFIG.WALL_STANDOFF || 1.45) + 0.95;

    if (hintNormal && Math.hypot(hintNormal.x, hintNormal.z) > 0.2) {
        const intoHint = { x: -hintNormal.x, z: -hintNormal.z };
        const w = probeWallFast(cache, pos.x, pos.y, pos.z, intoHint, maxReach);
        if (w.found) {
            return {
                attached: true,
                normal: w.normal,
                distance: w.distance,
                contactX: w.contactX,
                contactZ: w.contactZ
            };
        }
    }

    let best = null;
    for (const dir of CARDINAL_WALL_DIRS) {
        const w = probeWallFast(cache, pos.x, pos.y, pos.z, dir, maxReach);
        if (w.found && (!best || w.distance < best.distance)) {
            best = w;
        }
    }

    // Outer 90° corner quadrant fallback: only probed when all 4 cardinals miss!
    if (!best) {
        const diagReach = maxReach + 0.35;
        for (const dir of DIAGONAL_WALL_DIRS) {
            const w = probeWallFast(cache, pos.x, pos.y, pos.z, dir, diagReach);
            if (w.found && (!best || w.distance < best.distance)) {
                best = w;
            }
        }
    }

    if (best) {
        return {
            attached: true,
            normal: best.normal,
            distance: best.distance,
            contactX: best.contactX,
            contactZ: best.contactZ
        };
    }

    return { attached: false };
}

/**
 * Projects a mid-wall attach goal down to the walkable floor at the base of the wall
 * so Stage-1 Ground A* finishes in ~20 expansions instead of exhausting 1500 expansions!
 */
export function findWallBaseApproachPoint(cache, wallAttachGoal) {
    const floor = findFloorDirectlyBelow(cache, wallAttachGoal, 48);
    if (floor.found) {
        return {
            found: true,
            x: wallAttachGoal.x,
            y: floor.surfaceY,
            z: wallAttachGoal.z
        };
    }
    return {
        found: false,
        x: wallAttachGoal.x,
        y: wallAttachGoal.y,
        z: wallAttachGoal.z
    };
}

function findLocalShelfAt(cache, x, refY, z) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const topBy = Math.floor(refY + 0.35);
    for (let by = topBy; by >= topBy - 3; by--) {
        const e = cache.getBlock(bx, by, bz);
        if (!e.solid) continue;
        if (cache.getBlock(bx, by + 1, bz).solid) continue;
        const topY = cache.getTopY(bx, by, bz, e);
        if (topY <= refY + 0.45) {
            return { found: true, surfaceY: topY };
        }
    }
    return { found: false, surfaceY: refY };
}

/**
 * Continuous O(1) Voxel-Cached Vertical Wall Surface Rollout Planner.
 * - Supports unlimited horizontal & diagonal lateral distance across vertical walls (`maxSteps = 14`).
 * - Eliminates sawtooth standoff oscillation via exact analytical wall-plane distance (`probeWallFast`).
 * - Steps smoothly around 1-2 block wall pillars/corbels and wraps both Inner 90° and Outer 90° wall corners!
 * - Optionally crests over the top wall rim (`allowTopCrest`) when traversing along a cliff toward a plateau goal.
 */
export function planLateralWallRollout(
    cache,
    startPos,
    wallAttachGoal,
    goalWallNormal,
    options = {}
) {
    const maxSteps =
        typeof options === "number" ? options : options.maxSteps || 14;
    const allowTopCrest =
        typeof options === "object" && Boolean(options.allowTopCrest);
    const hoverHeight =
        (typeof options === "object" && options.hoverHeight) ||
        TERRAIN_CONFIG.HOVER_HEIGHT;

    const standoff = TERRAIN_CONFIG.WALL_STANDOFF || 1.45;
    const stride = 0.80;
    const boxHalfW = Math.max(0.36, TERRAIN_CONFIG.ENTITY_HALF_WIDTH - 0.04);
    const boxH = Math.max(0.75, TERRAIN_CONFIG.ENTITY_HEIGHT - 0.05);

    let currNormal = normalize(
        (typeof options === "object" && options.startWallNormal) ||
            goalWallNormal ||
            { x: 0, y: 0, z: 1 }
    );

    const nodes = [
        {
            x: startPos.x,
            y: startPos.y,
            z: startPos.z,
            floorY: startPos.y,
            coreFloorY: startPos.y,
            ceilingY: Infinity,
            minSafeY: -Infinity,
            maxSafeY: Infinity,
            ceilingClamped: false,
            surfaceNormal: currNormal,
            kind: "START",
            isStep: false,
            isKnee: false,
            stepIndex: 0
        }
    ];

    let cx = startPos.x;
    let cy = startPos.y;
    let cz = startPos.z;
    let terminalState = "CONTINUING";
    let wallLost = false;

    for (let stepIdx = 1; stepIdx <= maxSteps; stepIdx++) {
        const rawDx = wallAttachGoal.x - cx;
        const rawDy = wallAttachGoal.y - cy;
        const rawDz = wallAttachGoal.z - cz;
        const rem3D = Math.hypot(rawDx, rawDy, rawDz);

        if (rem3D <= 0.14) {
            terminalState = "GOAL_REACHED";
            break;
        }

        // Project step tangent to current wall whenever direct line would tunnel behind current wall face!
        let dirX = rawDx;
        let dirY = rawDy;
        let dirZ = rawDz;
        const dotOut = dirX * currNormal.x + dirZ * currNormal.z;
        if (dotOut < -0.25) {
            const tanX = dirX - currNormal.x * dotOut;
            const tanZ = dirZ - currNormal.z * dotOut;
            if (Math.hypot(tanX, tanZ) > 0.20) {
                dirX = tanX;
                dirZ = tanZ;
            }
        }
        const dirLen = Math.hypot(dirX, dirY, dirZ) || 1;
        const stepLen = Math.min(rem3D, stride);

        let nx = cx + (dirX / dirLen) * stepLen;
        let ny = cy + (dirY / dirLen) * stepLen;
        let nz = cz + (dirZ / dirLen) * stepLen;

        const intoCurr = { x: -currNormal.x, z: -currNormal.z };
        let wall = probeWallFast(
            cache,
            nx,
            ny,
            nz,
            intoCurr,
            standoff + 1.35
        );

        // If current wall face ended, check: (a) Top Rim Crest onto plateau, or (b) Outer 90° Corner Wrap!
        if (!wall.found) {
            if (allowTopCrest && ny >= cy - 0.1) {
                const overX = nx + intoCurr.x * (standoff * 0.80);
                const overZ = nz + intoCurr.z * (standoff * 0.80);
                const shelf = findLocalShelfAt(cache, overX, ny + 0.35, overZ);
                if (shelf.found) {
                    const crestY = Math.max(ny, shelf.surfaceY + hoverHeight);
                    if (isBoxClearAt(cache, overX, crestY, overZ, boxHalfW, boxH)) {
                        nodes.push({
                            x: overX,
                            y: crestY,
                            z: overZ,
                            floorY: shelf.surfaceY,
                            coreFloorY: shelf.surfaceY,
                            ceilingY: Infinity,
                            minSafeY: shelf.surfaceY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE,
                            maxSafeY: Infinity,
                            ceilingClamped: false,
                            surfaceNormal: normalize({
                                x: currNormal.x * 0.3,
                                y: 0.95,
                                z: currNormal.z * 0.3
                            }),
                            kind: "CREST_OVER",
                            isStep: true,
                            isKnee: false,
                            stepIndex: nodes.length
                        });
                        break;
                    }
                }
            }

            // Outer 90° Corner Wrap: probe back toward the corner block along `-goalWallNormal` and lateral perpendiculars
            const stepHorizX = nx - cx;
            const stepHorizZ = nz - cz;
            const stepHLen = Math.hypot(stepHorizX, stepHorizZ);
            const backAlongTravel =
                stepHLen > 0.05
                    ? { x: -stepHorizX / stepHLen, z: -stepHorizZ / stepHLen }
                    : null;
            const wrapDirs = [];
            if (goalWallNormal) {
                wrapDirs.push(
                    { x: -goalWallNormal.x, z: -goalWallNormal.z },
                    normalize({
                        x: intoCurr.x - goalWallNormal.x,
                        y: 0,
                        z: intoCurr.z - goalWallNormal.z
                    })
                );
            }
            if (backAlongTravel) {
                wrapDirs.push(
                    normalize({
                        x: intoCurr.x + backAlongTravel.x * 0.95,
                        y: 0,
                        z: intoCurr.z + backAlongTravel.z * 0.95
                    }),
                    backAlongTravel
                );
            }
            for (const dd of DIAGONAL_WALL_DIRS) {
                wrapDirs.push(dd);
            }

            // Step slightly inward around the corner lip so the probe catches the perpendicular face
            const pullInX = nx + intoCurr.x * 0.55;
            const pullInZ = nz + intoCurr.z * 0.55;
            for (const wd of wrapDirs) {
                const cornerWall = probeWallFast(
                    cache,
                    pullInX,
                    ny,
                    pullInZ,
                    wd,
                    standoff + 1.45
                );
                if (cornerWall.found) {
                    wall = cornerWall;
                    nx = pullInX;
                    nz = pullInZ;
                    break;
                }
            }
        }

        let activeNormal = currNormal;
        if (wall.found) {
            activeNormal = wall.normal;
            const adjust = standoff - wall.distance;
            const clampedAdj = Math.max(-0.42, Math.min(0.62, adjust));
            const adjX = nx + activeNormal.x * clampedAdj;
            const adjZ = nz + activeNormal.z * clampedAdj;
            if (isBoxClearAt(cache, adjX, ny, adjZ, boxHalfW, boxH)) {
                nx = adjX;
                nz = adjZ;
            }
        } else {
            // Wall surface terminated over open air before reaching goal
            wallLost = true;
            if (stepIdx === 1) {
                terminalState = "BLOCKED_CLIFF";
            }
            break;
        }

        // Handle protruding wall pillars, corbels, inner 90° corners, & floor/ceiling lips!
        if (!isBoxClearAt(cache, nx, ny, nz, boxHalfW, boxH)) {
            let cleared = false;

            // 1. Check if an inner 90° corner wall is right ahead along horizontal travel direction
            const hStepX = nx - cx;
            const hStepZ = nz - cz;
            const hStepLen = Math.hypot(hStepX, hStepZ);
            if (hStepLen > 0.05) {
                const aheadWall = probeWallFast(
                    cache,
                    cx,
                    ny,
                    cz,
                    { x: hStepX / hStepLen, z: hStepZ / hStepLen },
                    standoff + 0.90
                );
                if (
                    aheadWall.found &&
                    Math.abs(
                        aheadWall.normal.x * activeNormal.x +
                            aheadWall.normal.z * activeNormal.z
                    ) < 0.75
                ) {
                    const innerX = aheadWall.contactX + aheadWall.normal.x * standoff;
                    const innerZ = aheadWall.contactZ + aheadWall.normal.z * standoff;
                    if (isBoxClearAt(cache, innerX, ny, innerZ, boxHalfW, boxH)) {
                        nx = innerX;
                        nz = innerZ;
                        activeNormal = aheadWall.normal;
                        cleared = true;
                    }
                }
            }

            // 2. Step outward along `activeNormal` past 1-2 block wall pillars/protrusions
            if (!cleared) {
                for (const pushDist of [0.55, 1.05, 1.50]) {
                    const outX = nx + activeNormal.x * pushDist;
                    const outZ = nz + activeNormal.z * pushDist;
                    if (isBoxClearAt(cache, outX, ny, outZ, boxHalfW, boxH)) {
                        nx = outX;
                        nz = outZ;
                        cleared = true;
                        break;
                    }
                }
            }

            // 3. Vertical sidestep over/under single-block wall ledges or floor/ceiling lips
            if (!cleared) {
                for (const dyOff of [0.58, -0.58]) {
                    if (isBoxClearAt(cache, nx, ny + dyOff, nz, boxHalfW, boxH)) {
                        ny += dyOff;
                        cleared = true;
                        break;
                    }
                }
            }

            if (!cleared) {
                terminalState = "BLOCKED_WALL";
                break;
            }
        }

        currNormal = activeNormal;
        const horizDelta = Math.hypot(nx - cx, nz - cz);
        const vertDelta = Math.abs(ny - cy);
        const segKind =
            horizDelta >= vertDelta * 0.75
                ? "LATERAL_WALL"
                : rawDy >= 0
                ? "WALL_CLIMB"
                : "WALL_DESCEND";

        nodes.push({
            x: nx,
            y: ny,
            z: nz,
            floorY: ny,
            coreFloorY: ny,
            ceilingY: Infinity,
            minSafeY: -Infinity,
            maxSafeY: Infinity,
            ceilingClamped: false,
            surfaceNormal: activeNormal,
            kind: segKind,
            isStep: true,
            isKnee: false,
            stepIndex: nodes.length
        });

        cx = nx;
        cy = ny;
        cz = nz;
    }

    return {
        startFootprint: {
            found: true,
            supportFloorY: startPos.y,
            coreMaxFloorY: startPos.y,
            ceilingY: Infinity,
            minSafeY: -Infinity,
            maxSafeY: Infinity,
            targetY: startPos.y,
            ceilingClamped: false,
            macroGrid: []
        },
        anchorFound: true,
        anchorSurfaceY: startPos.y,
        wallModeActive: true,
        wallLost,
        nodes,
        terminalState,
        primaryState: nodes[1]?.kind || "LATERAL_WALL",
        blockedMarker: null,
        chosenDetourSide: 0,
        pitchDeg: 0
    };
}
