import { system } from "@minecraft/server";
import { IK_CONFIG, HEXAPOD_LEGS, GAIT_PROFILES, getEntityRigProfile } from "./ik_config.js";
import {
    createPoseTransform,
    getRootWorldFrame,
    solveLimbIK
} from "./limb_ik.js";
import {
    isGrieverRigEntity,
    GRIEVER_HEXAPOD_LEGS,
    packGrieverStab,
    packGrieverFootTarget,
    solveGrieverMultiSegIK
} from "./griever_rig_solver.js";
import {
    packGrieverTailTarget,
    packGrieverCombatState,
    solveGrieverTailIK
} from "./tail_ik_solver.js";
import {
    findFootSurfaceTarget,
    computeFootHomeAnchor
} from "./foot_solver.js";
import { updateBodyStabilization } from "./body_stabilizer.js";
import { createBlockCache } from "../terrain/probes.js";
import { getEntityOrientationState } from "../surface/orientation.js";

const entityIKStates = new Map();
const settlingTasks = new Map();
const combatIKOverrides = new Map();
let settleSchedulerRunning = false;
let ikEnabled = true;

/**
 * Registers or updates real-time 3D Physical Combat IK overrides for an entity:
 * - `legs`: optional object/array keyed by leg index (0=fr,1=fl,2=mr,3=ml,4=br,5=bl) -> `{ point, grounded }`
 * - `posture`: optional additive chassis bias `{ bodyYPx, bodyPitchDeg, bodyYawDeg, bodyRollDeg }`
 * - `tail`: optional 3D tail IK target `{ worldPt, isGrab }`
 * - `combatState`: optional upper-body state `{ flag, jawDeg, armPose, headPitchDeg, pincerState, sawBoost, headRollYawDeg }`
 */
export function setCombatIKOverride(entityId, override) {
    if (!entityId) return;
    if (!override) {
        combatIKOverrides.delete(entityId);
    } else {
        combatIKOverrides.set(entityId, override);
    }
}

export function clearCombatIKOverride(entityId) {
    combatIKOverrides.delete(entityId);
}

export function getCombatIKOverride(entityId) {
    return combatIKOverrides.get(entityId) || null;
}

export function isIKEnabled() {
    return ikEnabled;
}

export function setIKEnabled(enabled) {
    ikEnabled = Boolean(enabled);
}

function wrapDeg(a) {
    let v = a;
    while (v > 180) v -= 360;
    while (v < -180) v += 360;
    return v;
}

/**
 * Predatory Griever Swing Curve:
 * - Horizontal progression `u`: snappy forward whip + firm claw stomp at the end.
 * - Vertical lift `arc`: lifts sharply off the ground (`p^0.78` skew) to clear boulders, then drives down onto rock!
 */
function evaluateSwingCurve(p) {
    const smooth = p * p * (3 - 2 * p);
    const whip = 1 - (1 - p) * (1 - p);
    const u = smooth * 0.65 + whip * 0.35;
    const skewedLift = Math.sin(Math.pow(p, 0.78) * Math.PI);
    return { u, skewedLift };
}

function ensureSettleScheduler() {
    if (settleSchedulerRunning || settlingTasks.size === 0) return;
    settleSchedulerRunning = true;
    system.run(runSettleLoop);
}

function runSettleLoop() {
    settleSchedulerRunning = false;

    for (const [id, item] of settlingTasks) {
        const entity = item.entity;
        if (!ikEnabled || !entity || !entity.isValid || item.remainingTicks <= 0) {
            settlingTasks.delete(id);
            continue;
        }

        try {
            if (!item.cache || system.currentTick - item.cacheTick >= 3) {
                item.cache = createBlockCache(entity.dimension);
                item.cacheTick = system.currentTick;
            }
            const orient = getEntityOrientationState(entity);
            const snap = updateEntityProceduralIK(entity, {
                cache: item.cache,
                orient,
                activeModeId: item.modeId || "WALK",
                fromSettleLoop: true,
                needSnapshot: false
            });
            item.remainingTicks--;
            if (snap && snap.swingingCount === 0 && !combatIKOverrides.has(entity.id)) {
                const st = entityIKStates.get(entity.id)?.stab;
                const springCalm =
                    !st ||
                    (Math.abs(st.velY) < 0.04 &&
                        Math.abs(st.velP) < 0.04 &&
                        Math.abs(st.velW) < 0.04 &&
                        Math.abs(st.velR) < 0.04);
                if (springCalm || item.remainingTicks <= 6) {
                    settlingTasks.delete(id);
                }
            }
        } catch (e) {
            settlingTasks.delete(id);
        }
    }

    if (settlingTasks.size > 0) {
        ensureSettleScheduler();
    }
}

