console.info("[FC6-Dungeon] dungeon.js loaded");

// FC6-Dungeon, first test: a short Slay-the-Spire style run.
//   /dungeon              start a run with a random seed
//   /dungeon seed <n>     start a run with seed n (same seed = same map, rooms and room types)
//   /dungeon map          show the map
//   /dungeon leave        give up and go home
// The map is made from the seed when you enter, and every room is built at once in the dungeon dimension
// (fc6dungeon:dungeon, an empty void). Rooms stand apart; the doors of a cleared room teleport you to the next room.
// Mobs and rewards are rolled anew every run, so a good seed cannot be farmed.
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
  roomHeight: 7, // inside height + floor and ceiling
  roomSizes: [15, 17, 19, 21], // odd sizes, chosen by the seed
  bossSize: 25,
  // mobs
  combatCount: [3, 5], // mobs in the first and in the last combat room before the boss
  combatMobs: [
    { id: "minecraft:zombie" },
    { id: "minecraft:husk" },
    { id: "minecraft:spider" },
    { id: "minecraft:skeleton", hand: "minecraft:bow" },
    { id: "minecraft:stray", hand: "minecraft:bow" },
  ],
  eliteMobs: [
    { id: "minecraft:zombie", health: 40, armor: "iron", hand: "minecraft:iron_sword" },
    { id: "minecraft:zombie", health: 40, armor: "iron", hand: "minecraft:iron_axe" },
    { id: "minecraft:skeleton", health: 30, armor: "chainmail", hand: "minecraft:bow" },
  ],
  boss: { id: "minecraft:ravager", health: 150, name: "던전 보스" },
  bossMinions: [
    { id: "minecraft:pillager", hand: "minecraft:crossbow" },
    { id: "minecraft:pillager", hand: "minecraft:crossbow" },
  ],
  // rewards (loot tables)
  loot: {
    treasure: "minecraft:chests/simple_dungeon",
    elite: "minecraft:chests/abandoned_mineshaft",
    boss: "minecraft:chests/bastion_other",
    altar: "minecraft:chests/simple_dungeon",
  },
  altarDamage: 6, // the blood altar event costs 3 hearts
};

const DG_TYPE = {
  combat: { name: "전투", color: "red", marker: "minecraft:red_wool" },
  elite: { name: "정예", color: "light_purple", marker: "minecraft:purple_wool" },
  treasure: { name: "보물", color: "gold", marker: "minecraft:gold_block" },
  event: { name: "이벤트", color: "aqua", marker: "minecraft:light_blue_wool" },
  boss: { name: "보스", color: "dark_red", marker: "minecraft:crying_obsidian" },
  exit: { name: "귀환", color: "green", marker: "minecraft:emerald_block" },
};

