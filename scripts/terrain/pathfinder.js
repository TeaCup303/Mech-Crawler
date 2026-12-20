import { TERRAIN_CONFIG } from "./terrain_config.js";
import {
    findFloorDirectlyBelow,
    sampleColumnFloorAndCeiling,
    sampleCeilingAbove,
    packBlockKey
} from "./probes.js";

class MinHeap {
    constructor() {
        this.data = [];
    }

    get size() {
        return this.data.length;
    }

    push(item) {
        const d = this.data;
        d.push(item);
        let i = d.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (d[p].f <= d[i].f) break;
            const tmp = d[p];
            d[p] = d[i];
            d[i] = tmp;
            i = p;
        }
    }

    pop() {
        const d = this.data;
        if (d.length === 0) return null;
        const top = d[0];
        const last = d.pop();
        if (d.length > 0) {
            d[0] = last;
            let i = 0;
            const n = d.length;
            while (true) {
                let smallest = i;
                const l = (i << 1) + 1;
                const r = l + 1;
                if (l < n && d[l].f < d[smallest].f) smallest = l;
                if (r < n && d[r].f < d[smallest].f) smallest = r;
                if (smallest === i) break;
                const tmp = d[i];
                d[i] = d[smallest];
                d[smallest] = tmp;
                i = smallest;
            }
        }
        return top;
    }
}

const DIRS_8 = [
    { dx: 1, dz: 0, dist: 1.0 },
    { dx: -1, dz: 0, dist: 1.0 },
    { dx: 0, dz: 1, dist: 1.0 },
    { dx: 0, dz: -1, dist: 1.0 },
    { dx: 1, dz: 1, dist: Math.SQRT2 },
    { dx: 1, dz: -1, dist: Math.SQRT2 },
    { dx: -1, dz: 1, dist: Math.SQRT2 },
    { dx: -1, dz: -1, dist: Math.SQRT2 }
];

function isLeafCanopyBlock(typeId) {
    if (!typeId) return false;
    return typeId.toLowerCase().includes("leaves");
}

/**
 * Scans upward from `supportBlockY + 1` to detect any solid terrain/cave roof
 * (ignoring tree leaf canopies so Acacia/Oak trees on open hills are not penalized as caves!).
 */
function findHardTerrainRoofAbove(cache, bx, supportBlockY, bz, maxScanBlocks) {
    const startBy = supportBlockY + 1;
    const endBy = supportBlockY + maxScanBlocks;
    for (let by = startBy; by <= endBy; by++) {
        const entry = cache.getBlock(bx, by, bz);
        if (!entry.solid) continue;
        if (isLeafCanopyBlock(entry.typeId)) continue;
        return cache.getBottomY(bx, by, bz, entry);
    }
    return Infinity;
}

/**
 * Evaluates stepping from `fromNode` (bx, surfaceY, ceilingY, bz) to neighbor grid cell (nx, nz).
 * Supports:
 * 1) Normal walkable ground, 1-2.5m slopes/ledges, and buoyant water surfaces.
 * 2) Cardinal exterior sheer wall climbs (up to +14m) ONLY when:
 *    - `(nx, nz)` has an unbroken solid wall face starting from `fromNode.surfaceY` (never a floating cave overhang!), and
 *    - `fromNode` has completely open vertical headroom above `topY` (so dead-end cave walls under a mountain roof are 100% impassable!).
 * 3) Cardinal exterior sheer cliff descents (down to -16m) when open shaft exists above the lower ledge.
 */
