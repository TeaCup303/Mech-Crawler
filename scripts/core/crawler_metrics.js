import { IK_CONFIG, getEntityRigProfile } from "../ik/ik_config.js";
import { CONFIG } from "../locomotion/config.js";
import { TERRAIN_CONFIG } from "../terrain/terrain_config.js";
import { SURFACE_CONFIG } from "../surface/surface_config.js";
import { LOCOMOTION_MODES } from "../modes/mode_config.js";

export const SUPPORTED_CRAWLER_IDS = new Set([
    "grv:locomotion_test",
    "grv:rc_chibi_hexapod"
]);

export function isSupportedCrawlerEntity(entity) {
    return Boolean(entity && SUPPORTED_CRAWLER_IDS.has(entity.typeId));
}

// Physical AABB in entities/*.json (kept compact & symmetric so small scales never snag walls/ceilings)
export const ENTITY_AABB_HALF_W = 0.16;
export const ENTITY_AABB_HEIGHT = 0.32;

const BASE_MODE_SPEEDS = {
    WALK: 0.28,
    SPRINT: 0.46,
    CRAWL: 0.16,
    CLIMB: 0.22,
    LATERAL_WALL: 0.21,
    CEILING_CRAWL: 0.21,
    SWIM: 0.24
};

// Optional per-entity scale overrides (entity.id -> number)
const entityScaleMap = new Map();

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

export function getEntityScale(entity) {
    if (entity && entityScaleMap.has(entity.id)) {
        return entityScaleMap.get(entity.id);
    }
    const rig = getEntityRigProfile(entity);
    if (typeof rig.defaultScale === "number") {
        return clamp(rig.defaultScale, 0.1, 5.0);
    }
    return clamp(Number(IK_CONFIG.SCALE) || 1.0, 0.1, 5.0);
}

export function setEntityScale(entity, scale) {
    const s = clamp(Number(scale) || 1.0, 0.1, 5.0);
    if (entity) {
        entityScaleMap.set(entity.id, s);
        if (entity.isValid) {
            try {
                entity.setProperty("grv:scale", s);
            } catch {
                // Ignore property sync error
            }
        }
    }
    return s;
}

export function clearEntityScale(entityId) {
    entityScaleMap.delete(entityId);
}

/**
 * Updates global config tables live in-game when `/scriptevent grv:scale` or `grv:speed` is invoked.
 */
