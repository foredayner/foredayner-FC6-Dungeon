console.info("[FC6-Dungeon] no_grief.js loaded");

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
