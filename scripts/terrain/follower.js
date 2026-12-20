import { system } from "@minecraft/server";

import { TERRAIN_CONFIG } from "./terrain_config.js";
import { createBlockCache } from "./probes.js";
import { planProbeTrajectory, computePursuitTarget } from "./obstacle.js";
import { planMacroSurfacePath } from "./pathfinder.js";
import { setTarget, stop } from "../locomotion/target.js";
import { magnitude, normalize, subtract } from "../locomotion/vector.js";
import { scanSurfaces360, classifySurfaceNormal } from "../surface/detector.js";
import { updateEntityOrientation } from "../surface/orientation.js";
import {
    detectWaterAt,
    classifyGoalSurface,
    isEntityAttachedToCeiling,
    detectAttachedWallAt,
    findWallBaseApproachPoint,
    findCeilingBridgeWall,
    planInteriorWallToCeilingRollout,
    planCeilingCrawlRollout,
    planLateralWallRollout
} from "../surface/ceiling_nav.js";
import {
    getBaseGait,
    getModeProfile,
    resolveActiveLocomotionMode
} from "../modes/mode_manager.js";
import {
    updateEntityProceduralIK,
    requestIKSettle
} from "../ik/gait_controller.js";
import { isTelemetryEnabled, recordTerrainTelemetry } from "../debug/telemetry.js";

export const activeTerrainTasks = new Map();

let terrainSchedulerRunning = false;

function ensureTerrainScheduler() {
    if (terrainSchedulerRunning) return;

    terrainSchedulerRunning = true;

    const interval = Math.max(1, Math.floor(TERRAIN_CONFIG.PROBE_INTERVAL || 1));
    if (interval <= 1) {
        system.run(runTerrainFollower);
    } else {
        system.runTimeout(runTerrainFollower, interval);
    }
}

export function isTerrainSchedulerActive() {
    return terrainSchedulerRunning;
}

export function setTerrainTarget(entity, goal, options = {}) {
    try {
        if (!entity || !entity.isValid) return false;

        activeTerrainTasks.set(entity.id, {
            mode: "POINT",
            entity,
            goal: {
                x: goal.x,
                y: typeof goal.y === "number" ? goal.y : null,
                z: goal.z,
                face: goal.face || null,
                blockY: typeof goal.blockY === "number" ? goal.blockY : null
            },
            goalClass: null,
            wallBaseGoal: null,
            lastWallNormal: null,
            bridgeWall: null,
            bridgeComputedTick: -999,
            macroWaypoints: null,
            macroIdx: 0,
            macroPlanTick: -999,
            macroGoal: null,
            targetEntity: null,
            lookTarget: options.lookTarget || null,
            standoffDistance: 0,
            customHoverHeight:
                typeof options.hoverHeight === "number"
                    ? options.hoverHeight
                    : null,
            allowDetour: options.allowDetour !== false,
            allowWallTransition: options.allowWallTransition !== false,
            preferredDetourSide: 0,
            detourHoldTicks: 0,
            detourTicks: 0,
            bestDist3D: Infinity,
            blockedTicks: 0,
            cachedWorld: null,
            cacheTick: -99,
            onArrive: options.onArrive || null,
            onBlocked: options.onBlocked || null
        });

        ensureTerrainScheduler();
        return true;
    } catch (error) {
        console.warn(`[Griever P5] setTerrainTarget error: ${error}`);
        return false;
    }
}

export function followEntityTerrain(entity, targetEntity, options = {}) {
    try {
        if (!entity || !entity.isValid || !targetEntity || !targetEntity.isValid) {
            return false;
        }

        const standoffDistance =
            typeof options.standoffDistance === "number"
                ? options.standoffDistance
                : 3.8;

        const tLoc = targetEntity.location;
        activeTerrainTasks.set(entity.id, {
            mode: "FOLLOW_ENTITY",
            entity,
            goal: { x: tLoc.x, y: tLoc.y, z: tLoc.z, face: null, blockY: null },
            goalClass: null,
            wallBaseGoal: null,
            lastWallNormal: null,
            bridgeWall: null,
            bridgeComputedTick: -999,
            targetEntity,
            standoffDistance,
            customHoverHeight:
                typeof options.hoverHeight === "number"
                    ? options.hoverHeight
                    : null,
            allowDetour: options.allowDetour !== false,
            allowWallTransition: options.allowWallTransition !== false,
            preferredDetourSide: 0,
            detourHoldTicks: 0,
            detourTicks: 0,
            bestDist3D: Infinity,
            blockedTicks: 0,
            cachedWorld: null,
            cacheTick: -99,
            onArrive: null,
            onBlocked: options.onBlocked || null
        });

        ensureTerrainScheduler();
        return true;
    } catch (error) {
        console.warn(`[Griever P5] followEntityTerrain error: ${error}`);
        return false;
    }
}

