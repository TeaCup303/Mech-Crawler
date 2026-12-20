import { SURFACE_CONFIG } from "./surface_config.js";
import { normalize } from "../locomotion/vector.js";

const orientationStates = new Map();
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function wrapDeg(angle) {
    let a = angle;
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return a;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function cross(a, b) {
    return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x
    };
}

/**
 * Extracts exact `(pitchDeg, rollDeg)` for a fixed `yawDeg` so that Bedrock's
 * `R_Y(yaw) * R_X(pitch) * R_Z(roll)` maps Model Up `(0,1,0)` -> `U` and
 * Model Forward `(0,0,-1)` as close as possible to `F`.
 */
function solvePitchRollForFixedYaw(yawDeg, U, F, prevRollDeg) {
    const yawRad = yawDeg * DEG2RAD;
    const cs = Math.cos(yawRad);
    const sn = Math.sin(yawRad);
    const efX = -sn;
    const efZ = cs;
    const elX = cs;
    const elZ = sn;

    const uFwd = U.x * efX + U.z * efZ;
    const uLeft = U.x * elX + U.z * elZ;
    const uUp = U.y;

    const fFwd = F.x * efX + F.z * efZ;
    const fLeft = F.x * elX + F.z * elZ;
    const fUp = F.y;

    const cosP = Math.hypot(uLeft, uUp);

    // Near |pitch| ≈ 90° (`ef` pointing straight into/out of vertical wall):
    // `roll` directly rotates Model Forward around the wall normal!
    if (cosP < 0.06) {
        const sa = uFwd >= 0 ? 1 : -1;
        const pitchDeg = Math.atan2(uFwd, cosP) * RAD2DEG;
        const rollDeg = Math.atan2(-sa * fLeft, -sa * fUp) * RAD2DEG;
        return { pitchDeg, rollDeg };
    }

    // Near |roll| ≈ 90° (`L = U x F` nearly vertical, horizontal lateral walk on vertical wall):
    // `ef` lies in span(U, F), so `pitch = atan2(U·ef, F·ef)` reconstructs BOTH U and F!
    const L = cross(U, F);
    const hL = Math.hypot(L.x, L.z);
    if (hL < 0.04) {
        const cosRollSign = Math.abs(prevRollDeg) > 90 ? -1 : 1;
        const rollDeg = Math.atan2(-L.y, cosRollSign * hL) * RAD2DEG;
        const pitchDeg = Math.atan2(uFwd, fFwd) * RAD2DEG;
        return { pitchDeg, rollDeg };
    }

    // General exact `R_X(pitch) * R_Z(roll)` normal lock (`ca >= 0` branch + antipodal branch check)
    const pitchA = Math.atan2(uFwd, cosP) * RAD2DEG;
    const rollA = Math.atan2(uLeft, uUp) * RAD2DEG;
    const pitchB = wrapDeg(180 - pitchA);
    const rollB = wrapDeg(rollA + 180);

    const errA = Math.abs(wrapDeg(rollA - prevRollDeg));
    const errB = Math.abs(wrapDeg(rollB - prevRollDeg));
    if (errB + 15 < errA) {
        return { pitchDeg: pitchB, rollDeg: rollB };
    }
    return { pitchDeg: pitchA, rollDeg: rollA };
}

/**
 * Dedicated 3D Surface Tangent-Frame Orientation Controller (Architectural Rule 17.5).
 *
 * - Parallel-transports a 3D orthonormal tangent frame `(normal, forward)` smoothly across
 *   0° Floors, 35° Slopes, 90° Vertical Walls (up, down, horizontal lateral, & diagonal!),
 *   and 180° Ceilings without gimbal-lock flips or 90° yaw-threshold snapping.
 * - Solves exact dual-branch `R_Y(yaw) * R_X(pitch) * R_Z(roll)` Euler angles matching
 *   Bedrock's `root` bone transform (`limb_ik.js` & `surface_orient`).
 */
