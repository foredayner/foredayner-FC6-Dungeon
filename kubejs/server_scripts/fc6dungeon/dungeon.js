console.info("[FC6-Dungeon] dungeon.js loaded");

// FC6-Dungeon: a short Slay-the-Spire style run, alone or as a party.
//   /dungeon                   start a run with a random seed (alone, or as party leader with the whole party)
//   /dungeon seed <n>          start with seed n (same seed = same map, rooms, room types, theme and boss)
//   /dungeon theme <theme> [n] start with this theme (graveyard, lava, ice, ruins, kitchen), seed n or a random one
//   /dungeon map               show the map in chat (only on request; the rooms show a hologram map)
//   /dungeon leave             leave the run (the others go on)
//   /dungeon invite <player>   invite a player to your party (you become the leader)
//   /dungeon accept            join the party that invited you
//   /dungeon party             show your party
//   /dungeon party leave       leave your party
// The map is made from the seed when the run starts, and every room is built at once in the dungeon dimension
// (fc6dungeon:dungeon, an empty void). Rooms stand apart. When a room is cleared its doors open; when every
// player of the run stands in a door, a countdown starts and everyone moves to the room behind the door most of
// them stand in (a tie is broken at random). Mobs and rewards are rolled anew every run.
//
// Everything is in this one file on purpose: KubeJS server scripts cannot write to `global`, and keeping the
// state, helpers and events together avoids name clashes between script files.

// =====================================================================================================
// Settings (edit and /reload)
// =====================================================================================================
const DG = {
  dimension: "fc6dungeon:dungeon",
  columns: 6, // rooms on one path, first = combat, last = boss
  minRooms: 2, // rooms in each middle column
  maxRooms: 3,
  // chance weights of the middle rooms
  weights: { combat: 45, elite: 20, treasure: 15, event: 20 },
  eliteFromColumn: 3, // no elite rooms before this column (1-based)
  slotSpacing: 1000, // distance between two runs in the dungeon dimension
  roomSpacing: 64, // distance between two rooms of a run
  floorY: 64,
  roomHeight: 10, // inside height + floor and ceiling (combat, treasure and event rooms)
  eliteHeight: 13, // elite rooms: big mobs up to 4.4 blocks tall
  bossHeight: 13, // boss rooms: bosses up to 6 blocks tall (Endersent)
  roomSizes: [23, 25, 29, 31], // odd sizes, chosen by the seed (combat, treasure and event rooms)
  eliteSizes: [31, 35, 39, 43], // elite rooms
  bossSize: 31, // Frostmaw is 4 blocks wide
  // mobs: the lists are per theme (DG_THEMES below)
  combatCount: [5, 8], // mobs in the first and in the last combat room before the boss
  eliteCount: 3, // mobs in an elite room (one player)
  bossMinionCount: 2, // minions next to the boss (one player)
  theme: null, // null: the seed picks the theme; or a key of DG_THEMES to always use that theme
  // rewards (loot tables)
  loot: {
    treasure: "minecraft:chests/simple_dungeon",
    elite: "minecraft:chests/abandoned_mineshaft",
    boss: "minecraft:chests/bastion_other",
    altar: "minecraft:chests/simple_dungeon",
  },
  altarDamage: 6, // (old runs only)
  // events (see "Events" below)
  springHealth: 0.3, // spring: max health +30% until the player leaves the dungeon
  bloodHealth: 0.3, // blood altar: max health -30% until the player leaves; an extra reward when the run is cleared
  challengeHealth: 0.5, // challenge altar: every enemy after it has +50% health; elite and boss rewards x2
  gambleWin: 0.5, // gamble: two treasure chests, else one bad thing (gambleBad, weights in %)
  gambleBad: { debuff: 60, weak: 15, normal: 10, elite: 8, kicked: 5, death: 2 },
  gambleDebuffSeconds: 1800, // 30 minutes, ends when the player leaves the dungeon
  gambleDebuffs: ["minecraft:slowness", "minecraft:weakness", "minecraft:poison", "minecraft:blindness", "minecraft:mining_fatigue", "minecraft:hunger"],
  gambleMobs: { weak: 4, normal: 3, elite: 1 }, // times the party scale (mobsPerExtraPlayer); weak ones have half health
  // party
  maxPartySize: 4,
  inviteSeconds: 60, // an invite runs out after this
  countdownSeconds: 5, // everyone stands in a door -> this many seconds -> everyone moves
  // more players, more mobs: count x (1 + mobsPerExtraPlayer x (players - 1)), boss health likewise
  mobsPerExtraPlayer: 0.5,
  bossHealthPerExtraPlayer: 0.6,
  // reward chests: Lootr chests give every player their own loot (a plain chest when Lootr is missing)
  chestBlock: "lootr:lootr_chest",
  // exit doors: an alcove behind every door (2 wide, 3 high, doorDepth deep), lined with doorBlock
  doorDepth: 2,
  doorBlock: "minecraft:emerald_block",
  // taking a finished run apart: blocks looked at per tick (spread over many ticks so the game does not freeze)
  cleanupBlocksPerTick: 10000,
  // building and taking apart share this much server time per tick (ms; a tick is 50 ms). Everything is done a
  // little every tick, so nobody on the server feels a run start; only the players starting wait for room 1.
  workMsPerTick: 8,
  // going in and coming out: the runner animation is shown this long before the teleport (ms)
  enterWaitMs: 5000,
  exitWaitMs: 5000,
  // a structure template is placed in slices of about this many blocks
  templateSliceBlocks: 1024,
  // an arena's walls: x rows planned per step
  encloseRowsPerStep: 2,
};

// name, chat colour, block over the door, icon on the hologram map, boss bar colour
const DG_TYPE = {
  combat: { name: "전투", color: "red", marker: "minecraft:red_wool", icon: "minecraft:iron_sword", bar: "red" },
  elite: { name: "정예", color: "light_purple", marker: "minecraft:purple_wool", icon: "minecraft:wither_skeleton_skull", bar: "purple" },
  treasure: { name: "보물", color: "gold", marker: "minecraft:gold_block", icon: "minecraft:chest", bar: "yellow" },
  event: { name: "이벤트", color: "aqua", marker: "minecraft:light_blue_wool", icon: "minecraft:ender_eye", bar: "blue" },
  boss: { name: "보스", color: "dark_red", marker: "minecraft:crying_obsidian", icon: "minecraft:dragon_head", bar: "white" },
  exit: { name: "귀환", color: "green", marker: "minecraft:emerald_block", icon: "minecraft:emerald", bar: "green" },
};

// Hologram map on the west wall of every room (display entities, no mod needed)
const DG_MAP = {
  columnGap: 2.0, // blocks between two columns (left = column 1 for someone facing the wall)
  rowY: [4.4, 3.2, 2.0], // height of the three rows above the floor
  wallGap: 1.3, // distance from the west wall
  iconScale: { normal: 0.6, next: 0.75, current: 0.9, visited: 0.45 },
  line: { thickness: 0.06, normal: "minecraft:white_concrete", next: "minecraft:lime_concrete", taken: "minecraft:gold_block" },
};

// Block palettes: floor, wall, ceiling, light. Chosen by room type.
const DG_PALETTE = {
  combat: { floor: "minecraft:polished_andesite", wall: "minecraft:stone_bricks", ceil: "minecraft:stone_bricks", light: "minecraft:glowstone" },
  elite: { floor: "minecraft:polished_deepslate", wall: "minecraft:deepslate_bricks", ceil: "minecraft:deepslate_tiles", light: "minecraft:shroomlight" },
  treasure: { floor: "minecraft:smooth_sandstone", wall: "minecraft:cut_sandstone", ceil: "minecraft:smooth_sandstone", light: "minecraft:glowstone" },
  event: { floor: "minecraft:prismarine_bricks", wall: "minecraft:dark_prismarine", ceil: "minecraft:prismarine_bricks", light: "minecraft:sea_lantern" },
  boss: { floor: "minecraft:polished_blackstone", wall: "minecraft:polished_blackstone_bricks", ceil: "minecraft:blackstone", light: "minecraft:shroomlight" },
};

// Themes: every run has one. It decides the mobs, the boss and the blocks of the fighting rooms.
// combat / elite / minions: { id, hand?, armor?, health?, nbt? } picked at random (nbt: extra NBT, e.g. "Elite:1b"). bosses: one is picked by the seed;
// `health` is the mod's own value and is only raised for a party (bossHealthPerExtraPlayer).
// palette: blocks of the combat, elite and boss rooms (treasure and event rooms keep DG_PALETTE).
// the Cooking Boss mod's ingredient mobs (normal and, with {Elite:1b}, elite)
const DG_KITCHEN_MOBS = ["pumpkin_slime", "potato_bug", "tomato_creeper", "shroom_cow", "pepper_blaze", "onion_zombie", "lettuce_enderman", "bacon_pig"];

const DG_THEMES = {
  graveyard: {
    name: "묘지",
    color: "dark_gray",
    combat: [
      { id: "born_in_chaos_v1:decaying_zombie" },
      { id: "born_in_chaos_v1:barrel_zombie" },
      { id: "born_in_chaos_v1:zombie_lumberjack" },
      { id: "born_in_chaos_v1:zombie_clown" },
      { id: "born_in_chaos_v1:zombie_fisherman" },
      { id: "born_in_chaos_v1:decrepit_skeleton" },
      { id: "born_in_chaos_v1:baby_skeleton" },
      { id: "born_in_chaos_v1:skeleton_demoman" },
      { id: "born_in_chaos_v1:bone_imp" },
      { id: "born_in_chaos_v1:restless_spirit" },
      { id: "born_in_chaos_v1:mr_pumpkin" },
      { id: "born_in_chaos_v1:senor_pumpkin" },
      { id: "born_in_chaos_v1:phantom_creeper" },
      { id: "cataclysm:draugr" },
      { id: "species:ghoul" },
    ],
    elite: [
      { id: "born_in_chaos_v1:zombie_bruiser" },
      { id: "born_in_chaos_v1:skeleton_thrasher" },
      { id: "born_in_chaos_v1:pumpkinhead" },
      { id: "born_in_chaos_v1:pumpkin_spirit" },
      { id: "born_in_chaos_v1:pumpkin_bruiser" },
      { id: "born_in_chaos_v1:bonescaller" },
      { id: "born_in_chaos_v1:fallen_chaos_knight" },
      { id: "born_in_chaos_v1:spirit_guide" },
      { id: "born_in_chaos_v1:missioner" },
      { id: "species:spectre" },
      { id: "legendary_monsters:haunted_guard" },
      { id: "legendary_monsters:haunted_knight" },
    ],
    bosses: [
      { id: "cataclysm:maledictus", name: "말레딕투스", health: 420, arena: "collapsed_kingdom" },
      { id: "legendary_monsters:beheaded_knight", name: "목 없는 기사", health: 195, arena: "collapsed_kingdom" },
      { id: "legendary_monsters:resurrected_knight", name: "되살아난 기사", health: 190, arena: "collapsed_kingdom" },
      { id: "legendary_monsters:posessed_paladin", name: "빙의된 성기사", health: 170, arena: "collapsed_kingdom" },
      { id: "born_in_chaos_v1:lord_the_headless", name: "머리 없는 영주", health: 300 },
      { id: "born_in_chaos_v1:krampus", name: "크람푸스", health: 250 },
    ],
    minions: [{ id: "born_in_chaos_v1:decaying_zombie" }, { id: "born_in_chaos_v1:decrepit_skeleton" }],
    floors: { alt: "minecraft:soul_soil", hazard: "minecraft:soul_sand" }, // soul sand slows
    palette: {
      combat: { floor: "minecraft:coarse_dirt", wall: "minecraft:mossy_cobblestone", ceil: "minecraft:dark_oak_planks", light: "minecraft:jack_o_lantern" },
      elite: { floor: "minecraft:podzol", wall: "minecraft:cracked_stone_bricks", ceil: "minecraft:dark_oak_planks", light: "minecraft:jack_o_lantern" },
      boss: { floor: "minecraft:soul_soil", wall: "minecraft:polished_blackstone_bricks", ceil: "minecraft:blackstone", light: "minecraft:jack_o_lantern" },
    },
  },
  lava: {
    name: "용암",
    color: "gold",
    combat: [
      { id: "born_in_chaos_v1:firelight" },
      { id: "species:wicked" },
      { id: "aether:fire_minion" },
      { id: "minecraft:blaze" },
      { id: "minecraft:magma_cube" },
      { id: "minecraft:wither_skeleton", hand: "minecraft:stone_sword" },
      { id: "legendary_monsters:flameborn_warrior" },
    ],
    elite: [
      { id: "born_in_chaos_v1:seared_spirit" },
      { id: "born_in_chaos_v1:infernal_spirit" },
      { id: "cataclysm:ignited_berserker" },
      { id: "cataclysm:ignited_revenant" },
      { id: "legendary_monsters:flameborn_guard" },
      { id: "legendary_monsters:flame_drifter" },
    ],
    bosses: [
      { id: "cataclysm:ignis", name: "이그니스", health: 450, arena: "burning_arena" },
      { id: "cataclysm:netherite_monstrosity", name: "네더라이트 몬스트로시티", health: 600 },
      { id: "legendary_monsters:withered_abomination", name: "위더 괴물", health: 190 },
      { id: "legendary_monsters:lava_eater", name: "용암 포식자", health: 170, arena: "lava_eater_spawn" },
    ],
    minions: [{ id: "minecraft:blaze" }, { id: "born_in_chaos_v1:firelight" }],
    floors: { alt: "minecraft:blackstone", hazard: "minecraft:magma_block" }, // magma burns
    palette: {
      combat: { floor: "minecraft:smooth_basalt", wall: "minecraft:nether_bricks", ceil: "minecraft:blackstone", light: "minecraft:shroomlight" },
      elite: { floor: "minecraft:polished_blackstone", wall: "minecraft:red_nether_bricks", ceil: "minecraft:blackstone", light: "minecraft:shroomlight" },
      boss: { floor: "minecraft:polished_blackstone_bricks", wall: "minecraft:red_nether_bricks", ceil: "minecraft:gilded_blackstone", light: "minecraft:ochre_froglight" },
    },
  },
  ice: {
    name: "얼음",
    color: "aqua",
    combat: [
      { id: "minecraft:stray", hand: "minecraft:bow" },
      { id: "born_in_chaos_v1:decrepit_skeleton" },
      { id: "born_in_chaos_v1:baby_skeleton" },
      { id: "born_in_chaos_v1:restless_spirit" },
      { id: "cataclysm:draugr" },
      { id: "cataclysm:royal_draugr" },
      { id: "aether:whirlwind" },
    ],
    elite: [
      { id: "cataclysm:elite_draugr" },
      { id: "cataclysm:aptrgangr" },
      { id: "born_in_chaos_v1:skeleton_thrasher" },
      { id: "legendary_monsters:haunted_knight" },
      { id: "minecraft:stray", hand: "minecraft:bow", armor: "iron", health: 40 },
    ],
    bosses: [
      { id: "legendary_monsters:frostbitten_golem", name: "서리 골렘", health: 220, arena: "frostbitten_temple" },
      { id: "mowziesmobs:frostmaw", name: "프로스트모", health: 250 },
      { id: "legendary_monsters:skeletosaurus", name: "해골 공룡", health: 200, arena: "skeletosaurus_nest" },
    ],
    minions: [{ id: "minecraft:stray", hand: "minecraft:bow" }, { id: "cataclysm:draugr" }],
    floors: { alt: "minecraft:packed_ice", hazard: "minecraft:blue_ice" }, // slippery
    palette: {
      combat: { floor: "minecraft:snow_block", wall: "minecraft:packed_ice", ceil: "minecraft:packed_ice", light: "minecraft:sea_lantern" },
      elite: { floor: "minecraft:snow_block", wall: "minecraft:blue_ice", ceil: "minecraft:packed_ice", light: "minecraft:sea_lantern" },
      boss: { floor: "minecraft:polished_diorite", wall: "minecraft:blue_ice", ceil: "minecraft:packed_ice", light: "minecraft:pearlescent_froglight" },
    },
  },
  ruins: {
    name: "유적",
    color: "green",
    combat: [
      { id: "mobs_of_mythology:kobold" },
      { id: "mobs_of_mythology:kobold_warrior" },
      { id: "mobs_of_mythology:chupacabra" },
      { id: "mobs_of_mythology:sporeling" },
      { id: "born_in_chaos_v1:maggot" },
      { id: "born_in_chaos_v1:corpse_fly" },
      { id: "born_in_chaos_v1:bloody_gadfly" },
      { id: "born_in_chaos_v1:diamond_termite" },
      { id: "born_in_chaos_v1:swarmer" },
      { id: "legendary_monsters:spiky_bug" },
      { id: "cataclysm:koboleton" },
      { id: "species:cliff_hanger" },
      { id: "mowziesmobs:foliaath" },
    ],
    elite: [
      { id: "mobs_of_mythology:basilisk" },
      { id: "mobs_of_mythology:automaton" },
      { id: "born_in_chaos_v1:mother_spider" },
      { id: "legendary_monsters:mossy_golem" },
      { id: "legendary_monsters:ambusher" },
      { id: "cataclysm:wadjet" },
      { id: "cataclysm:kobolediator" },
    ],
    bosses: [
      { id: "legendary_monsters:overgrown_colossus", name: "이끼 거인", health: 170, arena: "mossy_temple" },
      { id: "legendary_monsters:ancient_guardian", name: "고대 수호자", health: 170, arena: "ancient_stronghold" },
      { id: "mowziesmobs:ferrous_wroughtnaut", name: "페로스 로트넛", health: 40, arena: "wroughtnaut_chamber" },
    ],
    minions: [{ id: "mobs_of_mythology:kobold" }, { id: "legendary_monsters:spiky_bug" }],
    floors: { alt: "minecraft:moss_block", hazard: "minecraft:moss_block", hazardAbove: "minecraft:cobweb" }, // cobwebs slow
    palette: {
      combat: { floor: "minecraft:moss_block", wall: "minecraft:mossy_stone_bricks", ceil: "minecraft:cracked_stone_bricks", light: "minecraft:verdant_froglight" },
      elite: { floor: "minecraft:mud_bricks", wall: "minecraft:mossy_stone_bricks", ceil: "minecraft:mossy_cobblestone", light: "minecraft:verdant_froglight" },
      boss: { floor: "minecraft:mud_bricks", wall: "minecraft:chiseled_stone_bricks", ceil: "minecraft:mossy_cobblestone", light: "minecraft:ochre_froglight" },
    },
  },
  // cooking dungeon: ingredient mobs and the chef from the Cooking Boss mod (needs CookingBoss 0.5.0 or later;
  // lettuce enderman, bacon pig and the apprentice chef need 0.6.0 and are skipped while they are missing).
  // A modern, clean kitchen: white tiles, quartz walls, counters with ovens and sinks along the walls.
  // Combat and elite rooms are "stations": a fixed group of mobs per room, named when the run walks in.
  // Elite = the same mob with {Elite:1b} (more health, bigger, glowing, its food's own trait);
  // the apprentice chef is always elite by itself. The boss room is 30 high: the chef's phase 3 top view puts the camera about 23 above the floor.
  kitchen: {
    name: "주방",
    color: "yellow",
    requires: "cookingboss",
    combat: DG_KITCHEN_MOBS.map((id) => ({ id: `cookingboss:${id}` })),
    elite: DG_KITCHEN_MOBS.map((id) => ({ id: `cookingboss:${id}`, nbt: "Elite:1b" })),
    squads: [
      { name: "채소 손질대", mobs: ["onion_zombie", "potato_bug", "lettuce_enderman", "potato_bug", "onion_zombie"] },
      { name: "수프 코너", mobs: ["pumpkin_slime", "tomato_creeper", "pumpkin_slime", "tomato_creeper", "pumpkin_slime"] },
      { name: "그릴 스테이션", mobs: ["pepper_blaze", "bacon_pig", "pepper_blaze", "bacon_pig", "shroom_cow"] },
      { name: "식재료 창고", mobs: ["shroom_cow", "potato_bug", "lettuce_enderman", "onion_zombie", "pumpkin_slime"] },
    ],
    eliteSquads: [
      { name: "숙성실", mobs: ["pumpkin_slime*", "tomato_creeper*"] },
      { name: "매운 그릴", mobs: ["pepper_blaze*", "bacon_pig*"] },
      { name: "견습 요리사의 조리대", mobs: ["apprentice_chef", "onion_zombie*"] },
      { name: "버섯 저장고", mobs: ["shroom_cow*", "lettuce_enderman*"] },
    ],
    bosses: [{ id: "cookingboss:chef_boss", name: "파멸의 셰프", health: 300 }],
    bossCenter: true,
    // CookingBoss 1.1: phase 2 kitchen with its walkway is 21 x 21, the phase 3 frost field 33 x 33 (31 across
    // plus its ice wall), all around the chef: a 35 room (33 inside) holds both without touching the walls
    bossSize: 35, // the chef's kitchen is laid out around where he appears: the middle of the room
    bossMinions: 0, // weapons are off in the kitchen phase, so minions there could never be killed
    minions: [{ id: "cookingboss:potato_bug" }],
    heights: { boss: 30 },
    counters: true,
    // kitchen presets: no balcony (the counters run along the walls), kitchen structures added
    presets: {
      shapes: ["rect", "rect", "long", "octagon", "cross", "ell", "ring"],
      pillars: ["none", "four", "colonnade", "big", "scattered"],
      structures: ["none", "island", "line", "ovens", "dais", "cover", "trenches", "pit"],
      floors: ["plain", "checker", "border", "pattern", "hazard"],
    },
    floors: { alt: "minecraft:light_blue_concrete", hazard: "minecraft:water" }, // hazard: spilt water
    palette: {
      combat: { floor: "minecraft:white_concrete", floor2: "minecraft:light_gray_concrete", wall: "minecraft:quartz_bricks", ceil: "minecraft:smooth_quartz", light: "minecraft:sea_lantern" },
      elite: { floor: "minecraft:white_concrete", floor2: "minecraft:gray_concrete", wall: "minecraft:smooth_quartz", ceil: "minecraft:white_concrete", light: "minecraft:sea_lantern" },
      treasure: { floor: "minecraft:white_concrete", floor2: "minecraft:light_blue_concrete", wall: "minecraft:quartz_bricks", ceil: "minecraft:smooth_quartz", light: "minecraft:sea_lantern" },
      event: { floor: "minecraft:white_concrete", floor2: "minecraft:light_gray_concrete", wall: "minecraft:quartz_bricks", ceil: "minecraft:smooth_quartz", light: "minecraft:sea_lantern" },
      boss: { floor: "minecraft:white_concrete", floor2: "minecraft:light_gray_concrete", wall: "minecraft:quartz_bricks", ceil: "minecraft:smooth_quartz", light: "minecraft:sea_lantern" },
    },
  },
};
// themes whose mod (requires) is missing are left out
const DG_THEME_KEYS = Object.keys(DG_THEMES).filter((k) => !DG_THEMES[k].requires || Platform.isLoaded(DG_THEMES[k].requires));

