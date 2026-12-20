import { TERRAIN_CONFIG } from "./terrain_config.js";

const PASSABLE_NAMES = new Set([
    "air",
    "cave_air",
    "void_air",
    "grass",
    "short_grass",
    "tall_grass",
    "seagrass",
    "tall_seagrass",
    "short_dry_grass",
    "tall_dry_grass",
    "fern",
    "large_fern",
    "deadbush",
    "dead_bush",
    "bush",
    "firefly_bush",
    "sweet_berry_bush",
    "dandelion",
    "poppy",
    "blue_orchid",
    "allium",
    "azure_bluet",
    "red_tulip",
    "orange_tulip",
    "white_tulip",
    "pink_tulip",
    "oxeye_daisy",
    "cornflower",
    "lily_of_the_valley",
    "wither_rose",
    "sunflower",
    "lilac",
    "rose_bush",
    "peony",
    "torchflower",
    "pitcher_plant",
    "pink_petals",
    "wildflowers",
    "leaf_litter",
    "cactus_flower",
    "spore_blossom",
    "yellow_flower",
    "red_flower",
    "double_plant",
    "tallgrass",
    "brown_mushroom",
    "red_mushroom",
    "crimson_fungus",
    "warped_fungus",
    "crimson_roots",
    "warped_roots",
    "hanging_roots",
    "nether_sprouts",
    "kelp",
    "vine",
    "cave_vines",
    "cave_vines_body_with_berries",
    "cave_vines_head_with_berries",
    "weeping_vines",
    "twisting_vines",
    "glow_lichen",
    "sculk_vein",
    "sugar_cane",
    "reeds",
    "bamboo_sapling",
    "wheat",
    "carrots",
    "potatoes",
    "beetroot",
    "melon_stem",
    "pumpkin_stem",
    "torchflower_crop",
    "nether_wart",
    "web",
    "cobweb",
    "fire",
    "soul_fire",
    "torch",
    "soul_torch",
    "redstone_torch",
    "unlit_redstone_torch",
    "underwater_torch",
    "colored_torch_rg",
    "colored_torch_bp",
    "lever",
    "tripwire",
    "trip_wire",
    "tripwire_hook",
    "redstone_wire",
    "rail",
    "golden_rail",
    "detector_rail",
    "activator_rail",
    "structure_void",
    "light_block",
    "light_block_0"
]);

const PASSABLE_SUFFIX_PATTERN =
    /(?:_sapling|_button|_pressure_plate|_carpet|_sign|_hanging_sign|_banner|_torch)$/;

const KNOWN_FULL_SOLID_NAMES = new Set([
    "stone",
    "grass_block",
    "dirt",
    "coarse_dirt",
    "podzol",
    "mycelium",
    "rooted_dirt",
    "clay",
    "sand",
    "red_sand",
    "gravel",
    "sandstone",
    "red_sandstone",
    "smooth_sandstone",
    "cut_sandstone",
    "chiseled_sandstone",
    "cobblestone",
    "mossy_cobblestone",
    "smooth_stone",
    "granite",
    "polished_granite",
    "diorite",
    "polished_diorite",
    "andesite",
    "polished_andesite",
    "deepslate",
    "cobbled_deepslate",
    "polished_deepslate",
    "tuff",
    "calcite",
    "dripstone_block",
    "bedrock",
    "obsidian",
    "crying_obsidian",
    "netherrack",
    "basalt",
    "smooth_basalt",
    "polished_basalt",
    "blackstone",
    "polished_blackstone",
    "end_stone",
    "end_stone_bricks",
    "bricks",
    "stone_bricks",
    "mossy_stone_bricks",
    "cracked_stone_bricks",
    "deepslate_bricks",
    "deepslate_tiles",
    "prismarine",
    "prismarine_bricks",
    "dark_prismarine",
    "quartz_block",
    "smooth_quartz",
    "purpur_block",
    "terracotta",
    "snow",
    "ice",
    "packed_ice",
    "blue_ice",
    "moss_block",
    "iron_block",
    "gold_block",
    "diamond_block",
    "emerald_block",
    "lapis_block",
    "redstone_block",
    "coal_block",
    "copper_block",
    "netherite_block",
    "amethyst_block"
]);

const FULL_CUBE_SUFFIX_PATTERN =
    /(?:_planks|_log|_wood|_stem|_hyphae|_leaves|_ore|_concrete|_concrete_powder|_terracotta|_wool)$/;
