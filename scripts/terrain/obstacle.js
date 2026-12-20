import { TERRAIN_CONFIG } from "./terrain_config.js";
import { findFloorDirectlyBelow, sampleFootprintAt } from "./probes.js";
import {
    probeWallInDirection,
    planWallClimbSegment,
    planWallDescentSegment
} from "../surface/transition.js";
import {
    detectAttachedWallAt,
    planLateralWallRollout
} from "../surface/ceiling_nav.js";

const P4_SURFACE_KINDS = new Set([
    "WALL_CLIMB",
    "WALL_DESCEND",
    "LATERAL_WALL",
    "CREST_OVER",
    "CEILING_CRAWL"
]);

function isP4Kind(kind) {
    return P4_SURFACE_KINDS.has(kind);
}

function rotate2D(heading, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return {
        x: heading.x * c - heading.z * s,
        z: heading.x * s + heading.z * c
    };
}

function isTransitionPinchFree(
    prevCoreFloorY,
    prevPrevCoreFloorY,
    prevMaxSafeY,
    nextFp
) {
    if (!nextFp.found) return false;

    const nextCoreFloor =
        typeof nextFp.coreMaxFloorY === "number"
            ? nextFp.coreMaxFloorY
            : nextFp.supportFloorY;

    if (
        typeof prevPrevCoreFloorY === "number" &&
        nextCoreFloor - prevPrevCoreFloorY > TERRAIN_CONFIG.MAX_TWO_STEP_CLIMB
    ) {
        return false;
    }

    if (nextCoreFloor > prevCoreFloorY + 0.08) {
        const requiredLiftY =
            nextCoreFloor + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE * 0.6;
        if (prevMaxSafeY < requiredLiftY) {
            return false;
        }
    }

    if (nextCoreFloor < prevCoreFloorY - 0.08) {
        const minEntryY =
            prevCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE * 0.6;
        if (nextFp.maxSafeY < minEntryY) {
            return false;
        }
    }

    return true;
}

function findFootprintDetour(
    cache,
    currX,
    currZ,
    currCoreFloorY,
    prevCoreFloorY,
    currMaxSafeY,
    desiredDir,
    stride,
    hoverHeight,
    preferredSide = 0
) {
    const angles = [...TERRAIN_CONFIG.DETOUR_ANGLES];
    if (preferredSide !== 0) {
        angles.sort((a, b) => {
            const aMatch = Math.sign(a) === preferredSide ? 0 : 1;
            const bMatch = Math.sign(b) === preferredSide ? 0 : 1;
            if (aMatch !== bMatch) return aMatch - bMatch;
            return Math.abs(a) - Math.abs(b);
        });
    }

    for (const angle of angles) {
        const dir = rotate2D(desiredDir, angle);
        const sideX = currX + dir.x * stride;
        const sideZ = currZ + dir.z * stride;

        const fp1 = sampleFootprintAt(
            cache,
            sideX,
            currCoreFloorY,
            sideZ,
            hoverHeight,
            dir
        );
        if (
            !isTransitionPinchFree(
                currCoreFloorY,
                prevCoreFloorY,
                currMaxSafeY,
                fp1
            )
        ) {
            continue;
        }

        const side2X = sideX + dir.x * stride;
        const side2Z = sideZ + dir.z * stride;
        const fp2 = sampleFootprintAt(
            cache,
            side2X,
            fp1.coreMaxFloorY,
            side2Z,
            hoverHeight,
            dir
        );
        if (
            !isTransitionPinchFree(
                fp1.coreMaxFloorY,
                currCoreFloorY,
                fp1.maxSafeY,
                fp2
            )
        ) {
            continue;
        }

        // Verify the sidestep actually clears around a narrow pillar (not a wide hill/wall!)
        const bypassX = side2X + desiredDir.x * (stride * 1.8);
        const bypassZ = side2Z + desiredDir.z * (stride * 1.8);
        const fpBypass = sampleFootprintAt(
            cache,
            bypassX,
            fp2.coreMaxFloorY,
            bypassZ,
            hoverHeight,
            desiredDir
        );
        if (!fpBypass.found) continue;

        return {
            found: true,
            footprint: fp1,
            angleDeg: angle,
            side: Math.sign(angle)
        };
    }

    return { found: false };
}

