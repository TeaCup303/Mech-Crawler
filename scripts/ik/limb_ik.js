import { IK_CONFIG } from "./ik_config.js";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function wrapDeg(angle) {
    let a = angle;
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return a;
}

/**
 * Exact Bedrock Bone Rotation Matrix (`rotation: [rxDeg, ryDeg, rzDeg]`).
 */
export function buildBedrockBoneRotation(rxDeg, ryDeg, rzDeg) {
    const a = rxDeg * DEG2RAD;
    const b = -ryDeg * DEG2RAD;
    const g = rzDeg * DEG2RAD;

    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const cb = Math.cos(b);
    const sb = Math.sin(b);
    const cg = Math.cos(g);
    const sg = Math.sin(g);

    return {
        i00: cb * cg,
        i01: -cb * sg,
        i02: sb,
        i10: ca * sg + sa * sb * cg,
        i11: ca * cg - sa * sb * sg,
        i12: -sa * cb,
        i20: sa * sg - ca * sb * cg,
        i21: sa * cg + ca * sb * sg,
        i22: ca * cb
    };
}

export function applyInverseRot(m, v) {
    return {
        x: m.i00 * v.x + m.i01 * v.y + m.i02 * v.z,
        y: m.i10 * v.x + m.i11 * v.y + m.i12 * v.z,
        z: m.i20 * v.x + m.i21 * v.y + m.i22 * v.z
    };
}

export function applyForwardRot(m, v) {
    return {
        x: m.i00 * v.x + m.i10 * v.y + m.i20 * v.z,
        y: m.i01 * v.x + m.i11 * v.y + m.i21 * v.z,
        z: m.i02 * v.x + m.i12 * v.y + m.i22 * v.z
    };
}

/**
 * Builds precomputed world <-> root <-> chassis transform state (including 3D chassis pitch, counter-yaw, and roll!).
 */
export function createPoseTransform(
    entityPos,
    yawDeg,
    rootPitchDeg,
    rootRollDeg,
    bodyYPx = 0,
    bodyPitchDeg = 0,
    bodyRollDeg = 0,
    bodyYawDeg = 0,
    scale = IK_CONFIG.SCALE
) {
    const yawRad = yawDeg * DEG2RAD;
    const effScale = Math.max(0.05, Number(scale) || 1.0);
    return {
        entityPos,
        scale: effScale,
        cs: Math.cos(yawRad),
        sn: Math.sin(yawRad),
        pivotPx: IK_CONFIG.ROOT_PIVOT_PX,
        rootRot: buildBedrockBoneRotation(rootPitchDeg, 0, rootRollDeg),
        bodyYPx,
        chassisRot: buildBedrockBoneRotation(bodyPitchDeg, bodyYawDeg, bodyRollDeg)
    };
}

export function rootPxToWorld(pose, ptPx) {
    const p = pose.pivotPx;
    const rel = { x: ptPx.x - p.x, y: ptPx.y - p.y, z: ptPx.z - p.z };
    const rModel = applyForwardRot(pose.rootRot, rel);
    const mx = rModel.x + p.x;
    const my = rModel.y + p.y;
    const mz = rModel.z + p.z;

    const s = (pose.scale ?? IK_CONFIG.SCALE) / IK_CONFIG.PIXELS_PER_BLOCK;
    const bx = mx * s;
    const by = my * s;
    const bz = mz * s;

    return {
        x: pose.entityPos.x + pose.cs * bx + pose.sn * bz,
        y: pose.entityPos.y + by,
        z: pose.entityPos.z + pose.sn * bx - pose.cs * bz
    };
}

export function chassisPxToWorld(pose, ptPx) {
    const p = pose.pivotPx;
    const relC = { x: ptPx.x - p.x, y: ptPx.y - p.y, z: ptPx.z - p.z };
    const inRootRel = applyForwardRot(pose.chassisRot, relC);
    const inRootPx = {
        x: inRootRel.x + p.x,
        y: inRootRel.y + p.y + pose.bodyYPx,
        z: inRootRel.z + p.z
    };
    return rootPxToWorld(pose, inRootPx);
}

export function worldToChassisPx(pose, worldPt) {
    const dx = worldPt.x - pose.entityPos.x;
    const dy = worldPt.y - pose.entityPos.y;
    const dz = worldPt.z - pose.entityPos.z;

    const pxPerBlock = IK_CONFIG.PIXELS_PER_BLOCK / (pose.scale ?? IK_CONFIG.SCALE);
    const mx = (pose.cs * dx + pose.sn * dz) * pxPerBlock;
    const my = dy * pxPerBlock;
    const mz = (pose.sn * dx - pose.cs * dz) * pxPerBlock;

    const p = pose.pivotPx;
    const relModel = { x: mx - p.x, y: my - p.y, z: mz - p.z };
    const inRootRel = applyInverseRot(pose.rootRot, relModel);

    const beforeChassisRot = {
        x: inRootRel.x,
        y: inRootRel.y - pose.bodyYPx,
        z: inRootRel.z
    };
    const inChassisRel = applyInverseRot(pose.chassisRot, beforeChassisRot);

    return {
        x: inChassisRel.x + p.x,
        y: inChassisRel.y + p.y,
        z: inChassisRel.z + p.z
    };
}

