import { world, system, MolangVariableMap } from "@minecraft/server";
import { CONFIG } from "../locomotion/config.js";
import { TERRAIN_CONFIG } from "../terrain/terrain_config.js";

let telemetryEnabled = false;
let consoleLogEnabled = false;
let logIntervalTicks = 20;
let showActionBar = true;
let showTargetParticles = true;
let useVanillaParticlesFallback = false;
let showIKBoneLasers = false;

const latestSamples = new Map();
const latestTerrainSamples = new Map();
const latestSurfaceSamples = new Map();
const latestIKSamples = new Map();

const CUSTOM_DOT_ID = "grv:debug_dot";
const MAX_PARTICLES_PER_DRAW = 275;

let cachedStyles = null;

function setMolangFloat(map, name, value) {
    try {
        map.setFloat(`variable.${name}`, value);
    } catch (e) {
        map.setFloat(name, value);
    }
}

function makeDotStyle(r, g, b, size = 0.038, life = 0.13, a = 0.95) {
    try {
        const m = new MolangVariableMap();
        setMolangFloat(m, "has_c", 1.0);
        setMolangFloat(m, "r", r);
        setMolangFloat(m, "g", g);
        setMolangFloat(m, "b", b);
        setMolangFloat(m, "a", a);
        setMolangFloat(m, "size", size);
        setMolangFloat(m, "life", life);
        return m;
    } catch (e) {
        return null;
    }
}

function getStyles() {
    if (cachedStyles) return cachedStyles;

    const test = makeDotStyle(0.0, 0.9, 1.0);
    if (!test) return null;

    cachedStyles = {
        PURSUIT: makeDotStyle(0.30, 1.00, 0.68, 0.044, 0.13),
        CLEAR: makeDotStyle(0.00, 0.88, 1.00, 0.034, 0.13),
        STEP_UP: makeDotStyle(1.00, 0.78, 0.05, 0.040, 0.13),
        STEP_DOWN: makeDotStyle(0.28, 0.62, 1.00, 0.038, 0.13),
        CEILING_DUCK: makeDotStyle(0.82, 0.35, 1.00, 0.040, 0.13),
        DETOUR: makeDotStyle(1.00, 0.25, 0.85, 0.040, 0.13),
        STEP_KNOT: makeDotStyle(0.92, 1.00, 1.00, 0.070, 0.13),
        KNEE_KNOT: makeDotStyle(1.00, 0.52, 0.00, 0.068, 0.13),
        FLOOR_PIN: makeDotStyle(0.18, 0.95, 0.35, 0.044, 0.13),
        DROP_THREAD: makeDotStyle(0.18, 0.85, 0.35, 0.020, 0.13, 0.65),
        CORNER_PIN: makeDotStyle(0.35, 1.00, 0.25, 0.055, 0.13, 0.90),
        CEILING_PIN: makeDotStyle(0.85, 0.28, 1.00, 0.058, 0.13),
        BLOCKED_STOP: makeDotStyle(1.00, 0.12, 0.20, 0.105, 0.15),
        NORMAL_ARROW: makeDotStyle(0.72, 1.00, 0.12, 0.044, 0.13),
        WALL_NORMAL: makeDotStyle(1.00, 0.42, 0.08, 0.052, 0.13),
        LATERAL_WALL: makeDotStyle(1.00, 0.60, 0.18, 0.044, 0.13),
        SWIM_LINE: makeDotStyle(0.05, 0.65, 1.00, 0.044, 0.13),
        MACRO_PATH: makeDotStyle(0.12, 1.00, 0.28, 0.052, 0.14),
        MACRO_NODE: makeDotStyle(0.45, 1.00, 0.42, 0.086, 0.14),
        FOOT_PLANTED: makeDotStyle(0.10, 1.00, 0.78, 0.092, 0.13),
        FOOT_TARGET: makeDotStyle(1.00, 0.76, 0.10, 0.100, 0.13),
        FOOT_SWING: makeDotStyle(1.00, 0.30, 0.68, 0.056, 0.13),
        IK_FEMUR: makeDotStyle(1.00, 0.60, 0.12, 0.042, 0.13),
        IK_TIBIA: makeDotStyle(0.00, 0.92, 1.00, 0.040, 0.13)
    };
    return cachedStyles;
}

