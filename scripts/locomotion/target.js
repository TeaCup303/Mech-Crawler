import { system } from "@minecraft/server";
import {
    activeMovements,
    activateController
} from "./controller.js";

export function setTarget(entity, target, onArrive, options = null) {
    try {
        if (!entity || !entity.isValid) {
            return false;
        }

        activeMovements.set(entity.id, {
            mode: "TARGET",
            entity,
            target: {
                x: target.x,
                y: target.y,
                z: target.z
            },
            onArrive: typeof onArrive === "function" ? onArrive : null,
            maxSpeed:
                options && typeof options.maxSpeed === "number"
                    ? options.maxSpeed
                    : null,
            groundHug: Boolean(options && options.groundHug),
            arrived: false
        });

        activateController();

        return true;

    } catch (error) {
        console.warn(
            `[Griever] setTarget error: ${error}`
        );

        return false;
    }
}

/**
 * P1b Continuous Velocity + Surface Adhesion / Gravity Driver.
 * Decouples real-time directional driving (Remote Control) from point-arrival deceleration.
 */
export function setDriveState(entity, spec) {
    try {
        if (!entity || !entity.isValid) {
            return false;
        }

        activeMovements.set(entity.id, {
            mode: "DRIVE",
            entity,
            desiredVelocity: spec.desiredVelocity || { x: 0, y: 0, z: 0 },
            anchorTarget: spec.anchorTarget || null,
            adhesionNormal: spec.adhesionNormal || null,
            airborne: Boolean(spec.airborne),
            maxSpeed: typeof spec.maxSpeed === "number" ? spec.maxSpeed : 0.28,
            adhesionGain: typeof spec.adhesionGain === "number" ? spec.adhesionGain : 0.42,
            track3D: Boolean(spec.track3D),
            idleHold: Boolean(spec.idleHold),
            expireTick: system.currentTick + (spec.ttlTicks || 6)
        });

        activateController();
        return true;
    } catch (error) {
        console.warn(`[Griever] setDriveState error: ${error}`);
        return false;
    }
}

export function stop(entity) {
    try {
        if (!entity) return;

        activeMovements.delete(entity.id);

        if (entity.isValid) {
            entity.clearVelocity();
        }

    } catch (error) {
        console.warn(
            `[Griever] stop error: ${error}`
        );
    }
}

export function getActiveTarget(entity) {
    if (!entity) return null;
    const state = activeMovements.get(entity.id);
    return state ? { ...state.target } : null;
}
