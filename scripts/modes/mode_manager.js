import { LOCOMOTION_MODES } from "./mode_config.js";

const entityModes = new Map();

function ensureModeRecord(entityId) {
    let rec = entityModes.get(entityId);
    if (!rec) {
        rec = {
            baseGait: "WALK",
            activeMode: "WALK"
        };
        entityModes.set(entityId, rec);
    }
    return rec;
}

/**
 * Sets the creature's ground gait mode (`WALK`, `SPRINT`, or `CRAWL`).
 * Surface/environment transitions (`CLIMB`, `LATERAL_WALL`, `CEILING_CRAWL`, `SWIM`)
 * automatically layer on top when traversing walls, ceilings, or water!
 */
export function setBaseGait(entity, gaitName) {
    if (!entity) return false;
    const key = String(gaitName || "WALK").toUpperCase();
    const rec = ensureModeRecord(entity.id);

    if (key === "WALK" || key === "SPRINT" || key === "CRAWL") {
        rec.baseGait = key;
        rec.activeMode = key;
        return true;
    }
    return false;
}

export function getBaseGait(entity) {
    if (!entity) return "WALK";
    return entityModes.get(entity.id)?.baseGait || "WALK";
}

export function getActiveModeName(entity) {
    if (!entity) return "WALK";
    return entityModes.get(entity.id)?.activeMode || "WALK";
}

export function getModeProfile(modeName) {
    return LOCOMOTION_MODES[modeName] || LOCOMOTION_MODES.WALK;
}

/**
 * Resolves the active P5 Locomotion Mode from current surface & fluid context.
 * Context flags:
 * - inWater: boolean
 * - segmentKind: "WALL_CLIMB" | "WALL_DESCEND" | "LATERAL_WALL" | "CEILING_CRAWL" | "SWIM" | ...
 */
export function resolveActiveLocomotionMode(entity, context = {}) {
    const rec = ensureModeRecord(entity.id);
    let resolved = rec.baseGait;

    if (context.inWater || context.segmentKind === "SWIM") {
        resolved = "SWIM";
    } else if (context.segmentKind === "CEILING_CRAWL") {
        resolved = "CEILING_CRAWL";
    } else if (context.segmentKind === "LATERAL_WALL") {
        resolved = "LATERAL_WALL";
    } else if (
        context.segmentKind === "WALL_CLIMB" ||
        context.segmentKind === "WALL_DESCEND"
    ) {
        resolved = "CLIMB";
    }

    rec.activeMode = resolved;
    return getModeProfile(resolved);
}

export function clearEntityMode(entity) {
    if (!entity) return;
    entityModes.delete(entity.id);
}