const NON_FULL_EXCLUDE_PATTERN =
    /(?:slab|stair|wall|fence|gate|door|pane|bar|layer|path|farmland|mud|soul_sand|honey|powder_snow|carpet|scaffolding)/;

export function isKnownFullSolidCube(typeId) {
    if (!typeId) return false;
    const colon = typeId.indexOf(":");
    const shortName = (colon >= 0 ? typeId.slice(colon + 1) : typeId).toLowerCase();
    if (KNOWN_FULL_SOLID_NAMES.has(shortName)) return true;
    if (
        FULL_CUBE_SUFFIX_PATTERN.test(shortName) &&
        !NON_FULL_EXCLUDE_PATTERN.test(shortName)
    ) {
        return true;
    }
    return false;
}

/**
 * Packs 3D integer coordinates (bx, by, bz) into an exact 52-bit IEEE-754 integer key (zero string allocation!).
 * Covers bx, bz in [-1048576..1048575] (21 bits each) and by in [-512..511] (10 bits).
 */
export function packBlockKey(bx, by, bz) {
    if (
        bx >= -1048576 &&
        bx < 1048576 &&
        bz >= -1048576 &&
        bz < 1048576 &&
        by >= -512 &&
        by < 512
    ) {
        return (
            (bx + 1048576) +
            (bz + 1048576) * 2097152 +
            (by + 512) * 4398046511104
        );
    }
    return `${bx},${by},${bz}`;
}

export function isPassableBlockId(typeId) {
    if (!typeId) return true;
    const colon = typeId.indexOf(":");
    const shortName = (colon >= 0 ? typeId.slice(colon + 1) : typeId).toLowerCase();
    if (shortName === "snow_layer") return false;
    if (PASSABLE_NAMES.has(shortName)) return true;
    if (PASSABLE_SUFFIX_PATTERN.test(shortName)) return true;
    return false;
}

function probeExposedBlockCollisionAndTopY(dimension, bx, by, bz, typeId, blockObj) {
    const shortName = (typeId.includes(":") ? typeId.split(":")[1] : typeId).toLowerCase();

    try {
        const hit = dimension.getBlockFromRay(
            { x: bx + 0.5, y: by + 1.02, z: bz + 0.5 },
            { x: 0, y: -1, z: 0 },
            {
                maxDistance: 1.03,
                includePassableBlocks: false,
                includeLiquidBlocks: false
            }
        );

        if (hit?.block) {
            const hy = hit.block.location.y;
            if (hy < by) {
                return { collidable: false, topY: by };
            }
            if (hy === by && hit.faceLocation) {
                const fy = hit.faceLocation.y;
                const localTop = fy <= 0.02 || fy >= 0.98 ? 1.0 : Math.min(1.0, fy);
                return { collidable: true, topY: by + localTop };
            }
        }
    } catch (e) {}

    if (shortName.includes("slab")) {
        try {
            const half = blockObj?.permutation?.getState?.("minecraft:vertical_half");
            if (half === "bottom") return { collidable: true, topY: by + 0.5 };
        } catch (e) {}
    }

    return { collidable: true, topY: by + 1.0 };
}

function measureBlockBottomY(dimension, bx, by, bz, entry) {
    try {
        const hit = dimension.getBlockFromRay(
            { x: bx + 0.5, y: by - 0.02, z: bz + 0.5 },
            { x: 0, y: 1, z: 0 },
            {
                maxDistance: 1.03,
                includePassableBlocks: false,
                includeLiquidBlocks: false
            }
        );

        if (hit?.block && hit.block.location.y === by && hit.faceLocation) {
            const fy = hit.faceLocation.y;
            const localBottom = fy <= 0.02 || fy >= 0.98 ? 0.0 : Math.max(0.0, fy);
            return by + localBottom;
        }
    } catch (e) {}

    if (entry.typeId.includes("slab")) {
        try {
            const half = entry.block?.permutation?.getState?.("minecraft:vertical_half");
            if (half === "top") return by + 0.5;
        } catch (e) {}
    }

    return by;
}

const AIR_RAW_ENTRY = Object.freeze({
    block: null,
    isAir: true,
    isLiquid: false,
    passableByName: true,
    fullSolidCube: false,
    typeId: "minecraft:air"
});

