import { TERRAIN_CONFIG } from "../terrain/terrain_config.js";
import { normalize } from "../locomotion/vector.js";

/**
 * Checks whether the physical 0.8x0.8 collision box is completely free of solid blocks at (cx, cy, cz).
 */
export function isBoxClearAt(
    cache,
    cx,
    cy,
    cz,
    halfW = TERRAIN_CONFIG.ENTITY_HALF_WIDTH - 0.02,
    height = TERRAIN_CONFIG.ENTITY_HEIGHT - 0.03
) {
    const minBx = Math.floor(cx - halfW);
    const maxBx = Math.floor(cx + halfW);
    const minBy = Math.floor(cy + 0.03);
    const maxBy = Math.floor(cy + height);
    const minBz = Math.floor(cz - halfW);
    const maxBz = Math.floor(cz + halfW);

    for (let bx = minBx; bx <= maxBx; bx++) {
        for (let by = minBy; by <= maxBy; by++) {
            for (let bz = minBz; bz <= maxBz; bz++) {
                const entry = cache.getBlock(bx, by, bz);
                if (!entry.solid) continue;
                const topY = cache.getTopY(bx, by, bz, entry);
                if (cy < topY - 0.01) {
                    return false;
                }
            }
        }
    }
    return true;
}

/**
 * Estimates outward horizontal wall normal and exact face contact point for block (bx, by, bz)
 * approached along horizontal direction `probeDir` ({ x, z }).
 */
function resolveBlockWallContact(cache, bx, by, bz, sampleX, sampleZ, probeDir) {
    let nx = 0;
    let nz = 0;
    let contactX = sampleX;
    let contactZ = sampleZ;

    const openWest = !cache.getBlock(bx - 1, by, bz).solid;
    const openEast = !cache.getBlock(bx + 1, by, bz).solid;
    const openNorth = !cache.getBlock(bx, by, bz - 1).solid;
    const openSouth = !cache.getBlock(bx, by, bz + 1).solid;

    if (probeDir.x > 0.05 && openWest) {
        nx -= 1;
        contactX = bx;
    } else if (probeDir.x < -0.05 && openEast) {
        nx += 1;
        contactX = bx + 1;
    }

    if (probeDir.z > 0.05 && openNorth) {
        nz -= 1;
        contactZ = bz;
    } else if (probeDir.z < -0.05 && openSouth) {
        nz += 1;
        contactZ = bz + 1;
    }

    if (nx === 0 && nz === 0) {
        // Fallback: pick whichever exposed side faces against probeDir
        if (openWest) { nx = -1; contactX = bx; }
        else if (openEast) { nx = 1; contactX = bx + 1; }
        else if (openNorth) { nz = -1; contactZ = bz; }
        else if (openSouth) { nz = 1; contactZ = bz + 1; }
        else {
            nx = -probeDir.x;
            nz = -probeDir.z;
        }
    }

    const n = normalize({ x: nx, y: 0, z: nz });
    return {
        normal: n,
        contactX,
        contactZ
    };
}

/**
 * Dual-shoulder horizontal wall marcher along `dirXZ`.
 * Checks center + left/right shoulders (±0.36m) so diagonal 45-deg Savanna cliff corners never snag!
 */
