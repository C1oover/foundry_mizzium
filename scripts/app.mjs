import { MODULE_ID, getActorSpellcastingClasses, parseListSetting } from "./settings.mjs";
import { indexSpells, invalidateSpellCache, getUniqueSources, resolveSpellDoc } from "./spell-index.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export function getAvailableSlots(actor) {
  const slots = [];
  const spellData = actor.system?.spells ?? {};

  for (let lvl = 1; lvl <= 9; lvl++) {
    const slot = spellData[`spell${lvl}`];
    if (slot && Number(slot.max) > 0) {
      slots.push({
        key: `spell${lvl}`,
        level: lvl,
        value: Number(slot.value ?? 0),
        max: Number(slot.max ?? 0),
        isPact: false,
        label: `Level ${lvl} (${slot.value}/${slot.max})`
      });
    }
  }

  const pact = spellData.pact;
  if (pact && Number(pact.max) > 0 && Number(pact.level) > 0) {
    slots.push({
      key: "pact",
      level: Number(pact.level),
      value: Number(pact.value ?? 0),
      max: Number(pact.max ?? 0),
      isPact: true,
      label: `Pact Level ${pact.level} (${pact.value}/${pact.max})`
    });
  }

  return slots;
}

export function getDCForSlot(slotLevel) {
  return slotLevel <= 0 ? 10 : 10 + 2 * slotLevel;
}

function getActorKnownSpellNames(actor) {
  const names = new Set();
  for (const item of actor.items) {
    if (item.type !== "spell") continue;
    if (item.flags?.[MODULE_ID]?.temporary) continue;
    names.add(item.name.toLowerCase().trim());
  }
  return names;
}

function categoryBadge(cat) {
  if (cat === "homebrew") return "HB";
  if (cat === "partnered") return "3P";
  if (cat === "prerelease") return "UA";
  return "";
}

