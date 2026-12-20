# Mech Crawler — Locomotion System Documentation (P1–P6)

**Project:** Mech Crawler (`Mech Crawler BP` & `Mech Crawler RP`)  
**Target Entity:** `grv:locomotion_test`  
**Engine:** Minecraft Bedrock (`min_engine_version: [1, 26, 0]`, `@minecraft/server` `2.8.0`)  

---

## 1. Arsitektur & Aturan Desain Utama

Sistem locomotion **Mech Crawler** dibangun sebagai mesin gerak 3D kustom berbasis Script API tanpa mengandalkan navigasi atau gravitasi mob vanilla (`has_gravity: false`, `has_collision: true`).

### Aturan Arsitektur Wajib
1. **Decoupled Locomotion:** Root locomotion (`scripts/locomotion/`) berdiri sendiri dan terpisah dari AI maupun animasi prosedural. AI hanya mengirim target koordinat/tujuan, tidak pernah memanggil `applyImpulse()` secara langsung.
2. **Continuous 3D Position Control:** Pergerakan sumbu X, Y, dan Z berjalan kontinu tanpa snapping antar-blok.
3. **Velocity Feedback Loop:** Koreksi gaya selalu memperhitungkan velocity aktual entity (`entity.getVelocity()`), bukan hanya selisih posisi.
4. **Terrain vs Animation Separation:** Layer terrain (`scripts/terrain/`, `scripts/surface/`) hanya menyediakan informasi kontur dan normal permukaan, bukan pose tulang.
5. **Dedicated Orientation Controller:** Orientasi 3D (`yaw`, `grv:pitch`, `grv:roll`) dikelola khusus oleh `scripts/surface/orientation.js`.
6. **IK Consumes Locomotion:** Sistem IK (`scripts/ik/`) hanya membaca pose root & kontur permukaan untuk mengatur pijakan 6 kaki dan suspensi sasis; IK tidak pernah mengendalikan navigasi global.
7. **Zero Idle Polling:** Scheduler hanya berjalan saat ada entity dengan movement/settle task aktif dan berhenti total (`0` CPU, `0` raycast, `0` `getBlock`) ketika idle.
8. **Modular & Extensible:** Semua parameter utama dipisah di file `*_config.js` dan dapat di-tuning tanpa mengubah algoritma inti.

---

## 2. Alur Pipeline Runtime

```text
Goal / Target (grv:terrain atau AI)
  ↓
[P2] terrain/pathfinder.js + probes.js + obstacle.js
     (3D Macro A* + rollout probe di atas kontur voxel)
  ↓
[P5] modes/mode_manager.js
     (Resolusi mode: WALK / SPRINT / CRAWL / CLIMB / LATERAL_WALL / CEILING_CRAWL / SWIM)
  ↓
[P1] locomotion/target.js → controller.js
     (Position Error → Desired Velocity → Velocity Feedback → entity.applyImpulse)
  ↓
[P3 & P4] surface/detector.js + transition.js + ceiling_nav.js + orientation.js
     (Estimasi normal permukaan 3D → sync yaw, grv:pitch, grv:roll)
  ↓
[P6] ik/gait_controller.js → foot_solver.js + body_stabilizer.js + limb_ik.js
     (Tangential drift check → raycast hanya saat kaki diangkat → spring-damper bodi → solve 6 kaki)
  ↓
Resource Pack (locomotion_test.animation.json)
     (Render orientasi bodi & 6 kaki IK di client)
```

---

## 3. Struktur Direktori & Tanggung Jawab Modul

### Behavior Pack (`Mech Crawler BP/`)
- `entities/locomotion_test.json` — Konfigurasi entity `grv:locomotion_test` (`collision_box: 0.86 x 1.15`, `has_gravity: false`, `has_collision: true`, 24 synced properties).
- `scripts/main.js` — Entry point (`import "./locomotion/demo.js"`).
- `scripts/locomotion/` (**P1 — Continuous XYZ Core**):
  - `config.js` — Konstanta kecepatan, gain, dan batas impulse.
  - `controller.js` — Loop feedback velocity + `groundHug` saat turun lereng.
  - `target.js` — API `setTarget(entity, target, onArrive, options)` dan `stop(entity)`.
  - `vector.js` — Operasi vektor 3D (`add`, `subtract`, `multiply`, `magnitude`, `normalize`, `clampMagnitude`).
  - `demo.js` — Command handler `/scriptevent` untuk pengujian P1–P6.