export function stopTerrainFollow(entity) {
    try {
        if (!entity) return;
        activeTerrainTasks.delete(entity.id);
        stop(entity);
        requestIKSettle(entity, 14, "WALK");
    } catch (error) {
        console.warn(`[Griever P6] stopTerrainFollow error: ${error}`);
    }
}

export function getTerrainTaskState(entity) {
    if (!entity) return null;
    return activeTerrainTasks.get(entity.id) || null;
}

function getTaskCache(task, dimension) {
    const now = system.currentTick;
    if (!task.cachedWorld || now - task.cacheTick >= 3) {
        task.cachedWorld = createBlockCache(dimension);
        task.cacheTick = now;
    }
    return task.cachedWorld;
}

function updateMacroPathForGoal(cache, task, pos, macroGoal, hoverHeight) {
    const now = system.currentTick;
    const horizToGoal = Math.hypot(macroGoal.x - pos.x, macroGoal.z - pos.z);
    const goalY =
        typeof macroGoal.y === "number" && Number.isFinite(macroGoal.y)
            ? macroGoal.y
            : null;
    const vertToGoal = goalY !== null ? Math.abs(goalY + hoverHeight - pos.y) : 0;

    if (horizToGoal <= 2.2 && vertToGoal <= 2.4) {
        task.macroWaypoints = [{ x: macroGoal.x, y: goalY ?? pos.y - hoverHeight, z: macroGoal.z }];
        task.macroIdx = 0;
        return task.macroWaypoints;
    }

    const prevG = task.macroGoal;
    const goalChanged =
        !prevG ||
        Math.hypot(macroGoal.x - prevG.x, macroGoal.z - prevG.z) > 0.65 ||
        Math.abs((goalY ?? 0) - (prevG.y ?? 0)) > 0.85;

    let offCourse = false;
    if (task.macroWaypoints && task.macroIdx < task.macroWaypoints.length) {
        const activeWp = task.macroWaypoints[task.macroIdx];
        if (Math.hypot(activeWp.x - pos.x, activeWp.z - pos.z) > 5.5) {
            offCourse = true;
        }
    }

    if (
        !task.macroWaypoints ||
        goalChanged ||
        offCourse ||
        now - task.macroPlanTick >= 28
    ) {
        const plan = planMacroSurfacePath(cache, pos, macroGoal, {
            allowWallTransition: task.allowWallTransition
        });
        task.macroWaypoints = plan.waypoints;
        task.macroIdx = 0;
        task.macroPlanTick = now;
        task.macroGoal = { x: macroGoal.x, y: goalY, z: macroGoal.z };
    }

    while (task.macroWaypoints && task.macroIdx < task.macroWaypoints.length - 1) {
        const wp = task.macroWaypoints[task.macroIdx];
        const nextWp = task.macroWaypoints[task.macroIdx + 1];
        const dXZ = Math.hypot(wp.x - pos.x, wp.z - pos.z);
        const wpBodyY =
            (typeof wp.y === "number" ? wp.y : pos.y - hoverHeight) + hoverHeight;
        const belowDiff = wpBodyY - pos.y;
        const aboveDiff = pos.y - wpBodyY;
        const vertOk = belowDiff <= 1.35 && aboveDiff <= 4.8;

        if (dXZ <= 0.85 && vertOk) {
            task.macroIdx++;
            continue;
        }

        const segX = nextWp.x - wp.x;
        const segZ = nextWp.z - wp.z;
        const segLenSq = segX * segX + segZ * segZ;
        if (dXZ <= 1.65 && vertOk && segLenSq > 0.05) {
            const dot = (pos.x - wp.x) * segX + (pos.z - wp.z) * segZ;
            if (dot > 0.25 * segLenSq) {
                task.macroIdx++;
                continue;
            }
        }
        break;
    }

    return task.macroWaypoints
        ? task.macroWaypoints.slice(task.macroIdx)
        : [macroGoal];
}