export function requestIKSettle(entity, ticks = 16, modeId = "WALK") {
    if (!ikEnabled || !entity || !entity.isValid) return;
    settlingTasks.set(entity.id, {
        entity,
        remainingTicks: ticks,
        modeId
    });
    ensureSettleScheduler();
}

function setSyncedFloat(entity, propMap, name, value, eps) {
    const prev = propMap.get(name);
    if (prev !== undefined && Math.abs(value - prev) < eps) return;
    try {
        entity.setProperty(name, value);
        propMap.set(name, value);
    } catch (e) {}
}

function setSyncedInt(entity, propMap, name, value) {
    const prev = propMap.get(name);
    if (prev === value) return;
    try {
        entity.setProperty(name, value);
        propMap.set(name, value);
    } catch (e) {}
}

function computeEffectiveStepTicks(baseStepTicks, ikScale, ikSpeed) {
    const stepRate = Math.max(0.15, ikSpeed / ikScale);
    return Math.max(
        IK_CONFIG.MIN_STEP_TICKS,
        Math.min(IK_CONFIG.MAX_STEP_TICKS, Math.round(baseStepTicks / stepRate))
    );
}

function createInitialIKState(
    entity,
    baseFrame,
    dimension,
    cache,
    profile,
    useGrieverRig = false,
    ikScale = IK_CONFIG.SCALE,
    ikSpeed = IK_CONFIG.SPEED,
    rigProfile = null
) {
    const legDefs = useGrieverRig ? GRIEVER_HEXAPOD_LEGS : HEXAPOD_LEGS;
    const effStepTicks = computeEffectiveStepTicks(profile.stepTicks, ikScale, ikSpeed);
    const legs = legDefs.map((leg) => {
        const hit = findFootSurfaceTarget(
            dimension,
            cache,
            baseFrame,
            leg,
            profile,
            { x: 0, y: 0, z: 0 },
            0,
            false,
            ikScale,
            ikSpeed,
            rigProfile
        );
        return {
            leg,
            severed: false,
            grounded: hit.grounded,
            swinging: false,
            phase: 1.0,
            stepTicks: effStepTicks,
            liftHeight: profile.liftHeight * ikScale,
            lastLandTick: -20,
            liftStartWorld: { ...hit.point },
            plantedWorld: { ...hit.point },
            targetWorld: { ...hit.point },
            homeWorld: { ...hit.homeAnchor },
            currentWorld: { ...hit.point },
            solved: null
        };
    });

    let initYaw = 0;
    try {
        initYaw = entity.getRotation().y;
    } catch (e) {}

    return {
        useGrieverRig,
        legs,
        stab: {
            bodyYPx: 0,
            bodyPitchDeg: 0,
            bodyYawDeg: 0,
            bodyRollDeg: 0,
            velY: 0,
            velP: 0,
            velW: 0,
            velR: 0
        },
        prevYawDeg: initYaw,
        lastTick: system.currentTick,
        lastModeId: "WALK",
        syncedProps: new Map()
    };
}

/**
 * Prototype P6 — Full-Scale Griever Procedural Hexapod Gait & Analytic IK Controller.
 */