function styleForKind(styles, kind) {
    if (!styles) return null;
    switch (kind) {
        case "WALL_CLIMB":
            return styles.WALL_NORMAL;
        case "LATERAL_WALL":
            return styles.LATERAL_WALL;
        case "WALL_DESCEND":
            return styles.STEP_DOWN;
        case "CREST_OVER":
            return styles.PURSUIT;
        case "CEILING_CRAWL":
        case "CEILING_DUCK":
            return styles.CEILING_DUCK;
        case "SWIM":
            return styles.SWIM_LINE;
        case "STEP_UP":
            return styles.STEP_UP;
        case "STEP_DOWN":
            return styles.STEP_DOWN;
        case "DETOUR":
            return styles.DETOUR;
        default:
            return styles.CLEAR;
    }
}

function spawnDot(dimension, pos, style, budget, vanillaFallbackId = "minecraft:villager_happy") {
    if (budget.count >= MAX_PARTICLES_PER_DRAW) return;
    try {
        if (!useVanillaParticlesFallback) {
            if (style) {
                dimension.spawnParticle(CUSTOM_DOT_ID, pos, style);
            } else {
                dimension.spawnParticle(CUSTOM_DOT_ID, pos);
            }
        } else {
            dimension.spawnParticle(vanillaFallbackId, pos);
        }
        budget.count++;
    } catch (e) {}
}

function drawLine3D(dimension, a, b, spacing, style, budget, includeEnd = false) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.01) return;

    const steps = Math.max(1, Math.ceil(len / spacing));
    const maxI = includeEnd ? steps : steps - 1;

    for (let i = 1; i <= maxI; i++) {
        if (budget.count >= MAX_PARTICLES_PER_DRAW) return;
        const t = i / steps;
        spawnDot(
            dimension,
            {
                x: a.x + dx * t,
                y: a.y + dy * t,
                z: a.z + dz * t
            },
            style,
            budget
        );
    }
}

function renderSurfaceNormalVisuals(dimension, pos, surfaceScan, orient, styles, budget) {
    if (!surfaceScan) return;

    const bodyCenter = {
        x: pos.x,
        y: pos.y + TERRAIN_CONFIG.ENTITY_HEIGHT * 0.52,
        z: pos.z
    };
    const n = orient?.normal || surfaceScan.activeSurface?.normal;

    if (n) {
        const tip = {
            x: bodyCenter.x + n.x * 1.85,
            y: bodyCenter.y + n.y * 1.85,
            z: bodyCenter.z + n.z * 1.85
        };
        const kind = surfaceScan.activeSurface?.kind;
        const nStyle =
            kind === "WALL"
                ? styles?.WALL_NORMAL
                : kind === "CEILING"
                ? styles?.CEILING_PIN
                : styles?.NORMAL_ARROW;
        drawLine3D(dimension, bodyCenter, tip, 0.18, nStyle, budget, true);
        spawnDot(dimension, tip, styles?.STEP_KNOT, budget);
    }

    if (surfaceScan.wall?.found) {
        const wc = surfaceScan.wall.contactPoint;
        const wn = surfaceScan.wall.normal;
        const wTip = {
            x: wc.x + wn.x * 0.65,
            y: wc.y + wn.y * 0.65,
            z: wc.z + wn.z * 0.65
        };
        spawnDot(dimension, wc, styles?.WALL_NORMAL, budget);
        drawLine3D(dimension, wc, wTip, 0.18, styles?.WALL_NORMAL, budget, true);
    }

    if (surfaceScan.ceiling?.found) {
        const cc = surfaceScan.ceiling.contactPoint;
        const cn = surfaceScan.ceiling.normal;
        const cTip = {
            x: cc.x + cn.x * 0.65,
            y: cc.y + cn.y * 0.65,
            z: cc.z + cn.z * 0.65
        };
        spawnDot(dimension, cc, styles?.CEILING_PIN, budget);
        drawLine3D(dimension, cc, cTip, 0.18, styles?.CEILING_PIN, budget, true);
    }
}

