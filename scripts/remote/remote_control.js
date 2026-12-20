import {
    world,
    system,
    InputPermissionCategory,
    InputButton,
    ButtonState
} from "@minecraft/server";
import { IK_CONFIG } from "../ik/ik_config.js";
import {
    getEntityScale,
    isSupportedCrawlerEntity,
    resolveCrawlerMetrics
} from "../core/crawler_metrics.js";
import { stopTerrainFollow } from "../terrain/follower.js";
import { setDriveState, stop } from "../locomotion/target.js";
import { senseSurfaceManifold } from "../surface/manifold_sensor.js";
import { scanSurfaces360 } from "../surface/detector.js";
import { updateEntityOrientation } from "../surface/orientation.js";
import { updateEntityProceduralIK, requestIKSettle } from "../ik/gait_controller.js";
import { createBlockCache } from "../terrain/probes.js";
import { normalize } from "../locomotion/vector.js";

const DEG2RAD = Math.PI / 180;

const activeSessions = new Map();
let loopHandle = null;

function cross(a, b) {
    return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x
    };
}

function dot(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function wrapDeg(a) {
    let d = a;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
}

/**
 * Minimal-arc parallel transport of vector `v` from normal `nFrom` onto `nTo`'s tangent plane.
 */
function parallelTransportVector(v, nFrom, nTo) {
    const u1 = normalize(nFrom);
    const u2 = normalize(nTo);
    const c = dot(u1, u2);
    let out = v;
    if (c > -0.995) {
        const k = dot(u2, v) / (1.0 + c);
        out = {
            x: v.x - k * (u1.x + u2.x),
            y: v.y - k * (u1.y + u2.y),
            z: v.z - k * (u1.z + u2.z)
        };
    }
    const d = dot(out, u2);
    return normalize({
        x: out.x - u2.x * d,
        y: out.y - u2.y * d,
        z: out.z - u2.z * d
    });
}

/**
 * Option A: Full 3D Camera-Relative Tangent Projection (Gimbal-Lock-Free & Non-Inverted on Ceilings).
 * Projects screen-forward (`camFwd + 0.72 * camUp`) and screen-right (`camRight`) onto surface normal `U`.
 */
function computeCameraRelativeSurfaceMove(viewDir, playerYawDeg, U, fwdIn, strafeIn) {
    const camFwd = normalize(viewDir);
    const yawRad = playerYawDeg * DEG2RAD;
    // Screen-right in Minecraft world coordinates (+X East, +Y Up, +Z South)
    const camRight = {
        x: -Math.cos(yawRad),
        y: 0,
        z: -Math.sin(yawRad)
    };
    // Screen-up = camRight x camFwd
    const camUp = normalize(cross(camRight, camFwd));

    // Boost screen-up weight when facing into a vertical wall so 3rd-person downward camera tilt
    // (common on tiny 0.2 crawlers!) still climbs UP up to +52° pitch, while >55° pitch climbs DOWN.
    const facingIntoWall = Math.abs(U.y) < 0.65 && dot(camFwd, U) < -0.18;
    const upWeight = facingIntoWall ? 1.28 : 0.72;

    const aim3D = {
        x: camFwd.x + camUp.x * upWeight,
        y: camFwd.y + camUp.y * upWeight,
        z: camFwd.z + camUp.z * upWeight
    };

    const aimDotU = dot(aim3D, U);
    let surfFwd = {
        x: aim3D.x - U.x * aimDotU,
        y: aim3D.y - U.y * aimDotU,
        z: aim3D.z - U.z * aimDotU
    };
    const fwdLen = Math.hypot(surfFwd.x, surfFwd.y, surfFwd.z);
    if (fwdLen < 0.05) {
        const upDotU = dot(camUp, U);
        surfFwd = normalize({
            x: camUp.x - U.x * upDotU,
            y: camUp.y - U.y * upDotU,
            z: camUp.z - U.z * upDotU
        });
    } else {
        surfFwd = {
            x: surfFwd.x / fwdLen,
            y: surfFwd.y / fwdLen,
            z: surfFwd.z / fwdLen
        };
    }

    // Project camRight directly onto U's tangent plane and orthogonalize against surfFwd
    // (guarantees A/D are NEVER inverted when hanging upside-down on a ceiling!)
    const rDotU = dot(camRight, U);
    let rawRight = {
        x: camRight.x - U.x * rDotU,
        y: camRight.y - U.y * rDotU,
        z: camRight.z - U.z * rDotU
    };
    const rDotF = dot(rawRight, surfFwd);
    rawRight = {
        x: rawRight.x - surfFwd.x * rDotF,
        y: rawRight.y - surfFwd.y * rDotF,
        z: rawRight.z - surfFwd.z * rDotF
    };
    let surfRight = normalize(rawRight);
    if (Math.hypot(surfRight.x, surfRight.y, surfRight.z) < 0.05) {
        surfRight = normalize(cross(surfFwd, U));
    }

    // Bedrock inputInfo.getMovementVector(): y > 0 = W (forward), x > 0 = A (left), x < 0 = D (right)
    return normalize({
        x: surfFwd.x * fwdIn - surfRight.x * strafeIn,
        y: surfFwd.y * fwdIn - surfRight.y * strafeIn,
        z: surfFwd.z * fwdIn - surfRight.z * strafeIn
    });
}

/**
 * Prevents 3rd-person boom camera from clipping inside solid blocks in tunnels, corners, or low ceilings.
 */
function resolveOcclusionSafeCameraPos(dim, thoraxCenter, idealCam, scale) {
    const dx = idealCam.x - thoraxCenter.x;
    const dy = idealCam.y - thoraxCenter.y;
    const dz = idealCam.z - thoraxCenter.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.05) return idealCam;

    const dir = { x: dx / dist, y: dy / dist, z: dz / dist };
    try {
        const hit = dim.getBlockFromRay(thoraxCenter, dir, {
            maxDistance: dist,
            includePassableBlocks: false,
            includeLiquidBlocks: false
        });
        if (hit?.block) {
            const b = hit.block.location;
            const fl = hit.faceLocation || { x: 0.5, y: 0.5, z: 0.5 };
            const hx = b.x + fl.x;
            const hy = b.y + fl.y;
            const hz = b.z + fl.z;
            const hitDist = Math.hypot(
                hx - thoraxCenter.x,
                hy - thoraxCenter.y,
                hz - thoraxCenter.z
            );
            const safeDist = Math.max(0.30 * scale, hitDist - 0.24);
            return {
                x: thoraxCenter.x + dir.x * safeDist,
                y: thoraxCenter.y + dir.y * safeDist,
                z: thoraxCenter.z + dir.z * safeDist
            };
        }
    } catch {
        // Ignore raycast errors
    }
    return idealCam;
}