function buildDirectUnderwaterTrajectory(pos, targetPos) {
    const diff = subtract(targetPos, pos);
    const dist = magnitude(diff);
    const dir = dist > 0.01 ? normalize(diff) : { x: 1, y: 0, z: 0 };
    const nodes = [
        {
            x: pos.x,
            y: pos.y,
            z: pos.z,
            floorY: pos.y,
            coreFloorY: pos.y,
            ceilingY: Infinity,
            minSafeY: -Infinity,
            maxSafeY: Infinity,
            ceilingClamped: false,
            surfaceNormal: { x: 0, y: 1, z: 0 },
            kind: "START",
            isStep: false,
            isKnee: false,
            stepIndex: 0
        }
    ];
    const steps = Math.min(10, Math.max(1, Math.ceil(dist / 0.70)));
    for (let i = 1; i <= steps; i++) {
        const d = Math.min(dist, i * 0.70);
        nodes.push({
            x: pos.x + dir.x * d,
            y: pos.y + dir.y * d,
            z: pos.z + dir.z * d,
            floorY: pos.y + dir.y * d,
            coreFloorY: pos.y + dir.y * d,
            ceilingY: Infinity,
            minSafeY: -Infinity,
            maxSafeY: Infinity,
            ceilingClamped: false,
            surfaceNormal: { x: 0, y: 1, z: 0 },
            kind: "SWIM",
            isStep: true,
            isKnee: false,
            stepIndex: i
        });
    }
    return {
        startFootprint: {
            found: true,
            supportFloorY: pos.y,
            coreMaxFloorY: pos.y,
            ceilingY: Infinity,
            minSafeY: -Infinity,
            maxSafeY: Infinity,
            targetY: targetPos.y,
            ceilingClamped: false,
            macroGrid: []
        },
        anchorFound: true,
        anchorSurfaceY: pos.y,
        wallModeActive: true,
        nodes,
        terminalState: dist <= 0.20 ? "GOAL_REACHED" : "CONTINUING",
        primaryState: "SWIM",
        blockedMarker: null,
        chosenDetourSide: 0,
        pitchDeg: 0
    };
}