/**
 * Smooths ground-walking sub-segments into continuous diagonal ski-ramps
 * while leaving P4 wall/ceiling surface-relative nodes untouched.
 */
function buildContinuousDiagonalEnvelope(stepNodes, hoverHeight) {
    const maxStepRise = TERRAIN_CONFIG.PRE_LIFT_SLOPE_PER_STEP;
    const maxTether = TERRAIN_CONFIG.MAX_TETHER_ABOVE_FLOOR;

    // 1. Corner-clearance pre-raise on ground nodes
    for (let i = stepNodes.length - 1; i >= 2; i--) {
        const next = stepNodes[i];
        const prev = stepNodes[i - 1];
        if (isP4Kind(next.kind) || isP4Kind(prev.kind)) continue;

        if (next.coreFloorY > prev.coreFloorY + 0.15) {
            const cornerClearY =
                next.coreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE + 0.14;
            const maxAllowedPrevY = Math.min(
                prev.maxSafeY,
                prev.coreFloorY + hoverHeight + maxTether
            );
            const raised = Math.min(maxAllowedPrevY, Math.max(prev.y, cornerClearY));
            if (raised > prev.y + 0.02) {
                prev.y = raised;
                if (prev.kind === "CLEAR") prev.kind = "STEP_UP";
            }
        }
    }

    // 2. Backward diagonal ski-ramp pass on ground nodes
    for (let i = stepNodes.length - 2; i >= 1; i--) {
        const next = stepNodes[i + 1];
        const curr = stepNodes[i];
        if (isP4Kind(curr.kind)) continue;

        if (next.y > curr.y + 0.02) {
            const maxLocalTetherY = Math.min(
                curr.maxSafeY,
                curr.coreFloorY + hoverHeight + maxTether
            );
            const desiredPreLift = next.y - maxStepRise;
            const clampedLift = Math.min(
                maxLocalTetherY,
                Math.max(curr.y, desiredPreLift)
            );
            if (clampedLift > curr.y + 0.03) {
                curr.y = clampedLift;
                if (curr.kind === "CLEAR") {
                    curr.kind = "STEP_UP";
                }
            }
        }
    }

    // 3. Monotonic Climb Bridge (removes V-dip pocket right in front of entity)
    const startY = stepNodes[0].y;
    let peakIdx = -1;
    let peakY = -Infinity;
    const lookWindow = Math.min(stepNodes.length - 1, 5);
    for (let i = 2; i <= lookWindow; i++) {
        if (stepNodes[i].y >= peakY) {
            peakY = stepNodes[i].y;
            peakIdx = i;
        }
    }
    if (
        peakIdx >= 2 &&
        startY > stepNodes[1].y + 0.10 &&
        peakY > stepNodes[1].y + 0.10
    ) {
        const anchorStart = Math.min(startY, peakY);
        for (let i = 1; i < peakIdx; i++) {
            if (isP4Kind(stepNodes[i].kind)) continue;
            const t = i / peakIdx;
            const bridgeY = anchorStart + (peakY - anchorStart) * t;
            const bridged = Math.min(
                stepNodes[i].maxSafeY,
                Math.max(stepNodes[i].y, bridgeY)
            );
            if (bridged > stepNodes[i].y + 0.02) {
                stepNodes[i].y = bridged;
                if (stepNodes[i].kind === "CLEAR") stepNodes[i].kind = "STEP_UP";
            }
        }
    }

    // 4. Forward descent glide pass on ground nodes
    const maxStepDrop = maxStepRise * 1.15;
    for (let i = 2; i < stepNodes.length; i++) {
        const prev = stepNodes[i - 1];
        const curr = stepNodes[i];
        if (isP4Kind(curr.kind) || isP4Kind(prev.kind)) continue;

        if (!curr.ceilingClamped && curr.y < prev.y - maxStepDrop) {
            const maxLocalTetherY = Math.min(
                curr.maxSafeY,
                curr.coreFloorY + hoverHeight + maxTether
            );
            const desiredGlide = prev.y - maxStepDrop;
            const clampedGlide = Math.max(
                curr.minSafeY,
                Math.min(maxLocalTetherY, Math.max(curr.y, desiredGlide))
            );
            if (clampedGlide > curr.y + 0.03) {
                curr.y = clampedGlide;
                if (curr.kind === "CLEAR") {
                    curr.kind = "STEP_DOWN";
                }
            }
        }
    }
}

