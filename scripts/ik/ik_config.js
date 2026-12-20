export const IK_CONFIG = {
    // Basis parameters for the IK system:
    // - SCALE: global entity/model scale (1.0 = default). All spatial IK values follow this automatically.
    // - SPEED: global IK gait speed/cadence multiplier (1.0 = default).
    SCALE: 1.0,
    SPEED: 5.0,
    MIN_STEP_TICKS: 1,
    MAX_STEP_TICKS: 10,

    PIXELS_PER_BLOCK: 16.0,

    // Pivot of `root` and `chassis` in `.geo.json` pixels (11.0 px = 0.6875m above entity.location.y)
    // With HOVER_HEIGHT = 1.35m, chassis sits at 1.35 + 0.6875 = 2.0375m (32.6 px) above ground — 1:1 with real Griever!
    ROOT_PIVOT_PX: { x: 0.0, y: 11.0, z: 0.0 },

    // Full-scale Griever Limb segment lengths in pixels (33 px = 2.0625m femur, 44 px = 2.75m tibia+claw -> 77 px / 4.81m reach!)
    FEMUR_LEN_PX: 33.0,
    TIBIA_LEN_PX: 44.0,

    // Reach envelope clamp in pixels
    MIN_REACH_PX: 13.0,
    MAX_REACH_PX: 76.2,

    // Anatomical joint limits (degrees)
    FEMUR_MIN_DEG: -68.0,
    FEMUR_MAX_DEG: 88.0,
    KNEE_MIN_BEND_DEG: -162.0,
    KNEE_MAX_BEND_DEG: -10.0,

    // Minimum property delta before syncing to client
    SYNC_EPSILON_DEG: 0.30,
    SYNC_EPSILON_PX: 0.08,

    // Organic Body Stabilization limits (visual `chassis` spring-damper only — never alters root physics!)
    MAX_BODY_BOB_PX: 11.5,
    MAX_BODY_TILT_DEG: 13.5,
    MAX_BODY_YAW_TWIST_DEG: 11.0,
    IDLE_BREATH_AMP_PX: 0.0,
    IDLE_BREATH_SPEED: 0.12
};

/**
 * Per-entity IK Rig Profiles so different mech silhouettes (e.g., long-legged prototype vs
 * short/chubby RC Chibi Hexapod) share the exact same analytic IK & locomotion math.
 */
export const RIG_PROFILES = Object.freeze({
    default: Object.freeze({
        femurLenPx: IK_CONFIG.FEMUR_LEN_PX,
        tibiaLenPx: IK_CONFIG.TIBIA_LEN_PX,
        minReachPx: IK_CONFIG.MIN_REACH_PX,
        maxReachPx: IK_CONFIG.MAX_REACH_PX,
        hipYOffsetPx: 0.0,
        homeLocalScale: 1.0,
        nominalDropScale: 1.0,
        floorStandoff: 2.0375,
        wallStandoff: 1.48,
        ceilingStandoff: 1.35,
        defaultScale: null
    }),
    "grv:rc_chibi_hexapod": Object.freeze({
        femurLenPx: 15.0,
        tibiaLenPx: 25.0,
        minReachPx: 8.5,
        maxReachPx: 39.2,
        hipYOffsetPx: -3.5,
        homeLocalScale: 0.62,
        nominalDropScale: 0.38,
        crouchScale: 0.0,
        floorStandoff: 0.78,
        wallStandoff: 0.76,
        ceilingStandoff: 0.72,
        defaultScale: 0.22
    })
});

export function getEntityRigProfile(entityOrTypeId) {
    const typeId =
        typeof entityOrTypeId === "string"
            ? entityOrTypeId
            : entityOrTypeId?.typeId;
    return RIG_PROFILES[typeId] || RIG_PROFILES.default;
}

/**
 * Full-Scale 1:1 Griever Hexapod Topology (~4.5m - 5.3m foot span!):
 * - Tripod A (0): FR (0), ML (3), BR (4)
 * - Tripod B (1): FL (1), MR (2), BL (5)
 */