function runTerrainFollower() {
    terrainSchedulerRunning = false;
    const debugActive = isTelemetryEnabled();

    for (const [id, task] of activeTerrainTasks) {
        const entity = task.entity;

        try {
            if (!entity || !entity.isValid) {
                activeTerrainTasks.delete(id);
                continue;
            }

            const cache = getTaskCache(task, entity.dimension);

            if (task.mode === "FOLLOW_ENTITY") {
                if (!task.targetEntity || !task.targetEntity.isValid) {
                    activeTerrainTasks.delete(id);
                    stop(entity);
                    continue;
                }
                const tLoc = task.targetEntity.location;
                const prevG = task.goal;
                const movedDist = prevG
                    ? Math.hypot(tLoc.x - prevG.x, tLoc.y - prevG.y, tLoc.z - prevG.z)
                    : Infinity;
                if (!task.goalClass || movedDist > 0.30) {
                    task.goal = { x: tLoc.x, y: tLoc.y, z: tLoc.z, face: null, blockY: null };
                    task.goalClass = classifyGoalSurface(cache, task.goal);
                    task.wallBaseGoal = null;
                }
            } else if (!task.goalClass) {
                task.goalClass = classifyGoalSurface(cache, task.goal);
            }

            const goalClass = task.goalClass;
            const effectiveGoalPos = goalClass.attachPos;

            const baseGaitName = getBaseGait(entity);
            const baseProfile = getModeProfile(baseGaitName);
            const hoverHeight =
                task.customHoverHeight !== null
                    ? task.customHoverHeight
                    : baseProfile.hoverHeight;

            const pos = entity.location;
            const vel = entity.getVelocity();
            const speed = magnitude(vel);

            const dx = effectiveGoalPos.x - pos.x;
            const dz = effectiveGoalPos.z - pos.z;
            const horizDist = Math.hypot(dx, dz);
            const hasGoalY =
                typeof effectiveGoalPos.y === "number" &&
                Number.isFinite(effectiveGoalPos.y);
            const expectedFinalY =
                goalClass.surfaceType === "GROUND" && hasGoalY
                    ? effectiveGoalPos.y + hoverHeight
                    : hasGoalY
                    ? effectiveGoalPos.y
                    : pos.y;
            const vertGoalDist = hasGoalY ? Math.abs(expectedFinalY - pos.y) : 0;
            const dist3D = Math.hypot(horizDist, vertGoalDist);

            if (dist3D < task.bestDist3D - 0.20) {
                task.bestDist3D = dist3D;
                task.detourTicks = 0;
            }

            const ceilState = isEntityAttachedToCeiling(cache, pos);
            const wallState = ceilState.attached
                ? { attached: false }
                : detectAttachedWallAt(cache, pos, task.lastWallNormal);
            task.lastWallNormal = wallState.attached ? wallState.normal : null;
            const waterState = detectWaterAt(cache, pos.x, pos.y, pos.z);
            const inSwimmableWater =
                waterState.inWater && pos.y <= waterState.waterTopY + 0.25;

            // Standoff hold in FOLLOW_ENTITY mode
            if (
                task.mode === "FOLLOW_ENTITY" &&
                horizDist <= task.standoffDistance &&
                vertGoalDist <= 2.2
            ) {
                const trajectory = planProbeTrajectory(cache, pos, pos, {
                    hoverHeight,
                    allowDetour: false,
                    allowWallTransition: false,
                    maxSteps: 1
                });
                const holdY = trajectory.startFootprint.found
                    ? trajectory.startFootprint.targetY
                    : pos.y;

                const activeMode = resolveActiveLocomotionMode(entity, {
                    inWater: inSwimmableWater,
                    segmentKind: ceilState.attached ? "CEILING_CRAWL" : "CLEAR"
                });

                const faceDir =
                    horizDist > 0.05
                        ? { x: dx / horizDist, y: 0, z: dz / horizDist }
                        : { x: 0, y: 0, z: 0 };
                const surfaceScan = scanSurfaces360(
                    entity.dimension,
                    pos,
                    faceDir,
                    ceilState.attached ? "CEILING" : "AUTO_GROUND",
                    cache,
                    debugActive
                );
                const orient = updateEntityOrientation(
                    entity,
                    faceDir,
                    surfaceScan.activeSurface.normal,
                    { maxYawTurnDeg: activeMode.maxYawTurnDeg }
                );
                const ikSnapshot = updateEntityProceduralIK(entity, {
                    pos,
                    vel,
                    cache,
                    orient,
                    activeModeId: activeMode.id,
                    needSnapshot: debugActive
                });

                if (Math.abs(holdY - pos.y) > 0.07 || speed > 0.03) {
                    setTarget(
                        entity,
                        { x: pos.x, y: holdY, z: pos.z },
                        null,
                        { maxSpeed: activeMode.maxSpeed }
                    );
                } else {
                    stop(entity);
                }

                if (debugActive) {
                    recordTerrainTelemetry({
                        entityId: id,
                        dimension: entity.dimension,
                        pos,
                        trajectory,
                        ikSnapshot,
                        pursuitPoint: { x: pos.x, y: holdY, z: pos.z },
                        p1Target: { x: pos.x, y: holdY, z: pos.z },
                        terrainState: "STANDOFF_HOLD",
                        activeMode: activeMode.id,
                        surfaceScan,
                        orient,
                        goal: effectiveGoalPos,
                        horizDist,
                        activeTerrainTasks: activeTerrainTasks.size
                    });
                }
                continue;
            }

            // POINT arrival check across ALL surface types (Ground, Wall, Ceiling, Water!)
            const arrivalRadius =
                goalClass.surfaceType === "WALL" || goalClass.surfaceType === "CEILING"
                    ? 0.62
                    : TERRAIN_CONFIG.GOAL_ARRIVAL_RADIUS;

            if (
                task.mode === "POINT" &&
                horizDist <= arrivalRadius &&
                (!hasGoalY || vertGoalDist <= 0.90) &&
                speed <= 0.055
            ) {
                const arriveMode =
                    goalClass.surfaceType === "CEILING"
                        ? "CEILING_CRAWL"
                        : goalClass.surfaceType === "WALL"
                        ? "CLIMB"
                        : getBaseGait(entity);
                activeTerrainTasks.delete(id);
                stop(entity);
                requestIKSettle(entity, 14, arriveMode);
                if (task.onArrive) {
                    task.onArrive();
                }
                continue;
            }

            // --- P5 UNIFIED MULTI-MODE TRAJECTORY SELECTION ---
            let trajectory = null;
            let trackingGoal = effectiveGoalPos;

            if (goalClass.surfaceType === "CEILING") {
                if (
                    !task.bridgeWall &&
                    !ceilState.attached &&
                    system.currentTick - task.bridgeComputedTick > 30
                ) {
                    task.bridgeWall = findCeilingBridgeWall(
                        cache,
                        pos,
                        effectiveGoalPos,
                        goalClass.ceilBottomY
                    );
                    task.bridgeComputedTick = system.currentTick;
                }

                const reachedMountTop =
                    task.bridgeWall?.found &&
                    Math.hypot(
                        pos.x - task.bridgeWall.mountPoint.x,
                        pos.z - task.bridgeWall.mountPoint.z
                    ) <= 1.75 &&
                    pos.y >= task.bridgeWall.mountPoint.y - 0.55;

                if (ceilState.attached || reachedMountTop) {
                    // Stage 3: Up at the ceiling -> crawl 180° upside-down across ceiling arch to Diamond Block!
                    const activeCeilY = ceilState.attached
                        ? ceilState.ceilY
                        : task.bridgeWall.ceilY;
                    trajectory = planCeilingCrawlRollout(
                        cache,
                        pos,
                        activeCeilY,
                        effectiveGoalPos
                    );
                } else if (task.bridgeWall?.found) {
                    const bw = task.bridgeWall;
                    const distToWallBase = Math.hypot(
                        pos.x - bw.basePoint.x,
                        pos.z - bw.basePoint.z
                    );

                    if (
                        distToWallBase <= 1.65 ||
                        pos.y > bw.floorY + hoverHeight + 0.70
                    ) {
                        // Stage 2: Reached interior wall base -> climb STRAIGHT UP the interior wall shaft to ceiling!
                        trackingGoal = bw.mountPoint;
                        trajectory = planInteriorWallToCeilingRollout(
                            cache,
                            pos,
                            bw,
                            effectiveGoalPos
                        );
                    } else {
                        // Stage 1: Walk across cave/valley floor to `bw.basePoint` (0.78m in front of interior wall!)
                        trackingGoal = {
                            x: bw.basePoint.x,
                            y: bw.basePoint.y - hoverHeight,
                            z: bw.basePoint.z
                        };
                        const stage1Chain =
                            distToWallBase > 2.8
                                ? updateMacroPathForGoal(
                                      cache,
                                      task,
                                      pos,
                                      trackingGoal,
                                      hoverHeight
                                  )
                                : [trackingGoal];
                        trajectory = planProbeTrajectory(cache, pos, trackingGoal, {
                            hoverHeight,
                            allowDetour: true,
                            allowWallTransition: false,
                            preferredSide: task.preferredDetourSide,
                            waypointChain: stage1Chain,
                            maxSteps: 8
                        });

                        // Append Stage 2 (Orange Wall Climb) + Stage 3 (Violet Ceiling Crawl) preview nodes
                        // so the full Floor -> Interior Wall -> Ceiling path is visible right from Tick 1!
                        const lastFloorNode =
                            trajectory.nodes[trajectory.nodes.length - 1];
                        if (
                            Math.hypot(
                                lastFloorNode.x - bw.basePoint.x,
                                lastFloorNode.z - bw.basePoint.z
                            ) <= 1.20
                        ) {
                            const wallPreview = planInteriorWallToCeilingRollout(
                                cache,
                                lastFloorNode,
                                bw,
                                effectiveGoalPos,
                                6
                            );
                            for (let i = 1; i < wallPreview.nodes.length; i++) {
                                const wn = wallPreview.nodes[i];
                                wn.stepIndex = trajectory.nodes.length;
                                trajectory.nodes.push(wn);
                            }
                        }
                    }
                }
            } else if (ceilState.attached && goalClass.surfaceType !== "CEILING") {
                // Dismounting FROM a ceiling back to a floor/wall goal:
                // Crawl upside-down to nearest connecting wall, then descend wall to floor!
                if (
                    !task.bridgeWall ||
                    system.currentTick - task.bridgeComputedTick > 20
                ) {
                    task.bridgeWall = findCeilingBridgeWall(
                        cache,
                        effectiveGoalPos,
                        pos,
                        ceilState.ceilY
                    );
                    task.bridgeComputedTick = system.currentTick;
                }

                if (
                    task.bridgeWall?.found &&
                    Math.hypot(
                        pos.x - task.bridgeWall.mountPoint.x,
                        pos.z - task.bridgeWall.mountPoint.z
                    ) > 0.85
                ) {
                    trackingGoal = task.bridgeWall.mountPoint;
                    trajectory = planCeilingCrawlRollout(
                        cache,
                        pos,
                        ceilState.ceilY,
                        trackingGoal
                    );
                }
            } else if (goalClass.surfaceType === "WALL") {
                // Direct / Unlimited-Distance Lateral & Diagonal 90° Wall Surface Traversal!
                // Runs in O(1) voxel lookups (0 Ground A* expansions!) whenever already attached to a wall
                // at ANY horizontal distance, or when close enough to mount the target wall directly.
                if (wallState.attached || horizDist <= 4.8) {
                    const wallTraj = planLateralWallRollout(
                        cache,
                        pos,
                        effectiveGoalPos,
                        goalClass.normal,
                        {
                            startWallNormal: wallState.attached
                                ? wallState.normal
                                : goalClass.normal,
                            maxSteps: 14,
                            hoverHeight
                        }
                    );
                    if (
                        wallTraj.nodes.length > 1 &&
                        (!wallTraj.wallLost || wallTraj.nodes.length >= 4)
                    ) {
                        trajectory = wallTraj;
                    }
                }

                // Stage 1 Ground-to-Wall Approach (or descending current wall when crossing an open gap to another wall):
                // Projects A* target onto the walkable floor below the wall so A* solves in ~20 nodes instead of 1500!
                if (!trajectory) {
                    if (!task.wallBaseGoal) {
                        task.wallBaseGoal = findWallBaseApproachPoint(
                            cache,
                            effectiveGoalPos
                        );
                    }
                    if (wallState.attached) {
                        const descendGoalY =
                            (task.wallBaseGoal.found
                                ? task.wallBaseGoal.y
                                : pos.y - 8.0) + hoverHeight;
                        const descendGoal = {
                            x: pos.x,
                            y: descendGoalY,
                            z: pos.z
                        };
                        const descTraj = planLateralWallRollout(
                            cache,
                            pos,
                            descendGoal,
                            wallState.normal,
                            {
                                startWallNormal: wallState.normal,
                                maxSteps: 10,
                                hoverHeight
                            }
                        );
                        if (descTraj.nodes.length > 1) {
                            trackingGoal = descendGoal;
                            trajectory = descTraj;
                        }
                    } else {
                        trackingGoal = {
                            x: task.wallBaseGoal.x,
                            y: task.wallBaseGoal.y,
                            z: task.wallBaseGoal.z
                        };
                    }
                }
            } else if (
                wallState.attached &&
                goalClass.surfaceType === "GROUND" &&
                task.allowWallTransition
            ) {
                // Already clinging high on a vertical wall with a horizontal/diagonal GROUND target (plateau or valley floor):
                // Traverse along the wall face (cresting onto plateau if elevated, or gliding diagonally down to floor)
                // without dropping into mid-air or running 1500-node Ground A*!
                const targetBodyY = hasGoalY
                    ? effectiveGoalPos.y + hoverHeight
                    : pos.y;
                const wallGroundGoal = {
                    x: effectiveGoalPos.x,
                    y: targetBodyY,
                    z: effectiveGoalPos.z
                };
                const wallTraj = planLateralWallRollout(
                    cache,
                    pos,
                    wallGroundGoal,
                    wallState.normal,
                    {
                        startWallNormal: wallState.normal,
                        allowTopCrest: targetBodyY >= pos.y - 1.6,
                        maxSteps: 14,
                        hoverHeight
                    }
                );
                if (wallTraj.nodes.length > 1) {
                    trackingGoal = wallGroundGoal;
                    trajectory = wallTraj;
                }
            } else if (
                goalClass.surfaceType === "WATER" &&
                inSwimmableWater &&
                effectiveGoalPos.y < waterState.waterTopY - 0.6
            ) {
                // 3D Underwater Swimming Dive!
                trajectory = buildDirectUnderwaterTrajectory(pos, effectiveGoalPos);
            }

            // Default Ground / Slope / Mountain-Ridge / River-Swim / Cliff-Wall Climb & Descent planner
            if (!trajectory) {
                const canDetour =
                    task.allowDetour &&
                    task.detourTicks < TERRAIN_CONFIG.MAX_DETOUR_TICKS;

                const macroChain = updateMacroPathForGoal(
                    cache,
                    task,
                    pos,
                    trackingGoal,
                    hoverHeight
                );

                trajectory = planProbeTrajectory(cache, pos, trackingGoal, {
                    hoverHeight,
                    allowDetour: canDetour,
                    allowWallTransition: task.allowWallTransition,
                    preferredSide: task.preferredDetourSide,
                    waypointChain: macroChain
                });
            }

            if (trajectory.chosenDetourSide !== 0) {
                task.preferredDetourSide = trajectory.chosenDetourSide;
                task.detourHoldTicks = 10;
                task.detourTicks++;
            } else if (task.detourHoldTicks > 0) {
                task.detourHoldTicks--;
            } else {
                task.preferredDetourSide = 0;
            }

            const activeMode = resolveActiveLocomotionMode(entity, {
                inWater: inSwimmableWater,
                segmentKind: trajectory.primaryState
            });

            const isBlockedEnd =
                trajectory.terminalState === "BLOCKED_WALL" ||
                trajectory.terminalState === "BLOCKED_CLIFF";

            if (isBlockedEnd && trajectory.nodes.length <= 2) {
                task.blockedTicks++;
                const holdY = trajectory.startFootprint.found
                    ? trajectory.startFootprint.targetY
                    : pos.y;
                const holdPt = { x: pos.x, y: holdY, z: pos.z };
                setTarget(entity, holdPt, null, { maxSpeed: activeMode.maxSpeed });

                if (task.mode === "POINT" && task.blockedTicks >= 8 && speed <= 0.04) {
                    const reason = trajectory.terminalState;
                    activeTerrainTasks.delete(id);
                    stop(entity);
                    requestIKSettle(entity, 14, activeMode.id);
                    if (task.onBlocked) {
                        task.onBlocked(reason);
                    }
                }
                continue;
            }

            task.blockedTicks = 0;

            const pursuit = computePursuitTarget(pos, trajectory, trackingGoal);
            const onGroundMode = !pursuit.activeSurfaceNormal && !ceilState.attached;
            // Mechanical skittering surge: rhythmic tripod push-off pulse during high-speed SPRINT!
            const skitterPulse =
                onGroundMode && activeMode.id === "SPRINT"
                    ? 1.0 + 0.14 * Math.sin(system.currentTick * 1.05)
                    : 1.0;
            setTarget(entity, pursuit.p1Target, null, {
                maxSpeed: activeMode.maxSpeed * skitterPulse,
                groundHug: onGroundMode
            });

            const steerVec = {
                x: pursuit.pursuitPoint.x - pos.x,
                y: pursuit.pursuitPoint.y - pos.y,
                z: pursuit.pursuitPoint.z - pos.z
            };

            // In CRAWL / PROWL mode on ground, lock facing visor toward target goal (or explicit lookTarget) even while sidestepping!
            let facingVec = speed > 0.03 ? vel : steerVec;
            if (pursuit.activeSurfaceNormal) {
                // Project blended pursuit + velocity vector strictly onto the wall/ceiling tangent plane
                // so perpendicular wall-standoff micro-corrections never cause heading yaw/pitch/roll jitter!
                const sn = pursuit.activeSurfaceNormal;
                const sLen = Math.hypot(steerVec.x, steerVec.y, steerVec.z);
                let bx = sLen > 0.001 ? steerVec.x / sLen : 0;
                let by = sLen > 0.001 ? steerVec.y / sLen : 0;
                let bz = sLen > 0.001 ? steerVec.z / sLen : 0;
                if (speed > 0.035) {
                    bx = bx * 0.58 + (vel.x / speed) * 0.42;
                    by = by * 0.58 + (vel.y / speed) * 0.42;
                    bz = bz * 0.58 + (vel.z / speed) * 0.42;
                }
                const dotN = bx * sn.x + by * sn.y + bz * sn.z;
                const tx = bx - sn.x * dotN;
                const ty = by - sn.y * dotN;
                const tz = bz - sn.z * dotN;
                const tLen = Math.hypot(tx, ty, tz);
                if (tLen > 0.02) {
                    const mag = Math.max(speed, 0.12);
                    facingVec = {
                        x: (tx / tLen) * mag,
                        y: (ty / tLen) * mag,
                        z: (tz / tLen) * mag
                    };
                }
            } else if (task.lookTarget && task.lookTarget.isValid) {
                const ldx = task.lookTarget.location.x - pos.x;
                const ldz = task.lookTarget.location.z - pos.z;
                if (ldx * ldx + ldz * ldz > 0.06) {
                    facingVec = { x: ldx, y: 0, z: ldz };
                }
            } else if (
                activeMode.prowlLockTarget &&
                horizDist > 0.25
            ) {
                facingVec = { x: dx, y: 0, z: dz };
            }

            let surfaceScan = null;
            let targetNormal;
            if (pursuit.activeSurfaceNormal && !debugActive) {
                // Fast-path: P4/P5 trajectory already dictates exact wall/ceiling surface normal -> 0 raycasts!
                targetNormal = pursuit.activeSurfaceNormal;
            } else {
                surfaceScan = scanSurfaces360(
                    entity.dimension,
                    pos,
                    facingVec,
                    ceilState.attached ? "CEILING" : "AUTO_GROUND",
                    cache,
                    debugActive
                );
                targetNormal = surfaceScan.activeSurface.normal;
                if (pursuit.activeSurfaceNormal) {
                    targetNormal = pursuit.activeSurfaceNormal;
                    const cls = classifySurfaceNormal(targetNormal);
                    surfaceScan.activeSurface = {
                        found: true,
                        kind: cls.kind,
                        tiltDeg: cls.tiltDeg,
                        normal: targetNormal,
                        distance: 0.70,
                        contactPoint: pos
                    };
                }
            }

            const orient = updateEntityOrientation(
                entity,
                facingVec,
                targetNormal,
                { maxYawTurnDeg: activeMode.maxYawTurnDeg }
            );
            const ikSnapshot = updateEntityProceduralIK(entity, {
                pos,
                vel,
                cache,
                orient,
                activeModeId: activeMode.id,
                needSnapshot: debugActive
            });

            if (debugActive) {
                recordTerrainTelemetry({
                    entityId: id,
                    dimension: entity.dimension,
                    pos,
                    trajectory,
                    ikSnapshot,
                    macroWaypoints: task.macroWaypoints,
                    macroIdx: task.macroIdx || 0,
                    hoverHeight,
                    pursuitPoint: pursuit.pursuitPoint,
                    p1Target: pursuit.p1Target,
                    terrainState: trajectory.primaryState,
                    activeMode: activeMode.id,
                    surfaceScan,
                    orient,
                    goal: effectiveGoalPos,
                    horizDist,
                    activeTerrainTasks: activeTerrainTasks.size
                });
            }
        } catch (error) {
            activeTerrainTasks.delete(id);
            stop(entity);
            console.warn(`[Griever P5] Follower error: ${error}`);
        }
    }

    if (activeTerrainTasks.size > 0) {
        ensureTerrainScheduler();
    }
}