export function applyGlobalScaleAndSpeed(newScale = IK_CONFIG.SCALE, newSpeed = IK_CONFIG.SPEED) {
    const s = clamp(Number(newScale) || 1.0, 0.1, 5.0);
    const spd = clamp(Number(newSpeed) || 1.0, 0.1, 50.0);

    IK_CONFIG.SCALE = s;
    IK_CONFIG.SPEED = spd;

    const speedScale = Math.max(0.42, Math.sqrt(s)) * spd;

    // 1. P1 Locomotion Config
    CONFIG.MAX_SPEED = 0.26 * spd;
    CONFIG.POSITION_GAIN = 0.13 * spd;
    CONFIG.MAX_IMPULSE = 0.11 * spd;

    // 2. P5 Mode Profiles
    LOCOMOTION_MODES.WALK.maxSpeed = BASE_MODE_SPEEDS.WALK * speedScale;
    LOCOMOTION_MODES.WALK.hoverHeight = 1.35 * s;

    LOCOMOTION_MODES.SPRINT.maxSpeed = BASE_MODE_SPEEDS.SPRINT * speedScale;
    LOCOMOTION_MODES.SPRINT.hoverHeight = 1.32 * s;

    LOCOMOTION_MODES.CRAWL.maxSpeed = BASE_MODE_SPEEDS.CRAWL * speedScale;
    LOCOMOTION_MODES.CRAWL.hoverHeight = 0.82 * s;

    LOCOMOTION_MODES.CLIMB.maxSpeed = BASE_MODE_SPEEDS.CLIMB * speedScale;
    LOCOMOTION_MODES.CLIMB.hoverHeight = 1.35 * s;
    LOCOMOTION_MODES.CLIMB.wallStandoff = Math.max(ENTITY_AABB_HALF_W + 0.06, 1.45 * s);

    LOCOMOTION_MODES.LATERAL_WALL.maxSpeed = BASE_MODE_SPEEDS.LATERAL_WALL * speedScale;
    LOCOMOTION_MODES.LATERAL_WALL.hoverHeight = 1.35 * s;
    LOCOMOTION_MODES.LATERAL_WALL.wallStandoff = Math.max(ENTITY_AABB_HALF_W + 0.06, 1.45 * s);

    LOCOMOTION_MODES.CEILING_CRAWL.maxSpeed = BASE_MODE_SPEEDS.CEILING_CRAWL * speedScale;
    LOCOMOTION_MODES.CEILING_CRAWL.hoverHeight = 1.35 * s;
    LOCOMOTION_MODES.CEILING_CRAWL.ceilingStandoff = Math.max(0.14, 0.85 * s);

    LOCOMOTION_MODES.SWIM.maxSpeed = BASE_MODE_SPEEDS.SWIM * speedScale;
    LOCOMOTION_MODES.SWIM.hoverHeight = 1.05 * s;
    LOCOMOTION_MODES.SWIM.waterSurfaceOffset = -0.55 * s;

    // 3. P2 Terrain Config
    TERRAIN_CONFIG.ENTITY_HALF_WIDTH = Math.max(ENTITY_AABB_HALF_W + 0.02, 0.42 * s);
    TERRAIN_CONFIG.ENTITY_HEIGHT = Math.max(ENTITY_AABB_HEIGHT, 1.15 * s);
    TERRAIN_CONFIG.MACRO_FOOTPRINT_RADIUS = Math.max(0.32, 1.70 * s);
    TERRAIN_CONFIG.HOVER_HEIGHT = 1.35 * s;
    TERRAIN_CONFIG.MAX_TETHER_ABOVE_FLOOR = Math.max(0.75, 2.45 * s);
    TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE = Math.max(0.14, 0.45 * s);
    TERRAIN_CONFIG.CEILING_MARGIN = Math.max(0.06, 0.14 * s);
    TERRAIN_CONFIG.CLEARANCE_HEIGHT = Math.max(0.55, 1.85 * s);
    TERRAIN_CONFIG.MAX_STEP_UP = Math.max(1.05 * s, 0.45);
    TERRAIN_CONFIG.MAX_TWO_STEP_CLIMB = Math.max(2.10 * s, 0.90);
    TERRAIN_CONFIG.MAX_DROP_DOWN = Math.max(1.80, 4.50 * s);
    TERRAIN_CONFIG.STEP_STRIDE = Math.max(0.28, 0.72 * s);
    TERRAIN_CONFIG.PURSUIT_LOOKAHEAD = Math.max(0.50, 1.60 * s);
    TERRAIN_CONFIG.CRUISE_TARGET_DISTANCE = Math.max(0.95, 2.50 * s);
    TERRAIN_CONFIG.GOAL_ARRIVAL_RADIUS = Math.max(0.22, 0.45 * s);
    TERRAIN_CONFIG.OBSTACLE_STOP_DISTANCE = Math.max(0.40, 1.35 * s);
    TERRAIN_CONFIG.WALL_STANDOFF = Math.max(ENTITY_AABB_HALF_W + 0.06, 1.45 * s);

    // 4. P3 Surface Config
    SURFACE_CONFIG.FLOOR_SCAN_RANGE = Math.max(1.60, 5.40 * s);
    SURFACE_CONFIG.WALL_SCAN_RANGE = Math.max(1.00, 3.40 * s);
    SURFACE_CONFIG.CEILING_SCAN_RANGE = Math.max(1.20, 3.80 * s);
    SURFACE_CONFIG.SLOPE_SAMPLE_INNER = Math.max(0.28, 1.05 * s);
    SURFACE_CONFIG.SLOPE_SAMPLE_OUTER = Math.max(0.55, 1.95 * s);

    return { scale: s, speed: spd };
}