- `scripts/terrain/` (**P2 — Terrain Awareness & 3D Pathfinding**):
  - `terrain_config.js` — Ukuran footprint 3×3, hover height, step-up, clearance, dan parameter rollout.
  - `probes.js` — Block cache berbasis *52-bit integer key*, fast-path kubus penuh `O(1)`, serta sampling lantai & plafon.
  - `obstacle.js` — Deteksi tembok, jurang, detour menyamping, dan transisi panjat/turun.
  - `pathfinder.js` — 3D Macro A* (ground, ridge, wall-climb, ceiling bridge) dengan *stale heap-pop skip*.
  - `follower.js` — Scheduler per-tick aktif yang mengoordinasikan P2–P6.
- `scripts/surface/` (**P3 & P4 — Surface Detection, Orientation, & Transitions**):
  - `surface_config.js` — Jarak scan floor/wall/ceiling, batas sudut klasifikasi, dan smoothing orientasi.
  - `detector.js` — Scan permukaan 360° selektif per mode & estimasi surface normal.
  - `transition.js` — Transisi mulus lantai $\leftrightarrow$ dinding $\leftrightarrow$ sudut.
  - `ceiling_nav.js` — Attachment & navigasi terbalik pada plafon `180°`.
  - `orientation.js` — Perhitungan & smoothing `yaw`, `grv:pitch`, `grv:roll`.
- `scripts/modes/` (**P5 — Locomotion Modes**):
  - `mode_config.js` — Profil parameter tiap mode gerak.
  - `mode_manager.js` — Pengelola `baseGait` dan resolver mode otomatis.
- `scripts/ik/` (**P6 — Procedural Hexapod IK & Body Stabilization**):
  - `ik_config.js` — Parameter basis IK (`scale`, `speed`), dimensi segmen kaki, topologi 6 kaki (Tripod A/B), batas sendi, dan `GAIT_PROFILES`.
  - `foot_solver.js` — Proyeksi `computeFootHomeAnchor` (`0` raycast untuk kaki menapak) + `findFootSurfaceTarget` (raycast hanya saat melangkah).
  - `limb_ik.js` — Transformasi matriks Bedrock `world <-> root <-> chassis` dan analytic 2-bone limb IK.
  - `body_stabilizer.js` — Suspensi spring-damper 4-axis (`body_y`, `body_p`, `body_w`, `body_r`), *landing thud*, *turn banking*, dan *torso twist*.
  - `gait_controller.js` — Siklus langkah tripod, sinkronisasi properti dengan epsilon filter, dan `runSettleLoop`.
- `scripts/debug/telemetry.js` — Visualisasi partikel jalur probe, normal permukaan, dan laporan telemetri.

### Resource Pack (`Mech Crawler RP/`)
- `entity/locomotion_test.entity.json` — Client entity definition.
- `models/entity/locomotion_test.geo.json` — Model hexapod 6 kaki skala penuh.
- `animations/locomotion_test.animation.json` — Binding Molang `q.property('grv:*')` untuk orientasi root, suspensi sasis, dan 6 kaki IK.
- `textures/entity/locomotion_test.png` — Tekstur model prototype.
- `particles/grv_debug_dot.particle.json` — Partikel titik untuk visualisasi jalur probe & normal.

---

## 4. Daftar Lengkap Parameter Sistem

### 4.1 P1 — Continuous Locomotion (`scripts/locomotion/config.js`)
| Parameter | Nilai Default | Fungsi |
|---|---:|---|
| `MAX_SPEED` | `0.26` | Kecepatan maksimum dasar (blok/tick) |
| `POSITION_GAIN` | `0.13` | Gain proporsional jarak $\rightarrow$ desired speed (perlambatan otomatis mendekati target) |
| `VELOCITY_GAIN` | `0.23` | Gain koreksi selisih velocity (`desired - current`) |
| `MAX_IMPULSE` | `0.11` | Batas maksimum magnitude `applyImpulse()` per tick |
| `ARRIVAL_RADIUS` | `0.22` | Radius jarak dianggap sampai di target (blok) |
| `SETTLE_SPEED` | `0.030` | Batas kecepatan untuk berhenti penuh (`clearVelocity`) |
| `UPDATE_INTERVAL` | `1` | Interval tick controller (`1` = 20Hz) |