// Boss arenas: a boss with `arena` fights in its mod's own structure instead of the plain boss room.
// The structure is put together from its template pieces (as the mod does) where the boss room would stand,
// lowered so that its floor is at DG.floorY. Points are [x, z] (or [x, y, z]) in the structure, from its
// north-west corner; y of a point is the floor, people and mobs stand one block above it.
//   pieces: [template, x, y, z]   size: [x, y, z]   floor: y of the floor block in the structure
//   enter: where the run arrives   boss: where the boss appears   chest: the reward chest
//   exit: the return door (2 wide along z, iron bars at x, emerald alcove behind it towards +x)
//   remove: blocks to take out after placing (structure blocks the mod uses as spawn markers)
//   enclose: true puts walls, a floor and a lit ceiling (the theme's boss palette) one block outside the
//   structure, so nobody walks or looks out into the void; fillFloor also fills holes in the structure's floor
// boss may also be [x, y, z] (y: where it stands) when it does not stand on the floor.
// kind "room": a small open structure (a nest, a shrine) set into the middle of the plain boss room instead,
// so the room keeps its walls, doors and entry. Air in the template is skipped. Points are [x, y, z] in the
// template (y: where the boss / chest stands); the template's own mobs are never placed (we summon the boss).
const DG_ARENAS = {
  burning_arena: {
    pieces: [
      ["cataclysm:burning_arena1", 0, 0, 0],
      ["cataclysm:burning_arena2", 0, 0, 38],
      ["cataclysm:burning_arena3", 47, 0, 0],
      ["cataclysm:burning_arena4", 47, 0, 38],
      ["cataclysm:burning_arena5", 0, 48, 0],
      ["cataclysm:burning_arena6", 0, 48, 38],
      ["cataclysm:burning_arena7", 47, 48, 0],
      ["cataclysm:burning_arena8", 47, 48, 38],
    ],
    size: [85, 82, 85],
    floor: 42,
    enclose: true,
    enter: [20, 42],
    boss: [56, 42],
    chest: [42, 52],
    exit: [64, 30],
    remove: [
      [42, 32, 16],
      [46, 47, 37],
      [42, 32, 68],
    ],
  },
  // Legendary Monsters: the knights' hall (stone and indestructible walls, a roof 21 blocks up)
  collapsed_kingdom: {
    pieces: [["legendary_monsters:collapsed_kingdom_arena", 0, 0, 0]],
    size: [47, 25, 58],
    floor: 3,
    enclose: true,
    enter: [23, 18],
    boss: [23, 32],
    chest: [23, 24],
    exit: [43, 27],
    remove: [
      [19, 24, 2],
      [23, 24, 6],
    ],
  },
  // Legendary Monsters: the Overgrown Colossus' mossy ruin (open to the sky, so it gets walls and a ceiling)
  mossy_temple: {
    pieces: [["legendary_monsters:mossy_temple", 0, 0, 0]],
    size: [47, 22, 47],
    floor: 0,
    enclose: true,
    fillFloor: true,
    enter: [5, 23],
    boss: [23, 2, 23],
    chest: [20, 30],
    exit: [47, 26],
    remove: [],
  },
  // Legendary Monsters: the Ancient Guardian's fortress; the fight is in its great hall in the middle
  ancient_stronghold: {
    pieces: [["legendary_monsters:ancient_stronghold", 0, 0, 0]],
    size: [75, 24, 75],
    floor: 0,
    enclose: true,
    enter: [27, 37],
    boss: [40, 37],
    chest: [33, 37],
    exit: [51, 36],
    // its chests and spawners, and the chains of the spawner over the hall
    remove: [
      [24, 1, 24],
      [37, 1, 33],
      [15, 2, 22],
      [22, 2, 59],
      [59, 2, 22],
      [59, 2, 52],
      [59, 2, 58],
      [38, 4, 37],
      [19, 5, 18],
      [19, 5, 54],
      [53, 5, 16],
      [55, 5, 56],
      [23, 6, 57],
      [57, 6, 22],
      [27, 10, 38],
      [42, 11, 28],
      [42, 11, 46],
      [20, 13, 54],
      [54, 13, 22],
      [56, 13, 53],
      [18, 14, 21],
      [21, 14, 55],
      [58, 15, 18],
      [38, 5, 37],
      [38, 6, 37],
      [38, 7, 37],
      [38, 8, 37],
    ],
  },
  // Mowzie's Mobs: the Wroughtnaut's walled chamber (open to the west, where the run comes in)
  wroughtnaut_chamber: {
    kind: "room",
    template: "mowziesmobs:wroughtnaut_chamber",
    size: [19, 7, 19],
    boss: [9, 1, 9],
    chest: [9, 1, 9],
    remove: [],
  },
  // Legendary Monsters: the Frostbitten Golem's domed shrine
  frostbitten_temple: {
    kind: "room",
    template: "legendary_monsters:frostbitten_temple2",
    size: [21, 14, 21],
    boss: [12, 1, 10],
    chest: [10, 1, 10],
    remove: [],
  },
  // Legendary Monsters: the Lava Eater's basalt nest
  lava_eater_spawn: {
    kind: "room",
    template: "legendary_monsters:lava_eater_spawn",
    size: [19, 9, 19],
    boss: [9, 1, 9],
    chest: [9, 1, 9],
    remove: [
      [3, 1, 1],
      [14, 1, 15],
    ],
  },
  // Legendary Monsters: the Skeletosaurus' bone nest (the boss sleeps on the mound in the middle)
  skeletosaurus_nest: {
    kind: "room",
    template: "legendary_monsters:skeletosaurus_nest",
    size: [29, 12, 29],
    boss: [14, 3, 14],
    chest: [9, 1, 14],
    remove: [
      [3, 1, 8],
      [27, 1, 20],
      [12, 2, 18],
    ],
  },
};

// =====================================================================================================
// Map generation (pure JavaScript, no Minecraft calls: the same seed always gives the same map)
// =====================================================================================================

/** Park-Miller random numbers: exact in JavaScript doubles, so the same on every machine. */
const dgRandom = (seed) => {
  let state = Math.abs(Math.floor(seed)) % 2147483647;
  if (state <= 0) state += 2147483646;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return (state - 1) / 2147483646;
  };
  return {
    next: next,
    int: (n) => Math.floor(next() * n), // 0 .. n-1
    pick: (list) => list[Math.floor(next() * list.length)],
  };
};

const dgPickType = (rng, column) => {
  let weights = DG.weights;
  let types = ["combat", "elite", "treasure", "event"].filter((t) => t !== "elite" || column + 1 >= DG.eliteFromColumn);
  let total = 0;
  types.forEach((t) => (total += weights[t]));
  let roll = rng.next() * total;
  for (let i = 0; i < types.length; i++) {
    roll -= weights[types[i]];
    if (roll < 0) return types[i];
  }
  return types[types.length - 1];
};

/**
 * Links two columns without crossing paths: a staircase walk that moves down column a, column b or both.
 * Every room gets at least one way in and one way out.
 */
const dgLinkColumns = (rng, a, b) => {
  let links = [];
  let i = 0;
  let j = 0;
  links.push([i, j]);
  while (i < a - 1 || j < b - 1) {
    let step;
    if (i === a - 1) step = 1;
    else if (j === b - 1) step = 0;
    else step = rng.int(3); // 0: next in a, 1: next in b, 2: both
    if (step === 0 || step === 2) i++;
    if (step === 1 || step === 2) j++;
    links.push([i, j]);
  }
  return links;
};

/** Builds the map of a run. Node ids are their index in `nodes`. */
const dgGenerateMap = (seed, forceTheme) => {
  let rng = dgRandom(seed);
  let nodes = [];
  let columns = [];
  for (let c = 0; c < DG.columns; c++) {
    let last = c === DG.columns - 1;
    let count = c === 0 || last ? 1 : DG.minRooms + rng.int(DG.maxRooms - DG.minRooms + 1);
    let ids = [];
    for (let r = 0; r < count; r++) {
      let type = c === 0 ? "combat" : last ? "boss" : dgPickType(rng, c);
      let sizes = type === "elite" ? DG.eliteSizes : DG.roomSizes;
      let size = type === "boss" ? DG.bossSize : rng.pick(sizes);
      let width = type === "boss" ? DG.bossSize : rng.pick(sizes);
      nodes.push({
        id: nodes.length,
        column: c,
        lane: r,
        lanes: count,
        type: type,
        w: width, // along x (entry west, doors east)
        l: size, // along z
        // terrain preset of a combat or elite room (see DG_LAYOUTS; the theme decides which ones it uses)
        layout: type === "combat" || type === "elite" ? Math.floor(rng.next() * 1000) : null,
        event: type === "event" ? rng.pick(["spring", "altar", "challenge", "gamble"]) : null,
        next: [],
      });
      ids.push(nodes.length - 1);
    }
    columns.push(ids);
  }
  for (let c = 0; c < DG.columns - 1; c++) {
    dgLinkColumns(rng, columns[c].length, columns[c + 1].length).forEach((link) => {
      let from = nodes[columns[c][link[0]]];
      let to = columns[c + 1][link[1]];
      if (from.next.indexOf(to) === -1) from.next.push(to);
    });
  }
  nodes.forEach((n) => n.next.sort((x, y) => nodes[x].lane - nodes[y].lane));
  // theme and boss come from their own random numbers, so a seed still gives the same rooms as before
  let themeRng = dgRandom(seed + 7919);
  for (let i = 0; i < 12; i++) themeRng.next(); // the first numbers of close seeds are close too: skip them
  let forced = forceTheme || DG.theme;
  let theme = forced && DG_THEMES[forced] ? forced : DG_THEME_KEYS[themeRng.int(DG_THEME_KEYS.length)];
  let boss = themeRng.int(DG_THEMES[theme].bosses.length);
  // a theme can want a bigger boss room (the kitchen: the chef's 31-wide frost field)
  let bossSize = DG_THEMES[theme].bossSize;
  if (bossSize) nodes.forEach((n) => {
    if (n.type === "boss") {
      n.w = bossSize;
      n.l = bossSize;
    }
  });
  return { seed: seed, theme: theme, boss: boss, nodes: nodes, columns: columns };
};

/** The theme of a run (runs saved before themes existed get the graveyard). */
const dgTheme = (run) => DG_THEMES[run.map.theme] || DG_THEMES.graveyard;

/** Inside height + floor and ceiling of a room. */
const dgHeight = (node, run) => {
  let own = run ? dgTheme(run).heights : null; // a theme can make a room type taller (kitchen: the chef's camera)
  if (own && own[node.type]) return own[node.type];
  return node.type === "boss" ? DG.bossHeight : node.type === "elite" ? DG.eliteHeight : DG.roomHeight;
};

/** Where a room of a run stands. */
const dgRoomOrigin = (run, node) => ({
  x: run.originX + node.column * DG.roomSpacing,
  y: DG.floorY,
  z: run.originZ + node.lane * DG.roomSpacing,
});

/** The exit doors of a room: one per next room (2 wide, 3 high, in the east wall), or one way home after the boss. */
const dgDoors = (run, node) => {
  let o = dgRoomOrigin(run, node);
  let arena = dgArenaOf(run, node);
  if (arena) return [{ x: o.x + arena.exit[0], z: o.z + arena.exit[1], target: -1 }];
  let targets = node.type === "boss" ? [-1] : node.next;
  let doors = [];
  for (let i = 0; i < targets.length; i++) {
    let z = o.z + Math.round(((i + 1) * node.l) / (targets.length + 1)) - 1;
    doors.push({ x: o.x + node.w - 1, z: z, target: targets[i] });
  }
  return doors;
};

// =====================================================================================================
// Minecraft helpers
// =====================================================================================================
const $DgRegistries = Java.loadClass("net.minecraft.core.registries.BuiltInRegistries");
const $DgRL = Java.loadClass("net.minecraft.resources.ResourceLocation");
const $DgBlockPos = Java.loadClass("net.minecraft.core.BlockPos");
const $DgAABB = Java.loadClass("net.minecraft.world.phys.AABB");
const $DgLiving = Java.loadClass("net.minecraft.world.entity.LivingEntity");
const $DgEntity = Java.loadClass("net.minecraft.world.entity.Entity");
const $DgIntArg = Java.loadClass("com.mojang.brigadier.arguments.IntegerArgumentType");

const dgStates = {};
const dgState = (id) => {
  if (!dgStates[id]) dgStates[id] = $DgRegistries.BLOCK.get($DgRL.parse(id)).defaultBlockState();
  return dgStates[id];
};
/** Sets a block without neighbour updates (flag 2). Loads the chunk if needed. */
/**
 * Loads the chunks of a box (and one chunk around it) before building there. Some blocks look at their
 * neighbours when placed (a jack o'lantern checks for a golem shape), and that fails in a chunk not loaded yet.
 */
const dgLoadArea = (level, x0, z0, x1, z1) => {
  if (dgRec) {
    dgRec.areas.push([x0, z0, x1, z1]); // loaded when the blocks are really set
    return;
  }
  for (let cx = (x0 >> 4) - 1; cx <= (x1 >> 4) + 1; cx++) {
    for (let cz = (z0 >> 4) - 1; cz <= (z1 >> 4) + 1; cz++) level.getChunk(cx, cz);
  }
};

/**
 * While a room is planned (dgPlanNode), block changes are only written down in dgRec and set later, a few
 * every tick (dgBuildWork). Reads made while planning see the planned blocks first.
 */