function renderHexapodIKVisuals(dimension, ikSnapshot, styles, budget) {
    if (!ikSnapshot || !Array.isArray(ikSnapshot.legs)) return;
    const up = ikSnapshot.frame?.up || { x: 0, y: 1, z: 0 };

    for (const leg of ikSnapshot.legs) {
        if (budget.count >= MAX_PARTICLES_PER_DRAW) break;

        // Lift surface markers +0.03m along surface normal so particles never z-fight inside block faces
        const footPad = {
            x: leg.currentWorld.x + up.x * 0.03,
            y: leg.currentWorld.y + up.y * 0.03,
            z: leg.currentWorld.z + up.z * 0.03
        };

        if (leg.swinging) {
            const targetPad = {
                x: leg.targetWorld.x + up.x * 0.03,
                y: leg.targetWorld.y + up.y * 0.03,
                z: leg.targetWorld.z + up.z * 0.03
            };
            spawnDot(dimension, targetPad, styles?.FOOT_TARGET, budget);
            spawnDot(dimension, footPad, styles?.FOOT_SWING, budget);
            if (!useVanillaParticlesFallback) {
                drawLine3D(
                    dimension,
                    footPad,
                    targetPad,
                    0.22,
                    styles?.FOOT_SWING,
                    budget,
                    false
                );
            }
        } else if (leg.grounded) {
            spawnDot(dimension, footPad, styles?.FOOT_PLANTED, budget);
        }

        if (showIKBoneLasers && !useVanillaParticlesFallback) {
            drawLine3D(
                dimension,
                leg.hipWorld,
                leg.kneeWorld,
                0.18,
                styles?.IK_FEMUR,
                budget,
                true
            );
            drawLine3D(
                dimension,
                leg.kneeWorld,
                leg.footWorld,
                0.18,
                styles?.IK_TIBIA,
                budget,
                true
            );
        }
    }
}