> **Downhill Ground-Hug (`controller.js`):** Ketika `groundHug: true` di mode darat/lereng dan `ey < -0.06`, gain vertikal ke bawah dinaikkan (`2.15×` position gain, `1.45×` velocity gain) agar bodi menempel rapat mengikuti turunan tanpa melayang.

### 4.2 P2 — Terrain Awareness (`scripts/terrain/terrain_config.js`)
| Parameter | Nilai Default | Fungsi |
|---|---:|---|
| `ENTITY_HALF_WIDTH` | `0.42` | Setengah lebar collision box inti (blok) |
| `ENTITY_HEIGHT` | `1.15` | Tinggi collision box inti (blok) |
| `MACRO_FOOTPRINT_RADIUS` | `1.70` | Radius footprint sensing terrain `3.4m × 3.4m` |
| `HOVER_HEIGHT` | `1.35` | Tinggi hover physics core di atas permukaan lantai (blok) |
| `MAX_TETHER_ABOVE_FLOOR` | `2.45` | Batas pre-lift lokal sebelum undakan tinggi |
| `MIN_FLOOR_CLEARANCE` | `0.45` | Margin aman minimum dari lantai saat merunduk di terowongan |
| `CEILING_MARGIN` | `0.14` | Margin aman minimum dari langit-langit |
| `CLEARANCE_HEIGHT` | `1.85` | Tinggi terowongan minimum yang bisa dilewati |
| `MAX_STEP_UP` | `2.65` | Toleransi naik 1 langkah (blok) |
| `MAX_TWO_STEP_CLIMB` | `3.80` | Batas naik kumulatif 2 langkah sebelum diklasifikasikan sebagai dinding vertikal |
| `MAX_DROP_DOWN` | `4.50` | Toleransi turun aman antar pijakan darat (blok) |
| `MIN_VALID_MACRO_PROBES` | `5` | Minimal probe valid dari 9 titik macro grid |
| `STEP_STRIDE` | `0.72` | Jarak horizontal tiap langkah rollout probe (blok) |
| `ROLLOUT_STEPS` | `15` | Jumlah langkah rollout ke depan (`15 × 0.72 = 10.8m`) |
| `PRE_LIFT_SLOPE_PER_STEP` | `0.58` | Kemiringan ramp pre-lift mundur per langkah |
| `PURSUIT_LOOKAHEAD` | `1.60` | Jarak *pure-pursuit lookahead* di sepanjang jalur probe |
| `CRUISE_TARGET_DISTANCE` | `2.50` | Jarak target virtual ke P1 saat cruise |
| `GOAL_ARRIVAL_RADIUS` | `0.45` | Radius tiba di tujuan akhir |
| `OBSTACLE_STOP_DISTANCE` | `1.35` | Jarak berhenti aman di depan rintangan buntu/jurang |
| `DETOUR_ANGLES` | `[25, -25, 45, -45, 60, -60]` | Sudut belokan detour menyamping (derajat) |
| `WALL_STANDOFF` | `1.45` | Jarak standoff bodi dari dinding saat memanjat |
| `MAX_WALL_CLIMB_HEIGHT` | `36.0` | Tinggi maksimal tebing vertikal dalam 1 rollout panjat |
| `MAX_DETOUR_TICKS` | `95` | Batas tick detour tanpa progres sebelum berhenti |
| `PROBE_INTERVAL` | `1` | Frekuensi evaluasi jalur (`1` = 20Hz) |

### 4.3 P3 & P4 — Surface Detection & Orientation (`scripts/surface/surface_config.js`)
| Parameter | Nilai Default | Fungsi |
|---|---:|---|
| `FLOOR_SCAN_RANGE` | `5.40` | Jarak scan lantai ke bawah (blok) |
| `WALL_SCAN_RANGE` | `3.40` | Jarak scan dinding horizontal (blok) |
| `CEILING_SCAN_RANGE` | `3.80` | Jarak scan plafon ke atas (blok) |
| `SLOPE_SAMPLE_INNER` / `OUTER` | `1.05` / `1.95` | Radius cincin sampling normal kemiringan lereng |
| `FLOOR_MAX_ANGLE_DEG` | `16.0°` | Batas sudut klasifikasi `FLOOR` |
| `SLOPE_MAX_ANGLE_DEG` | `62.0°` | Batas sudut klasifikasi `SLOPE` |
| `WALL_MAX_ANGLE_DEG` | `118.0°` | Batas sudut klasifikasi `WALL` (`> 118°` = `CEILING`) |
| `MAX_YAW_TURN_PER_TICK_DEG` | `9.5°` | Kecepatan putar yaw default per tick |
| `NORMAL_SMOOTHING` | `0.20` | Faktor smoothing normal permukaan |
| `HEADING_SMOOTHING` | `0.26` | Faktor smoothing arah hadap |
| `MIN_SPEED_FOR_YAW` | `0.015` | Kecepatan minimum untuk memperbarui yaw |