function getIKModeForSurface(normal, moveDir) {
    if (normal.y > 0.55) return "WALK";
    if (normal.y < -0.55) return "CEILING_CRAWL";
    const horizComp = Math.hypot(moveDir.x, moveDir.z);
    return horizComp > Math.abs(moveDir.y) * 1.15 ? "LATERAL_WALL" : "CLIMB";
}

function setPlayerMovementLocked(player, locked) {
    try {
        player.inputPermissions.setPermissionCategory(
            InputPermissionCategory.Movement,
            !locked
        );
    } catch {
        // Ignore
    }
}

export function stopRemoteControl(player, silent = false) {
    if (!player) return;
    const session = activeSessions.get(player.id);
    if (!session) return;

    activeSessions.delete(player.id);
    setPlayerMovementLocked(player, false);

    try {
        player.camera.clear();
    } catch {
        // Ignore
    }

    if (session.entity && session.entity.isValid) {
        stopTerrainFollow(session.entity);
        stop(session.entity);
        requestIKSettle(session.entity, 10, "WALK");
    }

    if (!silent) {
        try {
            player.onScreenDisplay.setActionBar("§7[RC] Disconnected from Mech Crawler");
        } catch {
            // Ignore
        }
    }

    if (activeSessions.size === 0 && loopHandle !== null) {
        system.clearRun(loopHandle);
        loopHandle = null;
    }
}

export function startRemoteControl(player, entity) {
    if (!player || !entity || !entity.isValid) return;

    const existing = activeSessions.get(player.id);
    if (existing) {
        const sameEntity = existing.entity?.id === entity.id;
        stopRemoteControl(player, true);
        if (sameEntity) {
            player.onScreenDisplay.setActionBar("§7[RC] Disconnected from Mech Crawler");
            return;
        }
    }

    stopTerrainFollow(entity);
    setPlayerMovementLocked(player, true);

    // Initialize surface normal from current 360° scan so attaching to an already-climbing spider preserves its wall/ceiling grip!
    const initScan = scanSurfaces360(
        entity.dimension,
        entity.location,
        { x: 0, z: 1 },
        "ANY_NEAREST"
    );
    const initNormal =
        initScan?.activeSurface?.found && initScan.activeSurface.normal
            ? initScan.activeSurface.normal
            : { x: 0, y: 1, z: 0 };

    activeSessions.set(player.id, {
        player,
        entity,
        surfaceNormal: initNormal,
        camNormal: initNormal,
        lastTravelDir: { x: 0, y: 0, z: 1 },
        transportLatch: null,
        isCornerOrbit: false,
        airborneTicks: 0,
        lastGroundedLegs: 6,
        sneakCooldown: 8
    });

    try {
        player.onScreenDisplay.setActionBar(
            "§b[RC] Connected! §fLook + WASD: Crawl 3D | Sneak: Exit"
        );
    } catch {
        // Ignore
    }

    ensureRemoteLoop();
}