export function probeWallInDirection(
    cache,
    x,
    y,
    z,
    dirXZ,
    maxDist = (TERRAIN_CONFIG.WALL_STANDOFF || 1.50) + 1.30
) {
    const leftX = -dirXZ.z;
    const leftZ = dirXZ.x;
    const shoulder = Math.max(0.36, TERRAIN_CONFIG.ENTITY_HALF_WIDTH * 0.85);
    const lateralOffsets = [0, shoulder, -shoulder];
    const h = TERRAIN_CONFIG.ENTITY_HEIGHT;
    const yOffsets = [0.16, h * 0.52, h * 0.90];

    let bestDist = Infinity;
    let sumNx = 0;
    let sumNz = 0;
    let bestContact = null;
    let highestWallTopY = -Infinity;

    for (const lat of lateralOffsets) {
        const ox = x + leftX * lat;
        const oz = z + leftZ * lat;

        for (let d = 0.15; d <= maxDist; d += 0.18) {
            const sx = ox + dirXZ.x * d;
            const sz = oz + dirXZ.z * d;
            const bx = Math.floor(sx);
            const bz = Math.floor(sz);

            let hitBy = null;
            for (const yo of yOffsets) {
                const by = Math.floor(y + yo);
                const entry = cache.getBlock(bx, by, bz);
                if (entry.solid && y + yo < cache.getTopY(bx, by, bz, entry)) {
                    hitBy = by;
                    break;
                }
            }

            if (hitBy !== null) {
                const info = resolveBlockWallContact(
                    cache,
                    bx,
                    hitBy,
                    bz,
                    sx,
                    sz,
                    dirXZ
                );
                sumNx += info.normal.x;
                sumNz += info.normal.z;

                // Scan up a few blocks at (bx, bz) to find local lip height of this wall column
                let topBy = hitBy;
                for (let scanY = hitBy; scanY <= hitBy + 4; scanY++) {
                    if (cache.getBlock(bx, scanY, bz).solid) topBy = scanY;
                    else break;
                }
                const colTopY = cache.getTopY(bx, topBy, bz);
                if (colTopY > highestWallTopY) highestWallTopY = colTopY;

                if (d < bestDist) {
                    bestDist = d;
                    // Shift contact back to center line so lateral shoulder offset doesn't skew X/Z
                    bestContact = {
                        x: info.contactX - leftX * lat,
                        z: info.contactZ - leftZ * lat,
                        bx,
                        by: hitBy,
                        bz
                    };
                }
                break;
            }
        }
    }

    if (!bestContact) {
        return { found: false };
    }

    const blendedNormal = normalize({ x: sumNx, y: 0, z: sumNz });
    const normal =
        Math.hypot(blendedNormal.x, blendedNormal.z) > 0.1
            ? blendedNormal
            : { x: -dirXZ.x, y: 0, z: -dirXZ.z };

    return {
        found: true,
        distance: bestDist,
        contactX: bestContact.x,
        contactZ: bestContact.z,
        normal,
        localLipTopY: highestWallTopY
    };
}

function findLocalFloorBelow(cache, x, startY, z, maxDown = 6) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const topBy = Math.floor(startY + 0.25);
    const minBy = topBy - maxDown;
    for (let by = topBy; by >= minBy; by--) {
        const e = cache.getBlock(bx, by, bz);
        if (!e.solid) continue;
        if (cache.getBlock(bx, by + 1, bz).solid) continue;
        const ty = cache.getTopY(bx, by, bz, e);
        if (ty <= startY + 0.45) {
            return { found: true, surfaceY: ty };
        }
    }
    return { found: false, surfaceY: startY - TERRAIN_CONFIG.HOVER_HEIGHT };
}

/**
 * Prototype P4 — Surface-Relative Wall Climb & Outer-Corner Crest Planner.
 * Traces a tight, collision-free path (0.78m standoff) straight up multi-tier stepped cliffs,
 * vertical walls, and under small overhangs, then crests smoothly onto the top plateau!
 */