### 4.4 P5 — Locomotion Modes (`scripts/modes/mode_config.js`)
| Mode | `maxSpeed` | `hoverHeight` | `maxYawTurnDeg` | Catatan Khusus |
|---|---:|---:|---:|---|
| `WALK` | `0.28` | `1.35` | `13.5°` | Mode jalan standar |
| `SPRINT` | `0.46` | `1.32` | `17.5°` | Lari cepat dengan denyut *skittering* `±14%` |
| `CRAWL` | `0.16` | `0.82` | `11.5°` | `prowlLockTarget: true` (kunci hadap saat geser samping) |
| `CLIMB` | `0.22` | `1.35` | `11.5°` | `wallStandoff: 1.45` |
| `LATERAL_WALL` | `0.21` | `1.35` | `11.5°` | Bergerak menyamping di dinding (`wallStandoff: 1.45`) |
| `CEILING_CRAWL` | `0.21` | `1.35` | `10.5°` | Terbalik di plafon (`ceilingStandoff: 0.85`) |
| `SWIM` | `0.24` | `1.05` | `8.5°` | `waterSurfaceOffset: -0.55` |

### 4.5 P6 — Procedural Hexapod IK (`scripts/ik/ik_config.js`)

#### Parameter Basis Sistem IK (`scale` & `speed`)
Seluruh perhitungan IK berlandaskan dua parameter utama agar rig tetap proporsional dan responsif di berbagai ukuran entity maupun kecepatan gerak tanpa merusak kinematika kaki:

| Parameter Basis | Nilai Default | Fungsi & Aturan Penurunan |
|---|---:|---|
| `scale` | `1.0` | **Skala global/per-entity.** Memberi kebebasan mengubah ukuran entity tanpa merusak solver IK. Seluruh parameter spasial IK otomatis mengikuti faktor `scale` (`nilai_efektif = nilai_dasar × scale`): dimensi segmen (`FEMUR_LEN_PX`, `TIBIA_LEN_PX`, `ROOT_PIVOT_PX`, `MIN_REACH_PX`, `MAX_REACH_PX`, offset hip/anchor), jarak gait (`triggerRadius`, `liftHeight`, `nominalDrop`, `crouchOffsetPx`, jarak raycast pijakan), serta amplitudo translasi sasis (`MAX_BODY_BOB_PX`, `IDLE_BREATH_AMP_PX`, `landingThud`). Parameter berbasis sudut (`FEMUR_*_DEG`, `KNEE_*_DEG`, `MAX_BODY_TILT_DEG`, `MAX_BODY_YAW_TWIST_DEG`, `SYNC_EPSILON_DEG`) bersifat *scale-invariant* (tidak dikalikan `scale`). |
| `speed` | `1.0` | **Basis kecepatan & ritme IK** (multiplier kecepatan / rasio kecepatan aktual terhadap kecepatan referensi mode). Mengatur dinamika siklus langkah secara proporsional: durasi langkah berbanding terbalik (`effectiveStepTicks = clamp(round(stepTicks / speedFactor), MIN_STEP_TICKS, MAX_STEP_TICKS)`), prediksi pijakan (*stride lead*) mengikuti kecepatan gerak untuk mencegah *foot sliding*, serta menyesuaikan intensitas *landing thud* dan respons suspensi sasis. Saat dikombinasikan dengan `scale`, frekuensi langkah (*cadence*) mengikuti rasio `speed / scale` sehingga skala besar melangkah lebih mantap dan skala kecil melangkah lebih cepat secara alami. |

- **Dimensi Rig (nilai dasar pada `scale = 1.0`):** `PIXELS_PER_BLOCK = 16.0`, `ROOT_PIVOT_PX = [0, 11, 0]`, `FEMUR_LEN_PX = 33.0` (`2.06m`), `TIBIA_LEN_PX = 44.0` (`2.75m`), jangkauan `MIN_REACH_PX = 13.0` s/d `MAX_REACH_PX = 76.2`.
- **Batas Sendi (*scale-invariant*):** `FEMUR_MIN_DEG = -68°`, `FEMUR_MAX_DEG = 88°`, `KNEE_MIN_BEND_DEG = -162°`, `KNEE_MAX_BEND_DEG = -10°`.
- **Topologi Tripod:**
  - **Tripod A (0):** `FR (0)`, `ML (3)`, `BR (4)`
  - **Tripod B (1):** `FL (1)`, `MR (2)`, `BL (5)`