export function updateEntityProceduralIK(entity, context = {}) {
    if (!ikEnabled || !entity || !entity.isValid) return null;
    if (!context.fromSettleLoop) {
        settlingTasks.delete(entity.id);
    }

    const now = system.currentTick;
    const pos = context.pos || entity.location;
    const vel = context.vel || entity.getVelocity();
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    const dimension = entity.dimension;
    const cache = context.cache || null;

    const orient = context.orient || null;
    const yawDeg =
        typeof orient?.yaw === "number" ? orient.yaw : entity.getRotation().y;
    const rootPitchDeg = typeof orient?.pitch === "number" ? orient.pitch : 0;
    const rootRollDeg = typeof orient?.roll === "number" ? orient.roll : 0;

    const modeId = context.activeModeId || "WALK";
    const profile = GAIT_PROFILES[modeId] || GAIT_PROFILES.WALK;
    const ikScale = Math.max(0.05, Number(context.scale ?? IK_CONFIG.SCALE) || 1.0);
    const ikSpeed = Math.max(0.1, Number(context.speed ?? IK_CONFIG.SPEED) || 1.0);
    const effStepTicks = computeEffectiveStepTicks(profile.stepTicks, ikScale, ikSpeed);

    const basePose = createPoseTransform(
        pos,
        yawDeg,
        rootPitchDeg,
        rootRollDeg,
        0,
        0,
        0,
        0,
        ikScale
    );
    const frame = getRootWorldFrame(basePose);

    const useGrieverRig = isGrieverRigEntity(entity);
    const rigProfile = getEntityRigProfile(entity);

    let state = entityIKStates.get(entity.id);
    if (
        !state ||
        state.useGrieverRig !== useGrieverRig ||
        now - state.lastTick > 40 ||
        Math.abs((state.lastScale || ikScale) - ikScale) > 0.02
    ) {
        state = createInitialIKState(
            entity,
            frame,
            dimension,
            cache,
            profile,
            useGrieverRig,
            ikScale,
            ikSpeed,
            rigProfile
        );
        state.lastScale = ikScale;
        entityIKStates.set(entity.id, state);
    }
    state.lastScale = ikScale;

    // Track severed legs (`ilm_hunter:legs` bitmask 0..63) on production Griever entities
    let severedMask = 0;
    if (useGrieverRig) {
        try {
            severedMask = Number(entity.getProperty("ilm_hunter:legs")) || 0;
        } catch (e) {}
        for (const ls of state.legs) {
            const wasSevered = ls.severed;
            ls.severed = (severedMask & ls.leg.severedBit) !== 0;
            if (ls.severed && !wasSevered) {
                ls.swinging = false;
                ls.grounded = false;
                ls.phase = 1.0;
            }
        }
    }

    const dtTicks = Math.max(1, Math.min(4, now - state.lastTick || 1));
    const yawDeltaDeg = wrapDeg(yawDeg - state.prevYawDeg);
    const yawRateRadPerTick = ((yawDeltaDeg * Math.PI) / 180) / dtTicks;
    state.prevYawDeg = yawDeg;
    state.lastTick = now;

    const landingEvents = { count: 0, sideSum: 0, rowSum: 0 };

    if (modeId === "SWIM") {
        const swimFreq = (0.22 + Math.min((speed / ikScale) * 1.1, 0.30)) * (ikSpeed / ikScale);
        for (const ls of state.legs) {
            if (ls.severed) continue;
            const ph = now * swimFreq + ls.leg.swimPhaseOffset;
            const strokeFwd = Math.cos(ph) * (0.48 + Math.min((speed / ikScale) * 2.8, 0.75)) * ikScale;
            const strokeUp = Math.sin(ph) * 0.38 * ikScale;
            const localR = ls.leg.homeLocal.right * profile.stanceSpread * ikScale;
            const localF = ls.leg.homeLocal.fwd * 0.85 * ikScale + strokeFwd;
            const drop = profile.nominalDrop * ikScale - strokeUp;

            const pt = {
                x:
                    frame.center.x +
                    frame.right.x * localR +
                    frame.fwd.x * localF -
                    frame.up.x * drop,
                y:
                    frame.center.y +
                    frame.right.y * localR +
                    frame.fwd.y * localF -
                    frame.up.y * drop,
                z:
                    frame.center.z +
                    frame.right.z * localR +
                    frame.fwd.z * localF -
                    frame.up.z * drop
            };
            ls.grounded = false;
            ls.swinging = true;
            ls.phase = (Math.sin(ph) + 1) * 0.5;
            ls.homeWorld = pt;
            ls.targetWorld = pt;
            ls.currentWorld = pt;
        }
    } else {
        const combatOv = combatIKOverrides.get(entity.id) || null;
        const ovLegs = combatOv?.legs || null;

        // 2a. Apply active Combat Limb IK overrides & advance normal swinging legs
        for (let idx = 0; idx < state.legs.length; idx++) {
            const ls = state.legs[idx];
            if (ls.severed) continue;

            const legOv = ovLegs ? ovLegs[idx] : null;
            if (legOv && legOv.point) {
                ls.wasCombatOverridden = true;
                ls.swinging = !legOv.planted;
                ls.grounded = Boolean(legOv.planted);
                ls.phase = legOv.planted ? 1.0 : 0.45;
                ls.currentWorld = {
                    x: legOv.point.x,
                    y: legOv.point.y,
                    z: legOv.point.z
                };
                if (legOv.planted) {
                    ls.plantedWorld = { ...ls.currentWorld };
                }
                continue;
            } else if (ls.wasCombatOverridden) {
                ls.wasCombatOverridden = false;
                ls.swinging = false;
                ls.phase = 1.0;
                ls.plantedWorld = { ...ls.currentWorld };
                ls.lastLandTick = now - 2;
            }

            if (!ls.swinging) continue;

            ls.phase += dtTicks / Math.max(2, ls.stepTicks);
            if (ls.phase >= 1.0) {
                ls.phase = 1.0;
                ls.swinging = false;
                ls.plantedWorld = { ...ls.targetWorld };
                ls.currentWorld = { ...ls.targetWorld };
                ls.lastLandTick = now;
                if (ls.grounded) {
                    landingEvents.count++;
                    landingEvents.sideSum += ls.leg.side;
                    landingEvents.rowSum += ls.leg.row;
                }
            } else {
                const { u, skewedLift } = evaluateSwingCurve(ls.phase);
                const lift = skewedLift * ls.liftHeight;
                ls.currentWorld = {
                    x:
                        ls.liftStartWorld.x +
                        (ls.targetWorld.x - ls.liftStartWorld.x) * u +
                        frame.up.x * lift,
                    y:
                        ls.liftStartWorld.y +
                        (ls.targetWorld.y - ls.liftStartWorld.y) * u +
                        frame.up.y * lift,
                    z:
                        ls.liftStartWorld.z +
                        (ls.targetWorld.z - ls.liftStartWorld.z) * u +
                        frame.up.z * lift
                };
            }
        }

        // 2b. Evaluate Asymmetric Forward-Reach Stance Drift
        const dotVelUp =
            vel.x * frame.up.x + vel.y * frame.up.y + vel.z * frame.up.z;
        const vTanX = vel.x - frame.up.x * dotVelUp;
        const vTanY = vel.y - frame.up.y * dotVelUp;
        const vTanZ = vel.z - frame.up.z * dotVelUp;
        const tanSpeed = Math.hypot(vTanX, vTanY, vTanZ);
        const hasMoveDir = tanSpeed > 0.014;
        const moveDir = hasMoveDir
            ? { x: vTanX / tanSpeed, y: vTanY / tanSpeed, z: vTanZ / tanSpeed }
            : { x: 0, y: 0, z: 0 };

        const candidates = [];
        let activeSwings = 0;
        for (let idx = 0; idx < state.legs.length; idx++) {
            const ls = state.legs[idx];
            if (ls.severed) continue;
            if (ovLegs && ovLegs[idx]) {
                if (!ovLegs[idx].planted) activeSwings++;
                continue;
            }
            if (ls.swinging) {
                activeSwings++;
                continue;
            }

            // O(1) Pure-Math Tangential Drift Check (0 C++ raycasts on planted legs!)
            const homeAnchor = computeFootHomeAnchor(frame, ls.leg, profile, ikScale, rigProfile);
            ls.homeWorld = homeAnchor;

            const rawOffX = ls.plantedWorld.x - homeAnchor.x;
            const rawOffY = ls.plantedWorld.y - homeAnchor.y;
            const rawOffZ = ls.plantedWorld.z - homeAnchor.z;

            // Project onto surface tangent plane (`offTan` is identical to raycasted surface drift!)
            const normalOff =
                rawOffX * frame.up.x +
                rawOffY * frame.up.y +
                rawOffZ * frame.up.z;
            const tanX = rawOffX - frame.up.x * normalOff;
            const tanY = rawOffY - frame.up.y * normalOff;
            const tanZ = rawOffZ - frame.up.z * normalOff;
            const tanDrift = Math.hypot(tanX, tanY, tanZ);
            const excessNormal = Math.max(0, Math.abs(normalOff) - 1.55 * ikScale);
            const rawDrift =
                excessNormal > 0 ? Math.hypot(tanDrift, excessNormal) : tanDrift;

            let effectiveDrift = rawDrift;
            if (hasMoveDir) {
                const alongMove =
                    tanX * moveDir.x + tanY * moveDir.y + tanZ * moveDir.z;
                const perpX = tanX - moveDir.x * alongMove;
                const perpY = tanY - moveDir.y * alongMove;
                const perpZ = tanZ - moveDir.z * alongMove;
                const perpDrift = Math.hypot(perpX, perpY, perpZ);

                if (alongMove > 0) {
                    effectiveDrift = perpDrift * 0.72;
                } else {
                    effectiveDrift = Math.hypot(-alongMove * 1.15, perpDrift);
                }
            }

            const scaledTrigger = profile.triggerRadius * ikScale;
            const scaledEmergency = profile.emergencyRadius * ikScale;
            const isSettling =
                tanSpeed < 0.014 && Math.abs(yawRateRadPerTick) < 0.005;
            const trigger = isSettling
                ? Math.max(0.32 * ikScale, scaledTrigger * 0.78)
                : scaledTrigger;

            if (effectiveDrift >= trigger || rawDrift >= scaledEmergency) {
                candidates.push({
                    ls,
                    urgency: Math.max(
                        effectiveDrift / trigger,
                        rawDrift / scaledEmergency
                    ),
                    drift: rawDrift,
                    isEmergency: rawDrift >= scaledEmergency
                });
            }
        }

        const preferredTripod = Math.floor(now / Math.max(3, effStepTicks)) % 2;
        candidates.sort((a, b) => {
            const aTripodBonus = a.ls.leg.tripod === preferredTripod ? 0.16 : 0;
            const bTripodBonus = b.ls.leg.tripod === preferredTripod ? 0.16 : 0;
            return b.urgency + bTripodBonus - (a.urgency + aTripodBonus);
        });

        const hardMaxSwinging = Math.min(3, profile.maxSwinging);

        for (const cand of candidates) {
            const { ls, isEmergency } = cand;
            if (activeSwings >= (isEmergency ? 3 : hardMaxSwinging)) break;
            if (!isEmergency && now - ls.lastLandTick < 2) continue;

            let neighborBusy = false;
            const neighborPhaseCutoff = isEmergency ? 0.55 : 0.80;
            for (const nIdx of ls.leg.neighbors) {
                const nState = state.legs[nIdx];
                if (nState.swinging && nState.phase < neighborPhaseCutoff) {
                    neighborBusy = true;
                    break;
                }
            }
            if (neighborBusy) continue;

            const stepTarget = findFootSurfaceTarget(
                dimension,
                cache,
                frame,
                ls.leg,
                profile,
                vel,
                yawRateRadPerTick,
                true,
                ikScale,
                ikSpeed,
                rigProfile
            );

            ls.grounded = stepTarget.grounded;
            ls.liftStartWorld = { ...ls.currentWorld };
            ls.targetWorld = { ...stepTarget.point };
            ls.swinging = true;
            ls.phase = 0.08;
            ls.stepTicks = effStepTicks;

            const stepUpDelta =
                (ls.targetWorld.x - ls.liftStartWorld.x) * frame.up.x +
                (ls.targetWorld.y - ls.liftStartWorld.y) * frame.up.y +
                (ls.targetWorld.z - ls.liftStartWorld.z) * frame.up.z;
            const dropScale = rigProfile?.nominalDropScale ?? 1.0;
            ls.liftHeight =
                profile.liftHeight * dropScale * ikScale +
                Math.max(0, Math.min(0.85 * dropScale * ikScale, stepUpDelta * 0.50));

            const { u, skewedLift } = evaluateSwingCurve(ls.phase);
            const lift = skewedLift * ls.liftHeight;
            ls.currentWorld = {
                x:
                    ls.liftStartWorld.x +
                    (ls.targetWorld.x - ls.liftStartWorld.x) * u +
                    frame.up.x * lift,
                y:
                    ls.liftStartWorld.y +
                    (ls.targetWorld.y - ls.liftStartWorld.y) * u +
                    frame.up.y * lift,
                z:
                    ls.liftStartWorld.z +
                    (ls.targetWorld.z - ls.liftStartWorld.z) * u +
                    frame.up.z * lift
            };
            activeSwings++;
        }
    }

    // 3. Spring-damper chassis stabilization (solved BEFORE leg joints so planted claws never slide!)
    updateBodyStabilization(
        state.stab,
        frame,
        state.legs,
        profile,
        speed,
        yawRateRadPerTick,
        landingEvents,
        now,
        ikScale,
        ikSpeed,
        rigProfile
    );

    const activeCombatOv = combatIKOverrides.get(entity.id) || null;
    const postBias = activeCombatOv?.posture || null;
    const effStab = postBias
        ? {
              bodyYPx: Math.max(-12.8, Math.min(12.4, state.stab.bodyYPx + (postBias.bodyYPx || 0))),
              bodyPitchDeg: Math.max(-25.6, Math.min(24.8, state.stab.bodyPitchDeg + (postBias.bodyPitchDeg || 0))),
              bodyYawDeg: Math.max(-16.0, Math.min(15.0, state.stab.bodyYawDeg + (postBias.bodyYawDeg || 0))),
              bodyRollDeg: Math.max(-24.0, Math.min(22.5, state.stab.bodyRollDeg + (postBias.bodyRollDeg || 0)))
          }
        : state.stab;

    const fullPose = createPoseTransform(
        pos,
        yawDeg,
        rootPitchDeg,
        rootRollDeg,
        effStab.bodyYPx,
        effStab.bodyPitchDeg,
        effStab.bodyRollDeg,
        effStab.bodyYawDeg,
        ikScale
    );

    const props = state.syncedProps;
    const needSnapshot = context.needSnapshot !== false;
    let plantedCount = 0;
    let swingingCount = 0;
    let groundedCount = 0;

    if (useGrieverRig) {
        const modeFlag =
            modeId === "SWIM"
                ? 2
                : activeCombatOv?.impactPulse
                  ? 3
                  : 1;
        const packedStab = packGrieverStab(effStab, modeFlag);
        setSyncedInt(entity, props, "grv:stab", packedStab);

        for (const ls of state.legs) {
            const solved = solveGrieverMultiSegIK(
                fullPose,
                ls.leg,
                ls.currentWorld,
                needSnapshot
            );
            ls.solved = solved;
            if (!ls.severed) {
                if (ls.grounded) groundedCount++;
                if (ls.swinging) swingingCount++;
                else if (ls.grounded) plantedCount++;
            }
            const packedFoot = packGrieverFootTarget(
                solved.lx,
                solved.ly,
                solved.lz,
                ls.swinging && modeId !== "SWIM"
            );
            setSyncedInt(entity, props, ls.leg.propName, packedFoot);
        }

        // Sync 24-bit 3D Tail IK (`grv:tail`) & Upper-Body Physical Combat State (`grv:cbt`)
        if (activeCombatOv?.tail && activeCombatOv.tail.worldPt && !entity.typeId.includes("tailess")) {
            const tailSolved = solveGrieverTailIK(
                fullPose,
                activeCombatOv.tail.worldPt,
                Boolean(activeCombatOv.tail.isGrab),
                needSnapshot
            );
            state.lastTailSolved = tailSolved;
            const packedTail = packGrieverTailTarget(
                tailSolved.tx,
                tailSolved.ty,
                tailSolved.tz,
                Boolean(activeCombatOv.tail.isGrab)
            );
            setSyncedInt(entity, props, "grv:tail", packedTail);
        } else {
            state.lastTailSolved = null;
            setSyncedInt(entity, props, "grv:tail", 0);
        }

        const packedCbt = activeCombatOv?.combatState
            ? packGrieverCombatState(activeCombatOv.combatState)
            : 0;
        setSyncedInt(entity, props, "grv:cbt", packedCbt);
    } else {
        setSyncedFloat(entity, props, "grv:scale", ikScale, 0.005);
        setSyncedFloat(
            entity,
            props,
            "grv:body_y",
            state.stab.bodyYPx,
            IK_CONFIG.SYNC_EPSILON_PX
        );
        setSyncedFloat(
            entity,
            props,
            "grv:body_p",
            state.stab.bodyPitchDeg,
            IK_CONFIG.SYNC_EPSILON_DEG
        );
        setSyncedFloat(
            entity,
            props,
            "grv:body_w",
            state.stab.bodyYawDeg,
            IK_CONFIG.SYNC_EPSILON_DEG
        );
        setSyncedFloat(
            entity,
            props,
            "grv:body_r",
            state.stab.bodyRollDeg,
            IK_CONFIG.SYNC_EPSILON_DEG
        );

        for (const ls of state.legs) {
            const solved = solveLimbIK(fullPose, ls.leg, ls.currentWorld, rigProfile);
            ls.solved = solved;
            if (ls.grounded) groundedCount++;
            if (ls.swinging) swingingCount++;
            else if (ls.grounded) plantedCount++;

            const id = ls.leg.id;
            setSyncedFloat(
                entity,
                props,
                `grv:${id}_yw`,
                solved.hipYawDeg,
                IK_CONFIG.SYNC_EPSILON_DEG
            );
            setSyncedFloat(
                entity,
                props,
                `grv:${id}_a`,
                solved.femurDeg,
                IK_CONFIG.SYNC_EPSILON_DEG
            );
            setSyncedFloat(
                entity,
                props,
                `grv:${id}_b`,
                solved.tibiaDeg,
                IK_CONFIG.SYNC_EPSILON_DEG
            );
        }
    }

    state.lastModeId = modeId;
    state.lastGroundedCount = groundedCount;
    state.lastPlantedCount = plantedCount;

    if (!needSnapshot) {
        return {
            modeId,
            plantedCount,
            swingingCount,
            groundedCount
        };
    }

    return {
        modeId,
        plantedCount,
        swingingCount,
        groundedCount,
        bodyStab: { ...state.stab },
        frame,
        legs: state.legs.map((ls) => ({
            id: ls.leg.id,
            tripod: ls.leg.tripod,
            grounded: ls.grounded,
            swinging: ls.swinging,
            phase: ls.phase,
            plantedWorld: ls.plantedWorld,
            targetWorld: ls.targetWorld,
            currentWorld: ls.currentWorld,
            hipWorld: ls.solved.hipWorld,
            kneeWorld: ls.solved.kneeWorld,
            footWorld: ls.solved.footWorld,
            hipYawDeg: ls.solved.hipYawDeg,
            femurDeg: ls.solved.femurDeg,
            tibiaDeg: ls.solved.tibiaDeg
        }))
    };
}

export function clearEntityIKState(entityId) {
    entityIKStates.delete(entityId);
    combatIKOverrides.delete(entityId);
}

export function getEntityIKSnapshot(entityId) {
    return entityIKStates.get(entityId) || null;
}
