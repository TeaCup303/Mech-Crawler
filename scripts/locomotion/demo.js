import { world, system } from "@minecraft/server";

import { CONFIG, resetConfig } from "./config.js";
import { activeMovements, isSchedulerActive } from "./controller.js";
import { setTarget, stop, getActiveTarget } from "./target.js";
import { subtract, magnitude } from "./vector.js";
import { TERRAIN_CONFIG, resetTerrainConfig } from "../terrain/terrain_config.js";
import {
    activeTerrainTasks,
    isTerrainSchedulerActive,
    setTerrainTarget,
    followEntityTerrain,
    stopTerrainFollow
} from "../terrain/follower.js";
import {
    isTelemetryEnabled,
    setTelemetryEnabled,
    isIKBoneLaserEnabled,
    setIKBoneLaserEnabled,
    classifyMovementState,
    formatTelemetryReport,
    getLatestTerrainTelemetry,
    recordSurfaceTelemetry
} from "../debug/telemetry.js";
import { createBlockCache } from "../terrain/probes.js";
import {
    isIKEnabled,
    setIKEnabled,
    updateEntityProceduralIK,
    requestIKSettle,
    getEntityIKSnapshot
} from "../ik/gait_controller.js";
import { SURFACE_CONFIG, resetSurfaceConfig } from "../surface/surface_config.js";
import { scanSurfaces360, classifySurfaceNormal } from "../surface/detector.js";
import {
    updateEntityOrientation,
    resetEntityOrientation
} from "../surface/orientation.js";
import { LOCOMOTION_MODES } from "../modes/mode_config.js";
import {
    setBaseGait,
    getBaseGait,
    getActiveModeName
} from "../modes/mode_manager.js";
import { IK_CONFIG } from "../ik/ik_config.js";
import {
    SUPPORTED_CRAWLER_IDS,
    isSupportedCrawlerEntity,
    getEntityScale,
    resolveCrawlerMetrics,
    applyGlobalScaleAndSpeed,
    setEntityScale
} from "../core/crawler_metrics.js";
function setGrieverManualOverride() {}

const ENTITY_ID = "grv:locomotion_test";
const trackedEntities = new Set();
const activeP3AttachLoops = new Map();

function stopP3AttachLoop(entity) {
    if (!entity) return;
    const handle = activeP3AttachLoops.get(entity.id);
    if (handle !== undefined) {
        system.clearRun(handle);
        activeP3AttachLoops.delete(entity.id);
    }
}

const FACE_TO_NORMAL = {
    North: { x: 0, y: 0, z: -1 },
    South: { x: 0, y: 0, z: 1 },
    East: { x: 1, y: 0, z: 0 },
    West: { x: -1, y: 0, z: 0 },
    Up: { x: 0, y: 1, z: 0 },
    Down: { x: 0, y: -1, z: 0 }
};

function startP3SurfaceAttach(source, entity, targetPos, surfaceNormal, travelHint, label) {
    stopTerrainFollow(entity);
    stopP3AttachLoop(entity);

    setTarget(entity, targetPos);

    let ticks = 0;
    const runId = system.runInterval(() => {
        if (!entity || !entity.isValid) {
            stopP3AttachLoop(entity);
            return;
        }
        ticks++;
        const pos = entity.location;
        const scan = scanSurfaces360(
            entity.dimension,
            pos,
            travelHint,
            "ANY_NEAREST"
        );
        // Lock onto commanded surface normal as it approaches and settles
        const chosenNormal =
            ticks < 25 || !scan.activeSurface.found
                ? surfaceNormal
                : surfaceNormal;
        const cls = classifySurfaceNormal(chosenNormal);
        scan.activeSurface = {
            found: true,
            kind: cls.kind,
            tiltDeg: cls.tiltDeg,
            normal: chosenNormal,
            distance: 0.65,
            contactPoint: targetPos
        };
        const orient = updateEntityOrientation(entity, travelHint, chosenNormal);
        const attachMode =
            cls.kind === "CEILING"
                ? "CEILING_CRAWL"
                : cls.kind === "WALL"
                ? "CLIMB"
                : "WALK";
        const ikSnap = updateEntityProceduralIK(entity, {
            pos,
            vel: entity.getVelocity(),
            cache: createBlockCache(entity.dimension),
            orient,
            activeModeId: attachMode
        });
        recordSurfaceTelemetry(entity.id, entity.dimension, pos, scan, orient, ikSnap);

        if (ticks >= 80 && !activeMovements.has(entity.id)) {
            stopP3AttachLoop(entity);
            requestIKSettle(entity, 12, attachMode);
            notify(
                source,
                `§a[GRV P3] Attached to ${label} (${cls.kind}, Tilt=${cls.tiltDeg.toFixed(0)}°, Pitch=${orient.pitch.toFixed(0)}°, Roll=${orient.roll.toFixed(0)}°)`
            );
        }
    }, 1);

    activeP3AttachLoops.set(entity.id, runId);
}

function notify(sourceEntity, message) {
    console.warn(message);
    try {
        if (sourceEntity?.typeId === "minecraft:player" && sourceEntity.isValid) {
            sourceEntity.sendMessage(message);
            return;
        }
        for (const p of world.getAllPlayers()) {
            if (p?.isValid) {
                p.sendMessage(message);
            }
        }
    } catch (e) {}
}