- **Stabilisasi Sasis (nilai translasi dasar pada `scale = 1.0`):** `MAX_BODY_BOB_PX = 11.5`, `MAX_BODY_TILT_DEG = 13.5°`, `MAX_BODY_YAW_TWIST_DEG = 11.0°`, `IDLE_BREATH_AMP_PX = 1.25`, `SYNC_EPSILON_DEG = 0.30°`, `SYNC_EPSILON_PX = 0.08 px`.

| Gait Profile | `triggerRadius` | `stepTicks` | `liftHeight` | `stanceSpread` | `nominalDrop` | `crouchOffsetPx` | `landingThud` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `WALK` | `0.52` | `4` | `0.84` | `1.04` | `2.04` | `-5.2` | `1.95` |
| `SPRINT` | `0.62` | `3` | `1.08` | `1.10` | `2.01` | `-8.2` | `3.10` |
| `CRAWL` | `0.42` | `6` | `0.52` | `1.14` | `1.51` | `-6.4` | `1.05` |
| `CLIMB` / `LATERAL_WALL` | `0.50` | `4` | `0.58` | `0.94` | `1.50` | `-1.0` | `0.95` |
| `CEILING_CRAWL` | `0.50` | `4` | `0.52` | `0.96` | `1.35` | `0.0` | `0.85` |
| `SWIM` | `99.0` | `11` | `0.36` | `0.86` | `1.15` | `-1.4` | `0.00` |

---

## 5. Sinkronisasi Entity Properties (`grv:locomotion_test`)

Total **24 / 32** synced float properties pada `entities/locomotion_test.json`:
- **Orientasi 3D (2):** `grv:pitch`, `grv:roll` (`-180..180`).
- **Stabilisasi Sasis (4):** `grv:body_y` (`-16..16`), `grv:body_p`, `grv:body_w`, `grv:body_r` (`-35..35`).
- **Sudut 6 Kaki IK (18):** Untuk tiap kaki (`fr`, `fl`, `mr`, `ml`, `br`, `bl`):
  - `grv:<id>_yw` (hip yaw)
  - `grv:<id>_a` (femur pitch)
  - `grv:<id>_b` (tibia/knee bend)

---

## 6. Aturan Optimisasi Performa

1. **Integer Block Key (`probes.js` & `pathfinder.js`):** Koordinat `(bx, by, bz)` di-pack ke integer 52-bit tanpa alokasi string template.
2. **Full-Cube Fast Path (`probes.js`):** Blok padat standar `1×1×1` langsung dibaca dari cache tanpa C++ `getBlockFromRay` (raycast hanya dipakai untuk slab/stairs/custom block atau jurang `> 6m`).
3. **Zero-Raycast Planted Feet (`gait_controller.js`):** Kaki yang menapak memakai proyeksi tangensial matematis (`computeFootHomeAnchor`); raycast hanya ditembak pada kaki yang sedang diangkat melangkah.
4. **Selective Surface Scanning (`detector.js` & `follower.js`):** Scan dinding/plafon dilewati pada mode `AUTO_GROUND` jika tidak sedang debug atau memanjat.
5. **Property Epsilon Filtering (`gait_controller.js`):** `entity.setProperty()` hanya dipanggil ketika perubahan sudut/posisi melewati threshold epsilon.

---

## 7. Perintah Pengujian In-Game

Spawn entity:
```mcfunction
/summon grv:locomotion_test
```

Perintah `/scriptevent` yang tersedia (`scripts/locomotion/demo.js`):
- `/scriptevent grv:terrain` — Gerakkan entity menuju blok yang sedang dilihat (mendukung lantai, bukit, dinding `90°`, dan plafon `180°`).
- `/scriptevent grv:mode <walk|sprint|crawl>` — Ubah base gait locomotion.
- `/scriptevent grv:debug` — Nyalakan/matikan visualisasi partikel jalur probe, normal permukaan, & telemetri.
- `/scriptevent grv:ik` — Nyalakan/matikan procedural hexapod IK.
- `/scriptevent grv:stop` — Hentikan movement task aktif dan lakukan IK settle.
