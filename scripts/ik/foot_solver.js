import { IK_CONFIG } from "./ik_config.js";

function isOriginInsideSolid(cache, pt) {
    if (!cache) return false;
    const bx = Math.floor(pt.x);
    const by = Math.floor(pt.y);
    const bz = Math.floor(pt.z);
    const entry = cache.getBlock(bx, by, bz);
    if (!entry.solid) return false;
    const topY = cache.getTopY(bx, by, bz, entry);
    return pt.y < topY - 0.01;
}

function castSurfaceRay(dimension, cache, origin, dir, maxDistance, safeAnchor) {
    let start = origin;
    if (cache && isOriginInsideSolid(cache, start)) {
        for (const t of [0.30, 0.60, 0.85, 0.96]) {
            const pulled = {
                x: origin.x + (safeAnchor.x - origin.x) * t,
                y: origin.y + (safeAnchor.y - origin.y) * t,
                z: origin.z + (safeAnchor.z - origin.z) * t
            };
            if (!isOriginInsideSolid(cache, pulled)) {
                start = pulled;
                break;
            }
        }
    }

    try {
        const hit = dimension.getBlockFromRay(start, dir, {
            maxDistance,
            includePassableBlocks: false,
            includeLiquidBlocks: false
        });
        if (!hit?.block) return null;

        const bx = hit.block.location.x;
        const by = hit.block.location.y;
        const bz = hit.block.location.z;
        const fl = hit.faceLocation || { x: 0.5, y: 1.0, z: 0.5 };

        let wy = by + fl.y;
        if (
            hit.face === "Up" ||
            (dir.y < -0.5 && (fl.y <= 0.02 || fl.y >= 0.98))
        ) {
            const localTop = fl.y <= 0.02 || fl.y >= 0.98 ? 1.0 : Math.min(1.0, fl.y);
            wy = by + localTop;
        } else if (
            hit.face === "Down" ||
            (dir.y > 0.5 && (fl.y <= 0.02 || fl.y >= 0.98))
        ) {
            const localBot = fl.y <= 0.02 || fl.y >= 0.98 ? 0.0 : Math.max(0.0, fl.y);
            wy = by + localBot;
        }

        let wx = bx + fl.x;
        let wz = bz + fl.z;
        if (hit.face === "East") wx = bx + 1.0;
        else if (hit.face === "West") wx = bx;
        if (hit.face === "South") wz = bz + 1.0;
        else if (hit.face === "North") wz = bz;

        return {
            found: true,
            point: { x: wx, y: wy, z: wz },
            face: hit.face || "Up"
        };
    } catch (e) {
        return null;
    }
}

/**
 * O(1) Pure-Math Resting Home Anchor (0 C++ raycasts!).
 * Used on every tick for planted legs to measure tangential stance drift without raycasting.
 */
export function computeFootHomeAnchor(frame, leg, profile, scale = IK_CONFIG.SCALE, rigProfile = null) {
    const s = Math.max(0.05, Number(scale) || 1.0);
    const homeScale = rigProfile?.homeLocalScale ?? 1.0;
    const dropScale = rigProfile?.nominalDropScale ?? 1.0;
    const spread = profile.stanceSpread;
    const localR = leg.homeLocal.right * homeScale * spread * s;
    const localF = leg.homeLocal.fwd * homeScale * spread * s;
    const nominalDrop = profile.nominalDrop * dropScale * s;

    let anchorX =
        frame.center.x +
        frame.right.x * localR +
        frame.fwd.x * localF -
        frame.up.x * nominalDrop;
    let anchorY =
        frame.center.y +
        frame.right.y * localR +
        frame.fwd.y * localF -
        frame.up.y * nominalDrop;
    let anchorZ =
        frame.center.z +
        frame.right.z * localR +
        frame.fwd.z * localF -
        frame.up.z * nominalDrop;

    const invPx = s / IK_CONFIG.PIXELS_PER_BLOCK;
    const pivotY = leg.chassisPivotY ?? IK_CONFIG.ROOT_PIVOT_PX.y;
    const hipRightBlocks = -leg.hipPx.x * invPx;
    const hipUpBlocks = (leg.hipPx.y - pivotY) * invPx;
    const hipFwdBlocks = -leg.hipPx.z * invPx;

    const hipX =
        frame.center.x +
        frame.right.x * hipRightBlocks +
        frame.up.x * hipUpBlocks +
        frame.fwd.x * hipFwdBlocks;
    const hipY =
        frame.center.y +
        frame.right.y * hipRightBlocks +
        frame.up.y * hipUpBlocks +
        frame.fwd.y * hipFwdBlocks;
    const hipZ =
        frame.center.z +
        frame.right.z * hipRightBlocks +
        frame.up.z * hipUpBlocks +
        frame.fwd.z * hipFwdBlocks;

    const legMaxReachPx = leg.maxReachPx ?? rigProfile?.maxReachPx ?? IK_CONFIG.MAX_REACH_PX;
    const maxNominalDist = (legMaxReachPx * invPx) * 0.98 * 0.90;
    const relX = anchorX - hipX;
    const relY = anchorY - hipY;
    const relZ = anchorZ - hipZ;
    const relDist = Math.hypot(relX, relY, relZ);
    if (relDist > maxNominalDist && relDist > 0.01) {
        const pull = maxNominalDist / relDist;
        anchorX = hipX + relX * pull;
        anchorY = hipY + relY * pull;
        anchorZ = hipZ + relZ * pull;
    }

    return { x: anchorX, y: anchorY, z: anchorZ };
}