function resolveMacroNeighbor(
    cache,
    fromNode,
    nx,
    nz,
    dir,
    goalY,
    hasGoalY,
    roofMemo,
    maxWallClimb = 14
) {
    const cx = nx + 0.5;
    const cz = nz + 0.5;
    const isCardinal = dir.dx === 0 || dir.dz === 0;

    // 1. Standard ground / slope / water step within [-4.0m, +2.5m]
    const std = sampleColumnFloorAndCeiling(
        cache,
        cx,
        fromNode.surfaceY,
        cz,
        TERRAIN_CONFIG.MAX_STEP_UP,
        TERRAIN_CONFIG.MAX_DROP_DOWN
    );

    if (std.found) {
        // Ensure vertical step isn't pinched by `fromNode`'s own ceiling or `std`'s ceiling
        if (
            std.surfaceY > fromNode.surfaceY + 0.2 &&
            fromNode.ceilingY < std.surfaceY + TERRAIN_CONFIG.CLEARANCE_HEIGHT
        ) {
            return null;
        }
        if (
            std.surfaceY < fromNode.surfaceY - 0.2 &&
            std.ceilingY < fromNode.surfaceY + TERRAIN_CONFIG.CLEARANCE_HEIGHT
        ) {
            return null;
        }

        let hardRoofY = Infinity;
        if (hasGoalY && goalY > std.surfaceY + 1.2) {
            const supportBy =
                typeof std.blockY === "number"
                    ? std.blockY
                    : Math.floor(std.surfaceY - 0.5);
            const scanUp = Math.min(28, Math.max(6, Math.ceil(goalY - std.surfaceY) + 2));
            const memoKey = packBlockKey(nx, supportBy, nz);
            const cached = roofMemo.get(memoKey);
            if (cached !== undefined && cached.scanUp >= scanUp) {
                hardRoofY = cached.roofY;
            } else {
                hardRoofY = findHardTerrainRoofAbove(cache, nx, supportBy, nz, scanUp);
                roofMemo.set(memoKey, { scanUp, roofY: hardRoofY });
            }
        }

        return {
            bx: nx,
            bz: nz,
            x: cx,
            z: cz,
            surfaceY: std.surfaceY,
            ceilingY: std.ceilingY,
            hardRoofY,
            isWater: Boolean(std.isWater),
            viaWallClimb: false,
            viaWallDescend: false
        };
    }

    // 2. Sheer Exterior Wall Climb (> +2.5m up to +14m), cardinal directions only
    if (isCardinal && std.blockedReason === "WALL" && maxWallClimb > 3) {
        const baseBy = Math.floor(fromNode.surfaceY + 0.25);
        // Must have a genuine solid wall base right in front of `fromNode`, NOT an open cave mouth hole under an overhang!
        if (!cache.getBlock(nx, baseBy, nz).solid) {
            return null;
        }

        const maxScanBy = Math.floor(fromNode.surfaceY + maxWallClimb);
        let topWallBy = null;
        for (let by = baseBy; by <= maxScanBy; by++) {
            const e = cache.getBlock(nx, by, nz);
            if (!e.solid) {
                // Broken wall column before exceeding step-up -> invalid
                return null;
            }
            const above1 = cache.getBlock(nx, by + 1, nz);
            if (!above1.solid) {
                topWallBy = by;
                break;
            }
        }

        if (topWallBy === null) {
            return null;
        }

        const topEntry = cache.getBlock(nx, topWallBy, nz);
        const topY = cache.getTopY(nx, topWallBy, nz, topEntry);

        // Verify `fromNode` has an unobstructed vertical climb shaft all the way above `topY`!
        const tallCeilingAtFrom = sampleCeilingAbove(
            cache,
            fromNode.x,
            Math.floor(fromNode.surfaceY - 0.5),
            fromNode.z,
            Math.ceil(topY - fromNode.surfaceY) + 3
        );
        if (tallCeilingAtFrom < topY + TERRAIN_CONFIG.CLEARANCE_HEIGHT + 0.20) {
            return null;
        }

        const topCeilY = sampleCeilingAbove(cache, cx, topWallBy, cz, 5);
        if (topCeilY - topY < TERRAIN_CONFIG.CLEARANCE_HEIGHT) {
            return null;
        }

        let hardRoofY = Infinity;
        if (hasGoalY && goalY > topY + 1.2) {
            const scanUp = Math.min(28, Math.max(6, Math.ceil(goalY - topY) + 2));
            hardRoofY = findHardTerrainRoofAbove(cache, nx, topWallBy, nz, scanUp);
        }

        return {
            bx: nx,
            bz: nz,
            x: cx,
            z: cz,
            surfaceY: topY,
            ceilingY: topCeilY,
            hardRoofY,
            isWater: false,
            viaWallClimb: true,
            viaWallDescend: false
        };
    }

    // 3. Sheer Exterior Cliff Descent (< -4.0m down to -16m), cardinal directions only
    if (isCardinal && std.blockedReason === "CLIFF" && maxWallClimb > 3) {
        const topScanBy = Math.floor(fromNode.surfaceY - 4);
        const minScanBy = Math.floor(fromNode.surfaceY - 16);
        for (let by = topScanBy; by >= minScanBy; by--) {
            const e = cache.getBlock(nx, by, nz);
            if (!e.solid) continue;
            if (cache.getBlock(nx, by + 1, nz).solid) continue;

            const lowTopY = cache.getTopY(nx, by, nz, e);
            const lowCeilY = sampleCeilingAbove(
                cache,
                cx,
                by,
                cz,
                Math.ceil(fromNode.surfaceY - lowTopY) + 2
            );
            if (lowCeilY < fromNode.surfaceY + TERRAIN_CONFIG.CLEARANCE_HEIGHT) {
                return null;
            }

            let hardRoofY = Infinity;
            if (hasGoalY && goalY > lowTopY + 1.2) {
                const scanUp = Math.min(28, Math.max(6, Math.ceil(goalY - lowTopY) + 2));
                hardRoofY = findHardTerrainRoofAbove(cache, nx, by, nz, scanUp);
            }

            return {
                bx: nx,
                bz: nz,
                x: cx,
                z: cz,
                surfaceY: lowTopY,
                ceilingY: lowCeilY,
                hardRoofY,
                isWater: false,
                viaWallClimb: false,
                viaWallDescend: true
            };
        }
    }

    return null;
}