export function planWallClimbSegment(
    cache,
    startNode,
    goal,
    maxClimbSteps,
    hoverHeight = TERRAIN_CONFIG.HOVER_HEIGHT
) {
    const standoff = TERRAIN_CONFIG.WALL_STANDOFF || 1.50;
    const ds = 0.82;
    const generated = [];

    let cx = startNode.x;
    let cy = startNode.y;
    let cz = startNode.z;
    let lastWallNormal = { x: 0, y: 1, z: 0 };
    let crestedOntoGround = false;
    let newFloorY = startNode.coreFloorY ?? startNode.floorY;

    for (let s = 0; s < maxClimbSteps; s++) {
        const dx = goal.x - cx;
        const dz = goal.z - cz;
        const hDist = Math.hypot(dx, dz);
        if (hDist <= 0.20) {
            crestedOntoGround = true;
            break;
        }

        const dir = { x: dx / hDist, z: dz / hDist };
        const wall = probeWallInDirection(cache, cx, cy, cz, dir, standoff + 1.25);

        if (wall.found) {
            lastWallNormal = wall.normal;

            // Desired surface-relative standoff position in front of wall face
            let standX = cx;
            let standZ = cz;
            const nextY = cy + ds;

            if (wall.distance < standoff - 0.10 || wall.distance > standoff + 0.28) {
                const adjust = standoff - wall.distance;
                const candStandX = cx + wall.normal.x * Math.max(-0.35, Math.min(0.40, adjust));
                const candStandZ = cz + wall.normal.z * Math.max(-0.35, Math.min(0.40, adjust));
                // Only pull closer to lower wall if an overhang at `nextY` does not block `candStand`!
                if (adjust > 0 || isBoxClearAt(cache, candStandX, nextY, candStandZ)) {
                    standX = candStandX;
                    standZ = candStandZ;
                }
            }

            if (isBoxClearAt(cache, standX, nextY, standZ)) {
                cx = standX;
                cy = nextY;
                cz = standZ;

                generated.push({
                    x: cx,
                    y: cy,
                    z: cz,
                    floorY: cy - hoverHeight,
                    coreFloorY: cy - hoverHeight,
                    ceilingY: Infinity,
                    minSafeY: cy - 0.2,
                    maxSafeY: Infinity,
                    ceilingClamped: false,
                    surfaceNormal: { ...wall.normal },
                    kind: "WALL_CLIMB",
                    isStep: true,
                    isKnee: false
                });

                // Immediate Outer-Corner Crest check: did we just climb above the top lip of this wall?
                const upperWall = probeWallInDirection(cache, cx, cy + 0.18, cz, dir, standoff + 0.95);
                if (!upperWall.found && cy >= wall.localLipTopY + 0.25) {
                    const stepOverDist = Math.min(hDist, standoff * 0.82);
                    const overX = cx + dir.x * stepOverDist;
                    const overZ = cz + dir.z * stepOverDist;
                    const shelf = findLocalFloorBelow(cache, overX, cy + 0.3, overZ, 4);
                    const overY = shelf.found
                        ? Math.max(cy, shelf.surfaceY + hoverHeight)
                        : cy;

                    if (isBoxClearAt(cache, overX, overY, overZ)) {
                        cx = overX;
                        cy = overY;
                        cz = overZ;
                        newFloorY = shelf.found ? shelf.surfaceY : wall.localLipTopY;

                        const crestNormal = normalize({
                            x: wall.normal.x * 0.35,
                            y: 0.90,
                            z: wall.normal.z * 0.35
                        });

                        generated.push({
                            x: cx,
                            y: cy,
                            z: cz,
                            floorY: newFloorY,
                            coreFloorY: newFloorY,
                            ceilingY: Infinity,
                            minSafeY: newFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE,
                            maxSafeY: Infinity,
                            ceilingClamped: false,
                            surfaceNormal: crestNormal,
                            kind: "CREST_OVER",
                            isStep: true,
                            isKnee: false
                        });

                        // Check if more vertical wall immediately follows on this shelf, else hand back to ground!
                        const nextRiser = probeWallInDirection(cache, cx, cy, cz, dir, standoff + 0.75);
                        if (!nextRiser.found) {
                            crestedOntoGround = true;
                            break;
                        }
                    }
                }
                continue;
            }

            // Overhead overhang / ceiling blocks direct upward climb -> P4 WALL -> CEILING crawl out under lip!
            const outX = cx + wall.normal.x * ds;
            const outZ = cz + wall.normal.z * ds;
            if (isBoxClearAt(cache, outX, cy, outZ)) {
                cx = outX;
                cz = outZ;
                generated.push({
                    x: cx,
                    y: cy,
                    z: cz,
                    floorY: cy - hoverHeight,
                    coreFloorY: cy - hoverHeight,
                    ceilingY: cy + 0.90,
                    minSafeY: cy - 0.5,
                    maxSafeY: cy + 0.05,
                    ceilingClamped: true,
                    surfaceNormal: { x: 0, y: -1, z: 0 },
                    kind: "CEILING_CRAWL",
                    isStep: true,
                    isKnee: false
                });
                continue;
            }

            // Genuinely sealed dead-end corner (wall ahead + ceiling above + blocked behind)
            break;
        } else {
            // No wall in front -> advance horizontally onto shelf/plateau
            const adv = Math.min(hDist, ds);
            const nextX = cx + dir.x * adv;
            const nextZ = cz + dir.z * adv;
            const shelf = findLocalFloorBelow(cache, nextX, cy + 0.3, nextZ, 4);
            const nextY = shelf.found
                ? shelf.surfaceY + hoverHeight
                : cy;

            if (!isBoxClearAt(cache, nextX, nextY, nextZ)) {
                break;
            }

            cx = nextX;
            cy = nextY;
            cz = nextZ;
            newFloorY = shelf.found ? shelf.surfaceY : cy - hoverHeight;

            generated.push({
                x: cx,
                y: cy,
                z: cz,
                floorY: newFloorY,
                coreFloorY: newFloorY,
                ceilingY: Infinity,
                minSafeY: newFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE,
                maxSafeY: Infinity,
                ceilingClamped: false,
                surfaceNormal: normalize({
                    x: lastWallNormal.x * 0.25,
                    y: 0.95,
                    z: lastWallNormal.z * 0.25
                }),
                kind: "CREST_OVER",
                isStep: true,
                isKnee: false
            });

            if (shelf.found) {
                crestedOntoGround = true;
                break;
            }
        }
    }

    return {
        nodes: generated,
        crestedOntoGround,
        endPos: { x: cx, y: cy, z: cz },
        endFloorY: newFloorY
    };
}