function renderProbeTrajectoryVisuals(dimension, terrainSample) {
    const styles = getStyles();
    const budget = { count: 0 };
    const { pos, trajectory, pursuitPoint } = terrainSample;
    const nodes = trajectory.nodes;
    const startFp = trajectory.startFootprint;

    if (pursuitPoint) {
        drawLine3D(
            dimension,
            pos,
            pursuitPoint,
            0.18,
            styles?.PURSUIT,
            budget,
            true
        );
    }

    const lineSpacing = useVanillaParticlesFallback ? 0.45 : 0.18;

    for (let i = 1; i < nodes.length; i++) {
        if (budget.count >= MAX_PARTICLES_PER_DRAW) break;
        const prev = nodes[i - 1];
        const curr = nodes[i];
        const segStyle = styleForKind(styles, curr.kind);

        drawLine3D(dimension, prev, curr, lineSpacing, segStyle, budget, false);

        if (curr.isKnee) {
            const kneeStyle =
                curr.kneeType === "DUCK" ? styles?.CEILING_PIN : styles?.KNEE_KNOT;
            spawnDot(dimension, curr, kneeStyle, budget);
        } else if (curr.isStep) {
            spawnDot(dimension, curr, styles?.STEP_KNOT, budget);

            if (curr.surfaceNormal) {
                // Surface-relative wall or ceiling grip pin!
                const sn = curr.surfaceNormal;
                const isCeil = sn.y < -0.5;
                const gripPt = isCeil
                    ? {
                          x: curr.x,
                          y: Number.isFinite(curr.ceilingY)
                              ? curr.ceilingY - 0.03
                              : curr.y + TERRAIN_CONFIG.ENTITY_HEIGHT + 0.25,
                          z: curr.z
                      }
                    : {
                          x: curr.x - sn.x * (TERRAIN_CONFIG.WALL_STANDOFF || 1.50),
                          y: curr.y - sn.y * (TERRAIN_CONFIG.WALL_STANDOFF || 1.50),
                          z: curr.z - sn.z * (TERRAIN_CONFIG.WALL_STANDOFF || 1.50)
                      };
                const pinStyle = isCeil ? styles?.CEILING_PIN : styles?.WALL_NORMAL;
                spawnDot(dimension, gripPt, pinStyle, budget);
                if (!useVanillaParticlesFallback && curr.stepIndex <= 6) {
                    drawLine3D(dimension, gripPt, curr, 0.24, styles?.DROP_THREAD, budget, false);
                }
            } else if (Number.isFinite(curr.floorY)) {
                const floorPt = { x: curr.x, y: curr.floorY + 0.03, z: curr.z };
                spawnDot(dimension, floorPt, styles?.FLOOR_PIN, budget);
                if (!useVanillaParticlesFallback && curr.stepIndex <= 5) {
                    drawLine3D(dimension, floorPt, curr, 0.25, styles?.DROP_THREAD, budget, false);
                }
            }

            if (curr.ceilingClamped && Number.isFinite(curr.ceilingY)) {
                const ceilPt = { x: curr.x, y: curr.ceilingY - 0.03, z: curr.z };
                const headTopPt = {
                    x: curr.x,
                    y: curr.y + TERRAIN_CONFIG.ENTITY_HEIGHT,
                    z: curr.z
                };
                spawnDot(dimension, ceilPt, styles?.CEILING_PIN, budget, "minecraft:basic_flame_particle");
                if (!useVanillaParticlesFallback) {
                    drawLine3D(dimension, curr, headTopPt, 0.28, styles?.CEILING_DUCK, budget, true);
                }
            }
        }
    }

    if (trajectory.blockedMarker) {
        const bm = trajectory.blockedMarker;
        const last = nodes[nodes.length - 1];
        drawLine3D(dimension, last, bm, 0.20, styles?.BLOCKED_STOP, budget, true);
        spawnDot(
            dimension,
            { x: bm.x, y: bm.y, z: bm.z },
            styles?.BLOCKED_STOP,
            budget,
            "minecraft:basic_flame_particle"
        );
    }

    if (!useVanillaParticlesFallback && startFp?.macroGrid) {
        for (const m of startFp.macroGrid) {
            if (m.found) {
                const pinStyle =
                    m.deltaY > 0.6
                        ? styles?.STEP_UP
                        : m.deltaY < -0.6
                        ? styles?.STEP_DOWN
                        : styles?.CORNER_PIN;
                spawnDot(
                    dimension,
                    { x: m.x, y: m.surfaceY + 0.04, z: m.z },
                    pinStyle,
                    budget
                );
            } else {
                spawnDot(
                    dimension,
                    { x: m.x, y: m.surfaceY + 0.04, z: m.z },
                    styles?.BLOCKED_STOP,
                    budget
                );
            }
        }
    }

    renderSurfaceNormalVisuals(
        dimension,
        pos,
        terrainSample.surfaceScan,
        terrainSample.orient,
        styles,
        budget
    );

    const macroWps = terrainSample.macroWaypoints;
    const macroIdx = terrainSample.macroIdx || 0;
    if (Array.isArray(macroWps) && macroWps.length > 1 && macroIdx < macroWps.length) {
        const hoverH = terrainSample.hoverHeight ?? TERRAIN_CONFIG.HOVER_HEIGHT;
        const chainPts = [{ x: pos.x, y: pos.y + 0.16, z: pos.z }];
        for (let i = macroIdx; i < macroWps.length; i++) {
            const wp = macroWps[i];
            const wy =
                (typeof wp.y === "number" && Number.isFinite(wp.y)
                    ? wp.y + hoverH
                    : pos.y) + 0.16;
            chainPts.push({ x: wp.x, y: wy, z: wp.z });
        }

        let totalLen = 0;
        for (let i = 1; i < chainPts.length; i++) {
            const a = chainPts[i - 1];
            const b = chainPts[i];
            totalLen += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        }

        const macroSpacing = useVanillaParticlesFallback
            ? Math.max(0.75, totalLen / 25)
            : Math.max(0.40, totalLen / 46);

        for (let i = 1; i < chainPts.length; i++) {
            if (budget.count >= MAX_PARTICLES_PER_DRAW) break;
            drawLine3D(
                dimension,
                chainPts[i - 1],
                chainPts[i],
                macroSpacing,
                styles?.MACRO_PATH,
                budget,
                false
            );
            spawnDot(dimension, chainPts[i], styles?.MACRO_NODE, budget);
        }
    }

    renderHexapodIKVisuals(dimension, terrainSample.ikSnapshot, styles, budget);
}

