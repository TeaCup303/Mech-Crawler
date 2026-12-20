import { IK_CONFIG } from "../ik/ik_config.js";

const s = Math.max(0.05, Number(IK_CONFIG.SCALE) || 1.0);
const spd = Math.max(0.1, Number(IK_CONFIG.SPEED) || 1.0);
const speedScale = Math.max(0.45, Math.sqrt(s)) * spd;

export const LOCOMOTION_MODES = {
    WALK: {
        id: "WALK",
        maxSpeed: 0.28 * speedScale,
        hoverHeight: 1.35 * s,
        maxYawTurnDeg: 13.5,
        prowlLockTarget: false
    },

    SPRINT: {
        id: "SPRINT",
        maxSpeed: 0.46 * speedScale,
        hoverHeight: 1.32 * s,
        maxYawTurnDeg: 17.5,
        prowlLockTarget: false
    },

    CRAWL: {
        id: "CRAWL",
        maxSpeed: 0.16 * speedScale,
        hoverHeight: 0.82 * s,
        maxYawTurnDeg: 11.5,
        prowlLockTarget: true
    },

    CLIMB: {
        id: "CLIMB",
        maxSpeed: 0.22 * speedScale,
        hoverHeight: 1.35 * s,
        wallStandoff: Math.max(0.28, 1.45 * s),
        maxYawTurnDeg: 11.5,
        prowlLockTarget: false
    },

    LATERAL_WALL: {
        id: "LATERAL_WALL",
        maxSpeed: 0.21 * speedScale,
        hoverHeight: 1.35 * s,
        wallStandoff: Math.max(0.28, 1.45 * s),
        maxYawTurnDeg: 11.5,
        prowlLockTarget: false
    },

    CEILING_CRAWL: {
        id: "CEILING_CRAWL",
        maxSpeed: 0.21 * speedScale,
        hoverHeight: 1.35 * s,
        ceilingStandoff: Math.max(0.18, 0.85 * s),
        maxYawTurnDeg: 10.5,
        prowlLockTarget: false
    },

    SWIM: {
        id: "SWIM",
        maxSpeed: 0.24 * speedScale,
        hoverHeight: 1.05 * s,
        waterSurfaceOffset: -0.55 * s,
        maxYawTurnDeg: 8.5,
        prowlLockTarget: false
    }
};