function heuristic3D(x, y, z, gx, gy, gz, hasGoalY) {
    const h = Math.hypot(gx - x, gz - z);
    if (!hasGoalY) return h;
    const dy = gy - y;
    const vCost = dy > 0 ? dy * 1.15 : Math.abs(dy) * 0.65;
    return h + vCost;
}

/**
 * 3D Layered Surface A* Macro-Pathfinder (`(bx, floorLayerY, bz)` at 1m voxel resolution).
 *
 * - Detects and avoids dead-end cave holes/overhangs underneath elevated mountain goals
 *   (while ignoring tree leaf canopies on open mountain slopes!).
 * - Strongly prefers walkable natural sand/grass ridges & staircases over scaling sheer vertical cliffs,
 *   while still utilizing P4 sheer wall climbs when a goal sits atop an isolated cliff/pillar.
 */
export function planMacroSurfacePath(cache, startPos, goal, options = {}) {
    const horizTotal = Math.hypot(goal.x - startPos.x, goal.z - startPos.z);
    const hasGoalY = typeof goal.y === "number" && Number.isFinite(goal.y);
    let goalY = hasGoalY ? goal.y : startPos.y;

    // Guard against mid-air / mid-wall standoff goals (>0.85m from any ledge at `goal.y`):
    // Ground A* only expands floor surfaces, so searching for a floating mid-wall Y would otherwise
    // never satisfy `distToGoalY <= 2.2` and exhaust all 1500 expansions!
    if (hasGoalY) {
        const c0 = sampleColumnFloorAndCeiling(cache, goal.x, goalY, goal.z, 1.8, 2.4, true);
        if (!c0.found && c0.blockedReason === "CLIFF") {
            const nearLedge =
                sampleColumnFloorAndCeiling(cache, goal.x + 0.85, goalY, goal.z, 1.8, 2.4, true).found ||
                sampleColumnFloorAndCeiling(cache, goal.x - 0.85, goalY, goal.z, 1.8, 2.4, true).found ||
                sampleColumnFloorAndCeiling(cache, goal.x, goalY, goal.z + 0.85, 1.8, 2.4, true).found ||
                sampleColumnFloorAndCeiling(cache, goal.x, goalY, goal.z - 0.85, 1.8, 2.4, true).found;
            if (!nearLedge) {
                const floorBelowGoal = findFloorDirectlyBelow(
                    cache,
                    { x: goal.x, y: goalY, z: goal.z },
                    48
                );
                if (floorBelowGoal.found) {
                    goalY = floorBelowGoal.surfaceY;
                }
            }
        }
    }

    if (horizTotal <= 1.8 && (!hasGoalY || Math.abs(goalY - startPos.y) <= 2.2)) {
        return {
            found: true,
            expansions: 0,
            rawChain: [{ x: goal.x, y: goalY, z: goal.z }],
            waypoints: [{ x: goal.x, y: goalY, z: goal.z }]
        };
    }

    const maxExpansions = options.maxExpansions || 1500;
    const allowWallClimb = options.allowWallTransition !== false;
    const maxWallClimb = allowWallClimb ? 14 : 0;
    const searchRadius = Math.max(28, horizTotal + 22);
    const searchRadiusSq = searchRadius * searchRadius;
    const roofMemo = new Map();

    const anchor = findFloorDirectlyBelow(cache, startPos, 64);
    const startFloorY = anchor.found
        ? anchor.surfaceY
        : startPos.y - TERRAIN_CONFIG.HOVER_HEIGHT;
    const startBx = Math.floor(startPos.x);
    const startBz = Math.floor(startPos.z);
    const startSupportBy = Math.floor(startFloorY - 0.5);
    const startCeilY = sampleCeilingAbove(
        cache,
        startPos.x,
        startSupportBy,
        startPos.z,
        6
    );
    const startHardRoofY =
        hasGoalY && goalY > startFloorY + 1.2
            ? findHardTerrainRoofAbove(
                  cache,
                  startBx,
                  startSupportBy,
                  startBz,
                  Math.min(28, Math.max(6, Math.ceil(goalY - startFloorY) + 2))
              )
            : Infinity;

    const startKey = packBlockKey(startBx, Math.round(startFloorY), startBz);
    const startNode = {
        key: startKey,
        bx: startBx,
        bz: startBz,
        x: startBx + 0.5,
        z: startBz + 0.5,
        surfaceY: startFloorY,
        ceilingY: startCeilY,
        hardRoofY: startHardRoofY,
        viaWallClimb: false,
        viaWallDescend: false,
        g: 0,
        f: heuristic3D(
            startPos.x,
            startFloorY,
            startPos.z,
            goal.x,
            goalY,
            goal.z,
            hasGoalY
        ),
        parent: null
    };

    const open = new MinHeap();
    open.push(startNode);
    const bestG = new Map([[startKey, 0]]);

    let bestFallbackNode = startNode;
    let bestFallbackH = startNode.f;
    let goalReachedNode = null;
    let expansions = 0;

    while (open.size > 0 && expansions < maxExpansions) {
        const curr = open.pop();
        const knownBest = bestG.get(curr.key);
        if (knownBest !== undefined && curr.g > knownBest + 0.001) {
            continue;
        }
        expansions++;

        const distToGoalXZ = Math.hypot(goal.x - curr.x, goal.z - curr.z);
        const distToGoalY = hasGoalY ? Math.abs(goalY - curr.surfaceY) : 0;

        if (distToGoalXZ <= 1.15 && (!hasGoalY || distToGoalY <= 2.2)) {
            goalReachedNode = curr;
            break;
        }

        const remH = heuristic3D(
            curr.x,
            curr.surfaceY,
            curr.z,
            goal.x,
            goalY,
            goal.z,
            hasGoalY
        );
        const underTrapRoof =
            hasGoalY &&
            Number.isFinite(curr.hardRoofY) &&
            goalY > curr.hardRoofY + 0.8;
        if (!underTrapRoof && remH < bestFallbackH) {
            bestFallbackH = remH;
            bestFallbackNode = curr;
        }

        for (const dir of DIRS_8) {
            const nx = curr.bx + dir.dx;
            const nz = curr.bz + dir.dz;
            const dBx = nx - startBx;
            const dBz = nz - startBz;

            if (dBx * dBx + dBz * dBz > searchRadiusSq) {
                continue;
            }

            const next = resolveMacroNeighbor(
                cache,
                curr,
                nx,
                nz,
                dir,
                goalY,
                hasGoalY,
                roofMemo,
                maxWallClimb
            );
            if (!next) continue;

            // Diagonal corner-clip guard: prevent squeezing diagonally between two tall walls
            if (dir.dx !== 0 && dir.dz !== 0) {
                const s1 = resolveMacroNeighbor(
                    cache,
                    curr,
                    curr.bx + dir.dx,
                    curr.bz,
                    { dx: dir.dx, dz: 0, dist: 1 },
                    goalY,
                    false,
                    roofMemo,
                    0
                );
                const s2 = resolveMacroNeighbor(
                    cache,
                    curr,
                    curr.bx,
                    curr.bz + dir.dz,
                    { dx: 0, dz: dir.dz, dist: 1 },
                    goalY,
                    false,
                    roofMemo,
                    0
                );
                if (!s1 && !s2) continue;
            }

            const dy = next.surfaceY - curr.surfaceY;
            let stepCost = dir.dist;

            if (next.viaWallClimb) {
                // Sheer wall climb is supported when needed, but costs more than a natural ridge/staircase
                // so A* naturally chooses nearby sand/grass ridges over scaling sheer cliffs!
                stepCost += 8.0 + Math.max(0, dy) * 4.2;
            } else if (next.viaWallDescend) {
                stepCost += 5.0 + Math.abs(dy) * 2.8;
            } else if (dy > 0) {
                stepCost += dy <= 1.25 ? dy * 1.15 : dy * 1.95;
            } else if (dy < 0) {
                stepCost += Math.abs(dy) * 0.75;
            }

            if (next.isWater) {
                stepCost += 0.65;
            }

            // DEAD-END CAVE / MOUNTAIN OVERHANG TRAP PENALTY:
            // If goal sits ABOVE a solid non-leaf terrain roof over `(nx, nz)`, penalize heavily
            // so A* immediately steers outside onto open-sky ridges instead of diving into cave holes!
            if (
                hasGoalY &&
                Number.isFinite(next.hardRoofY) &&
                goalY > next.hardRoofY + 0.8
            ) {
                stepCost += 15.0 + Math.min(12.0, (goalY - next.hardRoofY) * 0.6);
            }

            const nextKey = packBlockKey(nx, Math.round(next.surfaceY), nz);
            const tentativeG = curr.g + stepCost;
            const prevBest = bestG.get(nextKey);
            if (prevBest !== undefined && tentativeG >= prevBest - 0.01) {
                continue;
            }

            bestG.set(nextKey, tentativeG);
            const h = heuristic3D(
                next.x,
                next.surfaceY,
                next.z,
                goal.x,
                goalY,
                goal.z,
                hasGoalY
            );

            open.push({
                ...next,
                key: nextKey,
                g: tentativeG,
                f: tentativeG + h * 1.18,
                parent: curr
            });
        }
    }

    const endNode = goalReachedNode || bestFallbackNode;
    const rawChain = [];
    let ptr = endNode;
    while (ptr) {
        rawChain.push({
            x: ptr.x,
            y: ptr.surfaceY,
            z: ptr.z,
            viaWallClimb: ptr.viaWallClimb,
            viaWallDescend: ptr.viaWallDescend
        });
        ptr = ptr.parent;
    }
    rawChain.reverse();

    // Downsample raw 1m grid cells into clean ~2.0m macro waypoints, preserving sharp bends & wall transitions!
    const waypoints = [];
    for (let i = 1; i < rawChain.length; i++) {
        const pt = rawChain[i];
        const prevWp = waypoints[waypoints.length - 1] || rawChain[0];
        const dist = Math.hypot(pt.x - prevWp.x, pt.z - prevWp.z);
        const dyWp = Math.abs(pt.y - prevWp.y);
        const isLast = i === rawChain.length - 1;
        const isTransition =
            pt.viaWallClimb ||
            pt.viaWallDescend ||
            (i + 1 < rawChain.length &&
                (rawChain[i + 1].viaWallClimb || rawChain[i + 1].viaWallDescend));

        let isSharpTurn = false;
        if (i >= 2 && i + 2 < rawChain.length) {
            const v1x = pt.x - rawChain[i - 2].x;
            const v1z = pt.z - rawChain[i - 2].z;
            const v2x = rawChain[i + 2].x - pt.x;
            const v2z = rawChain[i + 2].z - pt.z;
            const l1 = Math.hypot(v1x, v1z);
            const l2 = Math.hypot(v2x, v2z);
            if (l1 > 0.5 && l2 > 0.5) {
                const cosA = (v1x * v2x + v1z * v2z) / (l1 * l2);
                if (cosA < 0.45) isSharpTurn = true; // >= ~63 deg corner bend
            }
        }

        if (isLast || isTransition || dyWp >= 1.5 || (isSharpTurn && dist >= 1.1) || dist >= 2.0) {
            waypoints.push(pt);
        }
    }

    if (goalReachedNode) {
        const lastWp = waypoints[waypoints.length - 1];
        if (
            !lastWp ||
            Math.hypot(lastWp.x - goal.x, lastWp.z - goal.z) > 0.15 ||
            Math.abs(lastWp.y - goalY) > 0.15
        ) {
            waypoints.push({
                x: goal.x,
                y: goalY,
                z: goal.z,
                viaWallClimb: false,
                viaWallDescend: false
            });
        } else {
            lastWp.x = goal.x;
            lastWp.y = goalY;
            lastWp.z = goal.z;
        }
    } else if (waypoints.length === 0) {
        waypoints.push({
            x: goal.x,
            y: goalY,
            z: goal.z,
            viaWallClimb: false,
            viaWallDescend: false
        });
    }

    return {
        found: Boolean(goalReachedNode),
        expansions,
        rawChain,
        waypoints
    };
}
