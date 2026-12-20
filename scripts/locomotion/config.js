import { IK_CONFIG } from "../ik/ik_config.js";

const spd = Math.max(0.1, Number(IK_CONFIG.SPEED) || 1.0);

export const CONFIG = {
    MAX_SPEED: 0.26 * spd,

    POSITION_GAIN: 0.13 * spd,

    VELOCITY_GAIN: 0.23,

    MAX_IMPULSE: 0.11 * spd,

    ARRIVAL_RADIUS: 0.22,

    SETTLE_SPEED: 0.030,

    UPDATE_INTERVAL: 1
};

export const DEFAULT_CONFIG = Object.freeze({ ...CONFIG });

export function resetConfig() {
    Object.assign(CONFIG, DEFAULT_CONFIG);
}
