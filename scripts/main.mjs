import { MODULE_ID, registerSettings, findValidApparatusItem } from "./settings.mjs";
import { indexSpells, invalidateSpellCache } from "./spell-index.mjs";
import {
  MizziumApparatusApp,
  attemptMizziumCast,
  castTemporarySpell,
  cleanupTempSpells
} from "./app.mjs";

function openApparatus(actor = null) {
  const targetActor = actor ?? canvas.tokens?.controlled?.[0]?.actor ?? game.user?.character;
  if (!targetActor) {
    ui.notifications.warn(game.i18n.localize("MIZZIUM.NoActor"));
    return;
  }

  const item = findValidApparatusItem(targetActor);
  if (!item && !game.user.isGM) {
    ui.notifications.warn(game.i18n.format("MIZZIUM.NoItem", { name: targetActor.name }));
    return;
  }

  new MizziumApparatusApp(targetActor).render({ force: true });
}

Hooks.once("init", () => {
  registerSettings();
});

Hooks.once("ready", () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) {
    mod.api = {
      openApparatus,
      indexSpells,
      invalidateSpellCache,
      attemptCast: attemptMizziumCast,
      cleanupTempSpells
    };
  }
});

for (const hook of ["createItem", "updateItem", "deleteItem"]) {
  Hooks.on(hook, item => {
    if (item?.type === "spell" && !item.parent) invalidateSpellCache();
  });
}

Hooks.on("dnd5e.postUseActivity", (activity) => {
  const item = activity?.item;
  const actor = item?.actor;
  if (!item || !actor) return;
  const valid = findValidApparatusItem(actor);
  if (valid && valid.id === item.id) {
    openApparatus(actor);
  }
});

function injectSheetButton(app, element) {
  const actor = app.actor ?? app.document;
  if (!actor || actor.type !== "character") return;
  if (!findValidApparatusItem(actor)) return;

  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!root || root.querySelector(".mizzium-sheet-btn")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mizzium-sheet-btn";
  btn.title = game.i18n.localize("MIZZIUM.ButtonTooltip");
  btn.innerHTML = `<i class="fa-solid fa-gear"></i> ${game.i18n.localize("MIZZIUM.ButtonLabel")}`;
  btn.addEventListener("click", ev => {
    ev.preventDefault();
    ev.stopPropagation();
    openApparatus(actor);
  });

  const target =
    root.querySelector('.tab[data-tab="spells"] .controls') ||
    root.querySelector('.tab[data-tab="spells"] .item-list-controls') ||
    root.querySelector('.tab[data-tab="spellbook"] .controls') ||
    root.querySelector(".window-header");

  if (target) target.appendChild(btn);
}

Hooks.on("renderActorSheetV2", injectSheetButton);
Hooks.on("renderActorSheet5e", injectSheetButton);

function bindChatButtons(message, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;

  root.querySelectorAll("[data-mizzium-action='cast']").forEach(btn => {
    if (btn.dataset.mizziumBound) return;
    btn.dataset.mizziumBound = "1";
    btn.addEventListener("click", async () => {
      await castTemporarySpell({
        actorUuid: btn.dataset.actorUuid,
        spellUuid: btn.dataset.spellUuid,
        slotLevel: Number(btn.dataset.slotLevel ?? 0),
        classId: btn.dataset.classId || ""
      });
    });
  });

  root.querySelectorAll("[data-mizzium-action='cleanup']").forEach(btn => {
    if (btn.dataset.mizziumBound) return;
    btn.dataset.mizziumBound = "1";
    btn.addEventListener("click", async () => {
      const actor = await fromUuid(btn.dataset.actorUuid);
      if (actor) await cleanupTempSpells(actor);
    });
  });
}

Hooks.on("renderChatMessageHTML", bindChatButtons);

Hooks.on("dnd5e.restCompleted", async (actor) => {
  if (!game.settings.get(MODULE_ID, "cleanupOnRest")) return;
  if (!actor?.isOwner && !game.user.isGM) return;
  await cleanupTempSpells(actor);
});