export async function attemptMizziumCast({ actor, spellUuid, slotKey = null, classId = "", allowedSources = null }) {
  const spellDoc = await resolveSpellDoc(spellUuid);
  if (!spellDoc) {
    ui.notifications.error("Could not load selected spell document.");
    return null;
  }

  const spellLevel = Number(spellDoc.system?.level ?? 0);
  const autoExpend = game.settings.get(MODULE_ID, "autoExpendSlot");
  const ability = game.settings.get(MODULE_ID, "checkAbility") || "int";
  const skill = game.settings.get(MODULE_ID, "checkSkill") || "arc";

  let slotLevel = 0;
  let slotLabel = "Cantrip";
  let slotData = null;

  if (spellLevel > 0) {
    const slots = getAvailableSlots(actor);
    if (slotKey) {
      slotData = slots.find(s => s.key === slotKey);
    } else {
      slotData = slots.find(s => s.level >= spellLevel && s.value > 0);
    }

    if (!slotData || slotData.level < spellLevel) {
      ui.notifications.warn("No matching spell slot level selected.");
      return null;
    }
    if (slotData.value <= 0) {
      ui.notifications.warn(`${slotData.label} has no remaining slots.`);
      return null;
    }
    slotLevel = slotData.level;
    slotLabel = slotData.isPact ? `Pact Level ${slotLevel}` : `Level ${slotLevel}`;
  }

  const dc = getDCForSlot(slotLevel);

  let roll;
  try {
    const result = await actor.rollSkill(
      { skill, ability, target: dc },
      { configure: true },
      {
        data: {
          flavor: `Mizzium Apparatus — ${skill.toUpperCase()} (${ability.toUpperCase()}) DC ${dc} for ${spellDoc.name}`
        }
      }
    );
    roll = Array.isArray(result) ? result[0] : result;
  } catch (err) {
    console.warn(`${MODULE_ID} | Skill roll error or canceled:`, err);
    return null;
  }

  if (!roll) return null;

  if (autoExpend && slotData) {
    const newValue = Math.max(0, slotData.value - 1);
    await actor.update({ [`system.spells.${slotData.key}.value`]: newValue });
  }

  const success = roll.total >= dc;
  const escape = foundry.utils.escapeHTML;
  const castUuid = spellDoc.uuid || spellUuid;

  if (success) {
    const content = `
      <div class="mizzium-chat success">
        <header>
          <img src="${escape(spellDoc.img || "icons/svg/book.svg")}" alt="" />
          <div>
            <h3>Mizzium Apparatus — Success!</h3>
            <p>${escape(actor.name)} channels <strong>${escape(spellDoc.name)}</strong> (${escape(slotLabel)}).</p>
          </div>
        </header>
        <div class="mizzium-meta">
          <span><strong>Check:</strong> ${roll.total} vs DC ${dc}</span>
          ${autoExpend && slotData ? `<span><strong>Slot:</strong> Expended</span>` : ""}
        </div>
        <div class="mizzium-actions">
          <button type="button" data-mizzium-action="cast"
            data-actor-uuid="${escape(actor.uuid)}"
            data-spell-uuid="${escape(castUuid)}"
            data-slot-level="${slotLevel}"
            data-class-id="${escape(classId)}">
            <i class="fa-solid fa-wand-sparkles"></i> Cast ${escape(spellDoc.name)}
          </button>
          <button type="button" data-mizzium-action="cleanup"
            data-actor-uuid="${escape(actor.uuid)}">
            <i class="fa-solid fa-broom"></i> Clean Up Temp
          </button>
        </div>
      </div>`;

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content
    });
    return { success: true, roll, dc, spell: spellDoc };
  }

  if (slotLevel === 0) {
    const content = `
      <div class="mizzium-chat fail">
        <header>
          <img src="${escape(spellDoc.img || "icons/svg/book.svg")}" alt="" />
          <div>
            <h3>Mizzium Apparatus — Fizzle</h3>
            <p>${escape(actor.name)} failed to channel <strong>${escape(spellDoc.name)}</strong>. The cantrip has no effect.</p>
          </div>
        </header>
        <div class="mizzium-meta">
          <span><strong>Check:</strong> ${roll.total} vs DC ${dc}</span>
        </div>
      </div>`;
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
    return { success: false, roll, dc, mishap: null };
  }

  const tableLevel = Math.min(slotLevel, 5);
  const tableUuid = game.settings.get(MODULE_ID, `mishapTable${tableLevel}`).trim();
  let mishapSpell = null;
  let mishapUuid = "";
  let mishapText = "";

  if (tableUuid) {
    try {
      const table = await fromUuid(tableUuid);
      if (table?.draw) {
        const draw = await table.draw({ displayChat: false });
        const result = draw.results?.[0];
        if (result) {
          mishapText = result.text || result.name || "Unknown result";
          const targetUuid = result.documentUuid
            || (result.documentCollection && result.documentId
              ? `Compendium.${result.documentCollection}.Item.${result.documentId}`
              : null);
          if (targetUuid) {
            const doc = await resolveSpellDoc(targetUuid);
            if (doc?.type === "spell") {
              mishapSpell = doc;
              mishapUuid = doc.uuid || targetUuid;
            }
          }
        }
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Failed drawing mishap table ${tableUuid}:`, err);
    }
  }

  if (!mishapSpell && !mishapText) {
    const allSpells = await indexSpells();
    let pool = allSpells.filter(s => s.level === tableLevel);
    if (allowedSources instanceof Set && allowedSources.size > 0) {
      const filtered = pool.filter(s => allowedSources.has(s.source));
      if (filtered.length) pool = filtered;
    }
    if (pool.length) {
      const pick = pool[Math.floor(Math.random() * pool.length)];
      mishapSpell = await resolveSpellDoc(pick);
      mishapUuid = mishapSpell?.uuid || pick.uuid;
      mishapText = pick.name;
    } else {
      mishapText = `No Level ${tableLevel} mishap table or spells found.`;
    }
  }

  const displayName = mishapSpell?.name || mishapText;
  const displayImg = mishapSpell?.img || "icons/svg/explosion.svg";

  const content = `
    <div class="mizzium-chat fail">
      <header>
        <img src="${escape(displayImg)}" alt="" />
        <div>
          <h3>Mizzium Apparatus — Surge!</h3>
          <p>${escape(actor.name)} failed to cast <strong>${escape(spellDoc.name)}</strong> (${escape(slotLabel)}). Instead, they cast <strong>${escape(displayName)}</strong>!</p>
        </div>
      </header>
      <div class="mizzium-meta">
        <span><strong>Check:</strong> ${roll.total} vs DC ${dc}</span>
        <span><strong>Mishap Tier:</strong> Level ${tableLevel}</span>
      </div>
      <div class="mizzium-actions">
        ${mishapSpell ? `
          <button type="button" data-mizzium-action="cast"
            data-actor-uuid="${escape(actor.uuid)}"
            data-spell-uuid="${escape(mishapUuid)}"
            data-slot-level="${slotLevel}"
            data-class-id="${escape(classId)}">
            <i class="fa-solid fa-bolt"></i> Cast ${escape(mishapSpell.name)}
          </button>` : ""}
        <button type="button" data-mizzium-action="cleanup"
          data-actor-uuid="${escape(actor.uuid)}">
          <i class="fa-solid fa-broom"></i> Clean Up Temp
        </button>
      </div>
    </div>`;

  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
  return { success: false, roll, dc, mishap: mishapSpell || mishapText };
}

export async function castTemporarySpell({ actorUuid, spellUuid, slotLevel = 0, classId = "" }) {
  const actor = await fromUuid(actorUuid);
  const spellDoc = await resolveSpellDoc(spellUuid);
  if (!actor || !spellDoc) {
    ui.notifications.error("Actor or spell could not be found.");
    return;
  }
  if (!actor.isOwner && !game.user.isGM) {
    ui.notifications.warn("You do not have permission to cast spells for this actor.");
    return;
  }

  const data = typeof spellDoc.toObject === "function"
    ? spellDoc.toObject()
    : foundry.utils.deepClone(spellDoc);

  delete data._id;
  data.flags = foundry.utils.mergeObject(data.flags ?? {}, {
    [MODULE_ID]: { temporary: true, castAt: Date.now() }
  });
  if (classId && data.system) {
    data.system.sourceClass = classId;
  }
  if (data.system?.preparation && typeof data.system.preparation === "object") {
    data.system.preparation.mode = "always";
    data.system.preparation.prepared = true;
  }

  const [tempItem] = await actor.createEmbeddedDocuments("Item", [data]);
  if (!tempItem) return;

  try {
    await tempItem.use({
      legacy: false,
      consume: { spellSlot: false },
      scaling: slotLevel > Number(tempItem.system?.level ?? 0)
        ? slotLevel - Number(tempItem.system?.level ?? 0)
        : undefined
    });
  } catch {
    await tempItem.use?.({}, { configureDialog: true });
  }
}

export async function cleanupTempSpells(actor) {
  if (!actor) return 0;
  const ids = actor.items
    .filter(i => i.type === "spell" && i.flags?.[MODULE_ID]?.temporary)
    .map(i => i.id);
  if (!ids.length) return 0;
  await actor.deleteEmbeddedDocuments("Item", ids);
  ui.notifications.info(`Removed ${ids.length} temporary Mizzium spell(s) from ${actor.name}.`);
  return ids.length;
}

export class MizziumApparatusApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "mizzium-apparatus-app",
    tag: "div",
    classes: ["mizzium-apparatus"],
    window: {
      title: "MIZZIUM.Title",
      icon: "fa-solid fa-gear",
      resizable: true
    },
    position: {
      width: 720,
      height: 670
    },
    actions: {
      attempt: MizziumApparatusApp.#onAttemptCast,
      refresh: MizziumApparatusApp.#onRefresh,
      cleanup: MizziumApparatusApp.#onCleanup,
      toggleSource: MizziumApparatusApp.#onToggleSource,
      sourcesAll: MizziumApparatusApp.#onSourcesAll,
      sourcesNone: MizziumApparatusApp.#onSourcesNone,
      sourcesBrew: MizziumApparatusApp.#onSourcesBrew
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/apparatus.hbs`,
      scrollable: [".mizzium-spell-list"]
    }
  };

  constructor(actor, options = {}) {
    super(options);
    this.actor = actor;
    this.filters = {
      search: "",
      level: "all",
      classId: "actor",
      hideKnown: true,
      slotKey: ""
    };
    if (!game.settings.get(MODULE_ID, "strictClassFilter")) {
      this.filters.classId = "all";
    }
    const defaults = parseListSetting("enabledSources");
    this.selectedSources = defaults.length ? new Set(defaults) : null;
  }

  get title() {
    return `${game.i18n.localize("MIZZIUM.Title")} — ${this.actor.name}`;
  }

  async _prepareContext() {
    const allSpells = await indexSpells();
    const actorClasses = getActorSpellcastingClasses(this.actor);
    const actorClassIds = new Set(actorClasses.map(c => c.id));
    const slots = getAvailableSlots(this.actor);
    const knownNames = getActorKnownSpellNames(this.actor);

    const sources = getUniqueSources(allSpells).map(s => ({
      ...s,
      badge: categoryBadge(s.category),
      checked: this.selectedSources === null || this.selectedSources.has(s.id)
    }));

    const usableSlots = slots.filter(s => s.value > 0);
    if (!this.filters.slotKey && usableSlots.length) {
      this.filters.slotKey = usableSlots[0].key;
    } else if (this.filters.slotKey && !slots.some(s => s.key === this.filters.slotKey)) {
      this.filters.slotKey = usableSlots[0]?.key ?? "";
    }

    const maxSlotLevel = usableSlots.reduce((m, s) => Math.max(m, s.level), 0);
    const selectedSlot = slots.find(s => s.key === this.filters.slotKey) ?? null;

    const search = this.filters.search.trim().toLowerCase();
    const filtered = allSpells.filter(spell => {
      if (this.selectedSources !== null && !this.selectedSources.has(spell.source)) return false;
      if (search && !spell.name.toLowerCase().includes(search)) return false;
      if (this.filters.level !== "all" && spell.level !== Number(this.filters.level)) return false;
      if (this.filters.hideKnown && knownNames.has(spell.name.toLowerCase().trim())) return false;

      if (this.filters.classId === "actor") {
        if (actorClassIds.size > 0) {
          if (!spell.classes.length || !spell.classes.some(c => actorClassIds.has(c))) return false;
        }
      } else if (this.filters.classId !== "all") {
        if (!spell.classes.includes(this.filters.classId)) return false;
      }

      return true;
    });

    const ability = game.settings.get(MODULE_ID, "checkAbility") || "int";
    const skill = game.settings.get(MODULE_ID, "checkSkill") || "arc";
    const arcanaMod = this.actor.system?.skills?.[skill]?.total ?? 0;
    const fmtMod = arcanaMod >= 0 ? `+${arcanaMod}` : `${arcanaMod}`;

    const spells = filtered.slice(0, 250).map(s => {
      const targetSlotLevel = s.level === 0 ? 0 : Math.max(s.level, selectedSlot?.level ?? s.level);
      const canCast = s.level === 0 || (selectedSlot ? selectedSlot.level >= s.level && selectedSlot.value > 0 : maxSlotLevel >= s.level);
      return {
        ...s,
        levelLabel: s.level === 0 ? "Cantrip" : `Lvl ${s.level}`,
        dc: getDCForSlot(targetSlotLevel),
        canCast,
        catBadge: categoryBadge(s.category),
        classesText: s.classes.map(c => c.charAt(0).toUpperCase() + c.slice(1)).join(", ")
      };
    });

    const tempCount = this.actor.items.filter(i => i.type === "spell" && i.flags?.[MODULE_ID]?.temporary).length;

    return {
      actorName: this.actor.name,
      skillLabel: `${skill.toUpperCase()} (${ability.toUpperCase()})`,
      arcanaMod: fmtMod,
      slots,
      selectedSlotKey: this.filters.slotKey,
      actorClasses,
      filters: this.filters,
      sources,
      selectedSourceCount: this.selectedSources === null ? sources.length : this.selectedSources.size,
      levels: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(l => ({
        value: String(l),
        label: l === 0 ? "Cantrip" : `Level ${l}`,
        selected: this.filters.level === String(l)
      })),
      spells,
      totalMatches: filtered.length,
      truncated: filtered.length > 250,
      tempCount
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;

    root.querySelector('[name="search"]')?.addEventListener(
      "input",
      foundry.utils.debounce(ev => {
        this.filters.search = ev.target.value;
        this.render({ parts: ["main"] });
      }, 200)
    );

    root.querySelector('[name="level"]')?.addEventListener("change", ev => {
      this.filters.level = ev.target.value;
      this.render({ parts: ["main"] });
    });

    root.querySelector('[name="classId"]')?.addEventListener("change", ev => {
      this.filters.classId = ev.target.value;
      this.render({ parts: ["main"] });
    });

    root.querySelector('[name="slotKey"]')?.addEventListener("change", ev => {
      this.filters.slotKey = ev.target.value;
      this.render({ parts: ["main"] });
    });

    root.querySelector('[name="hideKnown"]')?.addEventListener("change", ev => {
      this.filters.hideKnown = ev.target.checked;
      this.render({ parts: ["main"] });
    });
  }

  static async #onAttemptCast(event, target) {
    const spellUuid = target.dataset.uuid;
    const spellLevel = Number(target.dataset.level ?? 0);
    const classId = this.filters.classId !== "all" && this.filters.classId !== "actor"
      ? this.filters.classId
      : (getActorSpellcastingClasses(this.actor)[0]?.id ?? "");

    await attemptMizziumCast({
      actor: this.actor,
      spellUuid,
      slotKey: spellLevel > 0 ? this.filters.slotKey : null,
      classId,
      allowedSources: this.selectedSources
    });
    this.render({ parts: ["main"] });
  }

  static async #onRefresh() {
    invalidateSpellCache();
    await indexSpells({ force: true });
    ui.notifications.info("Mizzium Apparatus spell index refreshed.");
    this.render({ parts: ["main"] });
  }

  static async #onCleanup() {
    await cleanupTempSpells(this.actor);
    this.render({ parts: ["main"] });
  }

  static async #onToggleSource(event, target) {
    const src = target.dataset.source;
    const allSpells = await indexSpells();
    const allIds = getUniqueSources(allSpells).map(s => s.id);
    if (this.selectedSources === null) this.selectedSources = new Set(allIds);
    if (target.checked) this.selectedSources.add(src);
    else this.selectedSources.delete(src);
    if (this.selectedSources.size === allIds.length) this.selectedSources = null;
    this.render({ parts: ["main"] });
  }

  static #onSourcesAll() {
    this.selectedSources = null;
    this.render({ parts: ["main"] });
  }

  static #onSourcesNone() {
    this.selectedSources = new Set();
    this.render({ parts: ["main"] });
  }

  static async #onSourcesBrew() {
    const allSpells = await indexSpells();
    const brewIds = getUniqueSources(allSpells)
      .filter(s => s.category !== "official")
      .map(s => s.id);
    this.selectedSources = new Set(brewIds);
    this.render({ parts: ["main"] });
  }
}
