import { IK_CONFIG } from "./ik_config.js";

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Biomechanical Griever Second-Order Spring-Damper Body Stabilizer (Rules 17.1 & 17.4).
 * Drives visual `chassis` suspension (`bodyYPx`, `bodyPitchDeg`, `bodyYawDeg`, `bodyRollDeg`) with:
 * 1) Heavy footfall landing-thud compression impulses whenever a giant leg plants on rock,
 * 2) Torso counter-yaw twist synchronized with left/right alternating leg strides,
 * 3) Centripetal turn banking & subtle acceleration pitch,
 * 4) Multi-harmonic organic idle breathing (while planted claws stay 100% locked in world space!).
 */
export function updateBodyStabilization(
    stabState,
    frame,
    legsState,
    profile,
    speed,
    yawRateRadPerTick,
    landingEvents,
    tick,
    scale = IK_CONFIG.SCALE,
    speedFactor = IK_CONFIG.SPEED,
    rigProfile = null
) {
    const s = Math.max(0.05, Number(scale) || 1.0);
    const spd = Math.max(0.1, Number(speedFactor) || 1.0);
    const dropScale = rigProfile?.nominalDropScale ?? 1.0;
    const crouchScale = rigProfile?.crouchScale ?? dropScale;
    const homeScale = rigProfile?.homeLocalScale ?? 1.0;
    const effSpeed = (speed / s) * spd;

    if (typeof stabState.velY !== "number") {
        stabState.velY = 0;
        stabState.velP = 0;
        stabState.velW = 0;
        stabState.velR = 0;
        stabState.bodyYawDeg = 0;
    }

    // Apply heavy mechanical footfall impact impulses into spring-damper velocities!
    if (landingEvents && landingEvents.count > 0) {
        const thud = (profile.landingThud ?? 1.4) * clamp(0.55 + effSpeed * 2.6, 0.55, 1.85);
        stabState.velY -= landingEvents.count * thud * 0.92;
        // Landing on right (-1) lurches right shoulder; landing on front (+1) snaps nose down
        stabState.velR += landingEvents.sideSum * thud * 0.78;
        stabState.velP += landingEvents.rowSum * thud * 0.65;
    }

    let frontH = 0;
    let frontCount = 0;
    let backH = 0;
    let backCount = 0;
    let rightH = 0;
    let rightCount = 0;
    let leftH = 0;
    let leftCount = 0;
    let avgH = 0;
    let totalWeight = 0;
    let swingingCount = 0;

    // Measure forward reach asymmetry between Right and Left legs for organic torso counter-yaw twist!
    let rightFwdSum = 0;
    let leftFwdSum = 0;
    let severedCount = 0;
    let severedSideBalance = 0;

    for (const ls of legsState) {
        if (ls.severed) {
            severedCount++;
            severedSideBalance += ls.leg.side; // -1 for right, +1 for left
            continue;
        }
        if (ls.swinging) swingingCount++;
        const w = ls.grounded ? (ls.swinging ? 0.45 : 1.0) : 0.2;

        const relX = ls.currentWorld.x - frame.center.x;
        const relY = ls.currentWorld.y - frame.center.y;
        const relZ = ls.currentWorld.z - frame.center.z;

        const hAlongUp =
            (relX * frame.up.x +
                relY * frame.up.y +
                relZ * frame.up.z +
                profile.nominalDrop * dropScale * s) /
            s;

        const fAlongFwd =
            (relX * frame.fwd.x +
                relY * frame.fwd.y +
                relZ * frame.fwd.z -
                ls.leg.homeLocal.fwd * homeScale * profile.stanceSpread * s) /
            s;

        if (ls.leg.side < 0) rightFwdSum += fAlongFwd;
        else leftFwdSum += fAlongFwd;

        avgH += hAlongUp * w;
        totalWeight += w;

        if (ls.leg.row > 0) {
            frontH += hAlongUp * w;
            frontCount += w;
        } else if (ls.leg.row < 0) {
            backH += hAlongUp * w;
            backCount += w;
        }

        if (ls.leg.side < 0) {
            rightH += hAlongUp * w;
            rightCount += w;
        } else {
            leftH += hAlongUp * w;
            leftCount += w;
        }
    }

    const meanFootDeltaBlocks = totalWeight > 0 ? avgH / totalWeight : 0;
    const fMean = frontCount > 0 ? frontH / frontCount : 0;
    const bMean = backCount > 0 ? backH / backCount : 0;
    const rMean = rightCount > 0 ? rightH / rightCount : 0;
    const lMean = leftCount > 0 ? leftH / leftCount : 0;

    const groundness = clamp(Math.abs(frame.up.y), 0.25, 1.0);

    // Robotic chassis: no organic idle breathing when IDLE_BREATH_AMP_PX === 0
    const idleFactor = clamp(1.0 - effSpeed / 0.08, 0, 1);
    const hasBreath = IK_CONFIG.IDLE_BREATH_AMP_PX > 0;
    const t = tick * IK_CONFIG.IDLE_BREATH_SPEED * spd;
    const breathWave = hasBreath ? Math.sin(t) * 0.75 + Math.sin(t * 2.1 + 0.8) * 0.25 : 0;
    const breathPx = breathWave * IK_CONFIG.IDLE_BREATH_AMP_PX * idleFactor;
    const breathPitch = hasBreath ? Math.cos(t) * 1.15 * idleFactor : 0;

    const strideDipPx = -0.62 * swingingCount * clamp(effSpeed / 0.16, 0.25, 1.25);

    const targetYPx = clamp(
        meanFootDeltaBlocks * 7.8 * groundness +
            (profile.crouchOffsetPx || 0) * crouchScale +
            breathPx +
            strideDipPx * crouchScale -
            severedCount * 1.25 * groundness,
        -IK_CONFIG.MAX_BODY_BOB_PX * dropScale,
        IK_CONFIG.MAX_BODY_BOB_PX * dropScale
    );

    // Aggressive predatory nose-down sprint pitch (`+pitch` lowers head toward prey during skittering charge!)
    const forwardAggroPitch = clamp(effSpeed * 15.5, 0, 6.8) * groundness;

    const targetPitchDeg = clamp(
        -Math.atan2(fMean - bMean, 4.2) * (180 / Math.PI) * 0.58 * groundness +
            forwardAggroPitch +
            breathPitch,
        -IK_CONFIG.MAX_BODY_TILT_DEG,
        IK_CONFIG.MAX_BODY_TILT_DEG
    );

    // Centripetal turn bank: lean inward into turns!
    const turnBankDeg = clamp(yawRateRadPerTick * 38.0, -5.0, 5.0) * groundness;

    const targetRollDeg = clamp(
        Math.atan2(rMean - lMean, 4.6) * (180 / Math.PI) * 0.58 * groundness +
            turnBankDeg +
            severedSideBalance * 2.4 * groundness,
        -IK_CONFIG.MAX_BODY_TILT_DEG,
        IK_CONFIG.MAX_BODY_TILT_DEG
    );

    // Torso counter-yaw twist: when Right legs reach forward (`rightFwdSum > leftFwdSum`),
    // thorax twists slightly left (`+yaw`) and leads gently into turns!
    const strideTwistDeg = (rightFwdSum - leftFwdSum) * 3.10;
    const turnLeadYawDeg = clamp((yawRateRadPerTick * 180) / Math.PI * 0.85, -6.5, 6.5);
    const targetYawDeg = clamp(
        strideTwistDeg + turnLeadYawDeg,
        -IK_CONFIG.MAX_BODY_YAW_TWIST_DEG,
        IK_CONFIG.MAX_BODY_YAW_TWIST_DEG
    );

    // Snappier biomechanical spring response for hydraulic skittering weight
    const kSpringY = 0.31;
    const kDampY = 0.54;
    stabState.velY = stabState.velY * kDampY + (targetYPx - stabState.bodyYPx) * kSpringY;
    stabState.bodyYPx = clamp(
        stabState.bodyYPx + stabState.velY,
        -IK_CONFIG.MAX_BODY_BOB_PX,
        IK_CONFIG.MAX_BODY_BOB_PX
    );

    const kSpringAng = 0.22;
    const kDampAng = 0.60;
    stabState.velP = stabState.velP * kDampAng + (targetPitchDeg - stabState.bodyPitchDeg) * kSpringAng;
    stabState.bodyPitchDeg = clamp(
        stabState.bodyPitchDeg + stabState.velP,
        -IK_CONFIG.MAX_BODY_TILT_DEG,
        IK_CONFIG.MAX_BODY_TILT_DEG
    );

    stabState.velR = stabState.velR * kDampAng + (targetRollDeg - stabState.bodyRollDeg) * kSpringAng;
    stabState.bodyRollDeg = clamp(
        stabState.bodyRollDeg + stabState.velR,
        -IK_CONFIG.MAX_BODY_TILT_DEG,
        IK_CONFIG.MAX_BODY_TILT_DEG
    );

    stabState.velW = stabState.velW * kDampAng + (targetYawDeg - stabState.bodyYawDeg) * kSpringAng;
    stabState.bodyYawDeg = clamp(
        stabState.bodyYawDeg + stabState.velW,
        -IK_CONFIG.MAX_BODY_YAW_TWIST_DEG,
        IK_CONFIG.MAX_BODY_YAW_TWIST_DEG
    );

    return stabState;
}