let dgRec = null;
const dgSetState = (level, x, y, z, state) => {
  if (dgRec) {
    dgRec.ops.push([x, y, z, state]);
    dgRec.map[`${x},${y},${z}`] = state;
  } else level.setBlock(new $DgBlockPos(x, y, z), state, 2);
};
const dgSet = (level, x, y, z, id) => dgSetState(level, x, y, z, dgState(id));
const dgIsAir = (level, x, y, z) => {
  if (dgRec) {
    let planned = dgRec.map[`${x},${y},${z}`];
    if (planned !== undefined) return planned.isAir();
  }
  return level.getBlockState(new $DgBlockPos(x, y, z)).isAir();
};
/** Runs fn now, or (while planning) at its turn among the planned blocks. */
const dgLater = (fn) => {
  if (dgRec) dgRec.ops.push(fn);
  else fn();
};

const dgCommand = (server, command) => server.runCommandSilent(`execute in ${DG.dimension} run ${command}`);

// Colour names used below -> the KubeJS text methods that set them.
const DG_COLORS = {
  red: "red",
  dark_red: "darkRed",
  light_purple: "lightPurple",
  gold: "gold",
  yellow: "yellow",
  aqua: "aqua",
  green: "green",
  gray: "gray",
  dark_gray: "darkGray",
  white: "white",
};
const dgText = (text, color) => {
  let t = Text.of(text);
  return color && DG_COLORS[color] ? t[DG_COLORS[color]]() : t;
};

const dgIsDungeon = (level) => String(level.dimension) === DG.dimension;

// =====================================================================================================
// Building
// =====================================================================================================

/** Builds one room: hollow box, lights in the ceiling, pillars, closed exit doors with a marker over each. */
const dgBuildRoom = (level, run, node) => {
  if (dgArenaOf(run, node)) return; // built piece by piece in the background (dgArenaWork)
  let o = dgRoomOrigin(run, node);
  dgLoadArea(level, o.x - 1, o.z - 1, o.x + node.w + DG.doorDepth + 2, o.z + node.l + 1);
  let p = dgTheme(run).palette[node.type] || DG_PALETTE[node.type];
  let x2 = o.x + node.w - 1;
  let z2 = o.z + node.l - 1;
  let y2 = o.y + dgHeight(node, run) - 1;
  for (let x = o.x; x <= x2; x++) {
    for (let z = o.z; z <= z2; z++) {
      let edge = x === o.x || x === x2 || z === o.z || z === z2;
      // floor2: big 2x2 tiles in two colours (the kitchen)
      dgSet(level, x, o.y, z, p.floor2 && (((x - o.x) >> 1) + ((z - o.z) >> 1)) % 2 === 1 ? p.floor2 : p.floor);
      let lamp = !edge && (x - o.x) % 4 === 2 && (z - o.z) % 4 === 2;
      dgSet(level, x, y2, z, lamp ? p.light : p.ceil);
      if (edge) for (let y = o.y + 1; y < y2; y++) dgSet(level, x, y, z, p.wall);
    }
  }
  dgBuildPreset(level, run, node, o, p, y2);
  if (dgTheme(run).counters) dgBuildCounters(level, run, node, o); // the boss's kitchen (15x15) stays clear of them
  dgBuildDoors(level, run, node);
  // where you arrive: a marker of the room's own type in the west wall
  dgSet(level, o.x, o.y + 4, o.z + Math.floor(node.l / 2), DG_TYPE[node.type].marker);
};

// =====================================================================================================
// Room presets: combat, elite, treasure and event rooms of the same size still look and play differently.
// Every room gets one shape, one pillar layout, one structure and one floor, picked by the seed (the same
// seed builds the same rooms). The entry (3 blocks in from the west wall), the doors' approach (4 blocks in
// front of the east wall) and the kitchen counters along the walls always stay clear. Treasure and event
// rooms skip everything that fills the middle (their chest or altar stands there).
// =====================================================================================================

// shapes: cells that become solid wall, full height
const DG_SHAPES = {
  rect: { name: "사각형", solid: (x, z, w, l) => false },
  long: {
    name: "긴 방",
    // north and south bands closed in the middle of the room: a long hall about twice as long as wide
    solid: (x, z, w, l) => x >= 4 && x <= w - 6 && (z < Math.floor(l / 4) || z > l - 1 - Math.floor(l / 4)),
  },
  octagon: {
    name: "팔각형",
    solid: (x, z, w, l) => {
      let c = Math.floor(Math.min(w, l) / 4);
      let dx = Math.min(x, w - 1 - x);
      let dz = Math.min(z, l - 1 - z);
      return dx + dz < c;
    },
  },
  cross: {
    name: "십자형",
    solid: (x, z, w, l) => {
      let a = Math.floor(w / 4);
      let b = Math.floor(l / 4);
      return (x < a || x > w - 1 - a) && (z < b || z > l - 1 - b) && x >= 0;
    },
  },
  ell: {
    name: "L자형",
    // one western corner closed (the entry is in the middle of the west wall, the doors are east)
    solid: (x, z, w, l, flip) => x < Math.floor(w * 0.4) && (flip ? z > l - 1 - Math.floor(l * 0.4) : z < Math.floor(l * 0.4)),
  },
  ring: {
    name: "고리형",
    center: true,
    solid: (x, z, w, l) => Math.abs(x - (w - 1) / 2) <= w / 6 && Math.abs(z - (l - 1) / 2) <= l / 6,
  },
};

// pillars: [x, z] positions of full-height pillars
const DG_PILLARS = {
  none: { name: "기둥 없음", at: (w, l, r) => [] },
  four: {
    name: "기둥 4개",
    at: (w, l, r) => {
      let out = [];
      [[Math.floor(w / 4), Math.floor(l / 4)], [w - 2 - Math.floor(w / 4), Math.floor(l / 4)], [Math.floor(w / 4), l - 2 - Math.floor(l / 4)], [w - 2 - Math.floor(w / 4), l - 2 - Math.floor(l / 4)]].forEach((c) =>
        out.push([c[0], c[1]], [c[0] + 1, c[1]], [c[0], c[1] + 1], [c[0] + 1, c[1] + 1])
      );
      return out;
    },
  },
  colonnade: {
    name: "열주",
    at: (w, l, r) => {
      let out = [];
      for (let x = 6; x <= w - 7; x += 4) out.push([x, Math.round(l / 3)], [x, l - 1 - Math.round(l / 3)]);
      return out;
    },
  },
  big: {
    name: "가운데 큰 기둥",
    center: true,
    at: (w, l, r) => {
      let out = [];
      let cx = Math.floor(w / 2);
      let cz = Math.floor(l / 2);
      for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) out.push([x, z]);
      return out;
    },
  },
  scattered: {
    name: "흩어진 기둥",
    at: (w, l, r) => {
      let out = [];
      // random places in the north half, mirrored to the south: left-right symmetric seen from the entry
      let n = Math.max(2, Math.floor((w * l) / 180));
      let half = Math.floor((l - 1) / 2);
      for (let i = 0; i < n; i++) {
        let x = 5 + r.int(w - 10);
        let z = 4 + r.int(Math.max(1, half - 5));
        out.push([x, z], [x, l - 1 - z]);
      }
      return out;
    },
  },
};

// structures: [x, z, height, kind] columns (kind: wall, low, raise, counter, oven, pit) or special builders
const DG_STRUCTURES = {
  none: { name: "구조 없음", cells: (w, l) => [] },
  dais: {
    name: "가운데 단",
    center: true,
    cells: (w, l) => dgRect(Math.floor(w / 2) - Math.floor(w / 6), Math.floor(l / 2) - Math.floor(l / 6), Math.floor(w / 2) + Math.floor(w / 6), Math.floor(l / 2) + Math.floor(l / 6), 1, "raise"),
  },
  terrace: {
    name: "테라스",
    cells: (w, l) => dgRect(4, 3, w - 6, 4, 1, "raise").concat(dgRect(4, l - 5, w - 6, l - 4, 1, "raise")),
  },
  cover: {
    name: "엄폐벽",
    cells: (w, l) => {
      let cx = Math.floor(w / 2);
      let cz = Math.floor(l / 2);
      let a = Math.floor(w / 5);
      let b = Math.floor(l / 4);
      return dgRect(cx - a - 2, cz - b, cx - a + 2, cz - b, 2, "low")
        .concat(dgRect(cx + a - 2, cz + b, cx + a + 2, cz + b, 2, "low"))
        .concat(dgRect(cx - a, cz + b - 1, cx - a, cz + b + 1, 2, "low"))
        .concat(dgRect(cx + a, cz - b - 1, cx + a, cz - b + 1, 2, "low"));
    },
  },
  trenches: {
    name: "참호",
    cells: (w, l) => {
      let out = [];
      let cz = Math.floor(l / 2);
      [Math.floor(w / 3), w - 1 - Math.floor(w / 3)].forEach((x, i) => {
        let gap = i === 0 ? cz - Math.floor(l / 4) : cz + Math.floor(l / 4);
        for (let z = 3; z <= l - 4; z++) if (Math.abs(z - gap) > 1) out.push([x, z, 1, "low"]);
      });
      return out;
    },
  },
  balcony: {
    name: "2층 발코니",
    noCounters: true,
    cells: (w, l) => {
      let out = [];
      [[1, 2], [l - 3, l - 2]].forEach((zz) => {
        for (let z = zz[0]; z <= zz[1]; z++) {
          out.push([4, z, 1, "raise"], [5, z, 2, "raise"]);
          for (let x = 6; x <= w - 6; x++) out.push([x, z, 3, "deck"]);
        }
      });
      return out;
    },
  },
  pit: {
    name: "구덩이",
    center: true,
    cells: (w, l) => dgRect(Math.floor(w / 2) - Math.floor(w / 5), Math.floor(l / 2) - Math.floor(l / 5), Math.floor(w / 2) + Math.floor(w / 5), Math.floor(l / 2) + Math.floor(l / 5), 2, "pit"),
  },
  hill: {
    name: "계단식 언덕",
    center: true,
    cells: (w, l) => {
      let cx = Math.floor(w / 2);
      let cz = Math.floor(l / 2);
      let a = Math.floor(w / 4);
      let b = Math.floor(l / 4);
      let out = [];
      for (let x = cx - a; x <= cx + a; x++) {
        for (let z = cz - b; z <= cz + b; z++) {
          let ring = Math.max(Math.abs(x - cx) / Math.max(1, a), Math.abs(z - cz) / Math.max(1, b));
          out.push([x, z, ring > 0.66 ? 1 : ring > 0.33 ? 2 : 3, "raise"]);
        }
      }
      return out;
    },
  },
  // kitchen only
  island: {
    name: "아일랜드 조리대",
    center: true,
    cells: (w, l) => dgRect(Math.floor(w / 3), Math.floor(l / 2), w - 1 - Math.floor(w / 3), Math.floor(l / 2) + 1, 1, "counter"),
  },
  line: {
    name: "주방 라인",
    cells: (w, l) => dgRect(7, Math.round(l / 3), w - 8, Math.round(l / 3), 1, "counter").concat(dgRect(7, l - 1 - Math.round(l / 3), w - 8, l - 1 - Math.round(l / 3), 1, "counter")),
  },
  ovens: {
    name: "오븐 줄",
    cells: (w, l) => {
      let out = [];
      for (let x = 6; x <= w - 7; x += 3) out.push([x, Math.floor(l / 2) - 3, 2, "oven"], [x, Math.floor(l / 2) + 3, 2, "oven"]);
      return out;
    },
  },
};

// floors: how the floor blocks are laid out (alt and hazard blocks come from the theme's floors)
const DG_FLOORS = {
  plain: { name: "기본 바닥" },
  checker: { name: "체크무늬" },
  border: { name: "테두리 띠" },
  pattern: { name: "가운데 무늬" },
  hazard: { name: "위험 바닥" },
};

const DG_PRESET_LISTS = {
  shapes: ["rect", "rect", "long", "octagon", "cross", "ell", "ring"],
  pillars: ["none", "four", "colonnade", "big", "scattered"],
  structures: ["none", "dais", "terrace", "cover", "trenches", "balcony", "pit", "hill"],
  floors: ["plain", "checker", "border", "pattern", "hazard"],
};

const dgRect = (x0, z0, x1, z1, h, kind) => {
  let out = [];
  for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) out.push([x, z, h, kind]);
  return out;
};

/**
 * The preset of a room: { shape, flip, pillars, structure, floor } (keys), picked by the run's seed. Old saved
 * runs (no node.layout) keep their plain room. Treasure and event rooms never get anything in the middle.
 */
const dgPresetOf = (run, node) => {
  if (node.type === "boss") return null;
  let layout = node.layout;
  // treasure and event rooms draw no number from the map's random numbers (that would change every seed's map)
  if ((layout === undefined || layout === null) && (node.type === "treasure" || node.type === "event")) layout = 500 + node.id * 7919;
  if (layout === undefined || layout === null) {
    if (node.type !== "combat" && node.type !== "elite") return null;
    return { shape: "rect", pillars: node.pillars ? "four" : "none", structure: "none", floor: "plain", flip: false, seed: 1 };
  }
  let theme = dgTheme(run);
  let lists = theme.presets || DG_PRESET_LISTS;
  let r = dgRandom(Math.abs(run.map.seed * 7 + node.id * 1013 + layout * 31) + 1);
  for (let i = 0; i < 12; i++) r.next(); // close seeds give close first numbers: skip them
  let middle = node.type === "combat" || node.type === "elite";
  let pick = (list, table, ok) => {
    let options = list.filter((k) => table[k] && ok(table[k]));
    return options.length > 0 ? options[r.int(options.length)] : list[0];
  };
  let shape = pick(lists.shapes, DG_SHAPES, (v) => middle || !v.center);
  let ringed = !!DG_SHAPES[shape].center;
  let pillars = pick(lists.pillars, DG_PILLARS, (v) => (middle && !ringed) || !v.center);
  let bigPillar = !!DG_PILLARS[pillars].center;
  let structure = pick(lists.structures, DG_STRUCTURES, (v) => (middle && !ringed && !bigPillar) || !v.center);
  let floor = pick(lists.floors, DG_FLOORS, () => true);
  return { shape: shape, flip: r.next() < 0.5, pillars: pillars, structure: structure, floor: floor, seed: Math.floor(r.next() * 100000) + 1 };
};

/** Cells that must stay open: the entry (west, middle) and the approach to each door (east). */
const dgReservedFn = (run, node, o) => {
  let doorZ = dgDoors(run, node).map((d) => d.z - o.z);
  let mid = Math.floor(node.l / 2);
  return (x, z) => (x <= 3 && Math.abs(z - mid) <= 2) || (x >= node.w - 5 && doorZ.some((dz) => z >= dz - 1 && z <= dz + 2));
};

/** Builds a room's preset (after the plain box, before the counters and doors). */
const dgBuildPreset = (level, run, node, o, p, y2) => {
  let preset = dgPresetOf(run, node);
  if (!preset) return;
  let theme = dgTheme(run);
  let floors = theme.floors || DG_FLOOR_BLOCKS;
  let w = node.w;
  let l = node.l;
  let r = dgRandom(preset.seed);
  for (let i = 0; i < 12; i++) r.next(); // the first numbers of a small seed are small too
  let reserved = dgReservedFn(run, node, o);
  let middle = node.type === "combat" || node.type === "elite";
  let solid = {};
  // 1. shape: closed cells are wall from floor to ceiling
  let shape = DG_SHAPES[preset.shape];
  for (let x = 1; x < w - 1; x++) {
    for (let z = 1; z < l - 1; z++) {
      if (!shape.solid(x, z, w, l, preset.flip) || reserved(x, z)) continue;
      solid[x + "," + z] = true;
      for (let y = o.y + 1; y < y2; y++) dgSet(level, o.x + x, y, o.z + z, p.wall);
    }
  }
  let free = (x, z) => x >= 1 && z >= 1 && x < w - 1 && z < l - 1 && !solid[x + "," + z] && !reserved(x, z);
  // 2. floor: patterns in the theme's second floor block, hazard patches
  let cx = (w - 1) / 2;
  let cz = (l - 1) / 2;
  for (let x = 1; x < w - 1; x++) {
    for (let z = 1; z < l - 1; z++) {
      if (solid[x + "," + z]) continue;
      let alt = false;
      if (preset.floor === "checker") alt = ((x >> 1) + (z >> 1)) % 2 === 1;
      else if (preset.floor === "border") alt = x <= 2 || z <= 2 || x >= w - 3 || z >= l - 3;
      else if (preset.floor === "pattern") {
        let d = Math.sqrt((x - cx) * (x - cx) + (z - cz) * (z - cz));
        let rad = Math.min(w, l) / 4;
        alt = Math.abs(d - rad) < 0.8 || (d < rad && (Math.abs(x - cx) < 1 || Math.abs(z - cz) < 1));
      }
      if (alt) dgSet(level, o.x + x, o.y, o.z + z, floors.alt);
    }
  }
  if (preset.floor === "hazard") {
    let patches = Math.max(3, Math.floor((w * l) / 120));
    for (let i = 0; i < patches; i++) {
      let px = 5 + r.int(Math.max(1, w - 11));
      let pz = 4 + r.int(Math.max(1, l - 9));
      for (let x = px; x <= px + 1; x++) for (let z = pz; z <= pz + 1; z++) if (free(x, z)) dgHazard(level, o.x + x, o.y, o.z + z, floors);
    }
  }
  // 3. pillars
  DG_PILLARS[preset.pillars].at(w, l, r).forEach((c) => {
    if (!free(c[0], c[1])) return;
    // the chest or altar in the middle of a treasure or event room needs air above it
    if (!middle && Math.abs(c[0] - Math.floor(w / 2)) <= 2 && Math.abs(c[1] - Math.floor(l / 2)) <= 2) return;
    for (let y = o.y + 1; y < y2; y++) dgSet(level, o.x + c[0], y, o.z + c[1], p.wall);
  });
  // 4. structure
  let i = 0;
  DG_STRUCTURES[preset.structure].cells(w, l).forEach((c) => {
    let x = c[0];
    let z = c[1];
    let deck = c[3] === "deck" || c[3] === "raise";
    // the balcony runs along the walls: only the shape may stop it, not the reserved strips
    if (c[3] === "deck" ? solid[x + "," + z] : !free(x, z)) return;
    let wx = o.x + x;
    let wz = o.z + z;
    if (c[3] === "pit") {
      dgSet(level, wx, o.y, wz, "minecraft:air");
      dgSet(level, wx, o.y - 1, wz, "minecraft:air");
      dgSet(level, wx, o.y - 2, wz, p.floor);
      // the pit's sides: anything next to it that is not pit gets a wall under the floor
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach((d) => {
        dgSetIfAir(level, wx + d[0], o.y - 1, wz + d[1], p.wall);
        dgSetIfAir(level, wx + d[0], o.y - 2, wz + d[1], p.wall);
      });
      return;
    }
    if (c[3] === "deck") {
      dgSet(level, wx, o.y + c[2], wz, p.floor);
      return;
    }
    for (let y = o.y + 1; y <= o.y + c[2]; y++) {
      let id = p.wall;
      if (c[3] === "raise") id = p.floor;
      else if (c[3] === "counter") id = i % 6 === 2 ? "minecraft:smoker" : "minecraft:smooth_quartz";
      else if (c[3] === "oven") id = y === o.y + 1 ? "minecraft:blast_furnace" : "minecraft:smoker";
      dgSet(level, wx, y, wz, id);
    }
    i++;
  });
};

