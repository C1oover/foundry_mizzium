export const MODULE_ID = "mizzium-apparatus";

export function parseListSetting(key, { lowercase = false, allowNewlines = false } = {}) {
  const raw = String(game.settings.get(MODULE_ID, key) ?? "");
  const splitter = allowNewlines ? /[\n,]+/ : /,/;
  return raw
    .split(splitter)
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => (lowercase ? s.toLowerCase() : s));
}

export function parseCustomJsonEntries() {
  return parseListSetting("customJsonUrls", { allowNewlines: true }).map(entry => {
    const match = entry.match(/^(homebrew|partnered|prerelease|official)\|(.+)$/i);
    if (match) {
      return { category: match[1].toLowerCase(), url: match[2].trim() };
    }
    return { category: "homebrew", url: entry };
  });
}

export function registerSettings() {
  game.settings.register(MODULE_ID, "itemNames", {
    name: "MIZZIUM.Settings.ItemNames.Name",
    hint: "MIZZIUM.Settings.ItemNames.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "Mizzium Apparatus"
  });

  game.settings.register(MODULE_ID, "requireEquipped", {
    name: "MIZZIUM.Settings.RequireEquipped.Name",
    hint: "MIZZIUM.Settings.RequireEquipped.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "requireAttuned", {
    name: "MIZZIUM.Settings.RequireAttuned.Name",
    hint: "MIZZIUM.Settings.RequireAttuned.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "spellSource", {
    name: "MIZZIUM.Settings.SpellSource.Name",
    hint: "MIZZIUM.Settings.SpellSource.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "all",
    choices: {
      all: "MIZZIUM.Settings.SpellSource.Choices.all",
      world: "MIZZIUM.Settings.SpellSource.Choices.world",
      compendiums: "MIZZIUM.Settings.SpellSource.Choices.compendiums",
      plutonium: "MIZZIUM.Settings.SpellSource.Choices.plutonium"
    }
  });

  game.settings.register(MODULE_ID, "compendiumPacks", {
    name: "MIZZIUM.Settings.CompendiumPacks.Name",
    hint: "MIZZIUM.Settings.CompendiumPacks.Hint",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "useDynamicQuickInsert", {
    name: "MIZZIUM.Settings.UseDynamicQuickInsert.Name",
    hint: "MIZZIUM.Settings.UseDynamicQuickInsert.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "customJsonUrls", {
    name: "MIZZIUM.Settings.CustomJsonUrls.Name",
    hint: "MIZZIUM.Settings.CustomJsonUrls.Hint",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "partneredSources", {
    name: "MIZZIUM.Settings.PartneredSources.Name",
    hint: "MIZZIUM.Settings.PartneredSources.Hint",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "enabledSources", {
    name: "MIZZIUM.Settings.EnabledSources.Name",
    hint: "MIZZIUM.Settings.EnabledSources.Hint",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "strictClassFilter", {
    name: "MIZZIUM.Settings.StrictClassFilter.Name",
    hint: "MIZZIUM.Settings.StrictClassFilter.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "autoExpendSlot", {
    name: "MIZZIUM.Settings.AutoExpendSlot.Name",
    hint: "MIZZIUM.Settings.AutoExpendSlot.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "cleanupOnRest", {
    name: "MIZZIUM.Settings.CleanupOnRest.Name",
    hint: "MIZZIUM.Settings.CleanupOnRest.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE_ID, "checkAbility", {
    name: "MIZZIUM.Settings.CheckAbility.Name",
    hint: "MIZZIUM.Settings.CheckAbility.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "int"
  });

  game.settings.register(MODULE_ID, "checkSkill", {
    name: "MIZZIUM.Settings.CheckSkill.Name",
    hint: "MIZZIUM.Settings.CheckSkill.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "arc"
  });

  for (let lvl = 1; lvl <= 5; lvl++) {
    game.settings.register(MODULE_ID, `mishapTable${lvl}`, {
      name: game.i18n.format("MIZZIUM.Settings.MishapTable.Name", { level: lvl }),
      hint: game.i18n.format("MIZZIUM.Settings.MishapTable.Hint", { level: lvl }),
      scope: "world",
      config: true,
      type: String,
      default: ""
    });
  }
}

export function getTriggerItemNames() {
  return parseListSetting("itemNames", { lowercase: true });
}

export function findValidApparatusItem(actor) {
  if (!actor) return null;
  const targets = getTriggerItemNames();
  if (!targets.length) return null;

  const requireEquipped = game.settings.get(MODULE_ID, "requireEquipped");
  const requireAttuned = game.settings.get(MODULE_ID, "requireAttuned");

  return actor.items.find(item => {
    const name = item.name?.toLowerCase() ?? "";
    if (!targets.some(t => name === t || name.includes(t))) return false;
    if (requireEquipped && item.system?.equipped === false) return false;
    if (requireAttuned) {
      const needsAttunement = Boolean(
        item.system?.attunement && item.system.attunement !== "none" && item.system.attunement !== 0
      );
      const isAttuned = item.system?.attuned === true || item.system?.attunement === 2;
      if (needsAttunement && !isAttuned) return false;
    }
    return true;
  }) ?? null;
}

export function getActorSpellcastingClasses(actor) {
  const classes = actor?.classes ?? {};
  const result = [];
  for (const [identifier, item] of Object.entries(classes)) {
    const prog = item.system?.spellcasting?.progression ?? "none";
    result.push({
      id: identifier.toLowerCase(),
      name: item.name,
      isCaster: prog !== "none"
    });
  }
  return result;
}