export function createBlockCache(dimension) {
    const rawMap = new Map();
    const resolvedMap = new Map();
    const bottomMap = new Map();
    const floorBelowMemo = new Map();

    function getRaw(bx, by, bz) {
        const key = packBlockKey(bx, by, bz);
        let raw = rawMap.get(key);
        if (raw !== undefined) return raw;

        raw = AIR_RAW_ENTRY;
        try {
            const b = dimension.getBlock({ x: bx, y: by, z: bz });
            if (b) {
                const isAir = Boolean(b.isAir);
                if (!isAir) {
                    const typeId = b.typeId || "minecraft:air";
                    const isLiquid = Boolean(b.isLiquid);
                    const passableByName = isLiquid || isPassableBlockId(typeId);
                    const fullSolidCube =
                        !passableByName && isKnownFullSolidCube(typeId);
                    raw = {
                        block: b,
                        isAir: false,
                        isLiquid,
                        passableByName,
                        fullSolidCube,
                        typeId
                    };
                }
            }
        } catch (e) {}

        rawMap.set(key, raw);
        return raw;
    }

    return {
        dimension,
        floorBelowMemo,
        getBlock(bx, by, bz) {
            const key = packBlockKey(bx, by, bz);
            let entry = resolvedMap.get(key);
            if (entry !== undefined) return entry;

            const raw = getRaw(bx, by, bz);
            if (raw.passableByName) {
                entry = {
                    block: raw.block,
                    solid: false,
                    liquid: raw.isLiquid,
                    fullCube: false,
                    typeId: raw.typeId,
                    topY: by
                };
                resolvedMap.set(key, entry);
                return entry;
            }

            // O(1) Fast-Path: known 1x1x1 full solid cube OR covered by another non-passable block above
            if (raw.fullSolidCube || !getRaw(bx, by + 1, bz).passableByName) {
                entry = {
                    block: raw.block,
                    solid: true,
                    liquid: false,
                    fullCube: raw.fullSolidCube,
                    typeId: raw.typeId,
                    topY: by + 1.0
                };
                resolvedMap.set(key, entry);
                return entry;
            }

            const probed = probeExposedBlockCollisionAndTopY(
                dimension,
                bx,
                by,
                bz,
                raw.typeId,
                raw.block
            );

            entry = {
                block: raw.block,
                solid: probed.collidable,
                liquid: false,
                fullCube: false,
                typeId: raw.typeId,
                topY: probed.topY
            };

            resolvedMap.set(key, entry);
            return entry;
        },
        getTopY(bx, by, bz, entry) {
            const e = entry || this.getBlock(bx, by, bz);
            return typeof e.topY === "number" ? e.topY : by + 1.0;
        },
        getBottomY(bx, by, bz, entry) {
            const e = entry || this.getBlock(bx, by, bz);
            if (e.fullCube) return by;
            const key = packBlockKey(bx, by, bz);
            let val = bottomMap.get(key);
            if (val !== undefined) return val;
            val = measureBlockBottomY(dimension, bx, by, bz, e);
            bottomMap.set(key, val);
            return val;
        }
    };
}

export function sampleCeilingAbove(cache, x, supportBlockY, z, maxScanBlocks = 6) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const startBy = supportBlockY + 1;
    const endBy = supportBlockY + maxScanBlocks;

    for (let by = startBy; by <= endBy; by++) {
        const entry = cache.getBlock(bx, by, bz);
        if (entry.solid) {
            return cache.getBottomY(bx, by, bz, entry);
        }
    }

    return Infinity;
}