const dgSetIfAir = (level, x, y, z, id) => {
  if (dgIsAir(level, x, y, z)) dgSet(level, x, y, z, id);
};

/** A hazard floor block: magma, ice or soul sand in the floor, cobwebs or a water puddle (kept from running out). */
const dgHazard = (level, x, y, z, floors) => {
  if (floors.hazardAbove) {
    dgSet(level, x, y + 1, z, floors.hazardAbove);
    return;
  }
  if (floors.hazard === "minecraft:water") dgSet(level, x, y - 1, z, "minecraft:white_concrete");
  dgSet(level, x, y, z, floors.hazard);
};

// default second floor block and hazard (themes set their own)
const DG_FLOOR_BLOCKS = { alt: "minecraft:polished_andesite", hazard: "minecraft:magma_block" };

/** Kitchen counters along the north and south walls: white worktops with an oven, a sink and a cupboard here and there. */
const dgBuildCounters = (level, run, node, o) => {
  let pattern = ["minecraft:smooth_quartz", "minecraft:smoker", "minecraft:smooth_quartz", "minecraft:smooth_quartz", "minecraft:water_cauldron", "minecraft:smooth_quartz", "minecraft:barrel"];
  [1, node.l - 2].forEach((dz) => {
    for (let dx = 3; dx <= node.w - 4; dx++) {
      let id = pattern[(dx - 3) % pattern.length];
      if (!dgIsAir(level, o.x + dx, o.y + 1, o.z + dz)) continue; // a preset's wall
      if ((dx - 3) % 9 === 8) {
        // a fridge: two blocks of steel with a cupboard over it
        dgSet(level, o.x + dx, o.y + 1, o.z + dz, "minecraft:iron_block");
        dgSet(level, o.x + dx, o.y + 2, o.z + dz, "minecraft:iron_block");
        dgSet(level, o.x + dx, o.y + 3, o.z + dz, "minecraft:white_concrete");
        continue;
      }
      if (id === "minecraft:water_cauldron") {
        dgSetState(level, o.x + dx, o.y + 1, o.z + dz, dgState(id).setValue($DgCauldronLevel, $DgInteger.valueOf(3)));
      } else dgSet(level, o.x + dx, o.y + 1, o.z + dz, id);
      // cupboards on the wall above every other worktop
      if (dx % 2 === 1) dgSet(level, o.x + dx, o.y + 3, o.z + dz, "minecraft:white_concrete");
    }
  });
};

/** The exit doors of a room: iron bars, a marker over each and an emerald alcove behind. */
const dgBuildDoors = (level, run, node) => {
  let o = dgRoomOrigin(run, node);
  dgDoors(run, node).forEach((door) => {
    let marker = door.target === -1 ? DG_TYPE.exit.marker : DG_TYPE[run.map.nodes[door.target].type].marker;
    for (let dz = 0; dz < 2; dz++) {
      for (let y = o.y + 1; y <= o.y + 3; y++) dgSet(level, door.x, y, door.z + dz, "minecraft:iron_bars");
      dgSet(level, door.x, o.y + 4, door.z + dz, marker);
    }
    // the alcove behind the door: air inside, doorBlock all around (floor, sides, ceiling, back)
    for (let x = door.x + 1; x <= door.x + DG.doorDepth + 1; x++) {
      for (let z = door.z - 1; z <= door.z + 2; z++) {
        for (let y = o.y; y <= o.y + 4; y++) {
          let inside = x <= door.x + DG.doorDepth && z >= door.z && z <= door.z + 1 && y >= o.y + 1 && y <= o.y + 3;
          dgSet(level, x, y, z, inside ? "minecraft:air" : DG.doorBlock);
        }
      }
    }
  });
};

const $DgCauldronLevel = Java.loadClass("net.minecraft.world.level.block.LayeredCauldronBlock").LEVEL;
const $DgInteger = Java.loadClass("java.lang.Integer");
const $DgPlaceSettings = Java.loadClass("net.minecraft.world.level.levelgen.structure.templatesystem.StructurePlaceSettings");
const $DgIgnoreProcessor = Java.loadClass("net.minecraft.world.level.levelgen.structure.templatesystem.BlockIgnoreProcessor");
const $DgBoundingBox = Java.loadClass("net.minecraft.world.level.levelgen.structure.BoundingBox");
const $DgTicketType = Java.loadClass("net.minecraft.server.level.TicketType");
const $DgChunkPos = Java.loadClass("net.minecraft.world.level.ChunkPos");

/** The arena entry of a node's boss (either kind), or null. */
const dgArenaEntry = (run, node) => {
  if (node.type !== "boss") return null;
  let boss = dgBossOf(run);
  return boss.arena ? DG_ARENAS[boss.arena] || null : null;
};

/** The boss arena of a node (a whole structure instead of the room), or null for a plain room. */
const dgArenaOf = (run, node) => {
  let arena = dgArenaEntry(run, node);
  return arena && arena.kind !== "room" ? arena : null;
};

/** The structure set into a plain boss room (kind "room"), or null. */
const dgDecorOf = (run, node) => {
  let arena = dgArenaEntry(run, node);
  return arena && arena.kind === "room" ? arena : null;
};

/** World corner of a "room" structure: centred in the room, its y 0 on the room floor. */
const dgDecorBase = (run, node, decor) => {
  let o = dgRoomOrigin(run, node);
  return { x: o.x + Math.floor((node.w - decor.size[0]) / 2), y: o.y, z: o.z + Math.floor((node.l - decor.size[2]) / 2) };
};

/** A point of a "room" structure in the world (y: where to stand). */
const dgDecorPoint = (run, node, decor, p) => {
  let b = dgDecorBase(run, node, decor);
  return { x: b.x + p[0], y: b.y + p[1], z: b.z + p[2] };
};

/** Places a structure template; the mod's own mobs in it are left out. */
const dgPlaceTemplate = (level, id, x, y, z, skipAir) => {
  let pos = new $DgBlockPos(x, y, z);
  let template = level.getServer().getStructureManager().get($DgRL.parse(id));
  if (!template.isPresent()) throw `구조물 템플릿 없음: ${id}`;
  let place = (box) => {
    let settings = new $DgPlaceSettings();
    settings.setIgnoreEntities(true);
    if (skipAir) settings.addProcessor($DgIgnoreProcessor.STRUCTURE_AND_AIR);
    if (box) settings.setBoundingBox(box);
    template.get().placeInWorld(level, pos, pos, settings, level.getRandom(), 2);
  };
  if (!dgRec) {
    place(null);
    return;
  }
  // while planning: in x slices, one slice per step, so a big structure is spread over many ticks
  let size = template.get().getSize();
  let sx = size.getX();
  let sy = size.getY();
  let sz = size.getZ();
  let step = Math.max(1, Math.floor(DG.templateSliceBlocks / Math.max(1, sy * sz)));
  let ystep = step > 1 ? sy : Math.max(1, Math.floor(DG.templateSliceBlocks / Math.max(1, sz)));
  for (let dx = 0; dx < sx; dx += step) {
    for (let dy = 0; dy < sy; dy += ystep) {
      let box = new $DgBoundingBox(x + dx, y + dy, z, x + Math.min(sx, dx + step) - 1, y + Math.min(sy, dy + ystep) - 1, z + sz - 1);
      dgRec.ops.push(() => place(box));
    }
  }
};

/** World corner of an arena (its floor at DG.floorY). */
const dgArenaBase = (run, node, arena) => {
  let o = dgRoomOrigin(run, node);
  return { x: o.x, y: o.y - arena.floor, z: o.z };
};

/** The boss node of a run when it fights in an arena (or a room with a structure), else null. */
const dgArenaNode = (run) => {
  let node = run.map.nodes[run.map.nodes.length - 1];
  return dgArenaEntry(run, node) ? node : null;
};

/**
 * Builds one step of a run's arena: a template piece per call, then the marker blocks out and the return door.
 * Called every tick while the run is on its way, so the arena is ready long before the boss room without one
 * big freeze. Returns false once the arena is done (run.arenaStep counts the steps, kept with the run).
 */
const dgArenaWork = (level, run) => {
  let node = dgArenaNode(run);
  if (!node) return false;
  let step = run.arenaStep || 0;
  let box = dgClearBounds(run, node);
  dgLoadArea(level, box.x0, box.z0, box.x1, box.z1);
  let decor = dgDecorOf(run, node);
  if (decor) {
    // the plain room is already there (built at the start): the structure goes into it in one step
    if (step > 0) return false;
    let b = dgDecorBase(run, node, decor);
    dgStep(`구조물 ${decor.template}`, () => {
      // a layer under the structure, so its lava or water (set into the floor) cannot run out below the room
      for (let x = b.x - 1; x <= b.x + decor.size[0]; x++) {
        for (let z = b.z - 1; z <= b.z + decor.size[2]; z++) dgSet(level, x, b.y - 1, z, DG.doorBlock);
      }
      dgPlaceTemplate(level, decor.template, b.x, b.y, b.z, true);
      decor.remove.forEach((r) => dgSet(level, b.x + r[0], b.y + r[1], b.z + r[2], "minecraft:air"));
    });
    run.arenaStep = 1;
    return true;
  }
  let arena = dgArenaOf(run, node);
  // the walls go up a few x rows per step
  let wallSteps = arena.enclose ? Math.ceil((arena.size[0] + 2) / DG.encloseRowsPerStep) : 0;
  let last = arena.pieces.length + wallSteps;
  if (step > last) return false;
  let b = dgArenaBase(run, node, arena);
  if (step < arena.pieces.length) {
    let piece = arena.pieces[step];
    dgStep(`구조물 ${piece[0]}`, () => dgPlaceTemplate(level, piece[0], b.x + piece[1], b.y + piece[2], b.z + piece[3], false));
  } else if (step < last) {
    let from = (step - arena.pieces.length) * DG.encloseRowsPerStep;
    dgStep("경기장 벽", () => dgEncloseArena(level, run, arena, b, from, from + DG.encloseRowsPerStep - 1));
  } else {
    arena.remove.forEach((r) => dgSet(level, b.x + r[0], b.y + r[1], b.z + r[2], "minecraft:air"));
    dgBuildDoors(level, run, node);
  }
  run.arenaStep = step + 1;
  return true;
};

/** Walls, floor and a lit ceiling one block outside an open arena (only where the structure left air). */
const dgEncloseArena = (level, run, arena, b, rowFrom, rowTo) => {
  let p = dgTheme(run).palette.boss || DG_PALETTE.boss;
  let x0 = b.x - 1;
  let x1 = b.x + arena.size[0];
  let z0 = b.z - 1;
  let z1 = b.z + arena.size[2];
  let y0 = b.y - 1;
  let y1 = b.y + arena.size[1];
  let floorState = dgState(p.floor);
  let xa = rowFrom === undefined ? x0 : Math.max(x0, x0 + rowFrom);
  let xb = rowTo === undefined ? x1 : Math.min(x1, x0 + rowTo);
  for (let x = xa; x <= xb; x++) {
    for (let z = z0; z <= z1; z++) {
      let edge = x === x0 || x === x1 || z === z0 || z === z1;
      let lamp = !edge && (x - x0) % 6 === 3 && (z - z0) % 6 === 3;
      dgSet(level, x, y1, z, lamp ? p.light : p.ceil);
      if (edge) {
        for (let y = y0; y < y1; y++) dgSet(level, x, y, z, p.wall);
      } else {
        // the floor under the structure, and the structure's own floor where it has holes (its round edge)
        dgSet(level, x, y0, z, p.floor);
        if (arena.fillFloor) {
          // looked at once the structure is really there
          let pos = new $DgBlockPos(x, b.y + arena.floor, z);
          dgLater(() => {
            if (level.getBlockState(pos).isAir()) level.setBlock(pos, floorState, 2);
          });
        }
      }
    }
  }
};

/** Finishes a run's arena at once (when the run reaches the boss before the background work is done). */
const dgFinishArena = (level, run) => {
  let guard = 0;
  while (dgArenaWork(level, run) && guard++ < 100);
};

// =====================================================================================================
// Building in the background. A run's rooms are planned one at a time (dgPlanNode writes the blocks down
// without setting them) and the blocks are set a few every tick (dgBuildWork, DG.workMsPerTick), so a run
// start never freezes the server for the others. The players starting wait (at home) only until the first
// room is up; the other rooms and the boss arena follow while they fight. run.built (saved) marks finished
// rooms; after a restart an unfinished room is simply planned and set again.
// =====================================================================================================

const dgBuildJobs = {}; // run id -> the room being set: { node, ops, areas, i }

/** Plans one room (and the arena or lair of the boss room) without setting a block. */
const dgPlanNode = (level, run, node) => {
  dgRec = { ops: [], map: {}, areas: [] };
  try {
    // whatever is left in the room's box (an older run's room or arena that was never taken apart) goes
    // first, a few columns per op, so the new room never stands in someone else's structure
    let box = dgClearBounds(run, node);
    dgLoadArea(level, box.x0, box.z0, box.x1, box.z1);
    for (let x = box.x0; x <= box.x1; x++) {
      for (let z = box.z0; z <= box.z1; z += 8) {
        let cx = x;
        let cz = z;
        dgRec.ops.push(() => {
          for (let zz = cz; zz <= Math.min(box.z1, cz + 7); zz++) dgClearColumn(level, box, cx, zz);
        });
      }
    }
    dgBuildRoom(level, run, node);
    if (dgArenaNode(run) === node) run.arenaStep = 0; // its arena or lair follows, a step per job (dgPlanArenaStep)
    return { node: node.id, ops: dgRec.ops, areas: dgRec.areas, i: 0 };
  } finally {
    dgRec = null;
  }
};

/** Plans the next step of the run's arena, or returns null when it is all planned. */
const dgPlanArenaStep = (level, run) => {
  let node = dgArenaNode(run);
  if (!node) return null;
  dgRec = { ops: [], map: {}, areas: [] };
  try {
    if (!dgArenaWork(level, run)) return null;
    return { node: node.id, ops: dgRec.ops, areas: dgRec.areas, i: 0 };
  } finally {
    dgRec = null;
  }
};

const dgNextToBuild = (run) => {
  let nodes = run.map.nodes;
  for (let i = 0; i < nodes.length; i++) if (!run.built[nodes[i].id]) return nodes[i];
  return null;
};

/** Is this room ready? (Runs saved before background building have all their rooms.) */
const dgBuilt = (run, nodeId) => !run.built || !!run.built[nodeId];

/** How far the first room is (0..100), for the players waiting to go in. */
const dgFirstRoomProgress = (run) => {
  let job = dgBuildJobs[run.id];
  if (dgBuilt(run, 0)) return 100;
  if (!job || job.node !== 0 || job.ops.length === 0) return 0;
  return Math.floor((job.i * 100) / job.ops.length);
};

/**
 * The chunks a job builds in (and one around) must be loaded before its blocks are set. Loading them all at
 * once would freeze the server (a new slot's chunks are generated first), so they are asked for with a ticket
 * and loaded by the game in the background; the job waits until they are all there.
 */
const dgChunksReady = (level, job) => {
  if (!job.chunks) {
    let seen = {};
    job.chunks = [];
    job.areas.forEach((a) => {
      for (let cx = (a[0] >> 4) - 1; cx <= (a[2] >> 4) + 1; cx++) {
        for (let cz = (a[1] >> 4) - 1; cz <= (a[3] >> 4) + 1; cz++) {
          if (seen[`${cx},${cz}`]) continue;
          seen[`${cx},${cz}`] = true;
          job.chunks.push([cx, cz]);
        }
      }
    });
  }
  // a portal ticket keeps a chunk loaded for 15 s; asked again every 10 s while the job runs
  if (job.ticketTick === undefined || dgTicks - job.ticketTick >= 200) {
    job.ticketTick = dgTicks;
    let source = level.getChunkSource();
    job.chunks.forEach((c) => source.addRegionTicket($DgTicketType.PORTAL, new $DgChunkPos(c[0], c[1]), 0, new $DgBlockPos(c[0] * 16, 0, c[1] * 16)));
  }
  for (let i = 0; i < job.chunks.length; i++) if (!level.hasChunk(job.chunks[i][0], job.chunks[i][1])) return false;
  return true;
};

/** Sets planned blocks until the tick's time is used up. */
const dgBuildWork = (server, until) => {
  let data = dgData(server);
  let level = server.getLevel(DG.dimension);
  Object.keys(dgBuildJobs).forEach((id) => {
    if (!data.runs[id]) delete dgBuildJobs[id]; // the run ended meanwhile
  });
  Object.keys(data.runs).forEach((id) => {
    let run = data.runs[id];
    if (!run || !run.built) return;
    while (Date.now() < until && data.runs[id]) {
      let job = dgBuildJobs[id];
      if (!job) {
        let node = dgNextToBuild(run);
        if (!node) return;
        try {
          job = dgPlanNode(level, run, node);
        } catch (err) {
          console.error(`[FC6-Dungeon] 방 ${node.id} 짓기 실패: ${err}`);
          run.built[node.id] = true; // never try the same broken room forever
          continue;
        }
        dgBuildJobs[id] = job;
      }
      if (!dgChunksReady(level, job)) return; // loading in the background, the blocks follow next ticks
      while (job.i < job.ops.length && Date.now() < until) {
        let op = job.ops[job.i++];
        try {
          if (typeof op === "function") op();
          else level.setBlock(new $DgBlockPos(op[0], op[1], op[2]), op[3], 2);
        } catch (err) {
          console.error(`[FC6-Dungeon] 블록 놓기 실패 (방 ${job.node}): ${err}`);
        }
      }
      if (job.i < job.ops.length) return;
      delete dgBuildJobs[id];
      let arenaNode = dgArenaNode(run);
      if (arenaNode && arenaNode.id === job.node) {
        let next = null;
        try {
          next = dgPlanArenaStep(level, run);
        } catch (err) {
          console.error(`[FC6-Dungeon] 경기장 짓기 실패: ${err}`);
        }
        if (next) {
          dgBuildJobs[id] = next;
          continue;
        }
      }
      run.built[job.node] = true;
      dgSave(server);
    }
  });
};