function updateRemoteSession(session, tick) {
    const { player, entity } = session;
    if (!player || !player.isValid || !entity || !entity.isValid) {
        stopRemoteControl(player, true);
        return;
    }

    // 1. Exit on Sneak (reads raw InputButton.Sneak even while Movement permission is locked)
    let sneakPressed = Boolean(player.isSneaking);
    try {
        if (player.inputInfo.getButtonState(InputButton.Sneak) === ButtonState.Pressed) {
            sneakPressed = true;
        }
    } catch {
        // Ignore
    }

    if (session.sneakCooldown > 0) {
        session.sneakCooldown--;
    } else if (sneakPressed) {
        stopRemoteControl(player);
        return;
    }

    stopTerrainFollow(entity);

    const dim = entity.dimension;
    const cache = createBlockCache(dim);
    const loc = entity.location;
    const vel = entity.getVelocity();
    const viewDir = player.getViewDirection();
    const playerRot = player.getRotation();

    // 2. Dynamic Per-Entity Scale & Metrics
    const scale = getEntityScale(entity);
    const metrics = resolveCrawlerMetrics(scale, IK_CONFIG.SPEED, entity);
    const C = metrics.entityToThorax(loc);

    // 3. Read WASD Input
    let moveVec = { x: 0, y: 0 };
    try {
        moveVec = player.inputInfo.getMovementVector() || { x: 0, y: 0 };
    } catch {
        moveVec = { x: 0, y: 0 };
    }
    const fwdIn = moveVec.y || 0;
    const strafeIn = moveVec.x || 0;
    const inputMag = Math.min(1.0, Math.hypot(fwdIn, strafeIn));
    const hasInput = inputMag > 0.08;

    // 4. Resolve Desired Move Direction (Option A Camera-Relative + Continuous Parallel-Transport Latch)
    // Holding the same WASD key without turning the camera parallel-transports travel smoothly across
    // 360° loops (Floor -> Wall -> Roof -> Down Cliff Wall, or around all 4 sides of a pillar `ddddR -> T`)!
    // Turning the camera or changing WASD keys on a flat surface immediately re-steers to camera view.
    let moveDir = { x: 0, y: 0, z: 0 };
    if (hasInput) {
        const camMoveDir = computeCameraRelativeSurfaceMove(
            viewDir,
            playerRot.y,
            session.surfaceNormal,
            fwdIn,
            strafeIn
        );

        let shouldRefreshFromCamera = !session.transportLatch;
        if (session.transportLatch) {
            const latch = session.transportLatch;
            const inDot =
                (fwdIn * latch.refFwd + strafeIn * latch.refStrafe) /
                Math.max(0.01, inputMag * latch.refMag);
            const yawDiff = Math.abs(wrapDeg(playerRot.y - latch.refYaw));
            const pitchDiff = Math.abs(playerRot.x - latch.refPitch);

            if (inDot < 0.82) {
                // Player changed WASD key combination -> immediately adopt new camera-relative direction
                shouldRefreshFromCamera = true;
            } else if (!session.isCornerOrbit && (yawDiff > 10 || pitchDiff > 14)) {
                // Player moved mouse while on a surface -> steer smoothly with camera
                shouldRefreshFromCamera = true;
            } else if (session.isCornerOrbit && (yawDiff > 38 || pitchDiff > 42)) {
                // Large deliberate camera turn even mid-corner
                shouldRefreshFromCamera = true;
            }
        }

        if (shouldRefreshFromCamera) {
            session.transportLatch = {
                dir: camMoveDir,
                normal: session.surfaceNormal,
                refFwd: fwdIn,
                refStrafe: strafeIn,
                refMag: inputMag,
                refYaw: playerRot.y,
                refPitch: playerRot.x,
                crossedCorner: false
            };
            moveDir = camMoveDir;
        } else {
            // If we haven't crossed a corner yet, track live small mouse adjustments 1:1
            if (!session.transportLatch.crossedCorner && !session.isCornerOrbit) {
                session.transportLatch.dir = camMoveDir;
                session.transportLatch.normal = session.surfaceNormal;
                moveDir = camMoveDir;
            } else {
                session.transportLatch.dir = parallelTransportVector(
                    session.transportLatch.dir,
                    session.transportLatch.normal,
                    session.surfaceNormal
                );
                session.transportLatch.normal = session.surfaceNormal;
                moveDir = session.transportLatch.dir;
            }
        }
    } else {
        session.transportLatch = null;
    }

    // 5. Sense 3D Surface Manifold (Inner Whiskers + Voxel Closest-Point SDF) around Thorax Center C
    const baseMode = getIKModeForSurface(session.surfaceNormal, moveDir);
    const driveSpeed = metrics.driveSpeedForMode(baseMode) * (hasInput ? inputMag : 0);

    const manifold = senseSurfaceManifold(
        dim,
        cache,
        C,
        session.surfaceNormal,
        moveDir,
        hasInput,
        Math.max(0.08, driveSpeed),
        metrics
    );

    session.isCornerOrbit = Boolean(manifold.isCornerOrbit);

    // Parallel-transport latched travel vector whenever the surface normal rotates across an inner/outer edge!
    if (manifold.hasContact) {
        const prevN = session.surfaceNormal;
        const nextN = manifold.committedNormal;
        if (hasInput && session.transportLatch && dot(prevN, nextN) < 0.992) {
            session.transportLatch.dir = parallelTransportVector(
                session.transportLatch.dir,
                prevN,
                nextN
            );
            session.transportLatch.normal = nextN;
            session.transportLatch.crossedCorner = true;
        }
        session.airborneTicks = 0;
        session.surfaceNormal = nextN;
    } else {
        session.airborneTicks++;
    }

    const isAirborne = !manifold.hasContact && session.airborneTicks >= 3;

    if (isAirborne) {
        session.surfaceNormal = { x: 0, y: 1, z: 0 };
        session.transportLatch = null;
        session.isCornerOrbit = false;

        const yawRad = playerRot.y * DEG2RAD;
        const flatFwd = { x: -Math.sin(yawRad), y: 0, z: Math.cos(yawRad) };
        const flatRight = { x: -flatFwd.z, y: 0, z: flatFwd.x };
        const airDir = hasInput
            ? normalize({
                  x: flatFwd.x * fwdIn - flatRight.x * strafeIn,
                  y: 0,
                  z: flatFwd.z * fwdIn - flatRight.z * strafeIn
              })
            : { x: 0, y: 0, z: 0 };
        const airSpeed = metrics.driveSpeedForMode("WALK") * 0.45 * inputMag;

        setDriveState(entity, {
            airborne: true,
            desiredVelocity: {
                x: airDir.x * airSpeed,
                y: vel.y,
                z: airDir.z * airSpeed
            },
            maxSpeed: metrics.driveSpeedForMode("WALK")
        });

        const orient = updateEntityOrientation(
            entity,
            hasInput ? airDir : flatFwd,
            { x: 0, y: 1, z: 0 }
        );
        const ikSnap = updateEntityProceduralIK(entity, {
            pos: loc,
            vel,
            cache,
            orient,
            activeModeId: "WALK",
            scale: metrics.scale,
            speed: metrics.speed,
            needSnapshot: false
        });
        session.lastGroundedLegs = ikSnap?.groundedCount ?? 0;
    } else {
        // Surface-Adhered Driving (or Crisp Idle Hold on Floor / Wall / Ceiling!)
        const activeModeId = getIKModeForSurface(
            manifold.orientNormal,
            manifold.tangentDir
        );
        const maxModeSpd = metrics.driveSpeedForMode(activeModeId);
        const effSpeed = hasInput ? maxModeSpd * inputMag : 0;

        if (hasInput && Math.hypot(manifold.tangentDir.x, manifold.tangentDir.y, manifold.tangentDir.z) > 0.05) {
            session.lastTravelDir = manifold.tangentDir;
        }

        const anchorEntityLoc = metrics.thoraxToEntity(manifold.targetThorax);

        setDriveState(entity, {
            airborne: false,
            idleHold: !hasInput,
            track3D: Boolean(manifold.isCornerOrbit),
            desiredVelocity: {
                x: manifold.tangentDir.x * effSpeed,
                y: manifold.tangentDir.y * effSpeed,
                z: manifold.tangentDir.z * effSpeed
            },
            anchorTarget: anchorEntityLoc,
            adhesionNormal: manifold.orientNormal,
            maxSpeed: maxModeSpd,
            adhesionGain: manifold.isCornerOrbit ? 0.72 : 0.48
        });

        // Smooth terrain slope blending when walking on floor/hills
        let orientNormal = manifold.orientNormal;
        if (manifold.committedNormal.y > 0.65 && manifold.orientNormal.y > 0.65) {
            const floorScan = scanSurfaces360(
                dim,
                loc,
                { x: session.lastTravelDir.x, z: session.lastTravelDir.z },
                "AUTO_GROUND"
            );
            if (floorScan?.activeSurface?.found && floorScan.activeSurface.normal?.y > 0.5) {
                orientNormal = floorScan.activeSurface.normal;
            }
        }

        const orient = updateEntityOrientation(
            entity,
            hasInput ? manifold.tangentDir : { x: 0, y: 0, z: 0 },
            orientNormal
        );
        const ikSnap = updateEntityProceduralIK(entity, {
            pos: loc,
            vel,
            cache,
            orient,
            activeModeId,
            scale: metrics.scale,
            speed: metrics.speed,
            needSnapshot: false
        });
        session.lastGroundedLegs = ikSnap?.groundedCount ?? 6;
    }

    // 7. Occlusion-Safe Scale-Aware 3D Camera Boom
    const camSmooth = 0.16;
    session.camNormal = normalize({
        x: session.camNormal.x + (session.surfaceNormal.x - session.camNormal.x) * camSmooth,
        y: session.camNormal.y + (session.surfaceNormal.y - session.camNormal.y) * camSmooth,
        z: session.camNormal.z + (session.surfaceNormal.z - session.camNormal.z) * camSmooth
    });

    const idealCam = {
        x: C.x + session.camNormal.x * metrics.cameraTop - viewDir.x * metrics.cameraBack,
        y: C.y + session.camNormal.y * metrics.cameraTop - viewDir.y * metrics.cameraBack,
        z: C.z + session.camNormal.z * metrics.cameraTop - viewDir.z * metrics.cameraBack
    };
    const safeCam = resolveOcclusionSafeCameraPos(dim, C, idealCam, metrics.scale);

    try {
        player.camera.setCamera("minecraft:free", {
            location: safeCam,
            rotation: {
                x: clamp(playerRot.x, -89, 89),
                y: playerRot.y
            },
            easeOptions: {
                easeTime: 0.06,
                easeType: "Linear"
            }
        });
    } catch {
        // Ignore camera errors
    }

    // 8. ActionBar HUD Telemetry
    if (tick % 8 === 0) {
        const surfLabel = isAirborne
            ? "§cAIRBORNE"
            : session.surfaceNormal.y > 0.55
            ? "§aFLOOR"
            : session.surfaceNormal.y < -0.55
            ? "§dCEILING"
            : "§eWALL";
        const latchTag = session.transportLatch?.crossedCorner ? " §b[Latch]" : "";
        try {
            player.onScreenDisplay.setActionBar(
                `§b[RC]§r ${surfLabel}${latchTag} §7| Legs: §f${session.lastGroundedLegs}/6 §7| Scale: §f${metrics.scale.toFixed(2)} §7| Sneak: Exit`
            );
        } catch {
            // Ignore
        }
    }
}

function ensureRemoteLoop() {
    if (loopHandle !== null) return;
    let tick = 0;
    loopHandle = system.runInterval(() => {
        tick++;
        for (const session of Array.from(activeSessions.values())) {
            updateRemoteSession(session, tick);
        }
    }, 1);
}

// Interact with any supported Mech Crawler / RC Chibi Hexapod to toggle Remote Control
world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
    const { player, target } = ev;
    if (!player || !isSupportedCrawlerEntity(target)) return;
    startRemoteControl(player, target);
});

// Cleanup on player leave
world.afterEvents.playerLeave.subscribe((ev) => {
    const session = activeSessions.get(ev.playerId);
    if (!session) return;
    activeSessions.delete(ev.playerId);
    if (session.entity && session.entity.isValid) {
        stopTerrainFollow(session.entity);
        stop(session.entity);
    }
    if (activeSessions.size === 0 && loopHandle !== null) {
        system.clearRun(loopHandle);
        loopHandle = null;
    }
});