export function isIKBoneLaserEnabled() {
    return showIKBoneLasers;
}

export function setIKBoneLaserEnabled(enabled) {
    showIKBoneLasers = Boolean(enabled);
}

export function isTelemetryEnabled() {
    return telemetryEnabled;
}

export function setTelemetryEnabled(enabled, options = {}) {
    telemetryEnabled = Boolean(enabled);

    if (typeof options.consoleLog === "boolean") {
        consoleLogEnabled = options.consoleLog;
    }
    if (typeof options.intervalTicks === "number" && options.intervalTicks >= 1) {
        logIntervalTicks = Math.floor(options.intervalTicks);
    }
    if (typeof options.actionBar === "boolean") {
        showActionBar = options.actionBar;
    }
    if (typeof options.particles === "boolean") {
        showTargetParticles = options.particles;
    }
    if (typeof options.vanillaParticles === "boolean") {
        useVanillaParticlesFallback = options.vanillaParticles;
    }

    if (!telemetryEnabled) {
        consoleLogEnabled = false;
        latestSamples.clear();
        latestTerrainSamples.clear();
        latestSurfaceSamples.clear();
        latestIKSamples.clear();
    }
}

export function classifyMovementState(error, velocity, distance, speed) {
    if (distance <= CONFIG.ARRIVAL_RADIUS && speed <= CONFIG.SETTLE_SPEED) {
        return "IDLE";
    }

    if (distance < CONFIG.MAX_SPEED / Math.max(CONFIG.POSITION_GAIN, 0.0001)) {
        return "DECELERATING";
    }

    const absX = Math.abs(velocity.x);
    const absY = Math.abs(velocity.y);
    const absZ = Math.abs(velocity.z);
    const horiz = Math.sqrt(absX * absX + absZ * absZ);

    if (absY > 0.015 && horiz > 0.015) {
        return "DIAGONAL";
    }
    if (velocity.y > 0.01 || (speed < 0.01 && error.y > 0.1)) {
        return "ASCENDING";
    }
    if (velocity.y < -0.01 || (speed < 0.01 && error.y < -0.1)) {
        return "DESCENDING";
    }
    return "HORIZONTAL";
}

function fmt(n, digits = 3) {
    if (!Number.isFinite(n)) return "INF";
    return Number(n).toFixed(digits);
}