/** The first room is up: everyone of the run who is online goes in. */
const dgBeginRun = (server, run) => {
  run.entered = true;
  let players = [];
  run.members.forEach((key) => {
    let p = dgPlayer(server, key);
    if (p && p.isAlive()) players.push(p);
  });
  try {
    dgEnterRoom(server, run, 0, players);
  } catch (err) {
    // never leave the players half in a run: undo it (the rooms built so far are taken apart)
    console.error(`[FC6 Dungeon] 던전 시작 실패: ${err}`);
    players.forEach((p) => dgSay(p, `던전을 만들지 못했습니다: ${err}`, "red"));
    dgEndRun(server, run, "failed");
  }
};

// -----------------------------------------------------------------------------------------------------
// While they wait, the players see a little runner game in the action bar (like the browser's dinosaur
// game): Steve runs and jumps over cacti and spiders. The pictures are a font (kubejs/assets/fc6dungeon,
// font/runner.json): \uE100 ground, \uE101 cactus, \uE102-3 spider, \uE104-5 Steve running,
// \uE106-9 Steve in the air (higher and higher); \uE1E0+k moves right by 2^k pixels, \uE1F0+k left.
// -----------------------------------------------------------------------------------------------------
const DG_RUNNER = { cells: 10, cell: 33, steveX: 66, speed: 12, reach: 66, font: "fc6dungeon:runner" };
const $DgComponent = Java.loadClass("net.minecraft.network.chat.Component");
const $DgStyle = Java.loadClass("net.minecraft.network.chat.Style");

/** Moves the text on by n pixels (n may be negative). */
const dgRunnerSpace = (n) => {
  let out = "";
  let base = n < 0 ? 0xe1f0 : 0xe1e0;
  let m = Math.abs(n);
  for (let k = 8; k >= 0; k--) {
    if (m & (1 << k)) out += String.fromCharCode(base + k);
  }
  return out;
};

/** The obstacles of the endless track: [x in pixels, 0 cactus / 1 spider], up to x. */
const dgRunnerObstacles = (upTo) => {
  let list = [];
  let x = DG_RUNNER.cells * DG_RUNNER.cell;
  for (let k = 0; x <= upTo; k++) {
    let h = Math.imul(k + 1, 2654435761) >>> 0;
    list.push([x, (h >>> 3) % 2]);
    x += (7 + ((h >>> 8) % 6)) * DG_RUNNER.cell;
  }
  return list;
};

/** One frame of the runner game as an action bar line; pad: pixels after the text (keeps the line still). */
const dgRunnerFrame = (frame, text, pad) => {
  let R = DG_RUNNER;
  let scroll = frame * R.speed;
  let first = Math.floor(scroll / R.cell);
  let shift = scroll % R.cell;
  let obstacles = dgRunnerObstacles(scroll + (R.cells + 1) * R.cell);
  let at = {};
  obstacles.forEach((o) => (at[o[0] / R.cell] = o[1]));
  let line = dgRunnerSpace(-shift);
  for (let c = first; c <= first + R.cells; c++) {
    let kind = at[c];
    line += String.fromCharCode(kind === undefined ? 0xe100 : kind === 0 ? 0xe101 : 0xe102 + (frame >> 1) % 2);
  }
  line += dgRunnerSpace(shift - R.cell);
  // Steve: in the air while an obstacle is close, higher the closer it is
  let lift = 0;
  let me = scroll + R.steveX;
  obstacles.forEach((o) => {
    let d = (o[0] - me) / R.reach;
    if (Math.abs(d) < 1) lift = Math.max(lift, 9 * (1 - d * d));
  });
  let steve = lift < 1.5 ? 0xe104 + (frame >> 1) % 2 : lift < 4.5 ? 0xe106 : lift < 7 ? 0xe107 : lift < 8.5 ? 0xe108 : 0xe109;
  line += dgRunnerSpace(R.steveX - R.cells * R.cell) + String.fromCharCode(steve) + dgRunnerSpace(R.cells * R.cell - R.steveX - R.cell);
  line += dgRunnerSpace(R.cell); // room for the last cell, which sticks out while the track moves
  let font = $DgStyle.EMPTY.withFont($DgRL.parse(R.font));
  let pictures = $DgComponent.literal(line);
  pictures.setStyle(font);
  let after = $DgComponent.literal(dgRunnerSpace(pad || 0));
  after.setStyle(font);
  return $DgComponent.empty().append(pictures).append(dgText(`  ${text}`, "yellow")).append(after);
};

/** The runner line for a wait that started at since (ms) and shows percent. */
const dgRunnerLine = (since, label, percent) => {
  // digits are 6 pixels wide: the same width for 5% and 100%, so the picture does not move
  let pad = (3 - String(percent).length) * 6;
  return dgRunnerFrame(Math.floor(Math.max(0, Date.now() - since) / 100), `${label}... ${percent}%`, pad);
};

const dgTimePercent = (since, ms) => Math.max(0, Math.min(100, Math.floor(((Date.now() - since) * 100) / Math.max(1, ms))));

/**
 * Going in: the players wait at least DG.enterWaitMs watching the runner game, and until the first room is
 * up. Coming out (cleared, or /dungeon leave): DG.exitWaitMs of the runner game, then home.
 */
const dgWaitWork = (server) => {
  let data = dgData(server);
  Object.keys(data.runs).forEach((id) => {
    let run = data.runs[id];
    if (!run) return;
    if (run.entered === false) {
      if (!run.waitSince) run.waitSince = Date.now();
      let percent = Math.min(dgFirstRoomProgress(run), dgTimePercent(run.waitSince, DG.enterWaitMs));
      if (percent >= 100 && dgBuilt(run, 0)) {
        dgBeginRun(server, run);
        return;
      }
      let line = dgRunnerLine(run.waitSince, "던전 준비 중", percent);
      run.members.forEach((key) => {
        let p = dgPlayer(server, key);
        if (p) p.setStatusMessage(line);
      });
    } else if (run.exitSince) {
      let percent = dgTimePercent(run.exitSince, DG.exitWaitMs);
      if (percent >= 100) {
        dgEndRun(server, run, "cleared");
        return;
      }
      let line = dgRunnerLine(run.exitSince, "귀환 준비 중", percent);
      dgActivePlayers(server, run).forEach((p) => p.setStatusMessage(line));
    }
  });
  Object.keys(dgLeaving).forEach((key) => {
    let since = dgLeaving[key];
    let p = dgPlayer(server, key);
    let run = p ? dgRunOf(p) : null;
    if (!p || !run || !p.isAlive()) {
      delete dgLeaving[key];
      return;
    }
    let percent = dgTimePercent(since, DG.exitWaitMs);
    if (percent >= 100) {
      delete dgLeaving[key];
      dgDropPlayer(p, "leave");
      return;
    }
    p.setStatusMessage(dgRunnerLine(since, "귀환 준비 중", percent));
  });
};

/** /dungeon leave inside the dungeon: out after DG.exitWaitMs (kept safe meanwhile). uuid -> start (ms) */
const dgLeaving = {};
const dgStartLeaving = (player) => {
  let key = dgKey(player);
  if (dgLeaving[key]) return;
  dgLeaving[key] = Date.now();
  let seconds = Math.ceil(DG.exitWaitMs / 1000) + 1;
  player.server.runCommandSilent(`effect give ${player.username} minecraft:resistance ${seconds} 4 true`);
  dgSay(player, `${Math.round(DG.exitWaitMs / 1000)}초 뒤에 던전에서 나갑니다.`, "gray");
};

/** The block box a room takes (walls, door alcoves; the whole structure for an arena), inclusive. */
const dgClearBounds = (run, node) => {
  let arena = dgArenaOf(run, node);
  if (arena) {
    let b = dgArenaBase(run, node, arena);
    // one block around (walls of an enclosed arena) and the return door's alcove to the east
    return { x0: b.x - 1, x1: b.x + arena.size[0] + DG.doorDepth + 2, y0: b.y - 1, y1: b.y + arena.size[1], z0: b.z - 1, z1: b.z + arena.size[2] };
  }
  let o = dgRoomOrigin(run, node);
  let y0 = o.y - 2; // under the floor: a lair's base layer, a pit, a water puddle's bottom
  return { x0: o.x, x1: o.x + node.w + DG.doorDepth, y0: y0, y1: o.y + dgHeight(node, run) - 1, z0: o.z, z1: o.z + node.l - 1 };
};

/** Turns one x slice of a box into air. Returns how many positions it looked at. */
const dgClearSlice = (level, box, x) => {
  let air = dgState("minecraft:air");
  for (let z = box.z0; z <= box.z1; z++) {
    for (let y = box.y0; y <= box.y1; y++) {
      let pos = new $DgBlockPos(x, y, z);
      if (!level.getBlockState(pos).isAir()) level.setBlock(pos, air, 2);
    }
  }
  return (box.z1 - box.z0 + 1) * (box.y1 - box.y0 + 1);
};

/** Turns one column (x, z) of a box into air. Returns how many positions it looked at. */
const dgClearColumn = (level, box, x, z) => {
  let air = dgState("minecraft:air");
  for (let y = box.y0; y <= box.y1; y++) {
    let pos = new $DgBlockPos(x, y, z);
    if (!level.getBlockState(pos).isAir()) level.setBlock(pos, air, 2);
  }
  return box.y1 - box.y0 + 1;
};

/** Removes a room at once (blocks only; mobs and items are removed by dgEndRun). */
const dgClearRoom = (level, run, node) => {
  let box = dgClearBounds(run, node);
  for (let x = box.x0; x <= box.x1; x++) dgClearSlice(level, box, x);
};

/**
 * Takes finished runs apart a little every tick (DG.cleanupBlocksPerTick). The jobs are saved, so a restart
 * goes on where it stopped; the run's slot is freed only when its rooms are gone.
 */
const dgCleanupWork = (server, until) => {
  let data = dgData(server);
  if (data.cleanups.length === 0) return;
  let level = server.getLevel(DG.dimension);
  let budget = DG.cleanupBlocksPerTick;
  while (budget > 0 && data.cleanups.length > 0 && Date.now() < until) {
    let job = data.cleanups[0];
    let node = job.run.map.nodes[job.node];
    if (!node) {
      data.cleanups.shift();
      data.freeSlots.push(job.run.slot);
      dgSave(server);
      continue;
    }
    let box = dgClearBounds(job.run, node);
    if (job.x === null || job.x === undefined) {
      job.x = box.x0;
      job.z = box.z0;
    }
    if (job.z === undefined || job.z === null) job.z = box.z0;
    let done = false;
    dgStep("방 정리", () => {
      budget -= dgClearColumn(level, box, job.x, job.z);
      done = true;
    });
    if (!done) budget = 0;
    job.z++;
    if (job.z > box.z1) {
      job.z = box.z0;
      job.x++;
    }
    if (job.x > box.x1) {
      job.node++;
      job.x = null;
      dgSave(server);
    }
  }
};

const dgRunBox = (run) =>
  new $DgAABB(run.originX - 8, 0, run.originZ - 8, run.originX + DG.columns * DG.roomSpacing + 100, 256, run.originZ + DG.maxRooms * DG.roomSpacing + 8);

const dgRoomBox = (run, node) => {
  let o = dgRoomOrigin(run, node);
  let arena = dgArenaOf(run, node);
  if (arena) {
    let b = dgArenaBase(run, node, arena);
    return new $DgAABB(b.x, b.y, b.z, b.x + arena.size[0], b.y + arena.size[1], b.z + arena.size[2]);
  }
  return new $DgAABB(o.x, o.y, o.z, o.x + node.w, o.y + dgHeight(node, run), o.z + node.l);
};

/** Mobs of a room that are still alive. */
const dgLivingMobs = (level, run, node) => {
  let tag = dgTag(run, node);
  let count = 0;
  let list = level.getEntitiesOfClass($DgLiving, dgRoomBox(run, node));
  for (let i = 0; i < list.size(); i++) {
    let e = list.get(i);
    if (e.isAlive() && dgHasTag(e, tag)) count++;
  }
  return count;
};

// =====================================================================================================
// State
// Runs are kept in the server's persistent data, so they survive /reload and restarts.
// Parties, invites and countdowns live in memory only: they end on /reload or restart.
// =====================================================================================================
const $DgUUID = Java.loadClass("java.util.UUID");
const $DgEntityArg = Java.loadClass("net.minecraft.commands.arguments.EntityArgument");
const $DgListTag = Java.loadClass("net.minecraft.nbt.ListTag");

let dgCache = null;

const dgData = (server) => {
  if (!dgCache) {
    let raw = String(server.persistentData.getString("fc6dungeon"));
    dgCache = raw ? JSON.parse(raw) : {};
    if (!dgCache.freeSlots) dgCache.freeSlots = [];
    if (!dgCache.nextSlot) dgCache.nextSlot = 0;
    if (!dgCache.runs) dgCache.runs = {}; // run id -> run
    if (!dgCache.players) dgCache.players = {}; // player uuid -> run id (players still in their run)
    if (!dgCache.cleanups) dgCache.cleanups = []; // finished runs whose rooms are still being taken apart
    if (!dgCache.respawns) dgCache.respawns = {}; // player uuid -> { home, xp } for players who died in the dungeon
    // runs saved by the first (solo) test version have no member list: forget them
    Object.keys(dgCache.runs).forEach((id) => {
      if (!dgCache.runs[id].members) delete dgCache.runs[id];
    });
  }
  return dgCache;
};

const dgSave = (server) => server.persistentData.putString("fc6dungeon", JSON.stringify(dgData(server)));

// KubeJS hides some vanilla method names (getUUID, ...), so these helpers try the KubeJS name first and fall back.
const dgTry = (fn) => {
  try {
    return fn();
  } catch (err) {
    return null;
  }
};

/** A player's id: their UUID, or their name if no UUID can be read. */
const dgKey = (player) => {
  let id = dgTry(() => player.uuid) || dgTry(() => player.getGameProfile().getId());
  return id ? String(id) : String(player.username);
};

const dgRunOf = (player) => {
  let data = dgData(player.server);
  let id = data.players[dgKey(player)];
  return id === undefined ? null : data.runs[id] || null;
};

const dgTag = (run, node) => `fc6dg_${run.slot}_${node.id}`;

/** The online player with this uuid, or null. */
const dgPlayer = (server, key) => {
  let list = server.getPlayerList();
  let p = key.indexOf("-") !== -1 ? dgTry(() => list.getPlayer($DgUUID.fromString(key))) : null;
  return p || dgTry(() => list.getPlayerByName(key)) || null;
};

/** Does an entity carry a scoreboard tag? */
const dgHasTag = (entity, tag) => {
  let tags = dgTry(() => entity.getTags()) || dgTry(() => entity.tags);
  return tags ? tags.contains(tag) : false;
};

/** Adds or removes a player's scoreboard tag with the /tag command (works whatever KubeJS exposes). */
const dgSetPlayerTag = (server, player, tag, on) => server.runCommandSilent(`tag ${player.username} ${on ? "add" : "remove"} ${tag}`);

/** A number, or `fallback` when the value is missing (KubeJS does not expose every getter, e.g. xRot). */
const dgNumber = (value, fallback) => {
  let n = Number(value);
  return isNaN(n) ? fallback : n;
};

/** Teleports a player to a dimension and position; falls back to the /tp command if the method call fails. */
const dgTeleport = (server, player, dimension, x, y, z, yRot, xRot) => {
  x = dgNumber(x, 0.5);
  y = dgNumber(y, 100);
  z = dgNumber(z, 0.5);
  yRot = dgNumber(yRot, 0);
  xRot = dgNumber(xRot, 0);
  let level = server.getLevel(dimension) || server.overworld();
  try {
    player.teleportTo(level, x, y, z, [], yRot, xRot);
  } catch (err) {
    console.error(`[FC6-Dungeon] teleportTo failed (${err}), using /tp`);
    server.runCommandSilent(`execute in ${dimension} run tp ${player.username} ${x} ${y} ${z} ${yRot} ${xRot}`);
  }
};

/** Sends a player to the world spawn. */
const dgToWorldSpawn = (server, player) => {
  let spawn = dgTry(() => server.overworld().getSharedSpawnPos());
  if (spawn) dgTeleport(server, player, "minecraft:overworld", spawn.x + 0.5, spawn.y, spawn.z + 0.5, 0, 0);
  else dgTeleport(server, player, "minecraft:overworld", 0.5, 100, 0.5, 0, 0);
};

/** Runs one step of a bigger job; a failing step is logged and the job goes on. */
const dgStep = (name, fn) => {
  try {
    fn();
  } catch (err) {
    console.error(`[FC6-Dungeon] ${name} 실패: ${err}`);
  }
};

/** Players of a run who are online, alive and in the dungeon: the "n" of "n/n". */
const dgActivePlayers = (server, run) => {
  let list = [];
  run.members.forEach((key) => {
    let p = dgPlayer(server, key);
    if (p && p.isAlive() && dgIsDungeon(p.level)) list.push(p);
  });
  return list;
};

// parties: leader uuid -> [member uuids, leader first]; invites: invited uuid -> { leader, until (tick) }
const dgParties = {};
const dgInvites = {};
let dgTicks = 0;
const dgCountdowns = {}; // run id -> ticks left

const dgPartyOf = (key) => {
  for (let leader in dgParties) if (dgParties[leader].indexOf(key) !== -1) return dgParties[leader];
  return null;
};

const dgLeavePartyKey = (key) => {
  let party = dgPartyOf(key);
  if (!party) return;
  let leader = party[0];
  party.splice(party.indexOf(key), 1);
  delete dgParties[leader];
  if (party.length > 1) dgParties[party[0]] = party; // the next member leads
};

// =====================================================================================================
// Mobs and rewards
// =====================================================================================================