/**
 * Unified P2 + P3 + P4 Trajectory Planner.
 * Seamlessly transitions between Ground/Slope following, Wall Climbing, Outer-Corner Cresting,
 * Ceiling Overhang Crawling, and Head-First Cliff Descent!
 */
export function planProbeTrajectory(cache, startPos, goal, options = {}) {
    const hoverHeight =
        typeof options.hoverHeight === "number"
            ? options.hoverHeight
            : TERRAIN_CONFIG.HOVER_HEIGHT;
    const allowDetour = options.allowDetour !== false;
    const allowWallTransition = options.allowWallTransition !== false;
    const preferredSide = options.preferredSide || 0;
    const maxSteps = options.maxSteps || TERRAIN_CONFIG.ROLLOUT_STEPS;

    const chain =
        Array.isArray(options.waypointChain) && options.waypointChain.length > 0
            ? options.waypointChain
            : [goal];
    const hasMacroGuide =
        Array.isArray(options.waypointChain) && options.waypointChain.length > 0;
    let chainIdx = 0;
    while (
        chainIdx < chain.length - 1 &&
        Math.hypot(chain[chainIdx].x - startPos.x, chain[chainIdx].z - startPos.z) <= 0.70 &&
        (typeof chain[chainIdx].y !== "number" ||
            Math.abs(chain[chainIdx].y - (startPos.y - hoverHeight)) <= 2.4)
    ) {
        chainIdx++;
    }
    const firstWp = chain[chainIdx];
    const firstHasY = typeof firstWp.y === "number" && Number.isFinite(firstWp.y);

    const initDx = firstWp.x - startPos.x;
    const initDz = firstWp.z - startPos.z;
    const initLen = Math.hypot(initDx, initDz);
    const initHeading =
        initLen > 0.01
            ? { x: initDx / initLen, z: initDz / initLen }
            : { x: 1, z: 0 };

    const anchor = findFloorDirectlyBelow(cache, startPos, 64);
    const startFp = sampleFootprintAt(
        cache,
        startPos.x,
        anchor.surfaceY,
        startPos.z,
        hoverHeight,
        initHeading
    );

    let currX = startPos.x;
    let currZ = startPos.z;
    let currCoreFloorY = startFp.found
        ? startFp.coreMaxFloorY
        : anchor.surfaceY;
    let prevCoreFloorY = currCoreFloorY;
    let currMacroFloorY = startFp.found
        ? startFp.supportFloorY
        : anchor.surfaceY;
    let currMinSafeY = startFp.found
        ? startFp.minSafeY
        : currCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
    let currMaxSafeY = startFp.found ? startFp.maxSafeY : Infinity;
    let prevLateralPush = startFp.found ? startFp.lateralPush : 0;

    const rawSteps = [
        {
            x: startPos.x,
            y: startPos.y,
            z: startPos.z,
            floorY: currMacroFloorY,
            coreFloorY: currCoreFloorY,
            ceilingY: startFp.ceilingY,
            minSafeY: currMinSafeY,
            maxSafeY: currMaxSafeY,
            ceilingClamped: startFp.ceilingClamped,
            surfaceNormal: null,
            kind: "START",
            isStep: false,
            isKnee: false,
            stepIndex: 0
        }
    ];

    let terminalState = "CONTINUING";
    let blockedMarker = null;
    let chosenDetourSide = 0;
    let wallModeActive = false;

    // Detect if entity is ALREADY mid-climb or mid-descent on a vertical cliff wall (> MAX_STEP_UP tall!)
    const distAboveAnchor = startPos.y - anchor.surfaceY;
    const wallReach = (TERRAIN_CONFIG.WALL_STANDOFF || 1.45) + 1.15;
    const macroAllowsWall =
        !hasMacroGuide || Boolean(firstWp.viaWallClimb || firstWp.viaWallDescend);
    if (
        allowWallTransition &&
        macroAllowsWall &&
        distAboveAnchor > hoverHeight + 1.55 &&
        initLen > 0.15
    ) {
        const rawWallAhead = probeWallInDirection(
            cache,
            startPos.x,
            startPos.y,
            startPos.z,
            initHeading,
            wallReach
        );
        const wallAhead =
            rawWallAhead.found &&
            rawWallAhead.localLipTopY - anchor.surfaceY >
                TERRAIN_CONFIG.MAX_STEP_UP + 0.40
                ? rawWallAhead
                : { found: false };
        const wallBehind =
            distAboveAnchor > hoverHeight + TERRAIN_CONFIG.MAX_STEP_UP
                ? probeWallInDirection(
                      cache,
                      startPos.x,
                      startPos.y,
                      startPos.z,
                      { x: -initHeading.x, z: -initHeading.z },
                      wallReach + 0.1
                  )
                : { found: false };
        const wantsDown = firstHasY && firstWp.y < startPos.y - 1.0;

        if ((wantsDown && wallBehind.found) || (!wallAhead.found && wallBehind.found)) {
            wallModeActive = true;
            const desc = planWallDescentSegment(
                cache,
                rawSteps[0],
                firstWp,
                maxSteps,
                hoverHeight
            );
            for (const n of desc.nodes) {
                n.stepIndex = rawSteps.length;
                rawSteps.push(n);
            }
            if (desc.landedOnGround) {
                currX = desc.endPos.x;
                currZ = desc.endPos.z;
                currCoreFloorY = desc.endFloorY;
                prevCoreFloorY = currCoreFloorY;
                currMacroFloorY = currCoreFloorY;
                currMinSafeY = currCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
                currMaxSafeY = Infinity;
            }
        } else if (wallAhead.found) {
            wallModeActive = true;
            const climb = planWallClimbSegment(
                cache,
                rawSteps[0],
                firstWp,
                maxSteps,
                hoverHeight
            );
            for (const n of climb.nodes) {
                n.stepIndex = rawSteps.length;
                rawSteps.push(n);
            }
            if (climb.crestedOntoGround) {
                currX = climb.endPos.x;
                currZ = climb.endPos.z;
                currCoreFloorY = climb.endFloorY;
                prevCoreFloorY = currCoreFloorY;
                currMacroFloorY = currCoreFloorY;
                currMinSafeY = currCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
                currMaxSafeY = Infinity;
            }
        } else {
            // Also detect perpendicular side-wall attachment when moving horizontally along a vertical cliff!
            const sideWall = detectAttachedWallAt(cache, startPos);
            if (sideWall.attached) {
                const targetY = firstHasY ? firstWp.y + hoverHeight : startPos.y;
                const lat = planLateralWallRollout(
                    cache,
                    startPos,
                    { x: firstWp.x, y: targetY, z: firstWp.z },
                    sideWall.normal,
                    {
                        startWallNormal: sideWall.normal,
                        allowTopCrest: targetY >= startPos.y - 1.5,
                        maxSteps,
                        hoverHeight
                    }
                );
                if (lat.nodes.length > 1) {
                    return lat;
                }
            }
        }
    }

    for (let stepIdx = rawSteps.length; stepIdx <= maxSteps; stepIdx++) {
        while (chainIdx < chain.length - 1) {
            const cwp = chain[chainIdx];
            const dWp = Math.hypot(cwp.x - currX, cwp.z - currZ);
            const dyWp =
                typeof cwp.y === "number" && Number.isFinite(cwp.y)
                    ? Math.abs(cwp.y - currCoreFloorY)
                    : 0;
            if (dWp <= 0.85 && dyWp <= 2.6) {
                chainIdx++;
            } else {
                break;
            }
        }

        const activeWp = chain[chainIdx];
        const isFinalWp = chainIdx === chain.length - 1;
        const wpHasY = typeof activeWp.y === "number" && Number.isFinite(activeWp.y);
        const wpWantsWall =
            !hasMacroGuide ||
            Boolean(activeWp.viaWallClimb) ||
            Boolean(activeWp.viaWallDescend);

        const remDx = activeWp.x - currX;
        const remDz = activeWp.z - currZ;
        const remHoriz = Math.hypot(remDx, remDz);

        if (remHoriz <= 0.08) {
            // If standing at waypoint XZ but waypoint Y is higher up a wall right next to us, climb up!
            if (
                allowWallTransition &&
                wpHasY &&
                activeWp.y > currCoreFloorY + 1.8
            ) {
                const climb = planWallClimbSegment(
                    cache,
                    rawSteps[rawSteps.length - 1],
                    activeWp,
                    maxSteps - stepIdx + 2,
                    hoverHeight
                );
                if (climb.nodes.length > 0) {
                    wallModeActive = true;
                    for (const n of climb.nodes) {
                        n.stepIndex = rawSteps.length;
                        rawSteps.push(n);
                    }
                    if (climb.crestedOntoGround && !isFinalWp) {
                        currX = climb.endPos.x;
                        currZ = climb.endPos.z;
                        currCoreFloorY = climb.endFloorY;
                        prevCoreFloorY = currCoreFloorY;
                        currMacroFloorY = currCoreFloorY;
                        currMinSafeY =
                            currCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
                        currMaxSafeY = Infinity;
                        stepIdx = rawSteps.length - 1;
                        continue;
                    }
                }
            }
            if (!isFinalWp) {
                chainIdx++;
                stepIdx--;
                continue;
            }
            terminalState = "GOAL_REACHED";
            break;
        }

        const desiredDir = { x: remDx / remHoriz, z: remDz / remHoriz };
        const stride = Math.min(remHoriz, TERRAIN_CONFIG.STEP_STRIDE);

        // Do not apply sideways outrigger deflection when climbing toward an elevated cliff goal
        const goalIsElevated = wpHasY && activeWp.y > currCoreFloorY + 1.5;

        let stepDir = desiredDir;
        if (!goalIsElevated && Math.abs(prevLateralPush) > 0.05 && remHoriz > 1.5) {
            const nx = desiredDir.x + desiredDir.z * prevLateralPush * 0.40;
            const nz = desiredDir.z - desiredDir.x * prevLateralPush * 0.40;
            const nLen = Math.hypot(nx, nz);
            if (nLen > 0.001) {
                stepDir = { x: nx / nLen, z: nz / nLen };
            }
        }

        let candX = currX + stepDir.x * stride;
        let candZ = currZ + stepDir.z * stride;

        let fp = sampleFootprintAt(
            cache,
            candX,
            currCoreFloorY,
            candZ,
            hoverHeight,
            stepDir
        );

        if (!fp.found && stepDir !== desiredDir) {
            candX = currX + desiredDir.x * stride;
            candZ = currZ + desiredDir.z * stride;
            fp = sampleFootprintAt(
                cache,
                candX,
                currCoreFloorY,
                candZ,
                hoverHeight,
                desiredDir
            );
        }

        let pinchOk = isTransitionPinchFree(
            currCoreFloorY,
            prevCoreFloorY,
            currMaxSafeY,
            fp
        );

        // Micro-step shelf recovery: if a full stride jumped from under a low branch/overhang directly onto a step-up,
        // test a half-stride onto the intermediate 1-block shelf so we exit the overhang cleanly before climbing!
        if (fp.found && !pinchOk && stride > 0.40) {
            const halfStride = stride * 0.5;
            const hx = currX + stepDir.x * halfStride;
            const hz = currZ + stepDir.z * halfStride;
            const halfFp = sampleFootprintAt(
                cache,
                hx,
                currCoreFloorY,
                hz,
                hoverHeight,
                stepDir
            );
            if (
                halfFp.found &&
                isTransitionPinchFree(
                    currCoreFloorY,
                    prevCoreFloorY,
                    currMaxSafeY,
                    halfFp
                )
            ) {
                candX = hx;
                candZ = hz;
                fp = halfFp;
                pinchOk = true;
            }
        }
        let stepKind = "CLEAR";

        if (!fp.found || !pinchOk) {
            const failReason = !fp.found ? fp.blockedReason : "WALL";
            let handled = false;

            // 1. Detour around grazed inner cliff corners whenever we are following a walkable ridge (`!activeWp.viaWallClimb`)
            //    or walking on flat ground (`!goalIsElevated`)!
            if (
                allowDetour &&
                (!goalIsElevated || (hasMacroGuide && !activeWp.viaWallClimb)) &&
                remHoriz > (hasMacroGuide ? 0.45 : TERRAIN_CONFIG.OBSTACLE_STOP_DISTANCE)
            ) {
                const det = findFootprintDetour(
                    cache,
                    currX,
                    currZ,
                    currCoreFloorY,
                    prevCoreFloorY,
                    currMaxSafeY,
                    desiredDir,
                    stride,
                    hoverHeight,
                    chosenDetourSide || preferredSide
                );
                if (det.found) {
                    fp = det.footprint;
                    stepKind = "DETOUR";
                    handled = true;
                    if (stepIdx === 1) {
                        chosenDetourSide = det.side;
                    }
                }
            }

            // 2. P4 Surface Transition: Climb UP sheer wall/cliff OR Crawl Head-First DOWN sheer cliff!
            if (!handled && allowWallTransition && wpWantsWall) {
                const lastStepNode = rawSteps[rawSteps.length - 1];
                const remSteps = Math.max(4, maxSteps - stepIdx + 3);

                if (failReason === "WALL") {
                    const climb = planWallClimbSegment(
                        cache,
                        lastStepNode,
                        activeWp,
                        remSteps,
                        hoverHeight
                    );
                    if (climb.nodes.length > 0) {
                        wallModeActive = true;
                        for (const n of climb.nodes) {
                            n.stepIndex = rawSteps.length;
                            rawSteps.push(n);
                        }
                        if (climb.crestedOntoGround) {
                            currX = climb.endPos.x;
                            currZ = climb.endPos.z;
                            currCoreFloorY = climb.endFloorY;
                            prevCoreFloorY = currCoreFloorY;
                            currMacroFloorY = currCoreFloorY;
                            currMinSafeY =
                                currCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
                            currMaxSafeY = Infinity;
                            stepIdx = rawSteps.length - 1;
                            continue;
                        }
                        break;
                    }
                } else if (failReason === "CLIFF") {
                    const descend = planWallDescentSegment(
                        cache,
                        lastStepNode,
                        activeWp,
                        remSteps,
                        hoverHeight
                    );
                    if (descend.nodes.length > 0) {
                        wallModeActive = true;
                        for (const n of descend.nodes) {
                            n.stepIndex = rawSteps.length;
                            rawSteps.push(n);
                        }
                        if (descend.landedOnGround) {
                            currX = descend.endPos.x;
                            currZ = descend.endPos.z;
                            currCoreFloorY = descend.endFloorY;
                            prevCoreFloorY = currCoreFloorY;
                            currMacroFloorY = currCoreFloorY;
                            currMinSafeY =
                                currCoreFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
                            currMaxSafeY = Infinity;
                            stepIdx = rawSteps.length - 1;
                            continue;
                        }
                        break;
                    }
                }
            }

            if (!handled) {
                terminalState =
                    failReason === "WALL" ? "BLOCKED_WALL" : "BLOCKED_CLIFF";
                blockedMarker = {
                    x: candX,
                    y: currCoreFloorY + hoverHeight,
                    z: candZ,
                    floorY: fp.supportFloorY,
                    reason: terminalState
                };
                break;
            }
        }

        const floorDelta = fp.supportFloorY - currMacroFloorY;
        if (stepKind === "CLEAR") {
            if (fp.isWater) stepKind = "SWIM";
            else if (fp.ceilingClamped) stepKind = "CEILING_DUCK";
            else if (floorDelta > 0.15) stepKind = "STEP_UP";
            else if (floorDelta < -0.15) stepKind = "STEP_DOWN";
        }

        rawSteps.push({
            x: fp.x,
            y: fp.targetY,
            z: fp.z,
            floorY: fp.supportFloorY,
            coreFloorY: fp.coreMaxFloorY,
            ceilingY: fp.ceilingY,
            minSafeY: fp.minSafeY,
            maxSafeY: fp.maxSafeY,
            ceilingClamped: fp.ceilingClamped,
            surfaceNormal: null,
            kind: stepKind,
            isStep: true,
            isKnee: false,
            stepIndex: stepIdx
        });

        prevCoreFloorY = currCoreFloorY;
        currX = fp.x;
        currZ = fp.z;
        currCoreFloorY = fp.coreMaxFloorY;
        currMacroFloorY = fp.supportFloorY;
        currMinSafeY = fp.minSafeY;
        currMaxSafeY = fp.maxSafeY;
        prevLateralPush = fp.lateralPush;
    }

    buildContinuousDiagonalEnvelope(rawSteps, hoverHeight);

    const nodes = [rawSteps[0]];
    for (let i = 1; i < rawSteps.length; i++) {
        const prev = nodes[nodes.length - 1];
        const step = rawSteps[i];

        if (!isP4Kind(step.kind) && step.maxSafeY < prev.y - 0.06) {
            const duckY = Math.max(prev.minSafeY, step.maxSafeY);
            nodes.push({
                x: prev.x + (step.x - prev.x) * 0.15,
                y: duckY,
                z: prev.z + (step.z - prev.z) * 0.15,
                floorY: prev.floorY,
                coreFloorY: prev.coreFloorY,
                ceilingY: step.ceilingY,
                minSafeY: prev.minSafeY,
                maxSafeY: step.maxSafeY,
                ceilingClamped: true,
                surfaceNormal: null,
                kind: "CEILING_DUCK",
                kneeType: "DUCK",
                isStep: false,
                isKnee: true,
                stepIndex: step.stepIndex
            });
        }

        nodes.push(step);
    }

    let primaryState = startFp.ceilingClamped ? "CEILING_DUCK" : "CLEAR";
    if (nodes.length > 1) {
        primaryState = nodes[1].kind;
    } else if (
        terminalState === "BLOCKED_WALL" ||
        terminalState === "BLOCKED_CLIFF"
    ) {
        primaryState = terminalState;
    }

    const lastPreview = nodes[Math.min(nodes.length - 1, 3)] || nodes[0];
    const dHoriz = Math.hypot(
        lastPreview.x - startPos.x,
        lastPreview.z - startPos.z
    );
    const pitchDeg =
        dHoriz > 0.05
            ? Math.atan2(lastPreview.y - nodes[0].y, dHoriz) * (180 / Math.PI)
            : 0;

    return {
        startFootprint: startFp,
        anchorFound: anchor.found,
        anchorSurfaceY: anchor.surfaceY,
        wallModeActive,
        nodes,
        terminalState,
        primaryState,
        blockedMarker,
        chosenDetourSide,
        pitchDeg
    };
}