function getTestEntities(fallbackDimension) {
    for (const ent of trackedEntities) {
        if (!ent || !ent.isValid) {
            trackedEntities.delete(ent);
        }
    }

    // Only scan once on-demand if /reload cleared in-memory references
    if (trackedEntities.size === 0 && fallbackDimension) {
        for (const typeId of SUPPORTED_CRAWLER_IDS) {
            try {
                const found = fallbackDimension.getEntities({ type: typeId });
                for (const ent of found) {
                    if (ent?.isValid) trackedEntities.add(ent);
                }
            } catch (e) {}
        }
    }

    return Array.from(trackedEntities);
}

export function startDemoRoute(entity, onComplete) {
    stopTerrainFollow(entity);

    const origin = {
        x: entity.location.x,
        y: entity.location.y,
        z: entity.location.z
    };

    const waypoints = [
        { x: 0, y: 4, z: 0 },
        { x: 4, y: 4, z: 0 },
        { x: 4, y: 1, z: 0 },
        { x: 0, y: 1, z: 4 },
        { x: 0, y: 0, z: 0 }
    ];

    let index = 0;

    function nextWaypoint() {
        if (!entity || !entity.isValid) return;

        if (index >= waypoints.length) {
            console.warn("[Griever] Demo route completed.");
            if (onComplete) onComplete();
            return;
        }

        const offset = waypoints[index];

        const target = {
            x: origin.x + offset.x,
            y: origin.y + offset.y,
            z: origin.z + offset.z
        };

        index++;

        setTarget(
            entity,
            target,
            nextWaypoint
        );
    }

    nextWaypoint();
}

function parseCoord(token, baseVal) {
    if (token.startsWith("~")) {
        const rel = token.slice(1);
        const offset = rel === "" ? 0 : Number(rel);
        return Number.isFinite(offset) ? baseVal + offset : NaN;
    }
    const val = Number(token);
    return Number.isFinite(val) ? val : NaN;
}

function printEntityStatus(source, entity) {
    const pos = entity.location;
    const vel = entity.getVelocity();
    const target = getActiveTarget(entity) || pos;
    const error = subtract(target, pos);
    const distance = magnitude(error);
    const speed = magnitude(vel);
    const state = activeMovements.has(entity.id)
        ? classifyMovementState(error, vel, distance, speed)
        : "IDLE";

    const report = formatTelemetryReport(
        {
            entityId: entity.id,
            typeId: entity.typeId,
            position: pos,
            target,
            velocity: vel,
            desiredVelocity: { x: 0, y: 0, z: 0 },
            error,
            distance,
            speed,
            impulse: { x: 0, y: 0, z: 0 },
            state,
            activeTasks: activeMovements.size,
            execTimeMs: 0
        },
        getLatestTerrainTelemetry(entity.id)
    );

    notify(
        source,
        `§b[GRV]§r P1Sched=${isSchedulerActive()} (${activeMovements.size}) | P2Sched=${isTerrainSchedulerActive()} (${activeTerrainTasks.size})\n${report}`
    );
}

function runProtocolTest(source, entity, mode) {
    stopTerrainFollow(entity);
    const origin = { ...entity.location };

    switch (mode) {
        case "demo":
            notify(source, "§b[GRV P1]§r Running 5-waypoint Demo Route...");
            startDemoRoute(entity, () => notify(source, "§a[GRV P1]§r Demo route completed."));
            break;

        case "01":
        case "1":
        case "ascent":
            notify(source, "§b[GRV P1] TEST 01 — Vertical Ascent (+5Y)");
            setTarget(entity, { x: origin.x, y: origin.y + 5, z: origin.z }, () =>
                notify(source, "§a[GRV P1] TEST 01 Arrived & hovering.")
            );
            break;

        case "02":
        case "2":
        case "descent":
            notify(source, "§b[GRV P1] TEST 02 — Vertical Descent (-4Y)");
            setTarget(entity, { x: origin.x, y: origin.y - 4, z: origin.z }, () =>
                notify(source, "§a[GRV P1] TEST 02 Arrived & hovering.")
            );
            break;

        case "03":
        case "3":
        case "horizontal":
            notify(source, "§b[GRV P1] TEST 03 — Horizontal X/Z (+6X -> +6X,+6Z)");
            setTarget(entity, { x: origin.x + 6, y: origin.y, z: origin.z }, () => {
                setTarget(entity, { x: origin.x + 6, y: origin.y, z: origin.z + 6 }, () =>
                    notify(source, "§a[GRV P1] TEST 03 Arrived.")
                );
            });
            break;

        case "04":
        case "4":
        case "diagonal":
            notify(source, "§b[GRV P1] TEST 04 — Diagonal XYZ (+5X, +4Y, +5Z)");
            setTarget(entity, { x: origin.x + 5, y: origin.y + 4, z: origin.z + 5 }, () =>
                notify(source, "§a[GRV P1] TEST 04 Arrived.")
            );
            break;

        case "05":
        case "5":
        case "reverse":
            notify(source, "§b[GRV P1] TEST 05 — Direction Reversal (+8X then mid-flight reverse to -3X)");
            setTarget(entity, { x: origin.x + 8, y: origin.y + 1, z: origin.z });
            system.runTimeout(() => {
                if (!entity?.isValid) return;
                notify(source, "§e[GRV P1] TEST 05 — Reversing target now!");
                setTarget(entity, { x: origin.x - 3, y: origin.y + 1, z: origin.z }, () =>
                    notify(source, "§a[GRV P1] TEST 05 Reversal completed smoothly.")
                );
            }, 22);
            break;

        case "06":
        case "6":
        case "collision":
            notify(source, "§b[GRV P1] TEST 06 — Collision (+6X into obstacle; use '/scriptevent grv:test stop' to clear)");
            setTarget(entity, { x: origin.x + 6, y: origin.y, z: origin.z }, () =>
                notify(source, "§a[GRV P1] TEST 06 Target reached.")
            );
            break;

        case "07":
        case "7":
        case "idle":
        case "stop":
            stop(entity);
            system.runTimeout(() => {
                notify(
                    source,
                    `§a[GRV P1] TEST 07 — Stopped.§r P1Tasks=${activeMovements.size}, P1Sched=${isSchedulerActive()}, P2Tasks=${activeTerrainTasks.size}, P2Sched=${isTerrainSchedulerActive()}`
                );
            }, 2);
            break;

        default:
            notify(
                source,
                "§e[GRV P1] Usage: /scriptevent grv:test <demo|01|02|03|04|05|06|07|stop>"
            );
            break;
    }
}