/** A free spot in the back half of a room, away from the entry. */
const dgSpawnSpot = (level, run, node, margin) => {
  let o = dgRoomOrigin(run, node);
  let m = margin || 2; // blocks kept free from the walls (big mobs need more)
  for (let tries = 0; tries < 20; tries++) {
    let x = o.x + Math.floor(node.w / 2) + Math.floor(Math.random() * Math.max(1, Math.floor(node.w / 2) - m));
    let z = o.z + m + Math.floor(Math.random() * Math.max(1, node.l - 2 * m));
    if (level.getBlockState(new $DgBlockPos(x, o.y + 1, z)).isAir() && level.getBlockState(new $DgBlockPos(x, o.y + 2, z)).isAir()) {
      return { x: x + 0.5, y: o.y + 1, z: z + 0.5 };
    }
  }
  return { x: o.x + node.w - 3 + 0.5, y: o.y + 1, z: o.z + Math.floor(node.l / 2) + 0.5 };
};

const dgItem = (id) => (id ? `{id:"${id}",count:1}` : "{}");

const dgSummon = (server, level, run, node, mob, extra, spot) => {
  if (!spot) spot = dgSpawnSpot(level, run, node, node.type === "combat" ? 2 : 4);
  let nbt = [`Tags:["fc6dg","${dgTag(run, node)}"]`, "PersistenceRequired:1b"];
  if (mob.health) {
    let health = Math.round(mob.health);
    nbt.push(`Health:${health}f`, `attributes:[{id:"minecraft:generic.max_health",base:${health}d}]`);
  }
  if (mob.hand) nbt.push(`HandItems:[${dgItem(mob.hand)},{}]`, "HandDropChances:[0f,0f]");
  if (mob.armor) {
    let a = mob.armor;
    nbt.push(
      `ArmorItems:[${dgItem(`minecraft:${a}_boots`)},${dgItem(`minecraft:${a}_leggings`)},${dgItem(`minecraft:${a}_chestplate`)},${dgItem(`minecraft:${a}_helmet`)}]`,
      "ArmorDropChances:[0f,0f,0f,0f]"
    );
  }
  if (mob.nbt) nbt.push(mob.nbt);
  if (extra) nbt.push(extra);
  dgCommand(server, `summon ${mob.id} ${spot.x} ${spot.y} ${spot.z} {${nbt.join(",")}}`);
};

let dgChestId = null;
/** Lootr chest when Lootr is installed, else a plain chest. */
const dgChestBlock = () => {
  if (!dgChestId) dgChestId = $DgRegistries.BLOCK.containsKey($DgRL.parse(DG.chestBlock)) ? DG.chestBlock : "minecraft:chest";
  return dgChestId;
};

const dgChest = (server, run, node, lootTable) => {
  let o = dgRoomOrigin(run, node);
  let arena = dgArenaOf(run, node);
  let decor = dgDecorOf(run, node);
  let x = o.x + (arena ? arena.chest[0] : Math.floor(node.w / 2));
  let y = o.y + 1;
  let z = o.z + (arena ? arena.chest[1] : Math.floor(node.l / 2));
  if (decor) {
    let p = dgDecorPoint(run, node, decor, decor.chest);
    x = p.x;
    y = p.y;
    z = p.z;
  }
  dgCommand(server, `setblock ${x} ${y} ${z} ${dgChestBlock()}[facing=west]{LootTable:"${lootTable}"}`);
};

let dgKnownMobs = {};
/** Whether a mob's mod is installed (a theme may list mobs of a newer mod version). */
const dgMobExists = (id) => {
  if (dgKnownMobs[id] === undefined) dgKnownMobs[id] = dgTry(() => $DgRegistries.ENTITY_TYPE.containsKey($DgRL.parse(id))) === true;
  return dgKnownMobs[id];
};

/** A random mob of a list, leaving out mobs that are not installed (null when none is). */
const dgPickMob = (list) => {
  let ok = list.filter((m) => dgMobExists(m.id));
  return ok.length > 0 ? ok[Math.floor(Math.random() * ok.length)] : null;
};

/** A squad entry: "name" is a normal mob of the theme's mod, "name*" its elite version, "ns:name" any mob. */
const dgSquadMob = (entry) => {
  let elite = entry.endsWith("*");
  let name = elite ? entry.slice(0, -1) : entry;
  let mob = { id: name.indexOf(":") >= 0 ? name : `cookingboss:${name}` };
  if (elite) mob.nbt = "Elite:1b";
  return mob;
};

/**
 * Fills a combat or elite room with count mobs. With squads (a theme's fixed groups, e.g. the kitchen's
 * stations) one squad is picked and its mobs come in its order; otherwise mobs are picked from the list.
 */
const dgFillRoom = (server, level, run, node, count, squads, list) => {
  let mobs = null;
  if (squads && squads.length > 0) {
    let squad = squads[Math.floor(Math.random() * squads.length)];
    mobs = squad.mobs.map(dgSquadMob).filter((m) => dgMobExists(m.id));
    if (mobs.length > 0) dgTellRun(server, run, `이번 방: ${squad.name}`, dgTheme(run).color || "yellow");
  }
  for (let i = 0; i < count; i++) {
    let mob = mobs && mobs.length > 0 ? mobs[i % mobs.length] : dgPickMob(list);
    if (mob) dgSummon(server, level, run, node, mob);
  }
};

/** The boss of a run, picked by the seed from its theme. */
const dgBossOf = (run) => {
  let bosses = dgTheme(run).bosses;
  return bosses[(run.map.boss || 0) % bosses.length];
};

/** 1 for one player, more for a party (see mobsPerExtraPlayer). */
const dgScale = (players, perExtra) => 1 + perExtra * Math.max(0, players - 1);

/** Fills a room when the run arrives. Returns true when the room has nothing to fight. */
const dgPopulate = (server, level, run, node, players) => {
  let mobScale = dgScale(players, DG.mobsPerExtraPlayer);
  let theme = dgTheme(run);
  if (node.type === "combat") {
    let lo = DG.combatCount[0];
    let hi = DG.combatCount[1];
    let base = lo + ((hi - lo) * node.column) / Math.max(1, DG.columns - 2);
    let count = Math.round(base * mobScale);
    dgSpawnScaled(level, run, node, dgChallengeScale(run), () => dgFillRoom(server, level, run, node, count, theme.squads, theme.combat));
    return false;
  }
  if (node.type === "elite") {
    let count = Math.round(DG.eliteCount * mobScale);
    dgSpawnScaled(level, run, node, dgChallengeScale(run), () => dgFillRoom(server, level, run, node, count, theme.eliteSquads, theme.elite));
    return false;
  }
  if (node.type === "boss") {
    let b = dgBossOf(run);
    let healthScale = dgScale(players, DG.bossHealthPerExtraPlayer);
    // alone: the mod's own health; a party: that health times healthScale
    let boss = { id: b.id, health: healthScale > 1 && b.health ? b.health * healthScale : 0 };
    let o = dgRoomOrigin(run, node);
    let arena = dgArenaOf(run, node);
    let decor = dgDecorOf(run, node);
    let dp = decor ? dgDecorPoint(run, node, decor, decor.boss) : null;
    let center = arena
      ? arena.boss.length === 3
        ? { x: o.x + arena.boss[0] + 0.5, y: o.y + arena.boss[1] - arena.floor, z: o.z + arena.boss[2] + 0.5 }
        : { x: o.x + arena.boss[0] + 0.5, y: o.y + 1, z: o.z + arena.boss[1] + 0.5 }
      : dp
      ? { x: dp.x + 0.5, y: dp.y, z: dp.z + 0.5 }
      : theme.bossCenter
      ? { x: o.x + Math.floor(node.w / 2) + 0.5, y: o.y + 1, z: o.z + Math.floor(node.l / 2) + 0.5 }
      : { x: o.x + Math.floor(node.w * 0.65) + 0.5, y: o.y + 1, z: o.z + Math.floor(node.l / 2) + 0.5 };
    dgSpawnScaled(level, run, node, dgChallengeScale(run), () => {
      dgSummon(server, level, run, node, boss, `CustomName:'"${b.name}"',CustomNameVisible:1b,Glowing:1b`, center);
      let minions = Math.round((theme.bossMinions === undefined ? DG.bossMinionCount : theme.bossMinions) * mobScale);
      for (let i = 0; i < minions; i++) {
        // in an arena the minions stand around the boss (the plain-room spots may be outside the arena floor)
        let near = arena ? { x: center.x + (Math.random() < 0.5 ? -4 : 4), y: center.y, z: center.z + Math.floor(Math.random() * 9) - 4 } : null;
        let minion = dgPickMob(theme.minions);
        if (minion) dgSummon(server, level, run, node, minion, null, near);
      }
    });
    return false;
  }
  if (node.type === "treasure") {
    dgChest(server, run, node, DG.loot.treasure);
    return true;
  }
  // event: its block in the middle of the room (see DG_EVENTS)
  let o = dgRoomOrigin(run, node);
  let block = (DG_EVENTS[node.event] || DG_EVENTS.spring).block;
  dgCommand(server, `setblock ${o.x + Math.floor(node.w / 2)} ${o.y + 1} ${o.z + Math.floor(node.l / 2)} ${block}`);
  return true;
};

/** The mobs a run has to fight are stronger after a challenge altar (run.challenge counts them). */
const dgChallengeScale = (run) => 1 + DG.challengeHealth * (run.challenge || 0);

const $DgAttributes = Java.loadClass("net.minecraft.world.entity.ai.attributes.Attributes");

const dgEntityKey = (e) => String(dgTry(() => e.uuid) || dgTry(() => e.getStringUUID()));

/** Runs spawn() and multiplies the health of the room's mobs it added by mult. */
const dgSpawnScaled = (level, run, node, mult, spawn) => {
  let tag = dgTag(run, node);
  let before = {};
  let list = level.getEntitiesOfClass($DgLiving, dgRoomBox(run, node));
  for (let i = 0; i < list.size(); i++) before[dgEntityKey(list.get(i))] = true;
  spawn();
  if (Math.abs(mult - 1) < 0.001) return;
  // summoned mobs show up in the entity lists a tick later
  let scale = () => {
    let now = level.getEntitiesOfClass($DgLiving, dgRoomBox(run, node));
    for (let i = 0; i < now.size(); i++) {
      let e = now.get(i);
      if (before[dgEntityKey(e)] || !dgHasTag(e, tag)) continue;
      before[dgEntityKey(e)] = true;
      dgStep("체력 조정", () => {
        let attr = e.getAttribute($DgAttributes.MAX_HEALTH);
        attr.setBaseValue(Math.max(1, Math.round(attr.getBaseValue() * mult)));
        e.setHealth(e.getMaxHealth());
      });
    }
  };
  if (dgTry(() => level.getServer().scheduleInTicks(2, scale)) === null) scale();
};


// =====================================================================================================
// Hologram map, door labels and boss bar
// =====================================================================================================

const dgDisplayTag = (run) => `fc6dg_disp_${run.slot}`;
const dgPlayerTag = (run) => `fc6dg_in_${run.slot}`;
const dgBarId = (run) => `fc6dungeon:run${run.slot}`;
const dgNum = (v) => `${Math.round(v * 1000) / 1000}f`;
const dgJsonText = (text, color) => JSON.stringify({ text: text, color: color });

/** Where a node sits on the hologram map of a room (world coordinates). */
const dgMapPoint = (run, roomNode, node) => {
  let o = dgRoomOrigin(run, roomNode);
  let ids = run.map.columns[node.column];
  let rows = ids.length === 1 ? [1] : ids.length === 2 ? [0, 2] : [0, 1, 2];
  let row = rows[ids.indexOf(node.id)];
  let zc = o.z + roomNode.l / 2;
  return {
    x: o.x + DG_MAP.wallGap,
    y: o.y + DG_MAP.rowY[row],
    z: zc + ((DG.columns - 1) / 2 - node.column) * DG_MAP.columnGap, // facing west, +z is on the left
  };
};

/**
 * A thin bar of block display from a to b (both on the same x). The block model (0..1 cube) is scaled to
 * thickness x thickness x length along z, then turned about the x axis so that z points from a to b.
 */
const dgLineNbt = (a, b, block, tags) => {
  let dy = b.y - a.y;
  let dz = b.z - a.z;
  let length = Math.sqrt(dy * dy + dz * dz);
  let angle = Math.atan2(-dy, dz); // rotation about x that takes +z to (0, dy, dz)
  let t = DG_MAP.line.thickness;
  let q = [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];
  let translation = [-t / 2, (-t / 2) * Math.cos(angle), (-t / 2) * Math.sin(angle)]; // centre the bar on the line
  return (
    `{block_state:{Name:"${block}"},brightness:{sky:15,block:15},Tags:[${tags}],` +
    `transformation:{left_rotation:[${q.map(dgNum).join(",")}],right_rotation:[0f,0f,0f,1f],` +
    `translation:[${translation.map(dgNum).join(",")}],scale:[${dgNum(t)},${dgNum(t)},${dgNum(length)}]}}`
  );
};

/** Removes the map and door labels of a run (all rooms). */
const dgClearDisplays = (server, run) => dgCommand(server, `kill @e[tag=${dgDisplayTag(run)}]`);

/** Puts the hologram map on the west wall and a label over every exit door of the current room. */
const dgShowDisplays = (server, run) => {
  dgClearDisplays(server, run);
  let nodes = run.map.nodes;
  let room = nodes[run.current];
  let o = dgRoomOrigin(run, room);
  let tags = `"fc6dg","${dgDisplayTag(run)}"`;
  // which links were taken: consecutive visited rooms
  let taken = {};
  for (let i = 1; i < run.visited.length; i++) taken[`${run.visited[i - 1]}_${run.visited[i]}`] = true;
  // lines first, so the icons are drawn over them
  nodes.forEach((from) => {
    from.next.forEach((toId) => {
      let a = dgMapPoint(run, room, from);
      let b = dgMapPoint(run, room, nodes[toId]);
      let block = taken[`${from.id}_${toId}`] ? DG_MAP.line.taken : from.id === run.current ? DG_MAP.line.next : DG_MAP.line.normal;
      dgCommand(server, `summon minecraft:block_display ${a.x} ${a.y} ${a.z} ${dgLineNbt(a, b, block, tags)}`);
    });
  });
  nodes.forEach((node) => {
    let p = dgMapPoint(run, room, node);
    let state = node.id === run.current ? "current" : room.next.indexOf(node.id) !== -1 ? "next" : run.visited.indexOf(node.id) !== -1 ? "visited" : "normal";
    let scale = dgNum(DG_MAP.iconScale[state]);
    let light = state === "visited" ? 5 : 15;
    let glow = state === "current" ? ",Glowing:1b,glow_color_override:16776960" : "";
    dgCommand(
      server,
      `summon minecraft:item_display ${p.x} ${p.y} ${p.z} {item:{id:"${DG_TYPE[node.type].icon}",count:1},billboard:"center",` +
        `brightness:{sky:${light},block:${light}},Tags:[${tags}]${glow},transformation:{left_rotation:[0f,0f,0f,1f],` +
        `right_rotation:[0f,0f,0f,1f],translation:[0f,0f,0f],scale:[${scale},${scale},${scale}]}}`
    );
  });
  let title = dgJsonText(`${dgTheme(run).name} 던전 지도 (시드 ${run.map.seed}) · ${room.column + 1}/${DG.columns}`, "yellow");
  dgCommand(
    server,
    `summon minecraft:text_display ${o.x + DG_MAP.wallGap} ${o.y + 5.2} ${o.z + room.l / 2} {text:'${title}',billboard:"center",Tags:[${tags}]}`
  );
  // labels over the exit doors
  dgDoors(run, room).forEach((door) => {
    let type = door.target === -1 ? DG_TYPE.exit : DG_TYPE[nodes[door.target].type];
    let label = door.target === -1 ? type.name : `${type.name} (${nodes[door.target].column + 1}열)`;
    dgCommand(
      server,
      `summon minecraft:text_display ${door.x - 0.4} ${o.y + 4.6} ${door.z + 1} {text:'${dgJsonText(label, type.color)}',billboard:"center",Tags:[${tags}]}`
    );
  });
};

/** Creates the boss bar of a run and shows it to its players. */
const dgCreateBar = (server, run) => {
  server.runCommandSilent(`bossbar add ${dgBarId(run)} ${dgJsonText("던전", "white")}`);
  server.runCommandSilent(`bossbar set ${dgBarId(run)} max ${DG.columns}`);
  dgBarPlayers(server, run);
};

/** Shows the boss bar to the players still in the run (they carry the run's tag). */
const dgBarPlayers = (server, run) => server.runCommandSilent(`bossbar set ${dgBarId(run)} players @a[tag=${dgPlayerTag(run)}]`);

const dgUpdateBar = (server, run) => {
  let node = run.map.nodes[run.current];
  let type = DG_TYPE[node.type];
  server.runCommandSilent(`bossbar set ${dgBarId(run)} value ${node.column + 1}`);
  server.runCommandSilent(`bossbar set ${dgBarId(run)} color ${type.bar}`);
  server.runCommandSilent(`bossbar set ${dgBarId(run)} name ${dgJsonText(`${dgTheme(run).name} 던전 ${node.column + 1}/${DG.columns} — ${type.name}`, "white")}`);
};

const dgRemoveBar = (server, run) => server.runCommandSilent(`bossbar remove ${dgBarId(run)}`);

// =====================================================================================================
// Run flow
// =====================================================================================================

const dgSay = (player, text, color) => player.tell(dgText(text, color));

/** Tells every online member of a run. */
const dgTellRun = (server, run, text, color) => {
  run.members.forEach((key) => {
    let p = dgPlayer(server, key);
    if (p) dgSay(p, text, color);
  });
};

const dgActionBarRun = (server, run, text, color) => {
  dgActivePlayers(server, run).forEach((p) => p.setStatusMessage(dgText(text, color)));
};