export function formatTelemetryReport(sample, terrainSample = null) {
    const tInfo = terrainSample || latestTerrainSamples.get(sample.entityId) || null;
    const sInfo =
        tInfo?.surfaceScan ||
        latestSurfaceSamples.get(sample.entityId)?.surfaceScan ||
        null;
    const oInfo =
        tInfo?.orient ||
        latestSurfaceSamples.get(sample.entityId)?.orient ||
        null;
    const ikInfo =
        tInfo?.ikSnapshot ||
        latestIKSamples.get(sample.entityId)?.ikSnapshot ||
        null;

    const lines = [
        "================================",
        "GRIEVER LOCOMOTION DEBUG",
        "================================",
        `Entity: ${sample.typeId} (#${sample.entityId})`,
        "",
        "POSITION & VELOCITY",
        `Pos : X ${fmt(sample.position.x, 2)}  Y ${fmt(sample.position.y, 2)}  Z ${fmt(sample.position.z, 2)}`,
        `Vel : X ${fmt(sample.velocity.x)}  Y ${fmt(sample.velocity.y)}  Z ${fmt(sample.velocity.z)} (|V|=${fmt(sample.speed)})`,
        `P1  : ${sample.state} (Tasks: ${sample.activeTasks} | ${fmt(sample.execTimeMs, 2)} ms)`
    ];

    if (tInfo && system.currentTick - tInfo.tick <= 20) {
        const traj = tInfo.trajectory;
        const fp = traj.startFootprint;
        const stepNodes = traj.nodes.filter((n) => n.isStep);
        const kneeNodes = traj.nodes.filter((n) => n.isKnee);
        const macroCount = Array.isArray(tInfo.macroWaypoints)
            ? tInfo.macroWaypoints.length
            : 0;
        lines.push(
            "",
            "P2 TERRAIN & PROBE ROLLOUT",
            `Terrain State : ${tInfo.terrainState} | Terminal: ${traj.terminalState}`,
            `Goal XZ       : X ${fmt(tInfo.goal.x, 2)}  Z ${fmt(tInfo.goal.z, 2)} (HorizDist: ${fmt(tInfo.horizDist, 2)})`,
            `Footprint Env : FloorY ${fmt(fp.supportFloorY, 2)} | CeilingY ${fmt(fp.ceilingY, 2)} | Clamped=${fp.ceilingClamped}`,
            `Rollout Path  : ${stepNodes.length} steps + ${kneeNodes.length} knees | Macro A* WPs: ${macroCount}`
        );
    }

    if (sInfo) {
        const act = sInfo.activeSurface;
        lines.push(
            "",
            "P3 SURFACE DETECTION & ORIENTATION",
            `Active Surface: ${act.kind} (Tilt: ${fmt(act.tiltDeg, 1)} deg)`,
            `Normal (N)    : (${fmt(act.normal.x, 2)}, ${fmt(act.normal.y, 2)}, ${fmt(act.normal.z, 2)})`,
            `Nearby Sensors: Floor=${sInfo.floor.found ? sInfo.floor.kind : "NONE"} | Wall=${sInfo.wall.found ? fmt(sInfo.wall.distance, 2) + "m" : "NONE"} | Ceil=${sInfo.ceiling.found ? fmt(sInfo.ceiling.distance, 2) + "m" : "NONE"}`
        );
        if (oInfo) {
            lines.push(
                `Orientation   : Yaw ${fmt(oInfo.yaw, 1)} deg | Pitch ${fmt(oInfo.pitch, 1)} deg | Roll ${fmt(oInfo.roll, 1)} deg`
            );
        }
    }

    if (ikInfo) {
        const legSummary = ikInfo.legs
            .map(
                (l) =>
                    `${l.id.toUpperCase()}:${l.swinging ? "SWG" : l.grounded ? "PLT" : "AIR"}(${fmt(l.hipYawDeg, 0)}/${fmt(l.femurDeg, 0)}/${fmt(l.tibiaDeg, 0)})`
            )
            .join(" ");
        lines.push(
            "",
            "P6 PROCEDURAL HEXAPOD IK",
            `Gait & Stance : Mode=${ikInfo.modeId} | Planted=${ikInfo.plantedCount}/6 | Swinging=${ikInfo.swingingCount}/6`,
            `Chassis Stab  : Y=${fmt(ikInfo.bodyStab.bodyYPx, 2)}px | Pitch=${fmt(ikInfo.bodyStab.bodyPitchDeg, 1)}° | Roll=${fmt(ikInfo.bodyStab.bodyRollDeg, 1)}°`,
            `Joints(Y/A/B) : ${legSummary}`
        );
    }

    lines.push("================================");
    return lines.join("\n");
}

export function recordTerrainTelemetry(terrainSample) {
    if (!telemetryEnabled) return;

    const tick = system.currentTick;
    latestTerrainSamples.set(terrainSample.entityId, {
        ...terrainSample,
        tick
    });

    if (terrainSample.surfaceScan) {
        latestSurfaceSamples.set(terrainSample.entityId, {
            surfaceScan: terrainSample.surfaceScan,
            orient: terrainSample.orient,
            tick
        });
    }

    if (terrainSample.ikSnapshot) {
        latestIKSamples.set(terrainSample.entityId, {
            ikSnapshot: terrainSample.ikSnapshot,
            tick
        });
    }

    const refreshInterval = useVanillaParticlesFallback ? 4 : 2;
    if (showTargetParticles && terrainSample.dimension && tick % refreshInterval === 0) {
        renderProbeTrajectoryVisuals(terrainSample.dimension, terrainSample);
    }
}

