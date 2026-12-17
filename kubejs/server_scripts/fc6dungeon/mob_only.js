console.info("[FC6-Dungeon] mob_only.js loaded");

// Keeps the monsters of the dungeon mods inside the dungeon.
// A living entity of one of these mods may only join a world in the dungeon dimension, or anywhere if it carries
// one of the ALLOW_TAGS (the dungeon's own "fc6dg" tag, or "fc6allow" for testing:
//   /summon cataclysm:ignis ~ ~ ~ {Tags:["fc6allow"]}).
// Everything else (natural spawns, spawners, spawn eggs, raids, mobs saved in old chunks) is removed on the spot.
// Projectiles, items and effects of these mods are not living entities and are left alone, so their weapons work.
// Natural spawns are also switched off in the datapack (kubejs/data/<mod>/neoforge/biome_modifier); this script
// also catches the spawns that mods add in code (Mobs of Mythology) and their own events (Born in Chaos).

const MOB_ONLY = {
  dimension: "fc6dungeon:dungeon",
  mods: ["born_in_chaos_v1", "mobs_of_mythology", "aether", "species", "legendary_monsters", "cataclysm", "mowziesmobs"],
  allowTags: ["fc6dg", "fc6allow"],
  log: false, // true: write every removed mob to logs/kubejs/server.log
};

const moTry = (f) => {
  try {
    return f();
  } catch (err) {
    return undefined;
  }
};

const $MoEntityType = Java.loadClass("net.minecraft.world.entity.EntityType");

/** "namespace:path" of the entity's type. */
const moTypeId = (entity) => String(moTry(() => $MoEntityType.getKey(entity.getType())) || moTry(() => entity.type) || "");

/** "namespace:path" of a level (KubeJS shows `dimension` as a method or as a property, by version). */
const moDimension = (level) =>
  moTry(() => {
    let dim = typeof level.dimension === "function" ? level.dimension() : level.dimension;
    return String(typeof dim.location === "function" ? dim.location() : dim);
  }) || "";

const moIsLiving = (entity) => {
  let living = moTry(() => entity.isLiving());
  if (living === undefined) living = moTry(() => entity.living);
  return living === true;
};

const moHasAllowTag = (entity) => {
  let tags = moTry(() => entity.getTags()) || moTry(() => entity.tags);
  if (!tags) return false;
  return MOB_ONLY.allowTags.some((t) => moTry(() => tags.contains(t)) === true);
};

EntityEvents.spawned((e) => {
  let remove = false;
  try {
    remove = moShouldRemove(e);
  } catch (err) {
    console.error(`[FC6-Dungeon] mob_only.js: ${err}`);
  }
  if (remove) e.cancel(); // outside the try: cancel() ends the event by throwing
});

/** True when the joining entity is one of the dungeon mods' mobs outside the dungeon. */
const moShouldRemove = (e) => {
  let entity = e.entity;
  let id = moTypeId(entity);
  let ns = id.split(":")[0];
  if (MOB_ONLY.mods.indexOf(ns) < 0) return false;
  if (moDimension(e.level) === MOB_ONLY.dimension) return false;
  if (!moIsLiving(entity) || moTry(() => entity.isPlayer()) === true) return false;
  if (moHasAllowTag(entity)) return false;
  if (MOB_ONLY.log) console.info(`[FC6-Dungeon] removed ${id} in ${moDimension(e.level)}`);
  return true;
};