const dgShowMap = (player, run) => {
  let nodes = run.map.nodes;
  let current = nodes[run.current];
  dgSay(player, `── ${dgTheme(run).name} 던전 지도 (시드 ${run.map.seed}) ──`, "yellow");
  for (let row = 0; row < 3; row++) {
    let line = Text.of("");
    let any = false;
    run.map.columns.forEach((ids) => {
      let rows = ids.length === 1 ? [1] : ids.length === 2 ? [0, 2] : [0, 1, 2];
      let k = rows.indexOf(row);
      if (k === -1) {
        line.append(Text.of("        "));
        return;
      }
      any = true;
      let n = nodes[ids[k]];
      let label = `[${DG_TYPE[n.type].name}]`;
      let color = DG_TYPE[n.type].color;
      if (run.visited.indexOf(n.id) !== -1) color = "dark_gray";
      if (n.id === run.current) label = `▶${DG_TYPE[n.type].name}◀`;
      else if (current.next.indexOf(n.id) !== -1) label = `→${DG_TYPE[n.type].name} `;
      line.append(dgText(label + " ", n.id === run.current ? "white" : color));
    });
    if (any) player.tell(line);
  }
  if (current.type !== "boss") {
    let names = current.next.map((id) => DG_TYPE[nodes[id].type].name);
    dgSay(player, `다음 갈래 (동쪽 벽, 왼쪽 문부터): ${names.join(", ")}`, "gray");
  }
};

/** Puts a player at the entry of the current room, facing the doors. */
const dgPlaceInRoom = (server, player, run) => {
  let node = run.map.nodes[run.current];
  let o = dgRoomOrigin(run, node);
  let arena = dgArenaOf(run, node);
  if (arena) {
    player.teleportTo(server.getLevel(DG.dimension), o.x + arena.enter[0] + 0.5, o.y + 1, o.z + arena.enter[1] + 0.5, [], -90.0, 0.0);
    return;
  }
  player.teleportTo(server.getLevel(DG.dimension), o.x + 2.5, o.y + 1, o.z + Math.floor(node.l / 2) + 0.5, [], -90.0, 0.0);
};

/** Moves the run (everyone in it) into a room and fills it. */
const dgEnterRoom = (server, run, nodeId, players) => {
  let level = server.getLevel(DG.dimension);
  let node = run.map.nodes[nodeId];
  run.current = nodeId;
  run.visited.push(nodeId);
  if (dgArenaEntry(run, node)) dgFinishArena(level, run);
  run.open = false;
  delete dgCountdowns[run.id];
  players.forEach((p) => dgPlaceInRoom(server, p, run));
  let peaceful = dgPopulate(server, level, run, node, players.length);
  dgShowDisplays(server, run);
  dgUpdateBar(server, run);
  dgSave(server);
  dgActionBarRun(server, run, `${node.column + 1}번째 방: ${DG_TYPE[node.type].name}`, DG_TYPE[node.type].color);
  if (node.type === "event") {
    let ev = DG_EVENTS[node.event] || DG_EVENTS.spring;
    dgTellRun(server, run, `${ev.name}: ${ev.help}`, "aqua");
  }
  if (peaceful) dgOpenDoors(server, run);
};

/** Opens the exit doors of the current room (and gives the elite / boss reward). */
const dgOpenDoors = (server, run) => {
  let level = server.getLevel(DG.dimension);
  let node = run.map.nodes[run.current];
  let o = dgRoomOrigin(run, node);
  run.open = true;
  dgDoors(run, node).forEach((door) => {
    for (let dz = 0; dz < 2; dz++) for (let y = o.y + 1; y <= o.y + 3; y++) dgSet(level, door.x, y, door.z + dz, "minecraft:air");
  });
  if (node.type === "elite") dgChest(server, run, node, DG.loot.elite);
  if ((node.type === "elite" || node.type === "boss") && run.challenge) {
    // challenge altars: the reward once more for every altar used, straight into every player's inventory
    let table = node.type === "elite" ? DG.loot.elite : DG.loot.boss;
    dgActivePlayers(server, run).forEach((p) => {
      for (let i = 0; i < run.challenge; i++) server.runCommandSilent(`loot give ${p.username} loot ${table}`);
      dgSay(p, `도전의 제단: 보상을 ${run.challenge}번 더 받았습니다.`, "gold");
    });
  }
  if (node.type === "boss") {
    dgChest(server, run, node, DG.loot.boss);
    dgTellRun(server, run, `보스를 쓰러뜨렸습니다! 보상을 챙기고 모두 ${dgArenaOf(run, node) ? "에메랄드" : "동쪽의"} 귀환 문으로 들어가세요.`, "gold");
  } else if (node.type === "combat" || node.type === "elite" || (node.type === "event" && run.gambleFight)) {
    dgTellRun(server, run, "방을 정리했습니다. 동쪽 문이 열렸습니다. 모두 문에 들어가면 출발합니다.", "green");
  }
  delete run.gambleFight;
  dgSave(server);
};

/** Builds a run for a player (and their party) and sends everyone to the first room. */
const dgStart = (player, seed, theme) => {
  let server = player.server;
  let data = dgData(server);
  let key = dgKey(player);
  let party = dgPartyOf(key);
  if (party && party[0] !== key) {
    dgSay(player, "파티장만 던전을 시작할 수 있습니다.", "red");
    return 0;
  }
  let keys = party ? party.slice() : [key];
  let players = [];
  let problems = [];
  keys.forEach((k) => {
    let p = dgPlayer(server, k);
    if (!p) return; // offline party members stay behind
    // registered in a run but not in the dungeon (a start that failed half way): let them go first
    let waiting = data.players[k] !== undefined && data.runs[data.players[k]] && data.runs[data.players[k]].entered === false;
    if (data.players[k] !== undefined && !waiting && !dgIsDungeon(p.level)) dgDropPlayer(p, "leave");
    if (waiting) problems.push(`${p.username}: 던전 준비 중`);
    else if (data.players[k] !== undefined) problems.push(`${p.username}: 이미 던전 안에 있음`);
    else if (dgIsDungeon(p.level)) problems.push(`${p.username}: 던전 차원 안에 있음`);
    else players.push(p);
  });
  if (problems.length > 0) {
    dgSay(player, `시작할 수 없습니다. ${problems.join(", ")}`, "red");
    return 0;
  }
  let slot = Math.round(data.freeSlots.length > 0 ? data.freeSlots.shift() : data.nextSlot++);
  let run = {
    id: `run${slot}`,
    slot: slot,
    originX: slot * DG.slotSpacing,
    originZ: 0,
    map: dgGenerateMap(seed, theme),
    members: [], // players still in the run (dead or leaving players are removed)
    homes: {}, // uuid -> where they came from
    current: 0,
    visited: [],
    open: false,
    eventUsed: {}, // uuid -> node id of the event room they used
  };
  players.forEach((p) => {
    let k = dgKey(p);
    run.members.push(k);
    run.homes[k] = {
      dimension: String(p.level.dimension),
      x: dgNumber(p.x, 0.5),
      y: dgNumber(p.y, 100),
      z: dgNumber(p.z, 0.5),
      yRot: dgNumber(dgTry(() => p.yRot), 0),
      xRot: dgNumber(dgTry(() => p.xRot), 0),
    };
    data.players[k] = run.id;
    dgSay(p, `${dgTheme(run).name} 던전을 만드는 중... (시드 ${seed}, ${players.length}명)`, "yellow");
  });
  data.runs[run.id] = run;
  players.forEach((p) => dgSetPlayerTag(server, p, dgPlayerTag(run), true));
  dgCreateBar(server, run);
  // the rooms are built in the background (dgBuildWork); everyone goes in once the first one is up
  run.built = {};
  run.entered = false;
  dgSave(server);
  return 1;
};

/** Sends one player home (where they came from). */
const dgSendHome = (server, player, run) => {
  dgStep("이벤트 효과 해제", () => dgClearEventEffects(server, player));
  let home = run.homes[dgKey(player)];
  let level = home ? server.getLevel(home.dimension) : null;
  if (!home || !level) {
    dgToWorldSpawn(server, player);
    return;
  }
  dgTeleport(server, player, home.dimension, home.x, home.y, home.z, home.yRot, home.xRot);
};

/** Ends a run: sends whoever is still in it home, clears its rooms and mobs and frees its slot. */
const dgEndRun = (server, run, reason) => {
  let data = dgData(server);
  // forget the run first, so a failing step below can never restart the countdown
  let members = run.members.slice();
  delete data.runs[run.id];
  delete dgCountdowns[run.id];
  members.forEach((key) => delete data.players[key]);
  // the slot is freed once dgCleanupWork has taken the rooms apart
  data.cleanups.push({ run: { slot: run.slot, originX: run.originX, originZ: run.originZ, map: run.map }, node: 0, x: null });
  dgSave(server);
  members.forEach((key) => {
    let p = dgPlayer(server, key);
    if (!p) return;
    let blood = run.blood ? run.blood[key] || 0 : 0;
    if (reason === "cleared" && blood > 0) {
      dgStep("피의 제단 보상", () => {
        for (let i = 0; i < blood; i++) server.runCommandSilent(`loot give ${p.username} loot ${DG.loot.boss}`);
        dgSay(p, `피의 제단: 클리어 보상을 ${blood}번 더 받았습니다.`, "dark_red");
      });
    }
    dgStep("이벤트 효과 해제", () => dgClearEventEffects(server, p));
    dgStep("귀환", () => {
      if (dgIsDungeon(p.level) && p.isAlive()) {
        dgSendHome(server, p, run);
        dgSay(p, reason === "cleared" ? "던전 클리어!" : "던전이 끝났습니다.", reason === "cleared" ? "gold" : "gray");
      }
    });
    dgStep("태그 제거", () => dgSetPlayerTag(server, p, dgPlayerTag(run), false));
  });
  dgStep("보스바 제거", () => dgRemoveBar(server, run));
  dgStep("지도 제거", () => dgClearDisplays(server, run));
  let level = server.getLevel(DG.dimension);
  dgStep("몹·아이템 정리", () => {
    let entities = level.getEntitiesOfClass($DgEntity, dgRunBox(run));
    for (let i = 0; i < entities.size(); i++) {
      let e = entities.get(i);
      if (e.isPlayer()) continue;
      try {
        e.discard();
      } catch (err) {
        dgTry(() => e.kill());
      }
    }
  });
};

/** Takes one player out of their run ("leave" or "dead"). The run ends when nobody is left. */
const dgDropPlayer = (player, reason) => {
  let server = player.server;
  let data = dgData(server);
  let run = dgRunOf(player);
  if (!run) return false;
  let key = dgKey(player);
  run.members.splice(run.members.indexOf(key), 1);
  delete data.players[key];
  dgSetPlayerTag(server, player, dgPlayerTag(run), false);
  dgBarPlayers(server, run);
  if (reason === "downed") {
    // knocked out (no real death, see no_grief.js): straight home with everything they carry
    dgSendHome(server, player, run);
    dgSay(player, "던전에서 쓰러져 탈락했습니다. 소지품과 경험치는 그대로입니다.", "red");
    dgTellRun(server, run, `${player.username}님이 쓰러져 탈락했습니다.`, "red");
  } else if (reason === "dead") {
    dgSay(player, "던전에서 쓰러져 탈락했습니다.", "red");
    dgTellRun(server, run, `${player.username}님이 쓰러져 탈락했습니다.`, "red");
  } else {
    dgSendHome(server, player, run);
    dgSay(player, "던전에서 나왔습니다.", "gray");
    dgTellRun(server, run, `${player.username}님이 던전에서 나갔습니다.`, "gray");
  }
  if (run.members.length === 0) {
    dgEndRun(server, run, "failed");
    if (reason === "dead" || reason === "downed") dgSay(player, "파티가 모두 쓰러져 이번 도전은 실패입니다.", "red");
  } else dgSave(server);
  return true;
};

/** Every 5 ticks for every run: cleared room? everyone in a door? countdown. */
const dgUpdateRun = (server, run) => {
  if (run.entered === false || run.exitSince) return; // still building the first room, or on the way home
  let players = dgActivePlayers(server, run);
  if (players.length === 0) return; // everyone offline: the run waits
  let level = server.getLevel(DG.dimension);
  let node = run.map.nodes[run.current];
  if (!run.open) {
    if (dgTicks % 20 === 0 && dgLivingMobs(level, run, node) === 0) dgOpenDoors(server, run);
    return;
  }
  let o = dgRoomOrigin(run, node);
  let doors = dgDoors(run, node);
  let votes = doors.map(() => 0);
  let inDoor = 0;
  players.forEach((p) => {
    let bx = Math.floor(p.x);
    let by = Math.floor(p.y);
    let bz = Math.floor(p.z);
    if (by < o.y + 1 || by > o.y + 3) return;
    for (let i = 0; i < doors.length; i++) {
      if (bx >= doors[i].x && bx <= doors[i].x + DG.doorDepth && (bz === doors[i].z || bz === doors[i].z + 1)) {
        votes[i]++;
        inDoor++;
        return;
      }
    }
  });
  let n = players.length;
  if (inDoor < n) {
    if (dgCountdowns[run.id] !== undefined) {
      delete dgCountdowns[run.id];
      dgActionBarRun(server, run, "카운트다운 취소", "red");
    } else if (inDoor > 0) {
      dgActionBarRun(server, run, `${inDoor}/${n}명 입장 대기중`, "yellow");
    }
    return;
  }
  // everyone is in a door
  if (dgCountdowns[run.id] === undefined) dgCountdowns[run.id] = DG.countdownSeconds * 20;
  let left = dgCountdowns[run.id];
  if (left > 0) {
    dgActionBarRun(server, run, `${n}/${n}명 입장 완료 — ${Math.ceil(left / 20)}초 후 출발`, "green");
    dgCountdowns[run.id] = left - 5;
    return;
  }
  if (doors.some((d) => d.target !== -1 && !dgBuilt(run, d.target))) {
    dgActionBarRun(server, run, "다음 방을 짓는 중... 잠시만 기다려 주세요", "yellow");
    return;
  }
  delete dgCountdowns[run.id];
  let best = Math.max.apply(null, votes);
  let ties = [];
  for (let i = 0; i < doors.length; i++) if (votes[i] === best) ties.push(i);
  let door = doors[ties[Math.floor(Math.random() * ties.length)]];
  if (door.target === -1) {
    run.exitSince = Date.now(); // home after the runner game (dgWaitWork)
    dgSave(server);
  } else dgEnterRoom(server, run, door.target, players);
};


// =====================================================================================================
// Dying in the dungeon keeps your things: inventory and experience are put aside at death and given back
// (with a trip to where you entered) when you respawn, or when you log in if the server stopped meanwhile.
// =====================================================================================================

const dgInventoryKey = (key) => `fc6dg_inv_${key}`;
const dgInventory = (player) => dgTry(() => player.getInventory()) || player.inventory;

/** Puts a dying player's inventory and experience aside, so nothing drops. */
const dgKeepOnDeath = (server, player, home) => {
  let data = dgData(server);
  let key = dgKey(player);
  let record = { home: home || null, level: 0, progress: 0 };
  dgStep("소지품 보관", () => {
    let inv = dgInventory(player);
    let list = inv.save(new $DgListTag());
    server.persistentData.put(dgInventoryKey(key), list);
    inv.clearContent(); // only cleared once it is safely stored
  });
  dgStep("경험치 보관", () => {
    record.level = dgNumber(dgTry(() => player.experienceLevel), 0);
    record.progress = dgNumber(dgTry(() => player.experienceProgress), 0);
    server.runCommandSilent(`xp set ${player.username} 0 levels`);
    server.runCommandSilent(`xp set ${player.username} 0 points`);
  });
  data.respawns[key] = record;
  dgSave(server);
};

/** Gives back what dgKeepOnDeath put aside and sends the player to where they entered. */
const dgRestoreAfterDeath = (server, player) => {
  let data = dgData(server);
  let key = dgKey(player);
  dgStep("이벤트 효과 해제", () => dgClearEventEffects(server, player));
  let record = data.respawns[key];
  if (!record) return;
  delete data.respawns[key];
  dgSave(server);
  dgStep("소지품 반환", () => {
    let tagKey = dgInventoryKey(key);
    if (!server.persistentData.contains(tagKey)) return;
    dgInventory(player).load(server.persistentData.getList(tagKey, 10));
    server.persistentData.remove(tagKey);
  });
  dgStep("경험치 반환", () => {
    if (record.level > 0) server.runCommandSilent(`xp set ${player.username} ${record.level} levels`);
    let needed = dgNumber(dgTry(() => player.getXpNeededForNextLevel()), 0);
    let points = Math.floor(record.progress * needed);
    if (points > 0) server.runCommandSilent(`xp set ${player.username} ${points} points`);
  });
  if (record.home) dgStep("입장 위치로 이동", () => dgTeleport(server, player, record.home.dimension, record.home.x, record.home.y, record.home.z, record.home.yRot, record.home.xRot));
  dgSay(player, "던전에서 쓰러졌지만 소지품과 경험치는 그대로입니다.", "yellow");
};

// =====================================================================================================
// Events
// =====================================================================================================

const dgOnlyPlayer = (ctx) => ctx.source.getPlayerOrException();

