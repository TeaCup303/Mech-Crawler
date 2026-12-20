import { IK_CONFIG } from "../ik/ik_config.js";

const s = Math.max(0.05, Number(IK_CONFIG.SCALE) || 1.0);

export const SURFACE_CONFIG = {
    // Maximum vertical distance below body to classify as grounded on FLOOR/SLOPE (blocks)
    FLOOR_SCAN_RANGE: Math.max(1.80, 5.40 * s),

    // Horizontal scan range around body to detect climbable WALL surfaces (blocks)
    WALL_SCAN_RANGE: Math.max(1.10, 3.40 * s),

    // Upward scan range above body to detect CEILING surfaces (blocks)
    CEILING_SCAN_RANGE: Math.max(1.30, 3.80 * s),

    // Concentric horizontal offsets for smooth voxel-stair slope normal estimation
    SLOPE_SAMPLE_INNER: Math.max(0.32, 1.05 * s),
    SLOPE_SAMPLE_OUTER: Math.max(0.62, 1.95 * s),

    // Surface classification thresholds by angle from World Up +Y (degrees)
    FLOOR_MAX_ANGLE_DEG: 16.0,
    SLOPE_MAX_ANGLE_DEG: 62.0,
    WALL_MAX_ANGLE_DEG: 118.0,

    // Dedicated Orientation Controller tuning (Rule 17.5)
    MAX_YAW_TURN_PER_TICK_DEG: 9.5,
    NORMAL_SMOOTHING: 0.20,
    HEADING_SMOOTHING: 0.26,

    // Minimum movement speed required to update facing Yaw (blocks/tick)
    MIN_SPEED_FOR_YAW: 0.015
};

export const DEFAULT_SURFACE_CONFIG = Object.freeze({ ...SURFACE_CONFIG });

export function resetSurfaceConfig() {
    Object.assign(SURFACE_CONFIG, DEFAULT_SURFACE_CONFIG);
}