// Block palettes: floor, wall, ceiling, light. Chosen by room type.
const DG_PALETTE = {
  combat: { floor: "minecraft:polished_andesite", wall: "minecraft:stone_bricks", ceil: "minecraft:stone_bricks", light: "minecraft:glowstone" },
  elite: { floor: "minecraft:polished_deepslate", wall: "minecraft:deepslate_bricks", ceil: "minecraft:deepslate_tiles", light: "minecraft:shroomlight" },
  treasure: { floor: "minecraft:smooth_sandstone", wall: "minecraft:cut_sandstone", ceil: "minecraft:smooth_sandstone", light: "minecraft:glowstone" },
  event: { floor: "minecraft:prismarine_bricks", wall: "minecraft:dark_prismarine", ceil: "minecraft:prismarine_bricks", light: "minecraft:sea_lantern" },
  boss: { floor: "minecraft:polished_blackstone", wall: "minecraft:polished_blackstone_bricks", ceil: "minecraft:blackstone", light: "minecraft:shroomlight" },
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
const dgGenerateMap = (seed) => {
  let rng = dgRandom(seed);
  let nodes = [];
  let columns = [];
  for (let c = 0; c < DG.columns; c++) {
    let last = c === DG.columns - 1;
    let count = c === 0 || last ? 1 : DG.minRooms + rng.int(DG.maxRooms - DG.minRooms + 1);
    let ids = [];
    for (let r = 0; r < count; r++) {
      let type = c === 0 ? "combat" : last ? "boss" : dgPickType(rng, c);
      let size = type === "boss" ? DG.bossSize : rng.pick(DG.roomSizes);
      let width = type === "boss" ? DG.bossSize : rng.pick(DG.roomSizes);
      nodes.push({
        id: nodes.length,
        column: c,
        lane: r,
        lanes: count,
        type: type,
        w: width, // along x (entry west, doors east)
        l: size, // along z
        pillars: (type === "combat" || type === "elite") && rng.next() < 0.5,
        event: type === "event" ? rng.pick(["altar", "spring"]) : null,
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
  return { seed: seed, nodes: nodes, columns: columns };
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
const dgSet = (level, x, y, z, id) => level.setBlock(new $DgBlockPos(x, y, z), dgState(id), 2);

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
// State: runs are kept in the server's persistent data, so they survive /reload and restarts
// =====================================================================================================
let dgCache = null;

const dgData = (server) => {
  if (!dgCache) {
    let raw = String(server.persistentData.getString("fc6dungeon"));
    dgCache = raw ? JSON.parse(raw) : { freeSlots: [], nextSlot: 0, runs: {} };
  }
  return dgCache;
};

const dgSave = (server) => server.persistentData.putString("fc6dungeon", JSON.stringify(dgData(server)));

const dgRunOf = (player) => dgData(player.server).runs[String(player.getUUID())] || null;

const dgTag = (run, node) => `fc6dg_${run.slot}_${node.id}`;

// =====================================================================================================
// Building
// =====================================================================================================

/** Builds one room: hollow box, lights in the ceiling, pillars, closed exit doors with a marker over each. */
const dgBuildRoom = (level, run, node) => {
  let o = dgRoomOrigin(run, node);
  let p = DG_PALETTE[node.type];
  let x2 = o.x + node.w - 1;
  let z2 = o.z + node.l - 1;
  let y2 = o.y + DG.roomHeight - 1;
  for (let x = o.x; x <= x2; x++) {
    for (let z = o.z; z <= z2; z++) {
      let edge = x === o.x || x === x2 || z === o.z || z === z2;
      dgSet(level, x, o.y, z, p.floor);
      let lamp = !edge && (x - o.x) % 4 === 2 && (z - o.z) % 4 === 2;
      dgSet(level, x, y2, z, lamp ? p.light : p.ceil);
      if (edge) for (let y = o.y + 1; y < y2; y++) dgSet(level, x, y, z, p.wall);
    }
  }
  if (node.pillars) {
    [
      [Math.floor(node.w / 4), Math.floor(node.l / 4)],
      [node.w - 1 - Math.floor(node.w / 4), Math.floor(node.l / 4)],
      [Math.floor(node.w / 4), node.l - 1 - Math.floor(node.l / 4)],
      [node.w - 1 - Math.floor(node.w / 4), node.l - 1 - Math.floor(node.l / 4)],
    ].forEach((pos) => {
      for (let y = o.y + 1; y < y2; y++) dgSet(level, o.x + pos[0], y, o.z + pos[1], p.wall);
    });
  }
  dgDoors(run, node).forEach((door) => {
    let marker = door.target === -1 ? DG_TYPE.exit.marker : DG_TYPE[run.map.nodes[door.target].type].marker;
    for (let dz = 0; dz < 2; dz++) {
      for (let y = o.y + 1; y <= o.y + 3; y++) dgSet(level, door.x, y, door.z + dz, "minecraft:iron_bars");
      dgSet(level, door.x, o.y + 4, door.z + dz, marker);
      dgSet(level, door.x + 1, o.y, door.z + dz, p.floor); // a step outside, so nobody falls while teleporting
    }
  });
  // where you arrive: a marker of the room's own type in the west wall
  dgSet(level, o.x, o.y + 4, o.z + Math.floor(node.l / 2), DG_TYPE[node.type].marker);
};

/** Removes a room and everything around it (mobs, items, chests). */
const dgClearRoom = (level, run, node) => {
  let o = dgRoomOrigin(run, node);
  let air = dgState("minecraft:air");
  for (let x = o.x; x <= o.x + node.w; x++) {
    for (let z = o.z; z < o.z + node.l; z++) {
      for (let y = o.y; y < o.y + DG.roomHeight; y++) {
        let pos = new $DgBlockPos(x, y, z);
        if (!level.getBlockState(pos).isAir()) level.setBlock(pos, air, 2);
      }
    }
  }
};

const dgRunBox = (run) =>
  new $DgAABB(run.originX - 8, 0, run.originZ - 8, run.originX + DG.columns * DG.roomSpacing + 8, 256, run.originZ + DG.maxRooms * DG.roomSpacing + 8);

const dgRoomBox = (run, node) => {
  let o = dgRoomOrigin(run, node);
  return new $DgAABB(o.x, o.y, o.z, o.x + node.w, o.y + DG.roomHeight, o.z + node.l);
};

/** Mobs of a room that are still alive. */
const dgLivingMobs = (level, run, node) => {
  let tag = dgTag(run, node);
  let count = 0;
  let list = level.getEntitiesOfClass($DgLiving, dgRoomBox(run, node));
  for (let i = 0; i < list.size(); i++) {
    let e = list.get(i);
    if (e.isAlive() && e.getTags().contains(tag)) count++;
  }
  return count;
};

// =====================================================================================================
// Mobs and rewards
// =====================================================================================================

/** A free spot in the back half of a room, away from the entry. */
const dgSpawnSpot = (level, run, node) => {
  let o = dgRoomOrigin(run, node);
  for (let tries = 0; tries < 20; tries++) {
    let x = o.x + Math.floor(node.w / 2) + Math.floor(Math.random() * (Math.floor(node.w / 2) - 2));
    let z = o.z + 2 + Math.floor(Math.random() * (node.l - 4));
    if (level.getBlockState(new $DgBlockPos(x, o.y + 1, z)).isAir() && level.getBlockState(new $DgBlockPos(x, o.y + 2, z)).isAir()) {
      return { x: x + 0.5, y: o.y + 1, z: z + 0.5 };
    }
  }
  return { x: o.x + node.w - 3 + 0.5, y: o.y + 1, z: o.z + Math.floor(node.l / 2) + 0.5 };
};

const dgItem = (id) => (id ? `{id:"${id}",count:1}` : "{}");

const dgSummon = (server, level, run, node, mob, extra) => {
  let spot = dgSpawnSpot(level, run, node);
  let nbt = [`Tags:["fc6dg","${dgTag(run, node)}"]`, "PersistenceRequired:1b"];
  if (mob.health) nbt.push(`Health:${mob.health}f`, `attributes:[{id:"minecraft:generic.max_health",base:${mob.health}d}]`);
  if (mob.hand) nbt.push(`HandItems:[${dgItem(mob.hand)},{}]`, "HandDropChances:[0f,0f]");
  if (mob.armor) {
    let a = mob.armor;
    nbt.push(
      `ArmorItems:[${dgItem(`minecraft:${a}_boots`)},${dgItem(`minecraft:${a}_leggings`)},${dgItem(`minecraft:${a}_chestplate`)},${dgItem(`minecraft:${a}_helmet`)}]`,
      "ArmorDropChances:[0f,0f,0f,0f]"
    );
  }
  if (extra) nbt.push(extra);
  dgCommand(server, `summon ${mob.id} ${spot.x} ${spot.y} ${spot.z} {${nbt.join(",")}}`);
};

const dgChest = (server, run, node, lootTable) => {
  let o = dgRoomOrigin(run, node);
  let x = o.x + Math.floor(node.w / 2);
  let z = o.z + Math.floor(node.l / 2);
  dgCommand(server, `setblock ${x} ${o.y + 1} ${z} minecraft:chest[facing=west]{LootTable:"${lootTable}"}`);
};

/** Fills a room when its player arrives. Returns true when the room has nothing to fight. */
const dgPopulate = (server, level, run, node) => {
  if (node.type === "combat") {
    let lo = DG.combatCount[0];
    let hi = DG.combatCount[1];
    let count = Math.round(lo + ((hi - lo) * node.column) / Math.max(1, DG.columns - 2));
    for (let i = 0; i < count; i++) dgSummon(server, level, run, node, DG.combatMobs[Math.floor(Math.random() * DG.combatMobs.length)]);
    return false;
  }
  if (node.type === "elite") {
    DG.eliteMobs.forEach((mob) => dgSummon(server, level, run, node, mob));
    return false;
  }
  if (node.type === "boss") {
    let b = DG.boss;
    dgSummon(server, level, run, node, b, `CustomName:'"${b.name}"',CustomNameVisible:1b,Glowing:1b`);
    DG.bossMinions.forEach((mob) => dgSummon(server, level, run, node, mob));
    return false;
  }
  if (node.type === "treasure") {
    dgChest(server, run, node, DG.loot.treasure);
    return true;
  }
  // event: an altar (blood for loot) or a spring (full heal) in the middle of the room
  let o = dgRoomOrigin(run, node);
  let block = node.event === "altar" ? "minecraft:crying_obsidian" : "minecraft:water_cauldron[level=3]";
  dgCommand(server, `setblock ${o.x + Math.floor(node.w / 2)} ${o.y + 1} ${o.z + Math.floor(node.l / 2)} ${block}`);
  return true;
};

// =====================================================================================================
// Run flow
// =====================================================================================================

const dgSay = (player, text, color) => player.tell(dgText(text, color));

const dgShowMap = (player, run) => {
  let nodes = run.map.nodes;
  let current = nodes[run.current];
  dgSay(player, `── 던전 지도 (시드 ${run.map.seed}) ──`, "yellow");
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

/** Sends a player into a room and fills it. */
const dgEnterRoom = (player, run, nodeId) => {
  let server = player.server;
  let level = server.getLevel(DG.dimension);
  let node = run.map.nodes[nodeId];
  let o = dgRoomOrigin(run, node);
  run.current = nodeId;
  run.visited.push(nodeId);
  run.open = false;
  player.teleportTo(level, o.x + 2.5, o.y + 1, o.z + Math.floor(node.l / 2) + 0.5, [], -90.0, 0.0);
  let peaceful = dgPopulate(server, level, run, node);
  dgSave(server);
  player.setStatusMessage(dgText(`${node.column + 1}번째 방: ${DG_TYPE[node.type].name}`, DG_TYPE[node.type].color));
  if (node.type === "event") {
    dgSay(player, node.event === "altar" ? "피의 제단: 우클릭하면 체력을 바치고 보상을 받습니다." : "회복의 샘: 우클릭하면 체력이 모두 회복됩니다.", "aqua");
  }
  if (peaceful) dgOpenDoors(player, run);
};

/** Opens the exit doors of the current room (and gives the elite / boss reward). */
const dgOpenDoors = (player, run) => {
  let server = player.server;
  let level = server.getLevel(DG.dimension);
  let node = run.map.nodes[run.current];
  let o = dgRoomOrigin(run, node);
  run.open = true;
  dgDoors(run, node).forEach((door) => {
    for (let dz = 0; dz < 2; dz++) for (let y = o.y + 1; y <= o.y + 3; y++) dgSet(level, door.x, y, door.z + dz, "minecraft:air");
  });
  if (node.type === "elite") dgChest(server, run, node, DG.loot.elite);
  if (node.type === "boss") {
    dgChest(server, run, node, DG.loot.boss);
    dgSay(player, "보스를 쓰러뜨렸습니다! 보상을 챙기고 동쪽의 귀환 문으로 나가세요.", "gold");
  } else if (node.type === "combat" || node.type === "elite") {
    dgSay(player, "방을 정리했습니다. 동쪽 문이 열렸습니다.", "green");
  }
  dgSave(server);
  dgShowMap(player, run);
};

/** Builds a run for a player and sends them to the first room. */
const dgStart = (player, seed) => {
  let server = player.server;
  let data = dgData(server);
  let key = String(player.getUUID());
  if (data.runs[key]) {
    dgSay(player, "이미 던전 안에 있습니다. /dungeon leave 로 포기할 수 있습니다.", "red");
    return 0;
  }
  if (dgIsDungeon(player.level)) {
    dgSay(player, "던전 차원 안에서는 시작할 수 없습니다.", "red");
    return 0;
  }
  let slot = data.freeSlots.length > 0 ? data.freeSlots.shift() : data.nextSlot++;
  let run = {
    player: key,
    slot: slot,
    originX: slot * DG.slotSpacing,
    originZ: 0,
    map: dgGenerateMap(seed),
    current: 0,
    visited: [],
    open: false,
    eventUsed: false,
    home: {
      dimension: String(player.level.dimension),
      x: player.x,
      y: player.y,
      z: player.z,
      yRot: player.yRot,
      xRot: player.xRot,
    },
  };
  data.runs[key] = run;
  dgSay(player, `던전을 만드는 중... (시드 ${seed})`, "yellow");
  let level = server.getLevel(DG.dimension);
  run.map.nodes.forEach((node) => dgBuildRoom(level, run, node));
  dgEnterRoom(player, run, 0);
  dgShowMap(player, run);
  return 1;
};

/** Ends a run: clears its rooms and mobs, frees its slot and (unless dead) sends the player home. */
const dgEnd = (player, reason) => {
  let server = player.server;
  let data = dgData(server);
  let key = String(player.getUUID());
  let run = data.runs[key];
  if (!run) return false;
  let level = server.getLevel(DG.dimension);
  let entities = level.getEntitiesOfClass($DgEntity, dgRunBox(run));
  for (let i = 0; i < entities.size(); i++) {
    let e = entities.get(i);
    if (!e.isPlayer()) e.discard();
  }
  run.map.nodes.forEach((node) => dgClearRoom(level, run, node));
  delete data.runs[key];
  data.freeSlots.push(run.slot);
  dgSave(server);
  if (reason !== "dead") {
    let home = server.getLevel(run.home.dimension) || server.overworld();
    player.teleportTo(home, run.home.x, run.home.y, run.home.z, [], run.home.yRot, run.home.xRot);
  }
  if (reason === "cleared") dgSay(player, "던전 클리어!", "gold");
  else if (reason === "dead") dgSay(player, "던전에서 쓰러졌습니다. 이번 도전은 실패입니다.", "red");
  else dgSay(player, "던전을 포기하고 돌아왔습니다.", "gray");
  return true;
};

// =====================================================================================================
// Events
// =====================================================================================================

ServerEvents.commandRegistry((e) => {
  const { commands: Commands } = e;
  e.register(
    Commands.literal("dungeon")
      .requires((source) => source.hasPermission(0))
      .executes((ctx) => dgStart(ctx.source.getPlayerOrException(), Math.floor(Math.random() * 2147483646) + 1))
      .then(
        Commands.literal("seed").then(
          Commands.argument("seed", $DgIntArg.integer(1)).executes((ctx) =>
            dgStart(ctx.source.getPlayerOrException(), $DgIntArg.getInteger(ctx, "seed"))
          )
        )
      )
      .then(
        Commands.literal("map").executes((ctx) => {
          let player = ctx.source.getPlayerOrException();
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
          let player = ctx.source.getPlayerOrException();
          if (!dgEnd(player, "leave")) {
            dgSay(player, "던전 안에 있지 않습니다.", "red");
            return 0;
          }
          return 1;
        })
      )
  );
});

// Room cleared? Walked through an open door?
PlayerEvents.tick((e) => {
  const player = e.player;
  if (player.age % 5 !== 0 || !dgIsDungeon(player.level)) return;
  let run = dgRunOf(player);
  if (!run) return;
  let node = run.map.nodes[run.current];
  let level = player.level;
  if (!run.open) {
    if (player.age % 20 === 0 && (node.type === "combat" || node.type === "elite" || node.type === "boss") && dgLivingMobs(level, run, node) === 0) {
      dgOpenDoors(player, run);
    }
    return;
  }
  let bx = Math.floor(player.x);
  let by = Math.floor(player.y);
  let bz = Math.floor(player.z);
  let o = dgRoomOrigin(run, node);
  if (by < o.y + 1 || by > o.y + 3) return;
  let doors = dgDoors(run, node);
  for (let i = 0; i < doors.length; i++) {
    let door = doors[i];
    if (bx >= door.x && (bz === door.z || bz === door.z + 1)) {
      if (door.target === -1) dgEnd(player, "cleared");
      else dgEnterRoom(player, run, door.target);
      return;
    }
  }
});

// Events: the altar and the spring work once per room.
BlockEvents.rightClicked((e) => {
  const { player, block, level, hand } = e;
  if (String(hand) === "OFF_HAND" || !dgIsDungeon(level)) return;
  let run = dgRunOf(player);
  if (!run) return;
  let node = run.map.nodes[run.current];
  if (node.type !== "event") return;
  let o = dgRoomOrigin(run, node);
  if (block.x !== o.x + Math.floor(node.w / 2) || block.y !== o.y + 1 || block.z !== o.z + Math.floor(node.l / 2)) return;
  e.cancel();
  if (run.eventUsed === node.id) {
    player.setStatusMessage(dgText("이미 사용했습니다.", "gray"));
    return;
  }
  run.eventUsed = node.id;
  let server = player.server;
  if (node.event === "altar") {
    server.runCommandSilent(`damage ${player.username} ${DG.altarDamage} minecraft:magic`);
    server.runCommandSilent(`loot give ${player.username} loot ${DG.loot.altar}`);
    dgSay(player, "제단이 피를 받아들이고 보상을 내렸습니다.", "dark_red");
  } else {
    player.setHealth(player.getMaxHealth());
    dgSay(player, "샘물을 마시고 체력이 모두 회복되었습니다.", "aqua");
  }
  dgSave(server);
});

// The rooms cannot be broken (except in creative).
BlockEvents.broken((e) => {
  if (!dgIsDungeon(e.level) || !e.player || e.player.isCreative()) return;
  e.cancel();
});

// Dying ends the run; the player respawns at home as usual.
EntityEvents.death((e) => {
  const entity = e.entity;
  if (!entity.isPlayer() || !dgIsDungeon(entity.level)) return;
  dgEnd(entity, "dead");
});

// Logged back in inside the dungeon without a run (it was ended while offline): go to the world spawn.
PlayerEvents.loggedIn((e) => {
  const player = e.player;
  if (!dgIsDungeon(player.level) || dgRunOf(player)) return;
  let spawn = player.server.overworld().getSharedSpawnPos();
  player.teleportTo(player.server.overworld(), spawn.x + 0.5, spawn.y, spawn.z + 0.5, [], 0.0, 0.0);
});
