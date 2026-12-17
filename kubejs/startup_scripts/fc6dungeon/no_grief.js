console.info("[FC6-Dungeon] no_grief.js loaded");

// Nobody really dies in the dungeon: a player who would die is healed on the spot and tagged "fc6dg_downed";
// dungeon.js sees the tag next tick and sends them home out of the run. Because the death is cancelled at the
// highest priority, no mod gets to drop their items, make a grave or take experience (Curios slots included).

// Nothing breaks the dungeon rooms: in the dungeon dimension mobs may not grief, living entities may not destroy
// blocks, and explosions break no blocks (they still hurt). Outside the dungeon nothing changes, so the
// mobGriefing gamerule stays as it is for farming.
// This is a startup script because NeoForge event listeners are added once at game start; edit it and restart
// the game (not /reload).
// Cataclysm bosses skip this check when their config says to ignore mobGriefing: set every
// `ignore_mobgriefing` in config/cataclysm-common.toml to false (see README).
//
// These listeners run for every entity in every world, so each one is wrapped: an error is logged once and
// never stops the game. KubeJS shows some vanilla methods as properties (entity.level, level.dimension),
// depending on its version, so both forms are handled.

const NG_DIMENSION = "fc6dungeon:dungeon";
const ngErrors = {};

const ngLog = (where, err) => {
  if (ngErrors[where]) return;
  ngErrors[where] = true;
  console.error(`[FC6-Dungeon] no_grief.js ${where}: ${err}`);
};

/** A value that KubeJS may show as a method or as a property. */
const ngGet = (obj, name) => {
  let v = obj[name];
  return typeof v === "function" ? obj[name]() : v;
};

const ngInDungeon = (level) => {
  if (level == null) return false;
  let dim = ngGet(level, "dimension");
  if (dim == null) return false;
  let id = typeof dim.location === "function" ? dim.location() : dim;
  return String(id) === NG_DIMENSION;
};

const ngEntityInDungeon = (entity) => entity != null && ngInDungeon(ngGet(entity, "level"));

const ngIsPlayer = (entity) => {
  let p = ngGet(entity, "player");
  if (p === true || p === false) return p;
  return ngGet(entity, "isPlayer") === true;
};

const $NgPriority = Java.loadClass("net.neoforged.bus.api.EventPriority");

NativeEvents.onEvent(Java.loadClass("net.neoforged.neoforge.event.entity.EntityMobGriefingEvent"), (e) => {
  try {
    if (ngEntityInDungeon(e.getEntity())) e.setCanGrief(false);
  } catch (err) {
    ngLog("mobGriefing", err);
  }
});

NativeEvents.onEvent(Java.loadClass("net.neoforged.neoforge.event.entity.living.LivingDestroyBlockEvent"), (e) => {
  try {
    if (ngEntityInDungeon(e.getEntity())) e.setCanceled(true);
  } catch (err) {
    ngLog("destroyBlock", err);
  }
});

NativeEvents.onEvent(Java.loadClass("net.neoforged.neoforge.event.level.ExplosionEvent$Detonate"), (e) => {
  try {
    if (ngInDungeon(e.getLevel())) e.getAffectedBlocks().clear();
  } catch (err) {
    ngLog("explosion", err);
  }
});

NativeEvents.onEvent($NgPriority.HIGHEST, Java.loadClass("net.neoforged.neoforge.event.entity.living.LivingDeathEvent"), (e) => {
  try {
    let entity = e.getEntity();
    if (!ngEntityInDungeon(entity) || !ngIsPlayer(entity)) return;
    e.setCanceled(true);
    entity.setHealth(entity.getMaxHealth());
    try {
      entity.removeAllEffects();
      entity.clearFire();
      entity.resetFallDistance();
    } catch (err) {
      // cosmetic: the player is already safe
    }
    entity.addTag("fc6dg_downed");
  } catch (err) {
    ngLog("death", err);
  }
});