export function computePursuitTarget(pos, trajectory, goal) {
    const {
        nodes,
        terminalState,
        startFootprint,
        anchorFound,
        anchorSurfaceY,
        wallModeActive
    } = trajectory;

    const groundTargetY = startFootprint.found
        ? startFootprint.targetY
        : anchorFound
        ? anchorSurfaceY + TERRAIN_CONFIG.HOVER_HEIGHT
        : pos.y;

    let maxNearPlannedY = groundTargetY;
    for (let i = 1; i <= Math.min(5, nodes.length - 1); i++) {
        if (nodes[i].y > maxNearPlannedY) {
            maxNearPlannedY = nodes[i].y;
        }
    }

    // Never run airborne ground-pull while climbing/descending a P4 wall!
    if (!wallModeActive) {
        const airborneExcess = pos.y - maxNearPlannedY;
        if (airborneExcess > 4.60) {
            const landPt = {
                x: pos.x + (nodes[1] ? (nodes[1].x - pos.x) * 0.35 : 0),
                y: groundTargetY,
                z: pos.z + (nodes[1] ? (nodes[1].z - pos.z) * 0.35 : 0),
                surfaceNormal: null
            };
            return buildVirtualP1Target(pos, landPt, Math.max(2.0, airborneExcess), 1.0);
        }
    }

    if (nodes.length <= 1) {
        const holdPt = { x: pos.x, y: groundTargetY, z: pos.z, surfaceNormal: null };
        return {
            pursuitPoint: holdPt,
            p1Target: holdPt,
            activeSurfaceNormal: null,
            remainingArc: Math.abs(groundTargetY - pos.y)
        };
    }

    let rolloutArc = 0;
    for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1];
        const b = nodes[i];
        rolloutArc += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }

    const lastNode = nodes[nodes.length - 1];
    const beyondGoalDist =
        terminalState === "CONTINUING"
            ? Math.hypot(
                  goal.x - lastNode.x,
                  wallModeActive && typeof goal.y === "number"
                      ? goal.y - lastNode.y
                      : 0,
                  goal.z - lastNode.z
              )
            : 0;
    const totalRemainingArc = rolloutArc + beyondGoalDist;

    const firstNode = nodes[1];
    if (firstNode.isKnee && firstNode.kneeType === "DUCK" && pos.y > firstNode.y + 0.08) {
        const pursuitPoint = {
            x: firstNode.x,
            y: firstNode.y,
            z: firstNode.z,
            surfaceNormal: firstNode.surfaceNormal || null
        };
        return buildVirtualP1Target(pos, pursuitPoint, totalRemainingArc, 0.85);
    }

    // Tighter lookahead on wall-climb corners so entity traces cliff lips accurately
    const baseLookahead = isP4Kind(firstNode.kind)
        ? 1.15
        : TERRAIN_CONFIG.PURSUIT_LOOKAHEAD;
    const targetLookahead = Math.min(baseLookahead, rolloutArc);

    let acc = 0;
    let pursuitPoint = {
        x: lastNode.x,
        y: lastNode.y,
        z: lastNode.z,
        surfaceNormal: lastNode.surfaceNormal || null
    };

    for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1];
        const b = nodes[i];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

        if (b.isKnee && b.kneeType === "DUCK" && pos.y > b.y + 0.08) {
            if (acc + segLen <= targetLookahead) {
                pursuitPoint = {
                    x: b.x,
                    y: b.y,
                    z: b.z,
                    surfaceNormal: b.surfaceNormal || null
                };
                break;
            }
        }

        if (acc + segLen >= targetLookahead && segLen > 0.0001) {
            const t = (targetLookahead - acc) / segLen;
            pursuitPoint = {
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                z: a.z + (b.z - a.z) * t,
                surfaceNormal: b.surfaceNormal || a.surfaceNormal || null
            };
            break;
        }
        acc += segLen;
    }

    let ceilingCapY = Infinity;
    if (startFootprint?.found && Number.isFinite(startFootprint.maxSafeY)) {
        ceilingCapY = Math.min(ceilingCapY, startFootprint.maxSafeY);
    }
    for (let i = 1; i <= Math.min(3, nodes.length - 1); i++) {
        if (Number.isFinite(nodes[i].maxSafeY)) {
            ceilingCapY = Math.min(ceilingCapY, nodes[i].maxSafeY);
        }
    }

    if (!wallModeActive && !isP4Kind(firstNode.kind)) {
        const currentMaxSafeY =
            startFootprint?.found && Number.isFinite(startFootprint.maxSafeY)
                ? startFootprint.maxSafeY
                : Infinity;

        const immNode = nodes[1];
        if (immNode && immNode.coreFloorY > pos.y - 0.06) {
            const deficit =
                Math.min(currentMaxSafeY, immNode.coreFloorY + 0.22) - pos.y;
            if (deficit > 0) {
                const smoothScale = Math.max(0.35, 1.0 - deficit * 1.1);
                pursuitPoint = {
                    x: pos.x + (pursuitPoint.x - pos.x) * smoothScale,
                    y: Math.max(
                        pursuitPoint.y,
                        Math.min(currentMaxSafeY, immNode.y)
                    ),
                    z: pos.z + (pursuitPoint.z - pos.z) * smoothScale,
                    surfaceNormal: pursuitPoint.surfaceNormal
                };
            }
        }

        if (Number.isFinite(currentMaxSafeY)) {
            pursuitPoint = {
                x: pursuitPoint.x,
                y: Math.min(pursuitPoint.y, currentMaxSafeY),
                z: pursuitPoint.z,
                surfaceNormal: pursuitPoint.surfaceNormal
            };
        }
    }

    return buildVirtualP1Target(pos, pursuitPoint, totalRemainingArc, 1.0, ceilingCapY);
}

