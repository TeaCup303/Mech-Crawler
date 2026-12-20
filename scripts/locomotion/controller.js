import { system } from "@minecraft/server";

import { CONFIG } from "./config.js";

import {
    subtract,
    multiply,
    magnitude,
    normalize,
    clampMagnitude
} from "./vector.js";

import {
    isTelemetryEnabled,
    classifyMovementState,
    recordTelemetry
} from "../debug/telemetry.js";

export const activeMovements = new Map();

let schedulerRunning = false;

function ensureScheduler() {
    if (schedulerRunning) return;

    schedulerRunning = true;

    const interval = Math.max(1, Math.floor(CONFIG.UPDATE_INTERVAL || 1));
    if (interval <= 1) {
        system.run(runController);
    } else {
        system.runTimeout(runController, interval);
    }
}

export function activateController() {
    ensureScheduler();
}

export function isSchedulerActive() {
    return schedulerRunning;
}

function runController() {
    schedulerRunning = false;

    const debugActive = isTelemetryEnabled();
    const startTimeMs = debugActive ? Date.now() : 0;

    for (const [id, state] of activeMovements) {

        const entity = state.entity;

        try {
            if (!entity || !entity.isValid) {
                activeMovements.delete(id);
                continue;
            }

            const currentPosition = entity.location;
            const currentVelocity = entity.getVelocity();

            // --- P1b: Continuous Velocity + Surface Adhesion / Gravity Mode ---
            if (state.mode === "DRIVE") {
                if (system.currentTick > state.expireTick) {
                    entity.clearVelocity();
                    activeMovements.delete(id);
                    continue;
                }

                const speed = Math.hypot(
                    currentVelocity.x,
                    currentVelocity.y,
                    currentVelocity.z
                );

                if (state.airborne) {
                    // Airborne free-fall with gentle horizontal air control
                    const dv = state.desiredVelocity;
                    const kAir = 0.16;
                    const ix = (dv.x - currentVelocity.x) * kAir;
                    const iz = (dv.z - currentVelocity.z) * kAir;
                    const gravIy = currentVelocity.y > -1.25 ? -0.08 : 0;
                    entity.applyImpulse({ x: ix, y: gravIy, z: iz });
                    continue;
                }

                const dvTan = state.desiredVelocity;
                let dvx = dvTan.x;
                let dvy = dvTan.y;
                let dvz = dvTan.z;

                let errNorm = 0;
                if (state.anchorTarget && state.adhesionNormal) {
                    const u = state.adhesionNormal;
                    const ax = state.anchorTarget.x - currentPosition.x;
                    const ay = state.anchorTarget.y - currentPosition.y;
                    const az = state.anchorTarget.z - currentPosition.z;
                    errNorm = ax * u.x + ay * u.y + az * u.z;

                    const maxNormSpd = Math.max(0.38, state.maxSpeed * 1.65);
                    if (state.track3D) {
                        // Centripetal 3D corner-orbit tracking: prevents outward centrifugal drift on 90° outer edges!
                        dvx += Math.max(-maxNormSpd, Math.min(maxNormSpd, ax * state.adhesionGain));
                        dvy += Math.max(-maxNormSpd, Math.min(maxNormSpd, ay * state.adhesionGain));
                        dvz += Math.max(-maxNormSpd, Math.min(maxNormSpd, az * state.adhesionGain));
                        const dvMag = Math.hypot(dvx, dvy, dvz);
                        const capSpd = state.maxSpeed * 1.15;
                        if (dvMag > capSpd && dvMag > 0.001) {
                            const sCap = capSpd / dvMag;
                            dvx *= sCap;
                            dvy *= sCap;
                            dvz *= sCap;
                        }
                    } else {
                        // Project out any accidental normal component from dvTan, then add crisp spring adhesion
                        const tanDotU = dvx * u.x + dvy * u.y + dvz * u.z;
                        dvx -= u.x * tanDotU;
                        dvy -= u.y * tanDotU;
                        dvz -= u.z * tanDotU;

                        const vNorm = Math.max(
                            -maxNormSpd,
                            Math.min(maxNormSpd, errNorm * state.adhesionGain)
                        );
                        dvx += u.x * vNorm;
                        dvy += u.y * vNorm;
                        dvz += u.z * vNorm;
                    }
                }

                if (
                    state.idleHold &&
                    Math.abs(errNorm) <= 0.025 &&
                    speed <= CONFIG.SETTLE_SPEED
                ) {
                    entity.clearVelocity();
                    activeMovements.delete(id);
                    continue;
                }

                const kDrive = 0.52;
                let ix = (dvx - currentVelocity.x) * kDrive;
                let iy = (dvy - currentVelocity.y) * kDrive;
                let iz = (dvz - currentVelocity.z) * kDrive;

                const maxImp = Math.max(CONFIG.MAX_IMPULSE, state.maxSpeed * 0.75);
                const impMag = Math.hypot(ix, iy, iz);
                if (impMag > maxImp) {
                    const clampScale = maxImp / impMag;
                    ix *= clampScale;
                    iy *= clampScale;
                    iz *= clampScale;
                }

                entity.applyImpulse({ x: ix, y: iy, z: iz });
                continue;
            }

            const t = state.target;
            const ex = t.x - currentPosition.x;
            const ey = t.y - currentPosition.y;
            const ez = t.z - currentPosition.z;
            const distance = Math.hypot(ex, ey, ez);
            const speed = Math.hypot(
                currentVelocity.x,
                currentVelocity.y,
                currentVelocity.z
            );

            // Check arrival
            if (
                distance <= CONFIG.ARRIVAL_RADIUS &&
                speed <= CONFIG.SETTLE_SPEED
            ) {
                entity.clearVelocity();
                activeMovements.delete(id);

                if (debugActive) {
                    recordTelemetry({
                        entityId: id,
                        typeId: entity.typeId,
                        dimension: entity.dimension,
                        position: currentPosition,
                        target: t,
                        velocity: { x: 0, y: 0, z: 0 },
                        desiredVelocity: { x: 0, y: 0, z: 0 },
                        error: { x: ex, y: ey, z: ez },
                        distance,
                        speed: 0,
                        impulse: { x: 0, y: 0, z: 0 },
                        state: "IDLE",
                        activeTasks: activeMovements.size,
                        execTimeMs: Date.now() - startTimeMs
                    });
                }

                if (state.onArrive) {
                    state.onArrive();
                }

                continue;
            }

            // Inlined zero-allocation desired velocity + feedback impulse
            let dvx = 0;
            let dvy = 0;
            let dvz = 0;

            if (distance > 0.0001) {
                const maxSpeed =
                    typeof state.maxSpeed === "number"
                        ? state.maxSpeed
                        : CONFIG.MAX_SPEED;
                const desiredSpeed = Math.min(
                    maxSpeed,
                    distance * CONFIG.POSITION_GAIN
                );
                const scale = desiredSpeed / distance;
                dvx = ex * scale;
                dvy = ey * scale;
                dvz = ez * scale;

                // Downhill ground-hug: pull thorax crisply down onto lower terrain steps instead of gliding horizontally off ledges!
                if (state.groundHug && ey < -0.06 && ex * ex + ez * ez > 0.02) {
                    dvy = Math.max(
                        -maxSpeed * 1.45,
                        Math.min(dvy, ey * (CONFIG.POSITION_GAIN * 2.15))
                    );
                }
            }

            const kV = CONFIG.VELOCITY_GAIN;
            let ix = (dvx - currentVelocity.x) * kV;
            const kVy = state.groundHug && ey < -0.06 ? kV * 1.45 : kV;
            let iy = (dvy - currentVelocity.y) * kVy;
            let iz = (dvz - currentVelocity.z) * kV;
            const maxImp =
                state.groundHug &&
                typeof state.maxSpeed === "number" &&
                state.maxSpeed > 0.34
                    ? CONFIG.MAX_IMPULSE * 1.38
                    : CONFIG.MAX_IMPULSE;
            const impMag = Math.hypot(ix, iy, iz);
            if (impMag > maxImp) {
                const clampScale = maxImp / impMag;
                ix *= clampScale;
                iy *= clampScale;
                iz *= clampScale;
            }

            const impulse = { x: ix, y: iy, z: iz };
            entity.applyImpulse(impulse);

            if (debugActive) {
                const error = { x: ex, y: ey, z: ez };
                const desiredVelocity = { x: dvx, y: dvy, z: dvz };
                const moveState = classifyMovementState(
                    error,
                    currentVelocity,
                    distance,
                    speed
                );

                recordTelemetry({
                    entityId: id,
                    typeId: entity.typeId,
                    dimension: entity.dimension,
                    position: currentPosition,
                    target: t,
                    velocity: currentVelocity,
                    desiredVelocity,
                    error,
                    distance,
                    speed,
                    impulse,
                    state: moveState,
                    activeTasks: activeMovements.size,
                    execTimeMs: Date.now() - startTimeMs
                });
            }

        } catch (error) {

            activeMovements.delete(id);

            console.warn(
                `[Griever] Controller error: ${error}`
            );
        }
    }

    // Schedule another update only when there are active tasks.
    if (activeMovements.size > 0) {
        ensureScheduler();
    }
}
