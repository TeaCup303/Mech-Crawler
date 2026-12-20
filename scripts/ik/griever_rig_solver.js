import {
    buildBedrockBoneRotation,
    applyForwardRot,
    chassisPxToWorld,
    worldToChassisPx
} from "./limb_ik.js";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Production Griever entity IDs managed by the P1–P6 Continuous 3D Locomotion + Multi-Segment IK Engine.
 * Start with main `ilm_hunter:griever`; additional Griever variants join here once stamped.
 */
export const GRIEVER_P6_ENTITY_IDS = new Set([
    "ilm_hunter:griever"
]);

export function isGrieverRigEntity(entity) {
    return Boolean(entity && GRIEVER_P6_ENTITY_IDS.has(entity.typeId));
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Exact 1:1 `geometry.ilm_hunter.griever` & `griever_tailess` Hexapod Topology (0° Horizontal T-Pose):
 * - Chassis pivot in `.geo.json`: [0, 32, 0] (translated by root [0, -21, 0] -> effective model pivot [0, 11, 0])
 * - Front Legs (FR/FL): 4-segment coupled chain (20.518 + 18.627 + 19.322 + 21.782 = 80.25 px)
 * - Middle Legs (MR/ML): 3-segment wrist-targeted chain (27.099 + 31.973 + 32.340 = 91.41 px)
 * - Back Legs (BR/BL): 2-segment compact chain (19.482 + 27.577 = 47.06 px)
 */
export const GRIEVER_HEXAPOD_LEGS = Object.freeze([
    {
        index: 0,
        id: "fr",
        propName: "grv:f0",
        chainType: "FRONT_4",
        severedBit: 1,
        side: -1,
        row: 1,
        tripod: 0,
        neighbors: [1, 2],
        chassisPivotY: 32.0,
        hipPx: { x: -5.8562, y: 32.1108, z: -15.3159 },
        maxReachPx: 77.8,
        overStrideScale: 1.0,
        homeLocal: { right: 2.52, fwd: 2.48 },
        swimPhaseOffset: 0.0
    },
    {
        index: 1,
        id: "fl",
        propName: "grv:f1",
        chainType: "FRONT_4",
        severedBit: 2,
        side: 1,
        row: 1,
        tripod: 1,
        neighbors: [0, 3],
        chassisPivotY: 32.0,
        hipPx: { x: 5.8562, y: 32.1108, z: -15.3159 },
        maxReachPx: 77.8,
        overStrideScale: 1.0,
        homeLocal: { right: -2.52, fwd: 2.48 },
        swimPhaseOffset: Math.PI
    },
    {
        index: 2,
        id: "mr",
        propName: "grv:f2",
        chainType: "MID_3",
        severedBit: 4,
        side: -1,
        row: 0,
        tripod: 1,
        neighbors: [0, 3, 4],
        chassisPivotY: 32.0,
        hipPx: { x: -8.4746, y: 33.9889, z: 0.0618 },
        maxReachPx: 88.2,
        overStrideScale: 1.10,
        homeLocal: { right: 3.34, fwd: 0.18 },
        swimPhaseOffset: Math.PI * 0.66
    },
    {
        index: 3,
        id: "ml",
        propName: "grv:f3",
        chainType: "MID_3",
        severedBit: 8,
        side: 1,
        row: 0,
        tripod: 0,
        neighbors: [1, 2, 5],
        chassisPivotY: 32.0,
        hipPx: { x: 8.4746, y: 33.9889, z: 0.0618 },
        maxReachPx: 88.2,
        overStrideScale: 1.10,
        homeLocal: { right: -3.34, fwd: 0.18 },
        swimPhaseOffset: Math.PI * 1.66
    },
    {
        index: 4,
        id: "br",
        propName: "grv:f4",
        chainType: "BACK_2",
        severedBit: 16,
        side: -1,
        row: -1,
        tripod: 0,
        neighbors: [2, 5],
        chassisPivotY: 32.0,
        hipPx: { x: -6.6374, y: 30.9679, z: 13.9924 },
        maxReachPx: 46.6,
        overStrideScale: 0.60,
        homeLocal: { right: 1.96, fwd: -1.34 },
        swimPhaseOffset: Math.PI * 1.33
    },
    {
        index: 5,
        id: "bl",
        propName: "grv:f5",
        chainType: "BACK_2",
        severedBit: 32,
        side: 1,
        row: -1,
        tripod: 1,
        neighbors: [3, 4],
        chassisPivotY: 32.0,
        hipPx: { x: 6.6374, y: 30.9679, z: 13.9924 },
        maxReachPx: 46.6,
        overStrideScale: 0.60,
        homeLocal: { right: -1.96, fwd: -1.34 },
        swimPhaseOffset: Math.PI * 0.33
    }
]);

/**
 * Packs 4-axis body stabilization + 2-bit locomotion mode flag into a 24-bit integer `[0, 16777215]`.
 * Lossless in IEEE-754 float32 Molang via power-of-2 divisors (64, 4096, 131072, 4194304).
 * - modeFlag: 1 = SURFACE_IK, 2 = SWIM, 3 = LAND_IMPACT
 */
export function packGrieverStab(stab, modeFlag = 1) {
    const qBy = clamp(Math.round((stab.bodyYPx + 12.8) / 0.4), 0, 63);
    const qBp = clamp(Math.round((stab.bodyPitchDeg + 25.6) / 0.8), 0, 63);
    const qBw = clamp(Math.round((stab.bodyYawDeg + 16.0) / 1.0), 0, 31);
    const qBr = clamp(Math.round((stab.bodyRollDeg + 24.0) / 1.5), 0, 31);
    const qMode = clamp(Math.round(modeFlag), 0, 3);
    return qBy + qBp * 64 + qBw * 4096 + qBr * 131072 + qMode * 4194304;
}

export function unpackGrieverStab(packed) {
    const qMode = Math.floor(packed / 4194304);
    const r1 = packed - qMode * 4194304;
    const qBr = Math.floor(r1 / 131072);
    const r2 = r1 - qBr * 131072;
    const qBw = Math.floor(r2 / 4096);
    const r3 = r2 - qBw * 4096;
    const qBp = Math.floor(r3 / 64);
    const qBy = r3 - qBp * 64;
    return {
        bodyYPx: qBy * 0.4 - 12.8,
        bodyPitchDeg: qBp * 0.8 - 25.6,
        bodyYawDeg: qBw * 1.0 - 16.0,
        bodyRollDeg: qBr * 1.5 - 24.0,
        modeFlag: qMode
    };
}

/**
 * Packs hip-relative chassis target `(lx, ly, lz)` in pixels + `1-bit` swing flag into 24-bit integer `[0, 16777215]`.
 * - lx: [-102.0, +102.0] px at 0.80 px (0.05m) resolution (8 bits)
 * - lz: [-102.0, +102.0] px at 0.80 px (0.05m) resolution (8 bits)
 * - ly: [-82.0, +70.4] px at 1.20 px (0.075m) resolution (7 bits)
 * - swingBit: 0 = planted, 1 = swinging (1 bit, triggers dust/step SFX on touchdown)
 */
export function packGrieverFootTarget(lx, ly, lz, isSwinging = false) {
    const qx = clamp(Math.round((lx + 102.0) / 0.8), 0, 255);
    const qz = clamp(Math.round((lz + 102.0) / 0.8), 0, 255);
    const qy = clamp(Math.round((ly + 82.0) / 1.2), 0, 127);
    const sw = isSwinging ? 1 : 0;
    return qx + qz * 256 + qy * 65536 + sw * 8388608;
}

export function unpackGrieverFootTarget(packed) {
    const sw = Math.floor(packed / 8388608);
    const r1 = packed - sw * 8388608;
    const qy = Math.floor(r1 / 65536);
    const r2 = r1 - qy * 65536;
    const qz = Math.floor(r2 / 256);
    const qx = r2 - qz * 256;
    return {
        lx: qx * 0.8 - 102.0,
        ly: qy * 1.2 - 82.0,
        lz: qz * 0.8 - 102.0,
        swinging: sw === 1
    };
}

/**
 * Default packed integer values for `griever.behavior.json` properties (resting flat-ground stance).
 */
export const GRIEVER_DEFAULT_STAB_PROP = packGrieverStab(
    { bodyYPx: 0, bodyPitchDeg: 0, bodyYawDeg: 0, bodyRollDeg: 0 },
    1
);

export function computeDefaultFootProp(leg) {
    const targetX = -leg.homeLocal.right * 16.0;
    const targetY = -32.6;
    const targetZ = -leg.homeLocal.fwd * 16.0;
    const lx = targetX - leg.hipPx.x;
    const ly = targetY - (leg.hipPx.y - 32.0);
    const lz = targetZ - leg.hipPx.z;
    return packGrieverFootTarget(lx, ly, lz, false);
}

/**
 * Converts a 3D world foot target into hip-relative `chassis` pixels `(lx, ly, lz)`
 * AND computes exact multi-segment 3D FK joints for debug telemetry & verification.
 */
export function solveGrieverMultiSegIK(pose, leg, targetWorldPt, computeFK = true) {
    // `worldToChassisPx` uses `pose.pivotPx = [0, 11, 0]`, returning `inChassisRel + [0, 11, 0]`.
    // Since `root` translates `chassis.pivot [0, 32, 0]` by `[0, -21, 0]` to `[0, 11, 0]`,
    // `inChassisRel = X_c - [0, 32, 0] = (tc.x, tc.y - 11.0, tc.z)`.
    const tc = worldToChassisPx(pose, targetWorldPt);
    const hipRelX = leg.hipPx.x;
    const hipRelY = leg.hipPx.y - 32.0;
    const hipRelZ = leg.hipPx.z;

    const lx = tc.x - hipRelX;
    const ly = (tc.y - 11.0) - hipRelY;
    const lz = tc.z - hipRelZ;

    // Gameplay Fast-Path: Client solves 144-FPS multi-segment angles directly from packed `(lx, ly, lz)`!
    // Skip server-side inverse trig & 3D FK bone reconstruction unless debug telemetry / unit tests request it.
    if (!computeFK) {
        return { lx, ly, lz };
    }

    const s = leg.side; // -1 for Right, +1 for Left
    const lxo = s < 0 ? -lx : lx;
    const lzs = s < 0 ? lz : -lz;

    const yn = Math.atan2(lzs, lxo) * RAD2DEG;
    const dwn = ly < -20.0;
    const hk = dwn && Math.abs(yn) > 145.0;
    const hipYawDeg = hk
        ? Math.atan2(-lzs, -lxo) * RAD2DEG
        : clamp(yn, dwn ? -140.0 : -100.0, dwn ? 140.0 : 100.0);

    const yawRad = hipYawDeg * DEG2RAD;
    const rawR = lxo * Math.cos(yawRad) + lzs * Math.sin(yawRad);
    const r = hk ? Math.min(rawR, -3.0) : Math.max(rawR, 3.0);
    const h = ly;
    const rawDist = Math.hypot(r, h);

    const hipRot = buildBedrockBoneRotation(0, hipYawDeg, 0);

    function localPlanarToWorld(planarX, planarY) {
        const local3D = { x: s * planarX, y: planarY, z: 0 };
        const inChassis = applyForwardRot(hipRot, local3D);
        // Convert back to `pose.pivotPx` (`[0, 11, 0]`)-centered coordinates for `chassisPxToWorld`
        const ptForPose = {
            x: hipRelX + inChassis.x,
            y: 11.0 + hipRelY + inChassis.y,
            z: hipRelZ + inChassis.z
        };
        return chassisPxToWorld(pose, ptForPose);
    }

    const hipWorld = localPlanarToWorld(0, 0);
    let kneeWorld;
    let footWorld;
    let femurDeg = 0;
    let tibiaDeg = 0;

    if (leg.chainType === "FRONT_4") {
        const tStretch = clamp((rawDist - 38.0) / 34.0, 0, 1);
        const k1 = -52.0 + (-14.0 - -52.0) * tStretch;
        const k2 = 22.0 + (6.0 - 22.0) * tStretch;
        const k1Rad = k1 * DEG2RAD;
        const k2Rad = k2 * DEG2RAD;

        const v1 = Math.sqrt(767.949 + 764.376 * Math.cos(k1Rad));
        const d1 = Math.atan2(18.627 * Math.sin(k1Rad), 20.518 + 18.627 * Math.cos(k1Rad)) * RAD2DEG;
        const v2 = Math.sqrt(847.78 + 841.73 * Math.cos(k2Rad));
        const d2 = Math.atan2(21.782 * Math.sin(k2Rad), 19.322 + 21.782 * Math.cos(k2Rad)) * RAD2DEG;

        const d = clamp(rawDist, 6.0, v1 + v2 - 0.15);
        const th1 =
            Math.atan2(h, r) * RAD2DEG +
            Math.acos(clamp((v1 * v1 + d * d - v2 * v2) / (2 * v1 * d), -1, 1)) * RAD2DEG;
        const th2 =
            th1 -
            180.0 +
            Math.acos(clamp((v1 * v1 + v2 * v2 - d * d) / (2 * v1 * v2), -1, 1)) * RAD2DEG;

        const qa = th1 - d1;
        const qb = qa + k1;
        const qc = th2 - d2;
        const qd = qc + k2;

        const x1 = 20.518 * Math.cos(qa * DEG2RAD);
        const y1 = 20.518 * Math.sin(qa * DEG2RAD);
        const x2 = x1 + 18.627 * Math.cos(qb * DEG2RAD);
        const y2 = y1 + 18.627 * Math.sin(qb * DEG2RAD);
        const x3 = x2 + 19.322 * Math.cos(qc * DEG2RAD);
        const y3 = y2 + 19.322 * Math.sin(qc * DEG2RAD);
        const x4 = x3 + 21.782 * Math.cos(qd * DEG2RAD);
        const y4 = y3 + 21.782 * Math.sin(qd * DEG2RAD);

        kneeWorld = localPlanarToWorld(x2, y2);
        footWorld = localPlanarToWorld(x4, y4);
        femurDeg = s < 0 ? qa - 1.655 : -(qa - 1.655);
        tibiaDeg = s < 0 ? qc - qb - 1.682 : -(qc - qb - 1.682);
    } else if (leg.chainType === "MID_3") {
        const L1 = 27.099;
        const L2 = 31.973;
        const L3 = 32.34;
        const gcRad = -Math.acos(clamp((r - 44.0) / L3, -0.5, 0.75));
        const gcDeg = gcRad * RAD2DEG;
        const wx = r - L3 * Math.cos(gcRad);
        const wy = h - L3 * Math.sin(gcRad);

        const d = clamp(Math.hypot(wx, wy), 5.375, L1 + L2 - 0.15);
        const th1 =
            Math.atan2(wy, wx) * RAD2DEG +
            Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1)) * RAD2DEG;
        const th2 =
            th1 -
            180.0 +
            Math.acos(clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1)) * RAD2DEG;

        const x1 = L1 * Math.cos(th1 * DEG2RAD);
        const y1 = L1 * Math.sin(th1 * DEG2RAD);
        const x2 = x1 + L2 * Math.cos(th2 * DEG2RAD);
        const y2 = y1 + L2 * Math.sin(th2 * DEG2RAD);
        const x3 = x2 + L3 * Math.cos(gcDeg * DEG2RAD);
        const y3 = y2 + L3 * Math.sin(gcDeg * DEG2RAD);

        kneeWorld = localPlanarToWorld(x1, y1);
        footWorld = localPlanarToWorld(x3, y3);
        femurDeg = s < 0 ? th1 : -th1;
        tibiaDeg = s < 0 ? th2 - th1 : -(th2 - th1);
    } else {
        const L1 = 19.482;
        const L2 = 27.577;
        const d = clamp(rawDist, 8.596, L1 + L2 - 0.15);
        const th1 =
            Math.atan2(h, r) * RAD2DEG +
            Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1)) * RAD2DEG;
        const th2 =
            th1 -
            180.0 +
            Math.acos(clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1)) * RAD2DEG;

        const x1 = L1 * Math.cos(th1 * DEG2RAD);
        const y1 = L1 * Math.sin(th1 * DEG2RAD);
        const x2 = x1 + L2 * Math.cos(th2 * DEG2RAD);
        const y2 = y1 + L2 * Math.sin(th2 * DEG2RAD);

        kneeWorld = localPlanarToWorld(x1, y1);
        footWorld = localPlanarToWorld(x2, y2);
        femurDeg = s < 0 ? th1 : -th1;
        tibiaDeg = s < 0 ? th2 - th1 : -(th2 - th1);
    }

    return {
        lx,
        ly,
        lz,
        hipYawDeg,
        femurDeg,
        tibiaDeg,
        reachRatio: rawDist / leg.maxReachPx,
        hipWorld,
        kneeWorld,
        footWorld
    };
}