export function getRootWorldFrame(pose) {
    const p = pose.pivotPx;
    const unitPx = IK_CONFIG.PIXELS_PER_BLOCK / (pose.scale ?? IK_CONFIG.SCALE);
    const center = rootPxToWorld(pose, p);
    const rightPt = rootPxToWorld(pose, { x: p.x - unitPx, y: p.y, z: p.z });
    const upPt = rootPxToWorld(pose, { x: p.x, y: p.y + unitPx, z: p.z });
    const fwdPt = rootPxToWorld(pose, { x: p.x, y: p.y, z: p.z - unitPx });

    return {
        center,
        right: {
            x: rightPt.x - center.x,
            y: rightPt.y - center.y,
            z: rightPt.z - center.z
        },
        up: {
            x: upPt.x - center.x,
            y: upPt.y - center.y,
            z: upPt.z - center.z
        },
        fwd: {
            x: fwdPt.x - center.x,
            y: fwdPt.y - center.y,
            z: fwdPt.z - center.z
        }
    };
}

export function solveLimbIK(pose, leg, targetWorldPt, rigProfile = null) {
    const targetChassisPx = worldToChassisPx(pose, targetWorldPt);
    const hx = leg.hipPx.x;
    const hy = leg.hipPx.y + (rigProfile?.hipYOffsetPx || 0);
    const hz = leg.hipPx.z;

    const lx = targetChassisPx.x - hx;
    const ly = targetChassisPx.y - hy;
    const lz = targetChassisPx.z - hz;

    const lxo = leg.side < 0 ? -lx : lx;
    const lzs = leg.side < 0 ? lz : -lz;

    let rawYawDeg = Math.atan2(lzs, Math.max(2.5, lxo)) * RAD2DEG;
    const yawDelta = clamp(
        wrapDeg(rawYawDeg - leg.homeYawDeg),
        -leg.yawLimitDeg,
        leg.yawLimitDeg
    );
    const hipYawDeg = wrapDeg(leg.homeYawDeg + yawDelta);
    const yawRad = hipYawDeg * DEG2RAD;

    const r = Math.max(4.0, lxo * Math.cos(yawRad) + lzs * Math.sin(yawRad));
    const h = ly;

    const L1 = rigProfile?.femurLenPx ?? IK_CONFIG.FEMUR_LEN_PX;
    const L2 = rigProfile?.tibiaLenPx ?? IK_CONFIG.TIBIA_LEN_PX;
    const minReach = rigProfile?.minReachPx ?? IK_CONFIG.MIN_REACH_PX;
    const maxReach = rigProfile?.maxReachPx ?? IK_CONFIG.MAX_REACH_PX;
    const rawDist = Math.hypot(r, h);
    const d = clamp(rawDist, minReach, maxReach);

    const cosAlpha = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const cosBeta = clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);

    const baseAngleDeg = Math.atan2(h, r) * RAD2DEG;
    const th1 = clamp(
        baseAngleDeg + Math.acos(cosAlpha) * RAD2DEG,
        IK_CONFIG.FEMUR_MIN_DEG,
        IK_CONFIG.FEMUR_MAX_DEG
    );
    const rawKneeRel = -180 + Math.acos(cosBeta) * RAD2DEG;
    const kneeRel = clamp(
        rawKneeRel,
        IK_CONFIG.KNEE_MIN_BEND_DEG,
        IK_CONFIG.KNEE_MAX_BEND_DEG
    );

    const femurDeg = leg.side < 0 ? th1 : -th1;
    const tibiaDeg = leg.side < 0 ? kneeRel : -kneeRel;

    const fk = computeLimbFK(pose, leg, hipYawDeg, femurDeg, tibiaDeg, rigProfile);

    return {
        hipYawDeg,
        femurDeg,
        tibiaDeg,
        reachRatio: rawDist / maxReach,
        hipWorld: fk.hipWorld,
        kneeWorld: fk.kneeWorld,
        footWorld: fk.footWorld
    };
}

export function computeLimbFK(pose, leg, hipYawDeg, femurDeg, tibiaDeg, rigProfile = null) {
    const hipRot = buildBedrockBoneRotation(0, hipYawDeg, 0);
    const femurRot = buildBedrockBoneRotation(0, 0, femurDeg);
    const tibiaRot = buildBedrockBoneRotation(0, 0, tibiaDeg);

    const L1 = rigProfile?.femurLenPx ?? IK_CONFIG.FEMUR_LEN_PX;
    const L2 = rigProfile?.tibiaLenPx ?? IK_CONFIG.TIBIA_LEN_PX;

    const femLocalVec = { x: leg.side * L1, y: 0, z: 0 };
    const femAfterZ = applyForwardRot(femurRot, femLocalVec);
    const femInChassis = applyForwardRot(hipRot, femAfterZ);

    const hipY = leg.hipPx.y + (rigProfile?.hipYOffsetPx || 0);
    const kneeChassisPx = {
        x: leg.hipPx.x + femInChassis.x,
        y: hipY + femInChassis.y,
        z: leg.hipPx.z + femInChassis.z
    };

    const tibLocalVec = { x: leg.side * L2, y: 0, z: 0 };
    const tibAfterKnee = applyForwardRot(tibiaRot, tibLocalVec);
    const tibAfterFem = applyForwardRot(femurRot, tibAfterKnee);
    const tibInChassis = applyForwardRot(hipRot, tibAfterFem);

    const footChassisPx = {
        x: kneeChassisPx.x + tibInChassis.x,
        y: kneeChassisPx.y + tibInChassis.y,
        z: kneeChassisPx.z + tibInChassis.z
    };

    return {
        hipWorld: chassisPxToWorld(pose, leg.hipPx),
        kneeWorld: chassisPxToWorld(pose, kneeChassisPx),
        footWorld: chassisPxToWorld(pose, footChassisPx)
    };
}
