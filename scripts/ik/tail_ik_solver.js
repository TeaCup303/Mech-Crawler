import {
    worldToChassisPx,
    chassisPxToWorld
} from "./limb_ik.js";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Exact 1:1 `geometry.ilm_hunter.griever` 13-Segment Whip S-Curve Scorpion Tail Solver:
 * - `tail1` base pivot in chassis model space: [0, 34.25, 27.5]
 * - `tail1..tail12`: 12 uniform collinear segments of 8.0 px (0.5 blocks) along +Z
 * - `tail13 -> hook` pincer grab center (`littleClaw1..4` / `locator.hook`): +13.5 px along +Z
 * - `tail13 -> stinger` impale tip: +26.0 px along +Z
 *
 * Organic Whip S-Curve Architecture (Anti-Rigid-Pole):
 * - High carapace-clearing proximal arch: `tail1 = 56°`, `tail2 = 50°`, `tail3 = 36°` (sum 142°)
 * - Upper whip virtual limb V1 (`tail4..tail8`, 5 x 8px, internal +6.5° each on `tail5..tail8` -> +26° arc)
 * - Lower hook virtual limb V2 (`tail9..tail13->tip`, internal [+7°, +7°, +6°, +5°] on `tail10..tail13` -> +25° hook)
 * - `maxD = 0.925 * (V1 + V2)` guarantees >= 42° scorpion bend at `tail9` even at full extension!
 */
function precomputeTailConstants(tipLenPx) {
    const pCum = [56, 106, 142];
    let f4 = 0;
    let h4 = 0;
    for (const a of pCum) {
        f4 += -8.0 * Math.cos(a * DEG2RAD);
        h4 += 8.0 * Math.sin(a * DEG2RAD);
    }

    let v1x = 8.0;
    let v1y = 0.0;
    for (const ku of [6.5, 13.0, 19.5, 26.0]) {
        v1x += 8.0 * Math.cos(ku * DEG2RAD);
        v1y += -8.0 * Math.sin(ku * DEG2RAD);
    }
    const V1 = Math.hypot(v1x, v1y);
    const D1 = Math.atan2(v1y, v1x) * RAD2DEG;

    let v2x = 8.0;
    let v2y = 0.0;
    for (const [ku, len] of [
        [7.0, 8.0],
        [14.0, 8.0],
        [20.0, 8.0],
        [25.0, tipLenPx]
    ]) {
        v2x += len * Math.cos(ku * DEG2RAD);
        v2y += -len * Math.sin(ku * DEG2RAD);
    }
    const V2 = Math.hypot(v2x, v2y);
    const D2 = Math.atan2(v2y, v2x) * RAD2DEG;

    return Object.freeze({
        tipLenPx,
        f4,
        h4,
        V1,
        D1,
        V2,
        D2,
        V1Sq: V1 * V1,
        V2Sq: V2 * V2,
        twoV1: 2 * V1,
        twoV1V2: 2 * V1 * V2,
        minD: Math.abs(V1 - V2) + 0.8,
        maxD: (V1 + V2) * 0.925
    });
}

export const TAIL_IK_STING = precomputeTailConstants(26.0);
export const TAIL_IK_GRAB = precomputeTailConstants(13.5);

export function packGrieverTailTarget(tx, ty, tz, isGrab = false) {
    const qx = clamp(Math.round(tx + 127.0), 1, 255);
    const qz = clamp(Math.round(tz + 140.0), 0, 255);
    const qy = clamp(Math.round((ty + 48.0) / 1.5), 0, 127);
    const modeBit = isGrab ? 1 : 0;
    return modeBit * 8388608 + qy * 65536 + qz * 256 + qx;
}

export function unpackGrieverTailTarget(packed) {
    if (!packed || packed <= 0) {
        return { active: false, tx: 0, ty: 34.25, tz: 27.5, isGrab: false };
    }
    const modeBit = Math.floor(packed / 8388608);
    const r1 = packed - modeBit * 8388608;
    const qy = Math.floor(r1 / 65536);
    const r2 = r1 - qy * 65536;
    const qz = Math.floor(r2 / 256);
    const qx = r2 - qz * 256;
    return {
        active: true,
        isGrab: modeBit === 1,
        tx: qx - 127.0,
        ty: qy * 1.5 - 48.0,
        tz: qz - 140.0
    };
}

export function packGrieverCombatState({
    flag = 1,
    jawDeg = 0,
    armPose = 0,
    headPitchDeg = 0,
    pincerState = 0,
    sawBoost = 0,
    headRollYawDeg = 0
} = {}) {
    if (flag <= 0) return 0;
    const qFlag = clamp(Math.round(flag), 0, 3);
    const qJaw = clamp(Math.round(jawDeg / 4.0), 0, 15);
    const qArm = clamp(Math.round(armPose), 0, 15);
    const qHeadP = clamp(Math.round((headPitchDeg + 35.0) / 5.0), 0, 15);
    const qPin = clamp(Math.round(pincerState), 0, 7);
    const qSaw = clamp(Math.round(sawBoost), 0, 7);
    const qHeadR = clamp(Math.round((headRollYawDeg + 28.0) / 4.0), 0, 15);

    return (
        qFlag * 4194304 +
        qHeadR * 262144 +
        qSaw * 32768 +
        qPin * 4096 +
        qHeadP * 256 +
        qArm * 16 +
        qJaw
    );
}