ServerEvents.commandRegistry((e) => {
  const { commands: Commands } = e;
  e.register(
    Commands.literal("dungeon")
      .requires((source) => source.hasPermission(0))
      .executes((ctx) => dgStart(dgOnlyPlayer(ctx), Math.floor(Math.random() * 2147483646) + 1))
      .then(
        Commands.literal("seed").then(
          Commands.argument("seed", $DgIntArg.integer(1)).executes((ctx) => dgStart(dgOnlyPlayer(ctx), $DgIntArg.getInteger(ctx, "seed")))
        )
      )
      .then(
        DG_THEME_KEYS.reduce(
          (node, key) =>
            node.then(
              Commands.literal(key)
                .executes((ctx) => dgStart(dgOnlyPlayer(ctx), Math.floor(Math.random() * 2147483646) + 1, key))
                .then(Commands.argument("seed", $DgIntArg.integer(1)).executes((ctx) => dgStart(dgOnlyPlayer(ctx), $DgIntArg.getInteger(ctx, "seed"), key)))
            ),
          Commands.literal("theme")
        )
      )
      .then(
        Commands.literal("map").executes((ctx) => {
          let player = dgOnlyPlayer(ctx);
          let run = dgRunOf(player);
          if (!run) {
            dgSay(player, "던전 안에 있지 않습니다.", "red");
            return 0;
          }
          dgShowMap(player, run);
          return 1;
        })
      )
      .then(
        Commands.literal("leave").executes((ctx) => {
          let player = dgOnlyPlayer(ctx);
          if (!dgIsDungeon(player.level)) {
            if (dgDropPlayer(player, "leave")) return 1; // still in a run from outside (a start that failed)
            dgSay(player, "던전 안에서만 쓸 수 있습니다.", "red");
            return 0;
          }
          if (dgRunOf(player)) {
            dgStartLeaving(player);
            return 1;
          }
          // in the dungeon without a run (stuck): out to the world spawn
          dgToWorldSpawn(player.server, player);
          dgSay(player, "던전에서 탈출했습니다.", "gray");
          return 1;
        })
      )
      .then(
        Commands.literal("invite").then(
          Commands.argument("player", $DgEntityArg.player()).executes((ctx) => {
            let player = dgOnlyPlayer(ctx);
            let target = $DgEntityArg.getPlayer(ctx, "player");
            let key = dgKey(player);
            let targetKey = dgKey(target);
            if (targetKey === key) return 0;
            let party = dgPartyOf(key);
            if (party && party[0] !== key) {
              dgSay(player, "파티장만 초대할 수 있습니다.", "red");
              return 0;
            }
            if (dgPartyOf(targetKey)) {
              dgSay(player, `${target.username}님은 이미 다른 파티에 있습니다.`, "red");
              return 0;
            }
            if (party && party.length >= DG.maxPartySize) {
              dgSay(player, `파티는 최대 ${DG.maxPartySize}명입니다.`, "red");
              return 0;
            }
            dgInvites[targetKey] = { leader: key, until: dgTicks + DG.inviteSeconds * 20 };
            dgSay(player, `${target.username}님을 파티에 초대했습니다.`, "green");
            dgSay(target, `${player.username}님이 던전 파티에 초대했습니다. /dungeon accept 로 참가합니다(${DG.inviteSeconds}초).`, "yellow");
            return 1;
          })
        )
      )
      .then(
        Commands.literal("accept").executes((ctx) => {
          let player = dgOnlyPlayer(ctx);
          let key = dgKey(player);
          let invite = dgInvites[key];
          delete dgInvites[key];
          if (!invite || invite.until < dgTicks) {
            dgSay(player, "받은 초대가 없거나 시간이 지났습니다.", "red");
            return 0;
          }
          if (dgPartyOf(key)) {
            dgSay(player, "이미 파티에 있습니다. /dungeon party leave 로 먼저 나가세요.", "red");
            return 0;
          }
          let party = dgParties[invite.leader];
          if (!party) {
            if (dgPartyOf(invite.leader)) {
              dgSay(player, "초대한 사람이 다른 파티에 들어갔습니다.", "red");
              return 0;
            }
            party = dgParties[invite.leader] = [invite.leader];
          }
          if (party.length >= DG.maxPartySize) {
            dgSay(player, "파티가 가득 찼습니다.", "red");
            return 0;
          }
          party.push(key);
          party.forEach((k) => {
            let p = dgPlayer(player.server, k);
            if (p) dgSay(p, `${player.username}님이 파티에 참가했습니다. (${party.length}/${DG.maxPartySize})`, "green");
          });
          return 1;
        })
      )
      .then(
        Commands.literal("party")
          .executes((ctx) => {
            let player = dgOnlyPlayer(ctx);
            let party = dgPartyOf(dgKey(player));
            if (!party) {
              dgSay(player, "파티가 없습니다. /dungeon invite <이름> 으로 만듭니다.", "gray");
              return 0;
            }
            let names = party.map((k, i) => {
              let p = dgPlayer(player.server, k);
              return (p ? p.username : "(접속 안 함)") + (i === 0 ? "(파티장)" : "");
            });
            dgSay(player, `파티: ${names.join(", ")}`, "yellow");
            return 1;
          })
          .then(
            Commands.literal("leave").executes((ctx) => {
              let player = dgOnlyPlayer(ctx);
              let key = dgKey(player);
              let party = dgPartyOf(key);
              if (!party) return 0;
              dgLeavePartyKey(key);
              dgSay(player, "파티에서 나왔습니다.", "gray");
              party.forEach((k) => {
                let p = dgPlayer(player.server, k);
                if (p) dgSay(p, `${player.username}님이 파티에서 나갔습니다.`, "gray");
              });
              return 1;
            })
          )
      )
  );
});

/** Players that no_grief.js saved from death in the dungeon carry this tag until the next tick. */
const DG_DOWNED_TAG = "fc6dg_downed";

const dgHandleDowned = (server) => {
  let players = server.getPlayerList().getPlayers();
  for (let i = 0; i < players.size(); i++) {
    let p = players.get(i);
    if (!dgHasTag(p, DG_DOWNED_TAG)) continue;
    dgSetPlayerTag(server, p, DG_DOWNED_TAG, false);
    dgStep("쓰러짐 처리", () => {
      if (!dgDropPlayer(p, "downed")) {
        // in the dungeon without a run: out to the world spawn
        dgToWorldSpawn(server, p);
        dgSay(p, "던전에서 쓰러져 밖으로 나왔습니다.", "red");
      }
    });
  }
};

// Structure templates are read from the mod jars the first time they are used (a short freeze each): read
// them all when the server has started instead.
ServerEvents.loaded((e) => {
  let manager = e.server.getStructureManager();
  Object.keys(DG_ARENAS).forEach((key) => {
    let arena = DG_ARENAS[key];
    let ids = arena.pieces ? arena.pieces.map((p) => p[0]) : [arena.template];
    ids.forEach((id) => dgStep(`구조물 ${id} 읽기`, () => manager.get($DgRL.parse(id))));
  });
});

ServerEvents.tick((e) => {
  dgTicks++;
  let server = e.server;
  dgHandleDowned(server);
  // building first (players may be waiting), then taking finished runs apart, both within DG.workMsPerTick
  let until = Date.now() + DG.workMsPerTick;
  dgStep("던전 짓기", () => dgBuildWork(server, until));
  dgStep("던전 정리", () => dgCleanupWork(server, until));
  let level = server.getLevel(DG.dimension);
  let all = dgData(server).runs;
  Object.keys(all).forEach((id) => {
    // runs saved before background building still build their arena step by step
    if (all[id] && !all[id].built) dgStep("경기장 짓기", () => dgArenaWork(level, all[id]));
  });
  if (dgTicks % 2 === 0) dgStep("입장·퇴장 대기", () => dgWaitWork(server));
  if (dgTicks % 5 !== 0) return;
  let runs = dgData(server).runs;
  Object.keys(runs).forEach((id) => {
    if (runs[id]) dgUpdateRun(server, runs[id]);
  });
});

// =====================================================================================================
// Events. The block in the middle of an event room, right-clicked:
//   spring     full heal, max health +30% (DG.springHealth) until you leave the dungeon; once per player
//   altar      blood altar: max health -30% until you leave, one more boss reward when the run is cleared
//   challenge  every enemy after it +50% health, elite and boss rewards once more; once per room (anyone)
//   gamble     two treasure chests (50%) or something bad: a debuff for 30 minutes, enemies, thrown out of
//              the dungeon, or knocked out; once per player
// Max health changes are one attribute modifier (fc6dungeon:event_hp) and the gamble's debuffs are written
// down (data.debuffs), so both go away whenever the player leaves the dungeon (dgClearEventEffects).
// =====================================================================================================

const DG_EVENTS = {
  spring: { name: "회복의 샘", block: "minecraft:water_cauldron[level=3]", help: "우클릭하면 체력이 모두 회복되고, 던전에서 나갈 때까지 최대 체력이 30% 늘어납니다(한 사람당 한 번)." },
  altar: { name: "피의 제단", block: "minecraft:crying_obsidian", help: "우클릭하면 던전에서 나갈 때까지 최대 체력이 30% 줄고, 클리어하면 보상을 하나 더 받습니다(한 사람당 한 번)." },
  challenge: { name: "도전의 제단", block: "minecraft:lodestone", help: "우클릭하면 앞으로 나오는 모든 적의 체력이 50% 늘고, 정예·보스 보상을 한 번 더 받습니다(누구든 한 번)." },
  gamble: { name: "도박대", block: "minecraft:raw_gold_block", help: "우클릭하면 반반 확률로 보물 상자 2개, 아니면 나쁜 일이 일어납니다(한 사람당 한 번)." },
};

const DG_HP_MODIFIER = "fc6dungeon:event_hp";

/** Sets a player's event max health change: springs x1.3 each, blood altars x0.7 each. */
const dgApplyEventHealth = (server, player, run) => {
  let key = dgKey(player);
  let hp = (run.hp && run.hp[key]) || { spring: 0, blood: 0 };
  let factor = Math.pow(1 + DG.springHealth, hp.spring) * Math.pow(1 - DG.bloodHealth, hp.blood);
  server.runCommandSilent(`attribute ${player.username} minecraft:generic.max_health modifier remove ${DG_HP_MODIFIER}`);
  if (Math.abs(factor - 1) > 0.001) {
    server.runCommandSilent(`attribute ${player.username} minecraft:generic.max_health modifier add ${DG_HP_MODIFIER} ${Math.round((factor - 1) * 1000) / 1000} add_multiplied_total`);
  }
  if (player.getHealth() > player.getMaxHealth()) player.setHealth(player.getMaxHealth());
};

/** Leaving the dungeon: event max health back to normal, the gamble's debuffs gone. */
const dgClearEventEffects = (server, player) => {
  server.runCommandSilent(`attribute ${player.username} minecraft:generic.max_health modifier remove ${DG_HP_MODIFIER}`);
  if (player.getHealth() > player.getMaxHealth()) player.setHealth(player.getMaxHealth());
  let data = dgData(server);
  let key = dgKey(player);
  let list = data.debuffs ? data.debuffs[key] : null;
  if (!list) return;
  list.forEach((id) => server.runCommandSilent(`effect clear ${player.username} ${id}`));
  delete data.debuffs[key];
  dgSave(server);
};

const dgPickWeighted = (weights) => {
  let total = 0;
  Object.keys(weights).forEach((k) => (total += weights[k]));
  let r = Math.random() * total;
  let keys = Object.keys(weights);
  for (let i = 0; i < keys.length; i++) {
    r -= weights[keys[i]];
    if (r < 0) return keys[i];
  }
  return keys[keys.length - 1];
};

/** Closes the room's doors again (the gamble's enemies): they open when the room is clear. */
const dgCloseDoors = (server, run, node) => {
  let level = server.getLevel(DG.dimension);
  let o = dgRoomOrigin(run, node);
  run.open = false;
  delete dgCountdowns[run.id];
  dgDoors(run, node).forEach((door) => {
    for (let dz = 0; dz < 2; dz++) for (let y = o.y + 1; y <= o.y + 3; y++) dgSet(level, door.x, y, door.z + dz, "minecraft:iron_bars");
  });
};

/** The gamble's enemies: kind weak / normal / elite, more for a party. */
const dgGambleMobs = (server, run, node, kind) => {
  let level = server.getLevel(DG.dimension);
  let theme = dgTheme(run);
  let count = Math.max(1, Math.round(DG.gambleMobs[kind] * dgScale(dgActivePlayers(server, run).length, DG.mobsPerExtraPlayer)));
  let list = kind === "elite" ? theme.elite : theme.combat;
  let mult = dgChallengeScale(run) * (kind === "weak" ? 0.5 : 1);
  dgSpawnScaled(level, run, node, mult, () => {
    for (let i = 0; i < count; i++) {
      let mob = dgPickMob(list);
      if (mob) dgSummon(server, level, run, node, mob, null, null);
    }
  });
  run.gambleFight = true;
  dgCloseDoors(server, run, node);
};

/** A right click on an event room's block. */
const dgUseEvent = (player, run, node) => {
  let server = player.server;
  let key = dgKey(player);
  let kind = DG_EVENTS[node.event] ? node.event : "spring";
  let ev = DG_EVENTS[kind];
  if (kind === "challenge") {
    run.challengeUsed = run.challengeUsed || {};
    if (run.challengeUsed[node.id]) {
      player.setStatusMessage(dgText("이미 누군가 사용했습니다.", "gray"));
      return;
    }
    run.challengeUsed[node.id] = true;
    run.challenge = (run.challenge || 0) + 1;
    dgTellRun(server, run, `${player.username}님이 도전의 제단을 썼습니다. 앞으로 나오는 적의 체력 +${Math.round(DG.challengeHealth * 100 * run.challenge)}%, 정예·보스 보상 ${run.challenge + 1}배.`, "gold");
    dgSave(server);
    return;
  }
  if (run.eventUsed[key] === node.id) {
    player.setStatusMessage(dgText("이미 사용했습니다.", "gray"));
    return;
  }
  run.eventUsed[key] = node.id;
  run.hp = run.hp || {};
  if (kind === "spring") {
    run.hp[key] = run.hp[key] || { spring: 0, blood: 0 };
    run.hp[key].spring++;
    dgApplyEventHealth(server, player, run);
    // the new max health counts from the next tick on
    let heal = () => player.setHealth(player.getMaxHealth());
    if (dgTry(() => server.scheduleInTicks(2, heal)) === null) heal();
    dgSay(player, `샘물을 마시고 체력이 모두 회복되었습니다. 최대 체력 +${Math.round(DG.springHealth * 100)}% (던전에서 나가면 사라짐)`, "aqua");
  } else if (kind === "altar") {
    run.hp[key] = run.hp[key] || { spring: 0, blood: 0 };
    run.hp[key].blood++;
    run.blood = run.blood || {};
    run.blood[key] = (run.blood[key] || 0) + 1;
    dgApplyEventHealth(server, player, run);
    dgSay(player, `제단이 피를 받아들였습니다. 최대 체력 -${Math.round(DG.bloodHealth * 100)}%, 클리어하면 보상을 하나 더 받습니다.`, "dark_red");
  } else if (kind === "gamble") {
    dgGamble(server, player, run, node);
  }
  dgSave(server);
};

const dgGamble = (server, player, run, node) => {
  let name = player.username;
  if (Math.random() < DG.gambleWin) {
    for (let i = 0; i < 2; i++) server.runCommandSilent(`loot give ${name} loot ${DG.loot.treasure}`);
    dgTellRun(server, run, `${name}님이 도박에서 이겨 보물 상자 2개를 받았습니다!`, "gold");
    return;
  }
  let bad = dgPickWeighted(DG.gambleBad);
  if (bad === "debuff") {
    let id = DG.gambleDebuffs[Math.floor(Math.random() * DG.gambleDebuffs.length)];
    server.runCommandSilent(`effect give ${name} ${id} ${DG.gambleDebuffSeconds} 0`);
    let data = dgData(server);
    data.debuffs = data.debuffs || {};
    let key = dgKey(player);
    data.debuffs[key] = data.debuffs[key] || [];
    if (data.debuffs[key].indexOf(id) < 0) data.debuffs[key].push(id);
    dgTellRun(server, run, `${name}님이 도박에서 졌습니다: 저주(${Math.round(DG.gambleDebuffSeconds / 60)}분, 던전에서 나가면 풀림)`, "red");
  } else if (bad === "weak" || bad === "normal" || bad === "elite") {
    dgTellRun(server, run, `${name}님이 도박에서 졌습니다: ${bad === "weak" ? "약한 적" : bad === "normal" ? "적" : "정예 적"}이 나타났습니다! 모두 쓰러뜨려야 문이 열립니다.`, "red");
    dgGambleMobs(server, run, node, bad);
  } else if (bad === "kicked") {
    dgTellRun(server, run, `${name}님이 도박에서 졌습니다: 던전 밖으로 쫓겨납니다!`, "red");
    dgDropPlayer(player, "leave");
  } else {
    dgTellRun(server, run, `${name}님이 도박에서 졌습니다: 쓰러졌습니다!`, "dark_red");
    dgDropPlayer(player, "downed");
  }
};

// Events: the altar and the spring work once per player.
BlockEvents.rightClicked((e) => {
  const { player, block, level, hand } = e;
  if (String(hand) === "OFF_HAND" || !dgIsDungeon(level)) return;
  let run = dgRunOf(player);
  if (!run) return;
  let node = run.map.nodes[run.current];
  if (node.type !== "event") return;
  let o = dgRoomOrigin(run, node);
  if (block.x !== o.x + Math.floor(node.w / 2) || block.y !== o.y + 1 || block.z !== o.z + Math.floor(node.l / 2)) return;
  dgStep("이벤트", () => dgUseEvent(player, run, node));
  e.cancel();
});

// The rooms cannot be broken (except in creative).
BlockEvents.broken((e) => {
  if (!dgIsDungeon(e.level) || !e.player || e.player.isCreative()) return;
  e.cancel();
});

// Players do not really die in the dungeon (no_grief.js stops it and tags them, see dgHandleDowned). If a death
// gets through anyway, it takes the player out of the run as before. The run ends when nobody is left.
EntityEvents.death((e) => {
  const entity = e.entity;
  if (!entity.isPlayer() || !dgIsDungeon(entity.level)) return;
  let run = dgRunOf(entity);
  dgKeepOnDeath(entity.server, entity, run ? run.homes[dgKey(entity)] : null);
  if (run) dgDropPlayer(entity, "dead");
});

PlayerEvents.respawned((e) => {
  const player = e.player;
  // one tick later, so the respawn has finished before the teleport
  let server = player.server;
  if (!dgData(server).respawns[dgKey(player)]) return;
  let done = dgTry(() => server.scheduleInTicks(1, () => dgRestoreAfterDeath(server, player)));
  if (done === null) dgRestoreAfterDeath(server, player);
});

// Logging back in: still in a run -> into the current room; in the dungeon without a run -> world spawn.
PlayerEvents.loggedIn((e) => {
  const player = e.player;
  // died in the dungeon and the server stopped before the respawn: give things back now
  if (dgData(player.server).respawns[dgKey(player)] && player.isAlive()) dgRestoreAfterDeath(player.server, player);
  let run = dgRunOf(player);
  if (run && run.entered === false) return; // goes in with the others once the first room is up
  if (run) {
    dgPlaceInRoom(player.server, player, run);
    dgSay(player, "던전으로 돌아왔습니다.", "yellow");
    return;
  }
  // not in a run any more (the run ended while they were away): event max health and debuffs go
  dgStep("이벤트 효과 해제", () => dgClearEventEffects(player.server, player));
  if (!dgIsDungeon(player.level)) return;
  dgToWorldSpawn(player.server, player);
});

// Leaving the server ends an open invite and takes you out of your party (not out of a running dungeon).
PlayerEvents.loggedOut((e) => {
  let key = dgKey(e.player);
  delete dgInvites[key];
  if (!dgRunOf(e.player)) dgLeavePartyKey(key);
});