export function sampleColumnFloorAndCeiling(
    cache,
    x,
    refFloorY,
    z,
    maxStepUp = TERRAIN_CONFIG.MAX_STEP_UP,
    maxDrop = TERRAIN_CONFIG.MAX_DROP_DOWN,
    skipCeiling = false
) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const by0 = Math.floor(refFloorY + 0.05);
    const maxTopBy = Math.floor(refFloorY + maxStepUp + 0.5);
    const minBottomBy = Math.floor(refFloorY - maxDrop - 1);

    const startEntry = cache.getBlock(bx, by0, bz);
    let supportBy = null;
    let supportEntry = null;
    let highestWaterTopY = startEntry.liquid ? by0 + 1.0 : -Infinity;

    if (startEntry.solid) {
        let by = by0;
        while (by <= maxTopBy) {
            const above = cache.getBlock(bx, by + 1, bz);
            if (above.liquid && by + 2 > highestWaterTopY) {
                highestWaterTopY = by + 2.0;
            }
            if (!above.solid) {
                supportBy = by;
                supportEntry = cache.getBlock(bx, by, bz);
                break;
            }
            by++;
        }

        if (supportBy === null) {
            return {
                found: false,
                blockedReason: "WALL",
                isWater: false,
                x,
                z,
                surfaceY: refFloorY + maxStepUp,
                ceilingY: refFloorY + maxStepUp,
                deltaY: Infinity,
                blockY: by0
            };
        }
    } else {
        // Also check 1 block above by0 in case stepping into slightly higher water pool
        const upWater = cache.getBlock(bx, by0 + 1, bz);
        if (upWater.liquid) highestWaterTopY = Math.max(highestWaterTopY, by0 + 2.0);

        for (let by = by0 - 1; by >= minBottomBy; by--) {
            const entry = cache.getBlock(bx, by, bz);
            if (entry.liquid && by + 1.0 > highestWaterTopY) {
                highestWaterTopY = by + 1.0;
            }
            if (entry.solid) {
                supportBy = by;
                supportEntry = entry;
                break;
            }
        }

        if (supportBy === null && !Number.isFinite(highestWaterTopY)) {
            return {
                found: false,
                blockedReason: "CLIFF",
                isWater: false,
                x,
                z,
                surfaceY: refFloorY - maxDrop,
                ceilingY: Infinity,
                deltaY: -Infinity,
                blockY: minBottomBy
            };
        }
    }

    const solidSurfaceY =
        supportBy !== null
            ? cache.getTopY(bx, supportBy, bz, supportEntry)
            : -Infinity;

    // P5 Swimming Buoyancy: if water depth >= 0.95m (including deep oceans where supportBy is null),
    // treat waterline (`waterTopY - 0.88`) as buoyant surface so body skims cleanly at `waterTopY - 0.23`!
    const isSwimmableWater =
        Number.isFinite(highestWaterTopY) &&
        (supportBy === null || highestWaterTopY - solidSurfaceY >= 0.95);

    const surfaceY = isSwimmableWater
        ? highestWaterTopY - 0.88
        : solidSurfaceY;
    const effectiveSupportBy = isSwimmableWater
        ? Math.floor(highestWaterTopY - 1)
        : supportBy;
    const deltaY = surfaceY - refFloorY;

    if (deltaY > maxStepUp + 0.20) {
        return {
            found: false,
            blockedReason: "WALL",
            x,
            z,
            surfaceY,
            ceilingY: surfaceY,
            deltaY,
            blockY: supportBy
        };
    }

    if (deltaY < -maxDrop - 0.20) {
        return {
            found: false,
            blockedReason: "CLIFF",
            x,
            z,
            surfaceY,
            ceilingY: Infinity,
            deltaY,
            blockY: supportBy
        };
    }

    if (skipCeiling) {
        return {
            found: true,
            blockedReason: "NONE",
            isWater: isSwimmableWater,
            x,
            z,
            surfaceY,
            ceilingY: Infinity,
            deltaY,
            blockY: effectiveSupportBy
        };
    }

    const ceilingY = sampleCeilingAbove(cache, x, effectiveSupportBy, z, 6);
    const availableGap = ceilingY - surfaceY;

    if (availableGap < TERRAIN_CONFIG.CLEARANCE_HEIGHT) {
        return {
            found: false,
            blockedReason: "WALL",
            isWater: isSwimmableWater,
            x,
            z,
            surfaceY,
            ceilingY,
            deltaY,
            blockY: effectiveSupportBy
        };
    }

    return {
        found: true,
        blockedReason: "NONE",
        isWater: isSwimmableWater,
        x,
        z,
        surfaceY,
        ceilingY,
        deltaY,
        blockY: effectiveSupportBy
    };
}

/**
 * Fast 64-block downward ground finder so even if the entity is high in the air,
 * it always locks onto the real terrain floor below and NEVER invents a mid-air floor.
 */