export function unpackGrieverCombatState(packed) {
    if (!packed || packed <= 0) {
        return {
            flag: 0,
            jawDeg: 0,
            armPose: 0,
            headPitchDeg: 0,
            pincerState: 0,
            sawBoost: 0,
            headRollYawDeg: 0
        };
    }
    const qFlag = Math.floor(packed / 4194304);
    const r1 = packed - qFlag * 4194304;
    const qHeadR = Math.floor(r1 / 262144);
    const r2 = r1 - qHeadR * 262144;
    const qSaw = Math.floor(r2 / 32768);
    const r3 = r2 - qSaw * 32768;
    const qPin = Math.floor(r3 / 4096);
    const r4 = r3 - qPin * 4096;
    const qHeadP = Math.floor(r4 / 256);
    const r5 = r4 - qHeadP * 256;
    const qArm = Math.floor(r5 / 16);
    const qJaw = r5 - qArm * 16;

    return {
        flag: qFlag,
        jawDeg: qJaw * 4.0,
        armPose: qArm,
        headPitchDeg: qHeadP * 5.0 - 35.0,
        pincerState: qPin,
        sawBoost: qSaw,
        headRollYawDeg: qHeadR * 4.0 - 28.0
    };
}

export function solveTailIKLocalPx(tx, ty, tz, isGrab = false) {
    const C = isGrab ? TAIL_IK_GRAB : TAIL_IK_STING;
    const fRaw = 27.5 - tz;
    const hTarget = ty - 34.25;
    const R = Math.hypot(tx, fRaw);
    const yawDeg = R > 0.001 ? Math.atan2(-tx, fRaw) * RAD2DEG : 0.0;

    const df = R - C.f4;
    const dh = hTarget - C.h4;
    const dist = Math.hypot(df, dh);
    const dClamped = clamp(dist, C.minD, C.maxD);

    const gamma = Math.atan2(dh, df) * RAD2DEG;
    const alpha =
        Math.acos(
            clamp((C.V1Sq + dClamped * dClamped - C.V2Sq) / (C.twoV1 * dClamped), -1, 1)
        ) * RAD2DEG;
    const beta =
        Math.acos(
            clamp((C.V1Sq + C.V2Sq - dClamped * dClamped) / C.twoV1V2, -1, 1)
        ) * RAD2DEG;

    const dirV1 = gamma + alpha;
    const dirV2 = dirV1 - (180.0 - beta);

    const u4 = C.D1 - dirV1;
    const u9 = C.D2 - dirV2;

    const phi4 = 180.0 + u4;
    const phi8 = phi4 + 26.0;
    const phi9 = 180.0 + u9;

    const t4Deg = phi4 - 142.0; // 38.0 + u4
    const t9Deg = phi9 - phi8;  // u9 - u4 - 26.0

    return {
        yawDeg,
        t4Deg,
        t9Deg,
        pitches: [56, 50, 36, t4Deg, 6.5, 6.5, 6.5, 6.5, t9Deg, 7.0, 7.0, 6.0, 5.0],
        reachable: dist <= C.maxD
    };
}

export function computeTailFKChassisPx(yawDeg, pitchesDeg, isGrab = false) {
    const tipLenPx = isGrab ? TAIL_IK_GRAB.tipLenPx : TAIL_IK_STING.tipLenPx;
    let pos = { x: 0, y: 34.25, z: 27.5 };
    const bRad = -yawDeg * DEG2RAD;
    const cb = Math.cos(bRad);
    const sb = Math.sin(bRad);

    let phi = 0;
    const joints = [{ ...pos }];
    for (let i = 0; i < 13; i++) {
        phi += pitchesDeg[i];
        const phiRad = phi * DEG2RAD;
        const segLen = i < 12 ? 8.0 : tipLenPx;
        const du = Math.cos(phiRad) * segLen;
        const dy = Math.sin(phiRad) * segLen;
        pos = {
            x: pos.x - sb * du,
            y: pos.y + dy,
            z: pos.z + cb * du
        };
        joints.push({ ...pos });
    }
    return { tipPx: pos, jointsPx: joints };
}

export function solveGrieverTailIK(pose, targetWorldPt, isGrab = false, computeFK = true) {
    const tc = worldToChassisPx(pose, targetWorldPt);
    const modelX = tc.x;
    const modelY = tc.y + 21.0;
    const modelZ = tc.z;
    const solved = solveTailIKLocalPx(modelX, modelY, modelZ, isGrab);

    let tipWorld = targetWorldPt;
    if (computeFK) {
        const fk = computeTailFKChassisPx(solved.yawDeg, solved.pitches, isGrab);
        tipWorld = chassisPxToWorld(pose, {
            x: fk.tipPx.x,
            y: fk.tipPx.y - 21.0,
            z: fk.tipPx.z
        });
    }

    return {
        tx: modelX,
        ty: modelY,
        tz: modelZ,
        yawDeg: solved.yawDeg,
        t4Deg: solved.t4Deg,
        t9Deg: solved.t9Deg,
        pitches: solved.pitches,
        reachable: solved.reachable,
        tipWorld
    };
}