export function updateEntityOrientation(
    entity,
    travelVec3D,
    targetNormal,
    options = {}
) {
    if (!entity || !entity.isValid) return null;

    let state = orientationStates.get(entity.id);
    if (!state) {
        let initYaw = 0;
        try {
            initYaw = entity.getRotation().y;
        } catch (e) {}
        const initRad = initYaw * DEG2RAD;

        state = {
            yaw: initYaw,
            normal: { x: 0, y: 1, z: 0 },
            forward: { x: -Math.sin(initRad), y: 0, z: Math.cos(initRad) },
            pitch: 0,
            roll: 0,
            lastSyncedPitch: 999,
            lastSyncedRoll: 999
        };
        orientationStates.set(entity.id, state);
    }

    // 1. Smoothly blend 3D surface normal across voxel transitions
    const blend =
        typeof options.normalSmoothing === "number"
            ? options.normalSmoothing
            : SURFACE_CONFIG.NORMAL_SMOOTHING;

    const prevN = state.normal;
    const rawN = normalize(targetNormal || { x: 0, y: 1, z: 0 });
    const dotPrev =
        prevN.x * rawN.x + prevN.y * rawN.y + prevN.z * rawN.z;
    let nx = prevN.x + (rawN.x - prevN.x) * blend;
    let ny = prevN.y + (rawN.y - prevN.y) * blend;
    let nz = prevN.z + (rawN.z - prevN.z) * blend;
    if (dotPrev < -0.92 && Math.hypot(nx, ny, nz) < 0.25) {
        nx += 0.25;
    }
    let U = normalize({ x: nx, y: ny, z: nz });
    if (Math.hypot(U.x, U.y, U.z) < 0.001) {
        U = rawN;
    }
    state.normal = U;

    // 2. Minimal-arc parallel transport of `state.forward` from `prevN` onto `U`'s tangent plane
    let F = state.forward;
    const cN = prevN.x * U.x + prevN.y * U.y + prevN.z * U.z;
    if (cN > -0.995) {
        const k = (U.x * F.x + U.y * F.y + U.z * F.z) / (1 + cN);
        F = {
            x: F.x - k * (prevN.x + U.x),
            y: F.y - k * (prevN.y + U.y),
            z: F.z - k * (prevN.z + U.z)
        };
    }
    // Re-orthogonalize against floating-point drift
    const dotUF = U.x * F.x + U.y * F.y + U.z * F.z;
    F = normalize({
        x: F.x - U.x * dotUF,
        y: F.y - U.y * dotUF,
        z: F.z - U.z * dotUF
    });
    if (Math.hypot(F.x, F.y, F.z) < 0.001) {
        const fallback = Math.abs(U.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
        const d = U.x * fallback.x + U.y * fallback.y + U.z * fallback.z;
        F = normalize({
            x: fallback.x - U.x * d,
            y: fallback.y - U.y * d,
            z: fallback.z - U.z * d
        });
    }

    // 3. Rotate `F` smoothly on the surface tangent plane toward 3D travel vector
    const maxTurn =
        typeof options.maxYawTurnDeg === "number"
            ? options.maxYawTurnDeg
            : SURFACE_CONFIG.MAX_YAW_TURN_PER_TICK_DEG;

    const tx = travelVec3D?.x || 0;
    const ty = travelVec3D?.y || 0;
    const tz = travelVec3D?.z || 0;
    const dotTU = tx * U.x + ty * U.y + tz * U.z;
    const tanX = tx - U.x * dotTU;
    const tanY = ty - U.y * dotTU;
    const tanZ = tz - U.z * dotTU;
    const tanSpeed = Math.hypot(tanX, tanY, tanZ);

    if (tanSpeed >= SURFACE_CONFIG.MIN_SPEED_FOR_YAW) {
        const desX = tanX / tanSpeed;
        const desY = tanY / tanSpeed;
        const desZ = tanZ / tanSpeed;
        const left = cross(U, F);
        const cosA = clamp(F.x * desX + F.y * desY + F.z * desZ, -1, 1);
        const sinA = left.x * desX + left.y * desY + left.z * desZ;
        const angleDeg = Math.atan2(sinA, cosA) * RAD2DEG;
        const stepDeg = clamp(
            angleDeg * SURFACE_CONFIG.HEADING_SMOOTHING * 2.2,
            -maxTurn,
            maxTurn
        );
        const stepRad = stepDeg * DEG2RAD;
        const cS = Math.cos(stepRad);
        const sS = Math.sin(stepRad);
        F = normalize({
            x: F.x * cS + left.x * sS,
            y: F.y * cS + left.y * sS,
            z: F.z * cS + left.z * sS
        });
    }
    state.forward = F;

    // 4. Extract continuous `(yaw, pitch, roll)` for `R_Y(yaw) * R_X(pitch) * R_Z(roll)`
    const L = cross(U, F);
    const hL = Math.hypot(L.x, L.z);

    let nextYaw = state.yaw;
    let pitchDeg;
    let rollDeg;

    if (hL <= 0.08) {
        // Near pure lateral wall walk (`|roll| ≈ 90°`):
        // Slide `yaw` gently along the invariant gimbal fiber toward horizontal travel heading `atan2(-F.x, F.z)`
        // while `solvePitchRollForFixedYaw` locks `(U, F)` identically with 0° 3D pose error!
        const fh = Math.hypot(F.x, F.z);
        if (fh > 0.2) {
            const horizYaw = Math.atan2(-F.x, F.z) * RAD2DEG;
            const dY = wrapDeg(horizYaw - state.yaw);
            nextYaw = wrapDeg(state.yaw + clamp(dY, -maxTurn, maxTurn));
        }
        const solved = solvePitchRollForFixedYaw(nextYaw, U, F, state.roll);
        pitchDeg = solved.pitchDeg;
        rollDeg = solved.rollDeg;
    } else {
        // Evaluate both exact SO(3) Euler tuples (Tuple A: cos(roll)>=0, Tuple B: cos(roll)<=0)
        const yawA = Math.atan2(L.z, L.x) * RAD2DEG;
        const pitchA = Math.atan2(-F.y, U.y) * RAD2DEG;
        const rollA = Math.atan2(-L.y, hL) * RAD2DEG;

        const yawB = wrapDeg(yawA + 180);
        const pitchB = Math.atan2(F.y, -U.y) * RAD2DEG;
        const rollB = Math.atan2(-L.y, -hL) * RAD2DEG;

        // Subtle upright preference (+12 deg) for Tuple A on floors/walls so ceiling dismounts
        // and downward wall climbs naturally unwind into canonical `roll = 0°` before touching ground.
        const uprightBiasB = U.y < -0.35 ? -18.0 : 12.0;
        const costA =
            Math.abs(wrapDeg(yawA - state.yaw)) +
            Math.abs(wrapDeg(pitchA - state.pitch)) * 0.85 +
            Math.abs(wrapDeg(rollA - state.roll)) * 0.85;
        const costB =
            Math.abs(wrapDeg(yawB - state.yaw)) +
            Math.abs(wrapDeg(pitchB - state.pitch)) * 0.85 +
            Math.abs(wrapDeg(rollB - state.roll)) * 0.85 +
            uprightBiasB;
        const useB = costB < costA;

        const candYaw = useB ? yawB : yawA;
        const candPitch = useB ? pitchB : pitchA;
        const candRoll = useB ? rollB : rollA;

        const maxEulerYawStep = Math.max(16.0, maxTurn * 1.65);
        const yawDiff = wrapDeg(candYaw - state.yaw);
        if (hL < 0.35 && Math.abs(yawDiff) > maxEulerYawStep) {
            nextYaw = wrapDeg(state.yaw + Math.sign(yawDiff) * maxEulerYawStep);
            const solved = solvePitchRollForFixedYaw(nextYaw, U, F, candRoll);
            pitchDeg = solved.pitchDeg;
            rollDeg = solved.rollDeg;
        } else {
            nextYaw = candYaw;
            pitchDeg = candPitch;
            rollDeg = candRoll;
        }
    }

    pitchDeg = clamp(pitchDeg, -180, 180);
    rollDeg = clamp(rollDeg, -180, 180);

    state.yaw = wrapDeg(nextYaw);
    state.pitch = pitchDeg;
    state.roll = rollDeg;

    // 5. Apply Yaw via setRotation and Pitch/Roll via synced Entity Properties
    try {
        entity.setRotation({ x: 0, y: state.yaw });
    } catch (e) {}

    try {
        if (Math.abs(pitchDeg - state.lastSyncedPitch) >= 0.25) {
            entity.setProperty("grv:pitch", pitchDeg);
            state.lastSyncedPitch = pitchDeg;
        }
        if (Math.abs(rollDeg - state.lastSyncedRoll) >= 0.25) {
            entity.setProperty("grv:roll", rollDeg);
            state.lastSyncedRoll = rollDeg;
        }
    } catch (e) {}

    return {
        yaw: state.yaw,
        pitch: state.pitch,
        roll: state.roll,
        normal: { ...state.normal },
        forward: { ...state.forward }
    };
}

export function resetEntityOrientation(entity) {
    if (!entity) return;
    orientationStates.delete(entity.id);
    try {
        if (entity.isValid) {
            entity.setProperty("grv:pitch", 0);
            entity.setProperty("grv:roll", 0);
        }
    } catch (e) {}
}

export function getEntityOrientationState(entity) {
    if (!entity) return null;
    return orientationStates.get(entity.id) || null;
}