function getForwardHorizontalDir(source, entity) {
    if (source?.isValid && typeof source.getViewDirection === "function") {
        const vd = source.getViewDirection();
        const len = Math.hypot(vd.x, vd.z);
        if (len > 0.01) {
            return { x: vd.x / len, z: vd.z / len };
        }
    }
    return { x: 1, z: 0 };
}

function runP2Test(source, entity, mode) {
    const origin = { ...entity.location };
    const fwd = getForwardHorizontalDir(source, entity);

    switch (mode) {
        case "demo":
            notify(source, "§b[GRV P2] Terrain Demo Square (+8m forward -> +8m right -> return across terrain)");
            {
                const right = { x: -fwd.z, z: fwd.x };
                const wp1 = { x: origin.x + fwd.x * 8, z: origin.z + fwd.z * 8 };
                const wp2 = { x: wp1.x + right.x * 8, z: wp1.z + right.z * 8 };
                const wp3 = { x: origin.x, z: origin.z };
                setTerrainTarget(entity, wp1, {
                    onArrive: () =>
                        setTerrainTarget(entity, wp2, {
                            onArrive: () =>
                                setTerrainTarget(entity, wp3, {
                                    onArrive: () => notify(source, "§a[GRV P2] Terrain Demo completed."),
                                    onBlocked: (r) => notify(source, `§e[GRV P2] Halted safely: ${r}`)
                                }),
                            onBlocked: (r) => notify(source, `§e[GRV P2] Halted safely: ${r}`)
                        }),
                    onBlocked: (r) => notify(source, `§e[GRV P2] Halted safely: ${r}`)
                });
            }
            break;

        case "01":
        case "1":
        case "flat":
            notify(source, "§b[GRV P2] TEST 01 — Terrain Hover Cruise (10m along player view direction)");
            setTerrainTarget(
                entity,
                { x: origin.x + fwd.x * 10, z: origin.z + fwd.z * 10 },
                {
                    onArrive: () => notify(source, "§a[GRV P2] TEST 01 Arrived at hover height."),
                    onBlocked: (r) => notify(source, `§e[GRV P2] TEST 01 Halted: ${r}`)
                }
            );
            break;

        case "02":
        case "2":
        case "slope":
        case "stairs":
            notify(source, "§b[GRV P2] TEST 02 — Slope & Stairs Following (12m along player view direction)");
            setTerrainTarget(
                entity,
                { x: origin.x + fwd.x * 12, z: origin.z + fwd.z * 12 },
                {
                    onArrive: () => notify(source, "§a[GRV P2] TEST 02 Slope traversal completed smoothly."),
                    onBlocked: (r) => notify(source, `§e[GRV P2] TEST 02 Halted: ${r}`)
                }
            );
            break;

        case "03":
        case "3":
        case "slab":
            notify(source, "§b[GRV P2] TEST 03 — Sub-Voxel Slab/Uneven Surface Sampling (8m along view)");
            setTerrainTarget(
                entity,
                { x: origin.x + fwd.x * 8, z: origin.z + fwd.z * 8 },
                {
                    onArrive: () => notify(source, "§a[GRV P2] TEST 03 Sub-voxel traversal completed."),
                    onBlocked: (r) => notify(source, `§e[GRV P2] TEST 03 Halted: ${r}`)
                }
            );
            break;

        case "04":
        case "4":
        case "obstacle":
            notify(source, "§b[GRV P2] TEST 04 — Obstacle Detour / Wall Halt (10m along view)");
            setTerrainTarget(
                entity,
                { x: origin.x + fwd.x * 10, z: origin.z + fwd.z * 10 },
                {
                    allowDetour: true,
                    onArrive: () => notify(source, "§a[GRV P2] TEST 04 Obstacle bypassed & goal reached."),
                    onBlocked: (r) => notify(source, `§e[GRV P2] TEST 04 Impassable obstacle -> safely halted (${r}).`)
                }
            );
            break;

        case "05":
        case "5":
        case "cliff":
            notify(source, "§b[GRV P2] TEST 05 — Cliff Edge Safety Halt (8m along view, detour disabled)");
            setTerrainTarget(
                entity,
                { x: origin.x + fwd.x * 8, z: origin.z + fwd.z * 8 },
                {
                    allowDetour: false,
                    onArrive: () => notify(source, "§a[GRV P2] TEST 05 Reached goal (no cliff encountered)."),
                    onBlocked: (r) => notify(source, `§a[GRV P2] TEST 05 Safely halted at brink (${r}).`)
                }
            );
            break;

        case "06":
        case "6":
        case "follow":
            if (!source?.isValid) {
                notify(source, "§c[GRV P2] Run this command as a player in-game.");
                return;
            }
            followEntityTerrain(entity, source, {
                standoffDistance: 2.5,
                onBlocked: (r) => notify(source, `§e[GRV P2] Follow paused by ${r}`)
            });
            notify(source, "§a[GRV P2] TEST 06 — Continuous Player Terrain-Follow active! ('/scriptevent grv:p2 stop' to stop)");
            break;

        case "07":
        case "7":
        case "overhang":
        case "ceiling":
            notify(source, "§b[GRV P2] TEST 07 — Low Ceiling / Overhang Ducking (10m along view)");
            setTerrainTarget(
                entity,
                { x: origin.x + fwd.x * 10, z: origin.z + fwd.z * 10 },
                {
                    onArrive: () => notify(source, "§a[GRV P2] TEST 07 Cleared overhang & arrived."),
                    onBlocked: (r) => notify(source, `§e[GRV P2] TEST 07 Halted: ${r}`)
                }
            );
            break;

        case "stop":
            stopTerrainFollow(entity);
            system.runTimeout(() => {
                notify(
                    source,
                    `§a[GRV P2] Stopped.§r P2Tasks=${activeTerrainTasks.size}, P2Sched=${isTerrainSchedulerActive()}, P1Tasks=${activeMovements.size}, P1Sched=${isSchedulerActive()}`
                );
            }, 2);
            break;

        default:
            notify(
                source,
                "§e[GRV P2] Usage: /scriptevent grv:p2 <demo|01|02|03|04|05|06|follow|stop>"
            );
            break;
    }
}

