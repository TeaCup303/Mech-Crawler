import { IK_CONFIG } from "../ik/ik_config.js";

const s = Math.max(0.05, Number(IK_CONFIG.SCALE) || 1.0);

export const TERRAIN_CONFIG = {
    // Core voxel-sliding collision box (scales with IK_CONFIG.SCALE)
    ENTITY_HALF_WIDTH: Math.max(0.20, 0.42 * s),
    ENTITY_HEIGHT: Math.max(0.35, 1.15 * s),

    // Macro Footprint radius (scales with IK_CONFIG.SCALE)
    MACRO_FOOTPRINT_RADIUS: Math.max(0.35, 1.70 * s),

    // Physics core hover height (scales directly with IK_CONFIG.SCALE so feet always plant on blocks)
    HOVER_HEIGHT: 1.35 * s,

    // Maximum local pre-lift above lower step floor right before a ledge
    MAX_TETHER_ABOVE_FLOOR: Math.max(0.75, 2.45 * s),

    // Minimum floor & ceiling safety margins when ducking under low cave roofs (blocks)
    MIN_FLOOR_CLEARANCE: Math.max(0.15, 0.45 * s),
    CEILING_MARGIN: Math.max(0.08, 0.14 * s),

    // Minimum passable vertical tunnel height (blocks)
    CLEARANCE_HEIGHT: Math.max(0.65, 1.85 * s),

    // Single-stride climb tolerance (at least 1.15m so small crawlers can still step up 1-block ledges)
    MAX_STEP_UP: Math.max(1.15, 2.65 * s),

    // Maximum cumulative climb across 2 consecutive strides before classifying as sheer cliff wall
    MAX_TWO_STEP_CLIMB: Math.max(2.10, 3.80 * s),

    // Ground-to-ground safe drop tolerance per stride (blocks)
    MAX_DROP_DOWN: Math.max(2.20, 4.50 * s),

    // Minimum valid probes out of 9 in the macro grid to treat terrain as traversable
    MIN_VALID_MACRO_PROBES: 5,

    // Horizontal stride per discrete probe step
    STEP_STRIDE: Math.max(0.35, 0.72 * s),

    // Number of probe steps rolled ahead to build the path & visual "tali jalur"
    ROLLOUT_STEPS: 15,

    // Ramp slope per backward step
    PRE_LIFT_SLOPE_PER_STEP: 0.58,

    // Pure-pursuit lookahead arc distance along the planned probe string (blocks)
    PURSUIT_LOOKAHEAD: Math.max(0.65, 1.60 * s),

    // Virtual target distance fed to P1 during cruise to maintain full stride momentum
    CRUISE_TARGET_DISTANCE: Math.max(1.10, 2.50 * s),

    // Horizontal arrival threshold at final goal (blocks)
    GOAL_ARRIVAL_RADIUS: Math.max(0.25, 0.45 * s),

    // Safe stopping distance in front of an impassable sheer wall or deep abyss (blocks)
    OBSTACLE_STOP_DISTANCE: Math.max(0.45, 1.35 * s),

    // Lateral probe angles (degrees) for detouring around narrow pillars on flat ground
    DETOUR_ANGLES: [25, -25, 45, -45, 60, -60],

    // P4 Wall & Cliff Surface-Relative Standoff (scales with IK_CONFIG.SCALE)
    WALL_STANDOFF: Math.max(0.28, 1.45 * s),

    // Maximum vertical cliff height climbable in one continuous P4 wall-climb rollout (blocks)
    MAX_WALL_CLIMB_HEIGHT: 36.0,

    // Maximum ticks spent detouring without getting closer to goal before halting
    MAX_DETOUR_TICKS: 95,

    // Run terrain trajectory update every N ticks (1 = 20Hz continuous)
    PROBE_INTERVAL: 1
};

export const DEFAULT_TERRAIN_CONFIG = Object.freeze({
    ...TERRAIN_CONFIG,
    DETOUR_ANGLES: Object.freeze([...TERRAIN_CONFIG.DETOUR_ANGLES])
});

export function resetTerrainConfig() {
    Object.assign(TERRAIN_CONFIG, {
        ...DEFAULT_TERRAIN_CONFIG,
        DETOUR_ANGLES: [...DEFAULT_TERRAIN_CONFIG.DETOUR_ANGLES]
    });
}