export function findFloorDirectlyBelow(cache, entityPos, maxSearchDown = 64) {
    const memo = cache.floorBelowMemo;
    const qx = Math.round(entityPos.x * 2);
    const qy = Math.round(entityPos.y * 2);
    const qz = Math.round(entityPos.z * 2);
    const deepBit = maxSearchDown > 12 ? 1 : 0;
    const memoKey = `${qx},${qy},${qz},${deepBit}`;
    if (memo) {
        const hitMemo = memo.get(memoKey);
        if (hitMemo !== undefined) return hitMemo;
    }

    const offsets = [
        [0, 0],
        [0.65, 0],
        [-0.65, 0],
        [0, 0.65],
        [0, -0.65]
    ];
    const foundTops = [];
    const dim = cache.dimension;

    // 1. Per-column fast local cache check (6 blocks down -> 0 C++ raycasts on normal ground!),
    //    falling back to C++ downward raycast ONLY on individual columns overhanging >6m drops
    //    so `foundTops` and its median stay 100.000% identical to 5x 64-block raycasts!
    const originY = entityPos.y + 0.35;
    const localStartBy = Math.floor(originY);
    const localEndBy = localStartBy - Math.min(6, maxSearchDown);
    for (const [ox, oz] of offsets) {
        const px = entityPos.x + ox;
        const pz = entityPos.z + oz;
        const bx = Math.floor(px);
        const bz = Math.floor(pz);

        const originEntry = cache.getBlock(bx, localStartBy, bz);
        if (originEntry.solid && cache.getTopY(bx, localStartBy, bz, originEntry) >= originY) {
            continue;
        }

        let colFound = false;
        for (let by = localStartBy; by >= localEndBy; by--) {
            const entry = by === localStartBy ? originEntry : cache.getBlock(bx, by, bz);
            if (!entry.solid) continue;
            const topY = cache.getTopY(bx, by, bz, entry);
            if (topY <= entityPos.y + 0.45) {
                foundTops.push(topY);
                colFound = true;
                break;
            }
        }

        if (!colFound && maxSearchDown > 6) {
            try {
                const hit = dim.getBlockFromRay(
                    { x: px, y: originY, z: pz },
                    { x: 0, y: -1, z: 0 },
                    {
                        maxDistance: maxSearchDown,
                        includePassableBlocks: false,
                        includeLiquidBlocks: false
                    }
                );
                if (hit?.block) {
                    const by = hit.block.location.y;
                    const fy = hit.faceLocation ? hit.faceLocation.y : 1.0;
                    const localTop = fy <= 0.02 || fy >= 0.98 ? 1.0 : Math.min(1.0, fy);
                    const topY = by + localTop;
                    if (topY <= entityPos.y + 0.45) {
                        foundTops.push(topY);
                    }
                }
            } catch (e) {}
        }
    }

    // 2. Deep block-cache fallback scan only if all 5 columns missed (e.g. raycast started inside solid)
    if (foundTops.length === 0) {
        const startBy = Math.floor(entityPos.y + 0.35);
        const endBy = startBy - Math.min(24, maxSearchDown);
        for (const [ox, oz] of offsets) {
            const bx = Math.floor(entityPos.x + ox);
            const bz = Math.floor(entityPos.z + oz);
            for (let by = startBy; by >= endBy; by--) {
                const entry = cache.getBlock(bx, by, bz);
                if (!entry.solid) continue;
                const above = cache.getBlock(bx, by + 1, bz);
                if (above.solid && by + 1 <= startBy) continue;
                const topY = cache.getTopY(bx, by, bz, entry);
                if (topY <= entityPos.y + 0.50) {
                    foundTops.push(topY);
                    break;
                }
            }
        }
    }

    let result;
    if (foundTops.length > 0) {
        foundTops.sort((a, b) => b - a);
        const medianIdx = Math.floor(foundTops.length / 2);
        const surfaceY = foundTops[medianIdx];
        result = {
            found: true,
            surfaceY,
            blockY: Math.floor(surfaceY - 0.5)
        };
    } else {
        result = {
            found: false,
            surfaceY: entityPos.y - TERRAIN_CONFIG.HOVER_HEIGHT,
            blockY: Math.floor(entityPos.y - 1)
        };
    }

    if (memo) {
        memo.set(memoKey, result);
    }
    return result;
}

/**
 * 3x3 Macro Creature Probe (9-point grid spanning ~3x3 blocks + inner core collision guard).
 *
 * Tolerant Large-Creature Rules:
 * - Inner core (`center` + 4 hitbox corners at ±0.43m) protects the physical root collision box.
 *   Even in the inner core, a single corner grazing a bump does not veto if center + 3 corners are clear;
 *   instead ` lateralPush ` nudges the trajectory away from that side!
 * - Outer 3x3 ring (8 macro outriggers at radius 1.40m = 2.8m x 2.8m) senses wide terrain elevation
 *   for a 3x3 Griever body, climbs 1..4 block ledges smoothly, bridges across 1-2 block gaps,
 *   and computes a lateral repulsion vector away from >4m side walls or >5m cliff drops!
 */