world.afterEvents.entitySpawn.subscribe(
    ({ entity }) => {
        if (!isSupportedCrawlerEntity(entity)) return;

        trackedEntities.add(entity);

        system.runTimeout(() => {
            try {
                if (!entity.isValid) return;

                if (entity.typeId === "grv:rc_chibi_hexapod") {
                    // Lift Chibi Hexapod cleanly to its scaled hoverHeight above spawn surface and settle all 6 IK legs!
                    const s = setEntityScale(entity, getEntityScale(entity));
                    const m = resolveCrawlerMetrics(s, IK_CONFIG.SPEED, entity);
                    const loc = entity.location;
                    const hoverY = m.floorStandoff - m.thoraxOffsetY;
                    entity.teleport(
                        { x: loc.x, y: loc.y + hoverY, z: loc.z },
                        { dimension: entity.dimension, rotation: entity.getRotation() }
                    );
                    requestIKSettle(entity, 18, "WALK");
                } else {
                    requestIKSettle(entity, 14, "WALK");
                    startDemoRoute(entity, () => requestIKSettle(entity, 18, "WALK"));
                }
            } catch (error) {
                console.warn(
                    `[Griever] Spawn init error: ${error}`
                );
            }
        }, 2);
    }
);

system.afterEvents.scriptEventReceive.subscribe((event) => {
    const { id, message, sourceEntity } = event;
    if (!id.startsWith("grv:")) return;

    const args = message.trim() ? message.trim().split(/\s+/) : [];
    const fallbackDim = sourceEntity?.dimension || world.getDimension("overworld");

    if (id === "grv:debug") {
        const sub = (args[0] || "toggle").toLowerCase();
        if (sub === "on" || sub === "laser") {
            setTelemetryEnabled(true, {
                consoleLog: false,
                vanillaParticles: false
            });
            notify(sourceEntity, "§a[GRV] Clean Laser Path-Line, Foot Targets & ActionBar HUD ENABLED.");
        } else if (sub === "bones") {
            const nextBones = !isIKBoneLaserEnabled();
            setIKBoneLaserEnabled(nextBones);
            setTelemetryEnabled(true, { consoleLog: false, vanillaParticles: false });
            notify(sourceEntity, `§a[GRV P6] 3D IK Bone Skeleton Lasers ${nextBones ? "ENABLED" : "DISABLED"}.`);
        } else if (sub === "log") {
            const interval = args[1] ? Number(args[1]) : 20;
            setTelemetryEnabled(true, {
                consoleLog: true,
                intervalTicks: Number.isFinite(interval) ? interval : 20,
                vanillaParticles: false
            });
            notify(sourceEntity, `§a[GRV] Laser Path-Line + Console Log (${interval || 20}t) ENABLED.`);
        } else if (sub === "vanilla") {
            setTelemetryEnabled(true, { consoleLog: false, vanillaParticles: true });
            notify(sourceEntity, "§a[GRV] Telemetry ENABLED (vanilla fallback particles).");
        } else if (sub === "off") {
            setTelemetryEnabled(false);
            notify(sourceEntity, "§e[GRV] Telemetry DISABLED.");
        } else if (sub === "status") {
            const entities = getTestEntities(fallbackDim);
            if (entities.length === 0) {
                notify(
                    sourceEntity,
                    `§e[GRV] No active ${ENTITY_ID}. P1Sched=${isSchedulerActive()} (${activeMovements.size}), P2Sched=${isTerrainSchedulerActive()} (${activeTerrainTasks.size})`
                );
            } else {
                for (const ent of entities) {
                    printEntityStatus(sourceEntity, ent);
                }
            }
        } else {
            const next = !isTelemetryEnabled();
            setTelemetryEnabled(next);
            notify(sourceEntity, `§b[GRV] Telemetry ${next ? "§aENABLED" : "§eDISABLED"}§r.`);
        }
        return;
    }

    if (id === "grv:config") {
        const key = (args[0] || "show").toUpperCase();
        if (key === "SHOW") {
            notify(sourceEntity, `§b[GRV P1] CONFIG:§r ${JSON.stringify(CONFIG)}`);
            return;
        }
        if (key === "RESET") {
            resetConfig();
            notify(sourceEntity, `§a[GRV P1] CONFIG reset to defaults:§r ${JSON.stringify(CONFIG)}`);
            return;
        }
        if (!(key in CONFIG)) {
            notify(sourceEntity, `§c[GRV P1] Unknown config key '${key}'. Valid keys: ${Object.keys(CONFIG).join(", ")}`);
            return;
        }
        const val = Number(args[1]);
        if (!Number.isFinite(val) || val <= 0) {
            notify(sourceEntity, "§c[GRV P1] Config value must be a positive number.");
            return;
        }
        CONFIG[key] = val;
        notify(sourceEntity, `§a[GRV P1] Set CONFIG.${key} = ${val}`);
        return;
    }

    if (id === "grv:tconfig") {
        const key = (args[0] || "show").toUpperCase();
        if (key === "SHOW") {
            notify(sourceEntity, `§b[GRV P2] TERRAIN_CONFIG:§r ${JSON.stringify(TERRAIN_CONFIG)}`);
            return;
        }
        if (key === "RESET") {
            resetTerrainConfig();
            notify(sourceEntity, `§a[GRV P2] TERRAIN_CONFIG reset:§r ${JSON.stringify(TERRAIN_CONFIG)}`);
            return;
        }
        if (!(key in TERRAIN_CONFIG) || Array.isArray(TERRAIN_CONFIG[key])) {
            const scalarKeys = Object.keys(TERRAIN_CONFIG).filter((k) => !Array.isArray(TERRAIN_CONFIG[k]));
            notify(sourceEntity, `§c[GRV P2] Unknown/non-scalar key '${key}'. Valid keys: ${scalarKeys.join(", ")}`);
            return;
        }
        const val = Number(args[1]);
        if (!Number.isFinite(val) || val <= 0) {
            notify(sourceEntity, "§c[GRV P2] Config value must be a positive number.");
            return;
        }
        TERRAIN_CONFIG[key] = val;
        notify(sourceEntity, `§a[GRV P2] Set TERRAIN_CONFIG.${key} = ${val}`);
        return;
    }

    if (id === "grv:scale") {
        const val = Number(args[0]);
        if (!Number.isFinite(val) || val < 0.1 || val > 5.0) {
            notify(
                sourceEntity,
                `§e[GRV] Current SCALE = ${IK_CONFIG.SCALE.toFixed(2)}. Usage: /scriptevent grv:scale <0.1..5.0>`
            );
            return;
        }
        const applied = applyGlobalScaleAndSpeed(val, IK_CONFIG.SPEED);
        const ents = getTestEntities(fallbackDim);
        for (const ent of ents) {
            setEntityScale(ent, applied.scale);
            requestIKSettle(ent, 14, getActiveModeName(ent));
        }
        notify(
            sourceEntity,
            `§a[GRV] Live SCALE updated to ${applied.scale.toFixed(2)} (${ents.length} entities synced)`
        );
        return;
    }

    if (id === "grv:speed") {
        const val = Number(args[0]);
        if (!Number.isFinite(val) || val < 0.1 || val > 50.0) {
            notify(
                sourceEntity,
                `§e[GRV] Current SPEED = ${IK_CONFIG.SPEED.toFixed(2)}. Usage: /scriptevent grv:speed <0.1..50.0>`
            );
            return;
        }
        const applied = applyGlobalScaleAndSpeed(IK_CONFIG.SCALE, val);
        notify(
            sourceEntity,
            `§a[GRV] Live SPEED updated to ${applied.speed.toFixed(2)}`
        );
        return;
    }

    const entities = getTestEntities(fallbackDim);
    if (entities.length === 0) {
        notify(sourceEntity, `§c[GRV] No '${ENTITY_ID}' found. Summon one first: /summon ${ENTITY_ID}`);
        return;
    }

    if (id === "grv:move") {
        for (const ent of entities) {
            stopP3AttachLoop(ent);
            stopTerrainFollow(ent);
        }

        if ((args[0] || "").toLowerCase() === "here" && sourceEntity?.isValid) {
            const loc = sourceEntity.location;
            const target = { x: loc.x, y: loc.y + 1.2, z: loc.z };
            for (const ent of entities) {
                setTarget(ent, target);
            }
            notify(
                sourceEntity,
                `§b[GRV P1] Moving ${entities.length} entity(s) to (${target.x.toFixed(2)}, ${target.y.toFixed(2)}, ${target.z.toFixed(2)})`
            );
            return;
        }

        if (args.length < 3) {
            notify(sourceEntity, "§e[GRV P1] Usage: /scriptevent grv:move <x|~dx> <y|~dy> <z|~dz> OR /scriptevent grv:move here");
            return;
        }

        for (const ent of entities) {
            const pos = ent.location;
            const tx = parseCoord(args[0], pos.x);
            const ty = parseCoord(args[1], pos.y);
            const tz = parseCoord(args[2], pos.z);
            if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) {
                notify(sourceEntity, "§c[GRV P1] Invalid coordinates.");
                return;
            }
            setTarget(ent, { x: tx, y: ty, z: tz }, () =>
                notify(sourceEntity, `§a[GRV P1] Arrived at (${tx.toFixed(2)}, ${ty.toFixed(2)}, ${tz.toFixed(2)})`)
            );
            notify(
                sourceEntity,
                `§b[GRV P1] Target set -> (${tx.toFixed(2)}, ${ty.toFixed(2)}, ${tz.toFixed(2)})`
            );
        }
        return;
    }

    if (id === "grv:terrain") {
        for (const ent of entities) {
            stopP3AttachLoop(ent);
        }
        const sub = (args[0] || "").toLowerCase();

        if (sub === "stop") {
            for (const ent of entities) {
                setGrieverManualOverride(ent, false);
                stopTerrainFollow(ent);
            }
            notify(sourceEntity, "§a[GRV P2] Terrain following stopped.");
            return;
        }

        if (sub === "follow") {
            if (!sourceEntity?.isValid) {
                notify(sourceEntity, "§c[GRV P2] Run 'grv:terrain follow' as a player.");
                return;
            }
            const standoff = args[1] ? Number(args[1]) : 2.8;
            for (const ent of entities) {
                setGrieverManualOverride(ent, true);
                followEntityTerrain(ent, sourceEntity, {
                    standoffDistance: Number.isFinite(standoff) ? standoff : 2.8
                });
            }
            notify(sourceEntity, `§a[GRV P2] Following player across terrain (standoff=${standoff || 2.8}m).`);
            return;
        }

        if (sub === "here" && sourceEntity?.isValid) {
            const loc = sourceEntity.location;
            for (const ent of entities) {
                setGrieverManualOverride(ent, true);
                setTerrainTarget(
                    ent,
                    { x: loc.x, y: loc.y, z: loc.z },
                    {
                        onArrive: () => notify(sourceEntity, "§a[GRV P2/4] Reached target!"),
                        onBlocked: (reason) => notify(sourceEntity, `§e[GRV P2/4] Halted by obstacle: ${reason}`)
                    }
                );
            }
            notify(
                sourceEntity,
                `§b[GRV P2/4] Navigating toward (${loc.x.toFixed(1)}, ${loc.y.toFixed(1)}, ${loc.z.toFixed(1)})`
            );
            return;
        }

        if (sub === "look" && sourceEntity?.isValid) {
            const hit = sourceEntity.getBlockFromViewDirection({
                maxDistance: 48,
                includePassableBlocks: false,
                includeLiquidBlocks: false
            });
            if (!hit?.block) {
                notify(sourceEntity, "§c[GRV P5] Look at any Floor, Wall, Ceiling, or Underwater block within 48m.");
                return;
            }
            const bx = hit.block.location.x;
            const by = hit.block.location.y;
            const bz = hit.block.location.z;
            const goal = {
                x: bx + 0.5,
                y: hit.face === "Down" ? by : by + 1.0,
                z: bz + 0.5,
                face: hit.face,
                blockY: by
            };
            for (const ent of entities) {
                setGrieverManualOverride(ent, true);
                setTerrainTarget(ent, goal, {
                    onArrive: () =>
                        notify(
                            sourceEntity,
                            `§a[GRV P5] Arrived at ${hit.face} target (${goal.x.toFixed(1)}, ${by}, ${goal.z.toFixed(1)}) [Mode: ${getActiveModeName(ent)}]`
                        ),
                    onBlocked: (reason) => notify(sourceEntity, `§e[GRV P5] Halted by obstacle: ${reason}`)
                });
            }
            notify(
                sourceEntity,
                `§b[GRV P5] Navigating to ${hit.face} block (${goal.x.toFixed(1)}, ${by}, ${goal.z.toFixed(1)}) [Gait: ${getBaseGait(entities[0])}]`
            );
            return;
        }

        if (args.length >= 2) {
            for (const ent of entities) {
                const pos = ent.location;
                const tx = parseCoord(args[0], pos.x);
                const ty = args.length >= 3 ? parseCoord(args[1], pos.y) : null;
                const tz = parseCoord(args.length >= 3 ? args[2] : args[1], pos.z);
                if (!Number.isFinite(tx) || !Number.isFinite(tz) || (args.length >= 3 && !Number.isFinite(ty))) {
                    notify(sourceEntity, "§c[GRV P2/4] Invalid coordinates.");
                    return;
                }
                const goal = ty !== null ? { x: tx, y: ty, z: tz } : { x: tx, z: tz };
                setTerrainTarget(
                    ent,
                    goal,
                    {
                        onArrive: () => notify(sourceEntity, `§a[GRV P2/4] Arrived at (${tx.toFixed(1)}, ${tz.toFixed(1)})`),
                        onBlocked: (reason) => notify(sourceEntity, `§e[GRV P2/4] Halted by obstacle: ${reason}`)
                    }
                );
                notify(sourceEntity, `§b[GRV P2/4] Target set -> (${tx.toFixed(1)}, ${ty !== null ? ty.toFixed(1) + ", " : ""}${tz.toFixed(1)})`);
            }
            return;
        }

        notify(
            sourceEntity,
            "§e[GRV P2] Usage: /scriptevent grv:terrain <here|look|follow|stop> OR /scriptevent grv:terrain <x|~dx> <z|~dz>"
        );
        return;
    }

    if (id === "grv:test") {
        const mode = (args[0] || "demo").toLowerCase();
        for (const ent of entities) {
            stopP3AttachLoop(ent);
            runProtocolTest(sourceEntity, ent, mode);
        }
        return;
    }

    if (id === "grv:p2") {
        const mode = (args[0] || "demo").toLowerCase();
        for (const ent of entities) {
            stopP3AttachLoop(ent);
            runP2Test(sourceEntity, ent, mode);
        }
        return;
    }

    if (id === "grv:sconfig") {
        const key = (args[0] || "show").toUpperCase();
        if (key === "SHOW") {
            notify(sourceEntity, `§b[GRV P3] SURFACE_CONFIG:§r ${JSON.stringify(SURFACE_CONFIG)}`);
            return;
        }
        if (key === "RESET") {
            resetSurfaceConfig();
            notify(sourceEntity, `§a[GRV P3] SURFACE_CONFIG reset:§r ${JSON.stringify(SURFACE_CONFIG)}`);
            return;
        }
        if (!(key in SURFACE_CONFIG)) {
            notify(sourceEntity, `§c[GRV P3] Unknown key '${key}'. Valid keys: ${Object.keys(SURFACE_CONFIG).join(", ")}`);
            return;
        }
        const val = Number(args[1]);
        if (!Number.isFinite(val) || val <= 0) {
            notify(sourceEntity, "§c[GRV P3] Config value must be a positive number.");
            return;
        }
        SURFACE_CONFIG[key] = val;
        notify(sourceEntity, `§a[GRV P3] Set SURFACE_CONFIG.${key} = ${val}`);
        return;
    }

    if (id === "grv:mode" || id === "grv:p5") {
        const sub = (args[0] || "status").toLowerCase();
        if (sub === "status" || sub === "show") {
            for (const ent of entities) {
                notify(
                    sourceEntity,
                    `§b[GRV P5 Mode]§r BaseGait=§e${getBaseGait(ent)}§r | ActiveMode=§a${getActiveModeName(ent)}§r | Profiles: ${Object.keys(LOCOMOTION_MODES).join(", ")}`
                );
            }
            return;
        }
        if (sub === "walk" || sub === "sprint" || sub === "crawl" || sub === "prowl") {
            const gait = sub === "prowl" ? "CRAWL" : sub.toUpperCase();
            for (const ent of entities) {
                setBaseGait(ent, gait);
            }
            const prof = LOCOMOTION_MODES[gait];
            notify(
                sourceEntity,
                `§a[GRV P5] Base Gait -> ${gait}§r (maxSpeed=${prof.maxSpeed}, hover=${prof.hoverHeight}m, prowlLock=${prof.prowlLockTarget})`
            );
            return;
        }
        notify(
            sourceEntity,
            "§e[GRV P5] Usage: /scriptevent grv:mode <walk|sprint|crawl|status> (CLIMB, LATERAL_WALL, CEILING_CRAWL, & SWIM trigger automatically via 'grv:terrain look' or 'grv:terrain follow'!)"
        );
        return;
    }

    if (id === "grv:ik" || id === "grv:p6") {
        const sub = (args[0] || "status").toLowerCase();
        if (sub === "on" || sub === "off") {
            const en = sub === "on";
            setIKEnabled(en);
            if (en) {
                for (const ent of entities) requestIKSettle(ent, 16, getActiveModeName(ent));
            }
            notify(sourceEntity, `§a[GRV P6] Procedural Hexapod IK ${en ? "ENABLED" : "DISABLED"}.`);
            return;
        }
        if (sub === "bones") {
            const nextBones = !isIKBoneLaserEnabled();
            setIKBoneLaserEnabled(nextBones);
            setTelemetryEnabled(true, { consoleLog: false, vanillaParticles: false });
            notify(sourceEntity, `§a[GRV P6] 3D IK Bone Skeleton Lasers ${nextBones ? "ENABLED" : "DISABLED"}.`);
            return;
        }
        if (sub === "snap" || sub === "settle") {
            for (const ent of entities) {
                requestIKSettle(ent, 18, getActiveModeName(ent));
            }
            notify(sourceEntity, "§a[GRV P6] Re-planting all 6 hexapod legs onto surrounding blocks...");
            return;
        }
        if (sub === "status" || sub === "show") {
            for (const ent of entities) {
                const st = getEntityIKSnapshot(ent.id);
                if (!st) {
                    requestIKSettle(ent, 12, getActiveModeName(ent));
                    notify(sourceEntity, `§b[GRV P6]§r IK Active=${isIKEnabled()} (initializing stance...)`);
                    continue;
                }
                const summary = st.legs
                    .map(
                        (l) =>
                            `${l.leg.id.toUpperCase()}[${l.swinging ? "SWG" : l.grounded ? "PLT" : "AIR"}](yw=${l.solved?.hipYawDeg?.toFixed(0) ?? 0}°,a=${l.solved?.femurDeg?.toFixed(0) ?? 0}°,b=${l.solved?.tibiaDeg?.toFixed(0) ?? 0}°)`
                    )
                    .join(" | ");
                notify(
                    sourceEntity,
                    `§b[GRV P6 Hexapod IK]§r Enabled=${isIKEnabled()} | BoneLasers=${isIKBoneLaserEnabled()} | Mode=${st.lastModeId}\n` +
                    `  Chassis Stab: Y=${st.stab.bodyYPx.toFixed(2)}px, Pitch=${st.stab.bodyPitchDeg.toFixed(1)}°, Roll=${st.stab.bodyRollDeg.toFixed(1)}°\n` +
                    `  Legs: ${summary}`
                );
            }
            return;
        }
        notify(
            sourceEntity,
            "§e[GRV P6] Usage: /scriptevent grv:ik <status|snap|bones|on|off>"
        );
        return;
    }

    if (id === "grv:p3") {
        const mode = (args[0] || "inspect").toLowerCase();
        for (const ent of entities) {
            const pos = ent.location;
            const fwd = getForwardHorizontalDir(sourceEntity, ent);

            if (mode === "inspect" || mode === "status") {
                const scan = scanSurfaces360(ent.dimension, pos, fwd, "ANY_NEAREST");
                const act = scan.activeSurface;
                notify(
                    sourceEntity,
                    `§b[GRV P3 360° Scan]§r Active=§e${act.kind} (${act.tiltDeg.toFixed(1)}°)§r N=(${act.normal.x.toFixed(2)}, ${act.normal.y.toFixed(2)}, ${act.normal.z.toFixed(2)})\n` +
                    `  Floor: ${scan.floor.found ? `${scan.floor.kind} (${scan.floor.tiltDeg.toFixed(1)}°, d=${scan.floor.distance.toFixed(2)}m)` : "NONE"}\n` +
                    `  Wall : ${scan.wall.found ? `WALL (d=${scan.wall.distance.toFixed(2)}m, N=${scan.wall.normal.x.toFixed(2)},${scan.wall.normal.z.toFixed(2)})` : "NONE"}\n` +
                    `  Ceil : ${scan.ceiling.found ? `CEILING (d=${scan.ceiling.distance.toFixed(2)}m)` : "NONE"}`
                );
                continue;
            }

            if (mode === "reset") {
                stopP3AttachLoop(ent);
                stopTerrainFollow(ent);
                resetEntityOrientation(ent);
                notify(sourceEntity, "§a[GRV P3] Orientation reset to upright (0°, 0°).");
                continue;
            }

            if (mode === "look" && sourceEntity?.isValid) {
                const hit = sourceEntity.getBlockFromViewDirection({
                    maxDistance: 40,
                    includePassableBlocks: false
                });
                if (!hit?.block) {
                    notify(sourceEntity, "§c[GRV P3] Aim at any Floor, Wall, or Ceiling block within 40m.");
                    return;
                }
                const n = FACE_TO_NORMAL[hit.face] || { x: 0, y: 1, z: 0 };
                const fl = hit.faceLocation || { x: 0.5, y: 0.5, z: 0.5 };
                const contact = {
                    x: hit.block.location.x + fl.x,
                    y: hit.block.location.y + fl.y,
                    z: hit.block.location.z + fl.z
                };
                // Offset entity so its 0.8x0.8 body hovers ~0.55m outside the struck face
                const wallOff = TERRAIN_CONFIG.WALL_STANDOFF || 1.50;
                const attachPos = {
                    x: contact.x + n.x * wallOff,
                    y:
                        contact.y +
                        n.y * (n.y < 0 ? TERRAIN_CONFIG.ENTITY_HEIGHT + 0.68 : TERRAIN_CONFIG.HOVER_HEIGHT) -
                        (Math.abs(n.y) < 0.2 ? TERRAIN_CONFIG.ENTITY_HEIGHT * 0.5 : 0),
                    z: contact.z + n.z * wallOff
                };
                const travelHint =
                    Math.abs(n.y) < 0.3
                        ? { x: 0, y: 1, z: 0 }
                        : fwd;
                notify(
                    sourceEntity,
                    `§b[GRV P3] Attaching to ${hit.face} face -> Normal (${n.x}, ${n.y}, ${n.z})`
                );
                startP3SurfaceAttach(sourceEntity, ent, attachPos, n, travelHint, `${hit.face} Surface`);
                continue;
            }

            if (mode === "02" || mode === "wall") {
                const hit = ent.dimension.getBlockFromRay(
                    { x: pos.x, y: pos.y + 0.4, z: pos.z },
                    { x: fwd.x, y: 0, z: fwd.z },
                    { maxDistance: 12, includePassableBlocks: false, includeLiquidBlocks: false }
                );
                if (!hit?.block) {
                    notify(sourceEntity, "§c[GRV P3] No wall found within 12m along your view direction.");
                    return;
                }
                const n = FACE_TO_NORMAL[hit.face] || { x: -fwd.x, y: 0, z: -fwd.z };
                const fl = hit.faceLocation || { x: 0.5, y: 0.5, z: 0.5 };
                const wallOff = TERRAIN_CONFIG.WALL_STANDOFF || 1.50;
                const attachPos = {
                    x: hit.block.location.x + fl.x + n.x * wallOff,
                    y: hit.block.location.y + fl.y - TERRAIN_CONFIG.ENTITY_HEIGHT * 0.5,
                    z: hit.block.location.z + fl.z + n.z * wallOff
                };
                notify(sourceEntity, "§b[GRV P3] Attaching 90° to Wall surface...");
                startP3SurfaceAttach(sourceEntity, ent, attachPos, n, { x: 0, y: 1, z: 0 }, "Wall");
                continue;
            }

            if (mode === "03" || mode === "ceiling") {
                const hit = ent.dimension.getBlockFromRay(
                    { x: pos.x, y: pos.y + 0.5, z: pos.z },
                    { x: 0, y: 1, z: 0 },
                    { maxDistance: 16, includePassableBlocks: false, includeLiquidBlocks: false }
                );
                if (!hit?.block) {
                    notify(sourceEntity, "§c[GRV P3] No overhead ceiling found within 16m above entity.");
                    return;
                }
                const ceilBottomY = hit.block.location.y;
                const attachPos = {
                    x: pos.x,
                    y: ceilBottomY - (TERRAIN_CONFIG.ENTITY_HEIGHT + 0.68),
                    z: pos.z
                };
                notify(sourceEntity, "§b[GRV P3] Attaching 180° upside-down to Ceiling...");
                startP3SurfaceAttach(
                    sourceEntity,
                    ent,
                    attachPos,
                    { x: 0, y: -1, z: 0 },
                    fwd,
                    "Ceiling"
                );
                continue;
            }

            notify(
                sourceEntity,
                "§e[GRV P3] Usage: /scriptevent grv:p3 <inspect|look|wall|ceiling|reset>"
            );
        }
    }
});