/**
 * Computes exact pivot-centric spatial & kinematic metrics for any `(scale, speed)`.
 * All surface distances are measured from the 3D Thorax Rotation Center:
 *   C = entity.location + (0, thoraxOffsetY, 0)
 */
export function resolveCrawlerMetrics(scale = IK_CONFIG.SCALE, speed = IK_CONFIG.SPEED, entityOrTypeId = null) {
    const s = clamp(Number(scale) || 1.0, 0.1, 5.0);
    const spd = clamp(Number(speed) || 1.0, 0.1, 50.0);
    const rig = getEntityRigProfile(entityOrTypeId);

    // Root rotation pivot in .geo.json is [0, 11, 0] px = 0.6875 * s blocks above entity.location.y
    const thoraxOffsetY = (IK_CONFIG.ROOT_PIVOT_PX.y / IK_CONFIG.PIXELS_PER_BLOCK) * s;

    // Exact Thorax-Center-to-Surface standoff matching entity's Rig Profile:
    const floorStandoff = Math.max(thoraxOffsetY + 0.02, rig.floorStandoff * s);
    const wallStandoff = Math.max(0.28, rig.wallStandoff * s);
    const minCeilFromAabb = Math.max(0.22, ENTITY_AABB_HEIGHT - thoraxOffsetY + 0.06);
    const ceilingStandoff = Math.max(minCeilFromAabb, rig.ceilingStandoff * s);

    function standoffForNormal(n) {
        const ny = clamp(n.y, -1, 1);
        if (ny >= 0) {
            return wallStandoff + (floorStandoff - wallStandoff) * ny;
        }
        return wallStandoff + (ceilingStandoff - wallStandoff) * -ny;
    }

    function entityToThorax(loc) {
        return {
            x: loc.x,
            y: loc.y + thoraxOffsetY,
            z: loc.z
        };
    }

    function thoraxToEntity(c) {
        return {
            x: c.x,
            y: c.y - thoraxOffsetY,
            z: c.z
        };
    }

    const speedScale = Math.max(0.42, Math.sqrt(s)) * spd;
    function driveSpeedForMode(modeId) {
        const base = BASE_MODE_SPEEDS[modeId] || BASE_MODE_SPEEDS.WALK;
        return base * speedScale;
    }

    return {
        scale: s,
        speed: spd,
        thoraxOffsetY,
        floorStandoff,
        wallStandoff,
        ceilingStandoff,
        maxLegReach: (rig.maxReachPx / IK_CONFIG.PIXELS_PER_BLOCK) * s,
        // Step-over vs wall-climb threshold:
        // s = 0.3 -> 0.315m (climbs 1-block and even 0.5-slab faces!)
        // s = 1.0 -> 1.050m (steps smoothly over 1-block ledges, climbs 2+ block walls!)
        stepOverLimit: 1.05 * s,
        // Multi-whisker & Voxel SDF sensing radii around Thorax Center C
        forwardReach: Math.max(wallStandoff + 0.24, 1.85 * s),
        stepLookahead: Math.max(0.22, 0.72 * s),
        sdfSearchRadius: Math.max(floorStandoff + 0.45, wallStandoff + 0.55, 2.85 * s),
        adhesionSearch: Math.max(floorStandoff + 0.35, 3.10 * s),
        cameraTop: Math.max(0.85, 3.40 * s),
        cameraBack: Math.max(1.35, 4.80 * s),
        standoffForNormal,
        entityToThorax,
        thoraxToEntity,
        driveSpeedForMode
    };
}
