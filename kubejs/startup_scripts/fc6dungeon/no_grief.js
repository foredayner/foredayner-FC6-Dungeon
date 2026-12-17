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

const NG_DIMENSION = "fc6dungeon:dungeon";

const ngInDungeon = (level) => {
  try {
    return level != null && String(level.dimension().location()) === NG_DIMENSION;
  } catch (err) {
    return false;
  }
};

NativeEvents.onEvent(Java.loadClass("net.neoforged.neoforge.event.entity.EntityMobGriefingEvent"), (e) => {
  let entity = e.getEntity();
  if (entity != null && ngInDungeon(entity.level())) e.setCanGrief(false);
});

NativeEvents.onEvent(Java.loadClass("net.neoforged.neoforge.event.entity.living.LivingDestroyBlockEvent"), (e) => {
  let entity = e.getEntity();
  if (entity != null && ngInDungeon(entity.level())) e.setCanceled(true);
});

NativeEvents.onEvent(Java.loadClass("net.neoforged.neoforge.event.level.ExplosionEvent$Detonate"), (e) => {
  if (ngInDungeon(e.getLevel())) e.getAffectedBlocks().clear();
});

const $NgPriority = Java.loadClass("net.neoforged.bus.api.EventPriority");

NativeEvents.onEvent($NgPriority.HIGHEST, Java.loadClass("net.neoforged.neoforge.event.entity.living.LivingDeathEvent"), (e) => {
  let entity = e.getEntity();
  if (entity == null || !ngInDungeon(entity.level())) return;
  let isPlayer = false;
  try {
    isPlayer = entity.isPlayer();
  } catch (err) {
    isPlayer = false;
  }
  if (!isPlayer) return;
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
});