function buildVirtualP1Target(
    pos,
    pursuitPoint,
    totalRemainingArc,
    speedScale,
    ceilingCapY = Infinity
) {
    const dx = pursuitPoint.x - pos.x;
    const dy = pursuitPoint.y - pos.y;
    const dz = pursuitPoint.z - pos.z;
    const dist = Math.hypot(dx, dy, dz);

    if (dist < 0.001) {
        return {
            pursuitPoint,
            p1Target: pursuitPoint,
            activeSurfaceNormal: pursuitPoint.surfaceNormal || null,
            remainingArc: totalRemainingArc
        };
    }

    const ux = dx / dist;
    const uy = dy / dist;
    const uz = dz / dist;

    const effectiveDist = Math.min(
        Math.max(totalRemainingArc, Math.abs(dy) * 1.8),
        TERRAIN_CONFIG.CRUISE_TARGET_DISTANCE * speedScale
    );

    const p1Target = {
        x: pos.x + ux * effectiveDist,
        y: Math.min(ceilingCapY, pos.y + uy * effectiveDist),
        z: pos.z + uz * effectiveDist
    };

    return {
        pursuitPoint,
        p1Target,
        activeSurfaceNormal: pursuitPoint.surfaceNormal || null,
        remainingArc: totalRemainingArc
    };
}