export function sampleFootprintAt(
    cache,
    cx,
    refFloorY,
    cz,
    hoverHeight = TERRAIN_CONFIG.HOVER_HEIGHT,
    heading = { x: 1, z: 0 }
) {
    const rCore = TERRAIN_CONFIG.ENTITY_HALF_WIDTH;
    const rMacro = TERRAIN_CONFIG.MACRO_FOOTPRINT_RADIUS;

    // Normalize heading for oriented 3x3 macro grid (Front, Back, Left, Right, and 4 Diagonals)
    const hLen = Math.hypot(heading.x, heading.z);
    const hx = hLen > 0.001 ? heading.x / hLen : 1;
    const hz = hLen > 0.001 ? heading.z / hLen : 0;
    const lx = -hz;
    const lz = hx;
    const diag = 0.78; // slightly rounded 3x3 corners (~1.1m diagonal)

    const center = sampleColumnFloorAndCeiling(cache, cx, refFloorY, cz);

    // Inner physical core corners (±0.43m)
    const coreCorners = [
        sampleColumnFloorAndCeiling(cache, cx + rCore, refFloorY, cz + rCore),
        sampleColumnFloorAndCeiling(cache, cx + rCore, refFloorY, cz - rCore),
        sampleColumnFloorAndCeiling(cache, cx - rCore, refFloorY, cz + rCore),
        sampleColumnFloorAndCeiling(cache, cx - rCore, refFloorY, cz - rCore)
    ];

    // Outer 3x3 macro outriggers (±1.40m -> 2.8m x 2.8m ~ 3x3 blocks!)
    const outriggers = [
        { role: "F",  side: 0,  weight: 0.18, sample: sampleColumnFloorAndCeiling(cache, cx + hx * rMacro, refFloorY, cz + hz * rMacro) },
        { role: "FL", side: 1,  weight: 0.12, sample: sampleColumnFloorAndCeiling(cache, cx + (hx + lx) * rMacro * diag, refFloorY, cz + (hz + lz) * rMacro * diag) },
        { role: "FR", side: -1, weight: 0.12, sample: sampleColumnFloorAndCeiling(cache, cx + (hx - lx) * rMacro * diag, refFloorY, cz + (hz - lz) * rMacro * diag) },
        { role: "L",  side: 1,  weight: 0.10, sample: sampleColumnFloorAndCeiling(cache, cx + lx * rMacro, refFloorY, cz + lz * rMacro) },
        { role: "R",  side: -1, weight: 0.10, sample: sampleColumnFloorAndCeiling(cache, cx - lx * rMacro, refFloorY, cz - lz * rMacro) },
        { role: "B",  side: 0,  weight: 0.08, sample: sampleColumnFloorAndCeiling(cache, cx - hx * rMacro, refFloorY, cz - hz * rMacro) },
        { role: "BL", side: 1,  weight: 0.05, sample: sampleColumnFloorAndCeiling(cache, cx + (-hx + lx) * rMacro * diag, refFloorY, cz + (-hz + lz) * rMacro * diag) },
        { role: "BR", side: -1, weight: 0.05, sample: sampleColumnFloorAndCeiling(cache, cx + (-hx - lx) * rMacro * diag, refFloorY, cz + (-hz - lz) * rMacro * diag) }
    ];

    const macroGrid = [center, ...outriggers.map((o) => o.sample)];

    // Hard block check: center itself hits an unclimbable >4m sheer wall, OR >= 2 core corners hit a >4m wall
    let coreWallHits = !center.found && center.blockedReason === "WALL" ? 2 : 0;
    for (const c of coreCorners) {
        if (!c.found && c.blockedReason === "WALL") coreWallHits++;
    }

    if (coreWallHits >= 2) {
        return {
            found: false,
            blockedReason: "WALL",
            x: cx,
            z: cz,
            supportFloorY: refFloorY,
            ceilingY: center.ceilingY,
            targetY: refFloorY + hoverHeight,
            ceilingClamped: false,
            lateralPush: 0,
            center,
            corners: coreCorners,
            macroGrid
        };
    }

    // Count valid macro probes across the 3x3 9-point grid (allows bridging 1-2 block holes & ignoring side boulders!)
    let validMacroCount = center.found ? 1 : 0;
    let wallOutliers = 0;
    let cliffOutliers = 0;
    let lateralPush = 0; // +1 pushes right (away from left obstacle), -1 pushes left (away from right obstacle)

    for (const o of outriggers) {
        if (o.sample.found) {
            validMacroCount++;
        } else {
            if (o.sample.blockedReason === "WALL") wallOutliers++;
            else cliffOutliers++;
            // Outrigger hit an impassable wall/cliff on left (+1) or right (-1) -> steer gently away!
            if (o.side !== 0) {
                lateralPush += o.side * 0.35;
            }
        }
    }

    let validCoreCorners = 0;
    for (const c of coreCorners) {
        if (c.found) validCoreCorners++;
    }
    const coreSolidlySupported = center.found && validCoreCorners >= 3;

    if (!coreSolidlySupported && validMacroCount < TERRAIN_CONFIG.MIN_VALID_MACRO_PROBES) {
        const reason = wallOutliers >= cliffOutliers ? "WALL" : "CLIFF";
        return {
            found: false,
            blockedReason: reason,
            x: cx,
            z: cz,
            supportFloorY: refFloorY,
            ceilingY: Infinity,
            targetY: refFloorY + hoverHeight,
            ceilingClamped: false,
            lateralPush,
            center,
            corners: coreCorners,
            macroGrid
        };
    }

    // 1. Physical Core Floor & Ceiling Envelope (guarantees physical root hitbox never clips blocks)
    let coreMaxFloorY = center.found ? center.surfaceY : -Infinity;
    let coreMinCeilingY = center.found ? center.ceilingY : Infinity;
    for (const c of coreCorners) {
        if (c.found) {
            if (c.surfaceY > coreMaxFloorY) coreMaxFloorY = c.surfaceY;
            if (c.ceilingY < coreMinCeilingY) coreMinCeilingY = c.ceilingY;
        }
    }
    if (!Number.isFinite(coreMaxFloorY)) coreMaxFloorY = refFloorY;

    // 2. 3x3 Macro Body Elevation Plane:
    // Use trimmed weighted average (clamping high side-wall outriggers within +0.8m of core floor)
    // so walking BESIDE a steep cliff wall never floats the body high off the ground!
    let weightedSum = center.found ? center.surfaceY * 0.30 : 0;
    let weightTotal = center.found ? 0.30 : 0;

    for (const o of outriggers) {
        if (!o.sample.found) continue;
        const clampedOutriggerY = Math.min(
            coreMaxFloorY + 0.80,
            Math.max(coreMaxFloorY - 0.80, o.sample.surfaceY)
        );
        weightedSum += clampedOutriggerY * o.weight;
        weightTotal += o.weight;
    }

    const macroAvgY = weightTotal > 0 ? weightedSum / weightTotal : coreMaxFloorY;
    const supportFloorY = Math.max(coreMaxFloorY, macroAvgY);
    const ceilingY = coreMinCeilingY;

    if (ceilingY - coreMaxFloorY < TERRAIN_CONFIG.CLEARANCE_HEIGHT) {
        return {
            found: false,
            blockedReason: "WALL",
            x: cx,
            z: cz,
            supportFloorY: coreMaxFloorY,
            ceilingY,
            targetY: coreMaxFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE,
            ceilingClamped: true,
            lateralPush,
            center,
            corners: coreCorners,
            macroGrid
        };
    }

    const minSafeY = coreMaxFloorY + TERRAIN_CONFIG.MIN_FLOOR_CLEARANCE;
    const maxSafeY =
        ceilingY - (TERRAIN_CONFIG.ENTITY_HEIGHT + TERRAIN_CONFIG.CEILING_MARGIN);
    const nominalY = supportFloorY + hoverHeight;
    const targetY = Math.max(minSafeY, Math.min(maxSafeY, nominalY));
    const ceilingClamped = nominalY > maxSafeY + 0.02;

    return {
        found: true,
        blockedReason: "NONE",
        isWater: Boolean(center.isWater),
        x: cx,
        z: cz,
        supportFloorY,
        coreMaxFloorY,
        ceilingY,
        minSafeY,
        maxSafeY,
        targetY,
        ceilingClamped,
        lateralPush: Math.max(-0.7, Math.min(0.7, lateralPush)),
        center,
        corners: coreCorners,
        macroGrid
    };
}