export const HEXAPOD_LEGS = Object.freeze([
    {
        index: 0,
        id: "fr",
        side: -1,
        row: 1,
        tripod: 0,
        neighbors: [1, 2],
        hipPx: { x: -8.0, y: 11.0, z: -14.0 },
        homeLocal: { right: 2.25, fwd: 2.45 },
        homeYawDeg: -42.0,
        yawLimitDeg: 58.0,
        swimPhaseOffset: 0.0
    },
    {
        index: 1,
        id: "fl",
        side: 1,
        row: 1,
        tripod: 1,
        neighbors: [0, 3],
        hipPx: { x: 8.0, y: 11.0, z: -14.0 },
        homeLocal: { right: -2.25, fwd: 2.45 },
        homeYawDeg: 42.0,
        yawLimitDeg: 58.0,
        swimPhaseOffset: Math.PI
    },
    {
        index: 2,
        id: "mr",
        side: -1,
        row: 0,
        tripod: 1,
        neighbors: [0, 3, 4],
        hipPx: { x: -9.5, y: 12.0, z: 0.0 },
        homeLocal: { right: 2.65, fwd: 0.26 },
        homeYawDeg: -7.0,
        yawLimitDeg: 50.0,
        swimPhaseOffset: Math.PI * 0.66
    },
    {
        index: 3,
        id: "ml",
        side: 1,
        row: 0,
        tripod: 0,
        neighbors: [1, 2, 5],
        hipPx: { x: 9.5, y: 12.0, z: 0.0 },
        homeLocal: { right: -2.65, fwd: 0.26 },
        homeYawDeg: 7.0,
        yawLimitDeg: 50.0,
        swimPhaseOffset: Math.PI * 1.66
    },
    {
        index: 4,
        id: "br",
        side: -1,
        row: -1,
        tripod: 0,
        neighbors: [2, 5],
        hipPx: { x: -8.0, y: 10.5, z: 14.0 },
        homeLocal: { right: 2.20, fwd: -1.95 },
        homeYawDeg: 34.0,
        yawLimitDeg: 58.0,
        swimPhaseOffset: Math.PI * 1.33
    },
    {
        index: 5,
        id: "bl",
        side: 1,
        row: -1,
        tripod: 1,
        neighbors: [3, 4],
        hipPx: { x: 8.0, y: 10.5, z: 14.0 },
        homeLocal: { right: -2.20, fwd: -1.95 },
        homeYawDeg: -34.0,
        yawLimitDeg: 58.0,
        swimPhaseOffset: Math.PI * 0.33
    }
]);

export const GAIT_PROFILES = Object.freeze({
    WALK: {
        triggerRadius: 0.52,
        emergencyRadius: 2.30,
        stepTicks: 4,
        overStrideTicks: 3.1,
        minForwardReach: 0.34,
        maxOverStride: 1.28,
        liftHeight: 0.84,
        maxSwinging: 3,
        stanceSpread: 1.04,
        nominalDrop: 2.04,
        crouchOffsetPx: -5.2,
        landingThud: 1.95
    },
    SPRINT: {
        triggerRadius: 0.62,
        emergencyRadius: 2.55,
        stepTicks: 3,
        overStrideTicks: 3.2,
        minForwardReach: 0.42,
        maxOverStride: 1.60,
        liftHeight: 1.08,
        maxSwinging: 3,
        stanceSpread: 1.10,
        nominalDrop: 2.01,
        crouchOffsetPx: -8.2,
        landingThud: 3.10
    },
    CRAWL: {
        triggerRadius: 0.42,
        emergencyRadius: 2.05,
        stepTicks: 6,
        overStrideTicks: 3.4,
        minForwardReach: 0.28,
        maxOverStride: 0.95,
        liftHeight: 0.52,
        maxSwinging: 2,
        stanceSpread: 1.14,
        nominalDrop: 1.51,
        crouchOffsetPx: -6.4,
        landingThud: 1.05
    },
    CLIMB: {
        triggerRadius: 0.50,
        emergencyRadius: 2.15,
        stepTicks: 4,
        overStrideTicks: 3.0,
        minForwardReach: 0.30,
        maxOverStride: 1.05,
        liftHeight: 0.58,
        maxSwinging: 2,
        stanceSpread: 0.94,
        nominalDrop: 1.50,
        crouchOffsetPx: -1.0,
        landingThud: 0.95
    },
    LATERAL_WALL: {
        triggerRadius: 0.50,
        emergencyRadius: 2.15,
        stepTicks: 4,
        overStrideTicks: 3.0,
        minForwardReach: 0.30,
        maxOverStride: 1.05,
        liftHeight: 0.58,
        maxSwinging: 2,
        stanceSpread: 0.94,
        nominalDrop: 1.50,
        crouchOffsetPx: -1.0,
        landingThud: 0.95
    },
    CEILING_CRAWL: {
        triggerRadius: 0.50,
        emergencyRadius: 2.15,
        stepTicks: 4,
        overStrideTicks: 3.0,
        minForwardReach: 0.30,
        maxOverStride: 1.02,
        liftHeight: 0.52,
        maxSwinging: 2,
        stanceSpread: 0.96,
        nominalDrop: 1.35,
        crouchOffsetPx: 0.0,
        landingThud: 0.85
    },
    SWIM: {
        triggerRadius: 99.0,
        emergencyRadius: 99.0,
        stepTicks: 11,
        overStrideTicks: 0.0,
        minForwardReach: 0.0,
        maxOverStride: 0.0,
        liftHeight: 0.36,
        maxSwinging: 6,
        stanceSpread: 0.86,
        nominalDrop: 1.15,
        crouchOffsetPx: -1.4,
        landingThud: 0.0
    }
});