/**
 * Prototype P4 — Outer-Corner Cliff Brink Fold & Head-First Wall Descent Planner.
 * Folds cleanly past a cliff brink and crawls head-first (+90° pitch, belly against cliff)
 * down sheer vertical drops until touching down onto the lower valley floor!
 */
export function planWallDescentSegment(
    cache,
    startNode,
    goal,
    maxDescendSteps,
    hoverHeight = TERRAIN_CONFIG.HOVER_HEIGHT
) {
    const standoff = TERRAIN_CONFIG.WALL_STANDOFF || 1.50;
    const ds = 0.82;
    const generated = [];

    let cx = startNode.x;
    let cy = startNode.y;
    let cz = startNode.z;
    let landedOnGround = false;
    let newFloorY = startNode.coreFloorY ?? startNode.floorY;

    for (let s = 0; s < maxDescendSteps; s++) {
        const dx = goal.x - cx;
        const dz = goal.z - cz;
        const hDist = Math.hypot(dx, dz);
        const dir =
            hDist > 0.05
                ? { x: dx / hDist, z: dz / hDist }
                : { x: 1, z: 0 };

        // 1. Check if we have reached a walkable valley/ledge floor below!
        const floorBelow = findLocalFloorBelow(cache, cx, cy, cz, 2);
        if (floorBelow.found && cy - floorBelow.surfaceY <= hoverHeight + ds * 0.9) {
            //Wait: make sure we are actually past the upper brink, not still on top of the upper cliff!
            if (s > 0 && floorBelow.surfaceY < (startNode.coreFloorY ?? startNode.floorY) - 0.8) {
                cy = floorBelow.surfaceY + hoverHeight;
                newFloorY = floorBelow.surfaceY;
                generated.push({
                    x: cx,
                    y: cy,
                    z: cz,
                    floorY: newFloorY,
                    coreFloorY: newFloorY,
                    ceilingY: Infinity,
                    minSafeY: newFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE,
                    maxSafeY: Infinity,
                    ceilingClamped: false,
                    surfaceNormal: { x: 0, y: 1, z: 0 },
                    kind: "CREST_OVER",
                    isStep: true,
                    isKnee: false
                });
                landedOnGround = true;
                break;
            }
        }

        // 2. Ensure horizontal clearance past upper brink before dropping vertically
        const canDropHere = isBoxClearAt(cache, cx, cy - ds, cz);
        if (!canDropHere) {
            const stepOutX = cx + dir.x * 0.75;
            const stepOutZ = cz + dir.z * 0.75;
            if (isBoxClearAt(cache, stepOutX, cy, stepOutZ)) {
                cx = stepOutX;
                cz = stepOutZ;
                generated.push({
                    x: cx,
                    y: cy,
                    z: cz,
                    floorY: cy - hoverHeight,
                    coreFloorY: cy - hoverHeight,
                    ceilingY: Infinity,
                    minSafeY: cy - 0.2,
                    maxSafeY: Infinity,
                    ceilingClamped: false,
                    surfaceNormal: normalize({ x: dir.x * 0.5, y: 0.85, z: dir.z * 0.5 }),
                    kind: "CREST_OVER",
                    isStep: true,
                    isKnee: false
                });
                continue;
            }
            break;
        }

        // 3. Descend vertically while hugging ~0.78m outside the cliff wall behind us (-dir)
        const nextY = cy - ds;
        const backDir = { x: -dir.x, z: -dir.z };
        const wallBehind = probeWallInDirection(cache, cx, nextY, cz, backDir, standoff + 1.35);

        let standX = cx;
        let standZ = cz;
        let wallNormal = { x: dir.x, y: 0, z: dir.z };

        if (wallBehind.found) {
            wallNormal = wallBehind.normal;
            const adjust = standoff - wallBehind.distance;
            const candidateX = cx + wallNormal.x * Math.max(-0.35, Math.min(0.35, adjust));
            const candidateZ = cz + wallNormal.z * Math.max(-0.35, Math.min(0.35, adjust));
            if (isBoxClearAt(cache, candidateX, nextY, candidateZ)) {
                standX = candidateX;
                standZ = candidateZ;
            }
        }

        cx = standX;
        cy = nextY;
        cz = standZ;

        generated.push({
            x: cx,
            y: cy,
            z: cz,
            floorY: cy - hoverHeight,
            coreFloorY: cy - hoverHeight,
            ceilingY: Infinity,
            minSafeY: cy - 1.0,
            maxSafeY: Infinity,
            ceilingClamped: false,
            surfaceNormal: wallNormal,
            kind: "WALL_DESCEND",
            isStep: true,
            isKnee: false
        });
    }

    return {
        nodes: generated,
        landedOnGround,
        endPos: { x: cx, y: cy, z: cz },
        endFloorY: newFloorY
    };
}