/**
 * Full-Scale 1:1 Griever 3D Surface Foot Target Generator & Raycast Placer.
 */
export function findFootSurfaceTarget(
    dimension,
    cache,
    frame,
    leg,
    profile,
    velocity,
    yawRateRadPerTick = 0,
    includeVelocityLead = true,
    scale = IK_CONFIG.SCALE,
    speedFactor = IK_CONFIG.SPEED,
    rigProfile = null
) {
    const s = Math.max(0.05, Number(scale) || 1.0);
    const spd = Math.max(0.1, Number(speedFactor) || 1.0);
    const homeScale = rigProfile?.homeLocalScale ?? 1.0;
    const dropScale = rigProfile?.nominalDropScale ?? 1.0;
    const spread = profile.stanceSpread;
    const localR = leg.homeLocal.right * homeScale * spread * s;
    const localF = leg.homeLocal.fwd * homeScale * spread * s;
    const nominalDrop = profile.nominalDrop * dropScale * s;

    let anchorX =
        frame.center.x +
        frame.right.x * localR +
        frame.fwd.x * localF -
        frame.up.x * nominalDrop;
    let anchorY =
        frame.center.y +
        frame.right.y * localR +
        frame.fwd.y * localF -
        frame.up.y * nominalDrop;
    let anchorZ =
        frame.center.z +
        frame.right.z * localR +
        frame.fwd.z * localF -
        frame.up.z * nominalDrop;

    let swingDispX = 0;
    let swingDispY = 0;
    let swingDispZ = 0;

    if (includeVelocityLead) {
        const dotUpVel =
            velocity.x * frame.up.x +
            velocity.y * frame.up.y +
            velocity.z * frame.up.z;
        const vTanX = velocity.x - frame.up.x * dotUpVel;
        const vTanY = velocity.y - frame.up.y * dotUpVel;
        const vTanZ = velocity.z - frame.up.z * dotUpVel;
        const tanSpeed = Math.hypot(vTanX, vTanY, vTanZ);

        // (a) Body displacement while the leg is swinging in the air (scales with effective stepTicks)
        const stepRate = Math.max(0.15, spd / s);
        const effStepTicks = Math.max(
            IK_CONFIG.MIN_STEP_TICKS,
            Math.min(IK_CONFIG.MAX_STEP_TICKS, Math.round((profile.stepTicks || 5) / stepRate))
        );
        const swingTicks = effStepTicks + 0.85;
        swingDispX = vTanX * swingTicks;
        swingDispY = vTanY * swingTicks;
        swingDispZ = vTanZ * swingTicks;

        // (b) Forward over-stride AHEAD of touchdown home
        let overX = 0;
        let overY = 0;
        let overZ = 0;
        if (tanSpeed > 0.010) {
            const dirX = vTanX / tanSpeed;
            const dirY = vTanY / tanSpeed;
            const dirZ = vTanZ / tanSpeed;
            const overScale = (leg.overStrideScale ?? 1.0) * s;
            const overDist = Math.min(
                (profile.maxOverStride ?? 1.25) * overScale,
                (tanSpeed * ((profile.overStrideTicks ?? 3.2) / spd) +
                    (profile.minForwardReach ?? 0.32) * s) *
                    (leg.overStrideScale ?? 1.0)
            );
            overX = dirX * overDist;
            overY = dirY * overDist;
            overZ = dirZ * overDist;
        }

        // (c) Tangential turn lead (`omega x r_foot`)
        let turnX = 0;
        let turnY = 0;
        let turnZ = 0;
        if (Math.abs(yawRateRadPerTick) > 0.004) {
            const turnTicks = swingTicks + 2.2;
            const relX = anchorX - frame.center.x;
            const relZ = anchorZ - frame.center.z;
            const dTheta = Math.max(
                -0.68,
                Math.min(0.68, yawRateRadPerTick * turnTicks)
            );
            turnX = -relZ * dTheta;
            turnZ = relX * dTheta;
            const dotTurnUp =
                turnX * frame.up.x + turnY * frame.up.y + turnZ * frame.up.z;
            turnX -= frame.up.x * dotTurnUp;
            turnY -= frame.up.y * dotTurnUp;
            turnZ -= frame.up.z * dotTurnUp;
        }

        anchorX += swingDispX + overX + turnX;
        anchorY += swingDispY + overY + turnY;
        anchorZ += swingDispZ + overZ + turnZ;
    }

    // Exact hip socket position at touchdown using `leg.hipPx` in blocks
    const invPx = s / IK_CONFIG.PIXELS_PER_BLOCK;
    const pivotY = leg.chassisPivotY ?? IK_CONFIG.ROOT_PIVOT_PX.y;
    const hipRightBlocks = -leg.hipPx.x * invPx;
    const hipUpBlocks = (leg.hipPx.y - pivotY) * invPx;
    const hipFwdBlocks = -leg.hipPx.z * invPx;

    const hipApprox = {
        x:
            frame.center.x +
            swingDispX +
            frame.right.x * hipRightBlocks +
            frame.up.x * hipUpBlocks +
            frame.fwd.x * hipFwdBlocks,
        y:
            frame.center.y +
            swingDispY +
            frame.right.y * hipRightBlocks +
            frame.up.y * hipUpBlocks +
            frame.fwd.y * hipFwdBlocks,
        z:
            frame.center.z +
            swingDispZ +
            frame.right.z * hipRightBlocks +
            frame.up.z * hipUpBlocks +
            frame.fwd.z * hipFwdBlocks
    };

    const legMaxReachPx = leg.maxReachPx ?? rigProfile?.maxReachPx ?? IK_CONFIG.MAX_REACH_PX;
    const maxReachBlocks = (legMaxReachPx * invPx) * 0.98;
    const relHipX = anchorX - hipApprox.x;
    const relHipY = anchorY - hipApprox.y;
    const relHipZ = anchorZ - hipApprox.z;
    const relHipDist = Math.hypot(relHipX, relHipY, relHipZ);
    const maxNominalDist = maxReachBlocks * 0.90;
    if (relHipDist > maxNominalDist && relHipDist > 0.01) {
        const pull = maxNominalDist / relHipDist;
        anchorX = hipApprox.x + relHipX * pull;
        anchorY = hipApprox.y + relHipY * pull;
        anchorZ = hipApprox.z + relHipZ * pull;
    }

    const homeAnchor = { x: anchorX, y: anchorY, z: anchorZ };
    const downDir = { x: -frame.up.x, y: -frame.up.y, z: -frame.up.z };

    // 1. Primary raycast across full scaled reach
    const ray1Up = 2.65 * s;
    const ray1Origin = {
        x: homeAnchor.x + frame.up.x * ray1Up,
        y: homeAnchor.y + frame.up.y * ray1Up,
        z: homeAnchor.z + frame.up.z * ray1Up
    };

    // On vertical walls (`|frame.up.y| < 0.45`), downward-side legs during lateral 90° wall walk
    // can dip below a floor/ledge at the wall base -> check direct hip-to-anchor floor/wall grip first!
    if (Math.abs(frame.up.y) < 0.45 && isOriginInsideSolid(cache, ray1Origin)) {
        const toAnchorX = homeAnchor.x - hipApprox.x;
        const toAnchorY = homeAnchor.y - hipApprox.y;
        const toAnchorZ = homeAnchor.z - hipApprox.z;
        const toAnchorLen = Math.hypot(toAnchorX, toAnchorY, toAnchorZ);
        if (toAnchorLen > 0.1 * s) {
            const hitJunction = castSurfaceRay(
                dimension,
                cache,
                hipApprox,
                {
                    x: toAnchorX / toAnchorLen,
                    y: toAnchorY / toAnchorLen,
                    z: toAnchorZ / toAnchorLen
                },
                Math.min(maxReachBlocks, toAnchorLen + 0.75 * s),
                hipApprox
            );
            if (hitJunction?.found) {
                return {
                    grounded: true,
                    point: hitJunction.point,
                    homeAnchor
                };
            }
        }
    }

    const hit1 = castSurfaceRay(dimension, cache, ray1Origin, downDir, 5.70 * s, hipApprox);
    if (hit1?.found) {
        const dHip = Math.hypot(
            hit1.point.x - hipApprox.x,
            hit1.point.y - hipApprox.y,
            hit1.point.z - hipApprox.z
        );
        if (dHip <= maxReachBlocks) {
            return {
                grounded: true,
                point: hit1.point,
                homeAnchor
            };
        }
    }

    // 2. Secondary Ledge-Grip Raycast: tuck 60% inward toward under-body spine on narrow mountain ridges!
    const underBody = {
        x:
            frame.center.x +
            swingDispX -
            frame.up.x * nominalDrop +
            frame.fwd.x * (localF * 0.55),
        y:
            frame.center.y +
            swingDispY -
            frame.up.y * nominalDrop +
            frame.fwd.y * (localF * 0.55),
        z:
            frame.center.z +
            swingDispZ -
            frame.up.z * nominalDrop +
            frame.fwd.z * (localF * 0.55)
    };
    const tuckedAnchor = {
        x: homeAnchor.x + (underBody.x - homeAnchor.x) * 0.60,
        y: homeAnchor.y + (underBody.y - homeAnchor.y) * 0.60,
        z: homeAnchor.z + (underBody.z - homeAnchor.z) * 0.60
    };
    const ray2Up = 2.45 * s;
    const ray2Origin = {
        x: tuckedAnchor.x + frame.up.x * ray2Up,
        y: tuckedAnchor.y + frame.up.y * ray2Up,
        z: tuckedAnchor.z + frame.up.z * ray2Up
    };
    const hit2 = castSurfaceRay(dimension, cache, ray2Origin, downDir, 5.45 * s, hipApprox);
    if (hit2?.found) {
        const dHip = Math.hypot(
            hit2.point.x - hipApprox.x,
            hit2.point.y - hipApprox.y,
            hit2.point.z - hipApprox.z
        );
        if (dHip <= maxReachBlocks) {
            return {
                grounded: true,
                point: hit2.point,
                homeAnchor
            };
        }
    }

    // 3. Tertiary Diagonal Inward-Wrap Raycast: grip side cliff walls of narrow ridges
    const diagDirRaw = {
        x: underBody.x - frame.up.x * (0.65 * s) - homeAnchor.x,
        y: underBody.y - frame.up.y * (0.65 * s) - homeAnchor.y,
        z: underBody.z - frame.up.z * (0.65 * s) - homeAnchor.z
    };
    const diagLen = Math.hypot(diagDirRaw.x, diagDirRaw.y, diagDirRaw.z);
    if (diagLen > 0.1 * s) {
        const diagDir = {
            x: diagDirRaw.x / diagLen,
            y: diagDirRaw.y / diagLen,
            z: diagDirRaw.z / diagLen
        };
        const hit3 = castSurfaceRay(
            dimension,
            cache,
            homeAnchor,
            diagDir,
            diagLen + 0.85 * s,
            homeAnchor
        );
        if (hit3?.found) {
            return {
                grounded: true,
                point: hit3.point,
                homeAnchor
            };
        }
    }

    return {
        grounded: false,
        point: homeAnchor,
        homeAnchor
    };
}