export function recordSurfaceTelemetry(entityId, dimension, pos, surfaceScan, orient, ikSnapshot = null) {
    const tick = system.currentTick;
    latestSurfaceSamples.set(entityId, { surfaceScan, orient, tick });
    if (ikSnapshot) {
        latestIKSamples.set(entityId, { ikSnapshot, tick });
    }

    if (!telemetryEnabled) return;

    if (showTargetParticles && dimension && tick % 2 === 0) {
        const styles = getStyles();
        const budget = { count: 0 };
        renderSurfaceNormalVisuals(dimension, pos, surfaceScan, orient, styles, budget);
        renderHexapodIKVisuals(dimension, ikSnapshot, styles, budget);
    }

    if (showActionBar && tick % 2 === 0) {
        const act = surfaceScan.activeSurface;
        const bar =
            `§b[GRV P3] §f${act.kind}(${fmt(act.tiltDeg, 0)}°) §7| ` +
            `§aN:(${fmt(act.normal.x, 2)},${fmt(act.normal.y, 2)},${fmt(act.normal.z, 2)}) §7| ` +
            `§eY/P/R:§f${fmt(orient?.yaw ?? 0, 0)}°/${fmt(orient?.pitch ?? 0, 0)}°/${fmt(orient?.roll ?? 0, 0)}°`;
        try {
            for (const player of world.getAllPlayers()) {
                if (player?.isValid) player.onScreenDisplay.setActionBar(bar);
            }
        } catch (e) {}
    }
}

export function recordTelemetry(sample) {
    if (!telemetryEnabled) return;

    latestSamples.set(sample.entityId, sample);

    const tick = system.currentTick;
    const tInfo = latestTerrainSamples.get(sample.entityId);
    const hasRecentTerrain = tInfo && tick - tInfo.tick <= 10;

    if (!hasRecentTerrain && showTargetParticles && sample.dimension && tick % 2 === 0) {
        const styles = getStyles();
        const budget = { count: 0 };
        drawLine3D(
            sample.dimension,
            sample.position,
            sample.target,
            useVanillaParticlesFallback ? 0.45 : 0.20,
            styles?.CLEAR,
            budget,
            true
        );
        spawnDot(sample.dimension, sample.target, styles?.STEP_KNOT, budget);
    }

    if (showActionBar && tick % 2 === 0) {
        const fp = hasRecentTerrain ? tInfo.trajectory.startFootprint : null;
        const sScan = hasRecentTerrain ? tInfo.surfaceScan : null;
        const surfTag = sScan
            ? `§d${sScan.activeSurface.kind}(${fmt(sScan.activeSurface.tiltDeg, 0)}°)${sScan.wall.found ? "+W" : ""}${sScan.ceiling.found ? "+C" : ""}`
            : "§8SURF:--";
        const modeTag = hasRecentTerrain && tInfo.activeMode ? tInfo.activeMode : "WALK";
        const ikSnap = hasRecentTerrain ? tInfo.ikSnapshot : null;
        const legTag = ikSnap ? ` §7| §3Legs:§f${ikSnap.plantedCount}/6` : "";
        const bar = hasRecentTerrain
            ? `§b[GRV P6] §e${modeTag} §7| ` +
              `${surfTag}${legTag} §7| ` +
              `§aDist:§f${fmt(tInfo.horizDist, 1)}m §7| ` +
              `§6Spd:§f${fmt(sample.speed, 3)}`
            : `§b[GRV P1] §f${sample.state} §7| ` +
              `§eDist: §f${fmt(sample.distance, 2)}m §7| ` +
              `§aSpd: §f${fmt(sample.speed, 3)} §7| ` +
              `§6Tasks: §f${sample.activeTasks}`;
        try {
            for (const player of world.getAllPlayers()) {
                if (player?.isValid) {
                    player.onScreenDisplay.setActionBar(bar);
                }
            }
        } catch (e) {}
    }

    if (consoleLogEnabled && (tick % logIntervalTicks === 0 || sample.state === "IDLE")) {
        console.warn(`\n${formatTelemetryReport(sample, hasRecentTerrain ? tInfo : null)}`);
    }
}

export function getLatestTelemetry(entityId) {
    return latestSamples.get(entityId) || null;
}

export function getLatestTerrainTelemetry(entityId) {
    return latestTerrainSamples.get(entityId) || null;
}
