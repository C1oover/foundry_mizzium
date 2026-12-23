import { MODULE_ID, parseListSetting, parseCustomJsonEntries } from "./settings.mjs";

let _cache = null;
let _cacheKey = null;

const SCHOOL_MAP = {
  A: "abj",
  C: "con",
  D: "div",
  E: "enc",
  V: "evo",
  I: "ill",
  N: "nec",
  T: "trs"
};

function buildCacheKey() {
  return JSON.stringify({
    source: game.settings.get(MODULE_ID, "spellSource"),
    packs: game.settings.get(MODULE_ID, "compendiumPacks"),
    dynamicQI: game.settings.get(MODULE_ID, "useDynamicQuickInsert"),
    customJson: game.settings.get(MODULE_ID, "customJsonUrls"),
    partnered: game.settings.get(MODULE_ID, "partneredSources")
  });
}

export function invalidateSpellCache() {
  _cache = null;
  _cacheKey = null;
}

export function getUniqueSources(spells) {
  const map = new Map();
  for (const s of spells) {
    const id = (s.source || "Other").trim();
    const existing = map.get(id);
    if (!existing) {
      map.set(id, { id, count: 1, category: s.category || "official" });
    } else {
      existing.count += 1;
      if (s.category && s.category !== "official" && existing.category === "official") {
        existing.category = s.category;
      }
    }
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function strip5eTags(text) {
  if (!text) return "";
  return String(text).replace(/\{@[a-zA-Z]+\s+([^}|]+)(?:\|[^}]*)?\}/g, "$1");
}

function render5eEntries(entries) {
  if (!Array.isArray(entries)) return "";
  return entries.map(e => {
    if (typeof e === "string") return `<p>${foundry.utils.escapeHTML(strip5eTags(e))}</p>`;
    if (e?.type === "entries" && Array.isArray(e.entries)) {
      const heading = e.name ? `<h4>${foundry.utils.escapeHTML(e.name)}</h4>` : "";
      return `${heading}${render5eEntries(e.entries)}`;
    }
    if (e?.type === "list" && Array.isArray(e.items)) {
      const items = e.items.map(i => `<li>${typeof i === "string" ? foundry.utils.escapeHTML(strip5eTags(i)) : ""}</li>`).join("");
      return `<ul>${items}</ul>`;
    }
    return "";
  }).join("\n");
}

function extract5eClasses(spell) {
  const out = new Set();
  const c = spell?.classes;
  if (!c || typeof c !== "object") return [];
  const lists = [
    ...(Array.isArray(c.fromClassList) ? c.fromClassList : []),
    ...(Array.isArray(c.fromClassListVariant) ? c.fromClassListVariant : []),
    ...(Array.isArray(c.fromSubclass) ? c.fromSubclass.map(s => s?.class).filter(Boolean) : [])
  ];
  for (const entry of lists) {
    if (entry?.name) out.add(String(entry.name).toLowerCase().trim());
  }
  return [...out];
}

function buildFallbackItemData(entry) {
  const raw = entry._raw5e ?? {};
  const school = SCHOOL_MAP[raw.school] || entry.school || "evo";
  const desc = render5eEntries(raw.entries);
  const higher = Array.isArray(raw.entriesHigherLevel) ? render5eEntries(raw.entriesHigherLevel) : "";
  const time0 = raw.time?.[0];
  const comp = raw.components ?? {};

  return {
    name: entry.name,
    type: "spell",
    img: entry.img || "icons/svg/book.svg",
    system: {
      level: Number(entry.level ?? 0),
      school,
      source: {
        custom: entry.source || "5e.tools"
      },
      description: {
        value: desc + (higher ? `<hr/>${higher}` : "")
      },
      activation: {
        value: Number(time0?.number ?? 1),
        type: String(time0?.unit ?? "action")
      },
      properties: [
        ...(comp.v ? ["vocal"] : []),
        ...(comp.s ? ["somatic"] : []),
        ...(comp.m ? ["material"] : []),
        ...(raw.meta?.ritual ? ["ritual"] : []),
        ...(raw.duration?.[0]?.concentration ? ["concentration"] : [])
      ]
    },
    flags: {
      [MODULE_ID]: {
        temporary: true,
        from5eJson: true,
        source: entry.source,
        category: entry.category
      }
    }
  };
}

/**
 * Resolve a spell document lazily when actually attempting/casting it.
 * Order: Quick Insert getter -> Foundry/Plutonium fromUuid -> Plutonium faux UUID -> 5e.tools JSON fallback.
 */
export async function resolveSpellDoc(uuidOrEntry) {
  if (!uuidOrEntry) return null;

  let entry = null;
  if (typeof uuidOrEntry === "object") {
    entry = uuidOrEntry;
  } else {
    const direct = await fromUuid(uuidOrEntry).catch(() => null);
    if (direct) return direct;

    if (!_cache && String(uuidOrEntry).startsWith("mizzium-json:")) {
      await indexSpells();
    }
    entry = _cache?.find(s => s.uuid === uuidOrEntry) ?? null;
  }

  if (!entry) return null;

  if (typeof entry._getDoc === "function") {
    try {
      const doc = await entry._getDoc();
      if (doc) return doc;
    } catch (err) {
      console.warn(`${MODULE_ID} | Dynamic getter failed:`, err);
    }
  }

  if (entry.uuid && !String(entry.uuid).startsWith("mizzium-json:")) {
    const doc = await fromUuid(entry.uuid).catch(() => null);
    if (doc) return doc;
  }

  const plutFaux = game.modules.get("plutonium")?.api?.util?.uuidFauxCompendium;
  if (plutFaux?.getCustomUuid && entry.name && entry.source) {
    try {
      const fauxUuid = plutFaux.getCustomUuid({
        tag: "spell",
        text: `${entry.name}|${entry.source}`
      });
      if (fauxUuid) {
        const doc = await fromUuid(fauxUuid).catch(() => null);
        if (doc) return doc;
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Plutonium faux UUID failed for ${entry.name}|${entry.source}:`, err);
    }
  }

  if (entry._raw5e) {
    return buildFallbackItemData(entry);
  }

  return null;
}

async function buildClassListMap() {
  const byUuid = new Map();
  const byName = new Map();

  const register = (classId, uuid, name) => {
    const id = String(classId).toLowerCase().trim();
    if (!id) return;
    if (uuid) {
      if (!byUuid.has(uuid)) byUuid.set(uuid, new Set());
      byUuid.get(uuid).add(id);
    }
    if (name) {
      const key = String(name).toLowerCase().trim();
      if (!byName.has(key)) byName.set(key, new Set());
      byName.get(key).add(id);
    }
  };

  const registry = globalThis.dnd5e?.registry?.spellLists;
  if (registry) {
    try {
      const classes = new Set(
        Object.keys(CONFIG.DND5E?.spellcasting ?? {})
          .concat(["artificer", "bard", "cleric", "druid", "paladin", "ranger", "sorcerer", "warlock", "wizard"])
      );
      for (const cls of classes) {
        const list = typeof registry.forType === "function" ? registry.forType("class", cls) : null;
        if (!list) continue;
        for (const uuid of list.uuids ?? []) register(cls, uuid, null);
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Could not read dnd5e.registry.spellLists:`, err);
    }
  }

  const scanJournal = (journal) => {
    for (const page of journal?.pages ?? []) {
      if (page.type !== "spells" || page.system?.type !== "class") continue;
      const clsId = page.system?.identifier;
      if (!clsId) continue;
      for (const uuid of page.system?.spells ?? []) register(clsId, uuid, null);
    }
  };

  for (const j of game.journal ?? []) scanJournal(j);
  for (const pack of game.packs ?? []) {
    if (pack.documentName !== "JournalEntry") continue;
    try {
      const docs = await pack.getDocuments();
      for (const doc of docs) scanJournal(doc);
    } catch {
      // Ignore unreadable packs
    }
  }

  return { byUuid, byName };
}

function extractClassesFromSpell(entry, classMap) {
  const classes = new Set(entry.extraClasses ?? []);

  const uuidClasses = classMap.byUuid.get(entry.uuid);
  if (uuidClasses) uuidClasses.forEach(c => classes.add(c));

  const nameClasses = classMap.byName.get(entry.name.toLowerCase().trim());
  if (nameClasses) nameClasses.forEach(c => classes.add(c));

  if (entry.sourceClass) classes.add(entry.sourceClass.toLowerCase().trim());

  const plut = entry.plutoniumFlags;
  if (plut && typeof plut === "object") {
    const candidates = [
      ...(Array.isArray(plut.classes) ? plut.classes : []),
      ...(Array.isArray(plut.fromClassList) ? plut.fromClassList : []),
      ...(plut.className ? [plut.className] : [])
    ];
    for (const c of candidates) {
      const label = typeof c === "string" ? c : c?.name;
      if (label) classes.add(String(label).toLowerCase().trim());
    }
  }

  return [...classes];
}

function normalizeSource(raw, fallback = "World") {
  if (!raw) return fallback;
  if (typeof raw === "string") return raw.trim() || fallback;
  return (raw.book || raw.custom || raw.source || fallback).trim();
}

function detectCategory(sourceCode, explicitCategory, partneredSet) {
  const code = String(sourceCode ?? "").toLowerCase().trim();
  if (explicitCategory && explicitCategory !== "official") return explicitCategory;
  if (partneredSet.has(code)) return "partnered";
  if (code.startsWith("ua") || code.includes("prerelease")) return "prerelease";
  return explicitCategory || "official";
}

async function readQuickInsertSpells(pushSpell, partneredSet) {
  if (!game.settings.get(MODULE_ID, "useDynamicQuickInsert")) return;
  const qi = globalThis.QuickInsert;
  if (!qi || typeof qi.search !== "function") return;

  try {
    const results = qi.search("", item => {
      if (!item) return false;
      const docType = item.documentType ?? item.itemType ?? item.type;
      if (docType && docType !== "Item" && docType !== "spell") return false;
      return item.subType === "spell" || item.type === "spell" || item.tag === "spell";
    }, 8000);

    const plutFaux = game.modules.get("plutonium")?.api?.util?.uuidFauxCompendium;

    for (const res of results ?? []) {
      const item = res.item ?? res;
      if (!item?.name) continue;
      const uuid = item.uuid || item.id || null;
      if (!uuid) continue;

      let source = item.tagline || item.package || "Quick Insert";
      let isPlutonium = false;
      let category = "official";

      if (plutFaux?.isCustomUuid?.(uuid)) {
        isPlutonium = true;
        const info = plutFaux.getCustomUuidInfo?.(uuid);
        if (info?.text && info.text.includes("|")) {
          source = info.text.split("|").pop().trim();
        }
        const tag = String(info?.tag ?? "").toLowerCase();
        if (tag.includes("brew")) category = "homebrew";
        else if (tag.includes("prerelease")) category = "prerelease";
      }

      pushSpell({
        uuid,
        name: item.name,
        img: item.img || item.icon || "icons/svg/book.svg",
        level: Number(item.level ?? item.system?.level ?? 0),
        school: item.school || item.system?.school || "",
        source,
        category: detectCategory(source, category, partneredSet),
        sourceClass: item.system?.sourceClass ?? "",
        plutoniumFlags: isPlutonium ? { source } : null,
        _getDoc: typeof item.get === "function" ? () => item.get() : null
      });
    }
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not query QuickInsert index:`, err);
  }
}

async function readCustom5eToolsJson(pushSpell, partneredSet) {
  const entries = parseCustomJsonEntries();
  if (!entries.length) return;

  for (const { category, url } of entries) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        console.warn(`${MODULE_ID} | HTTP ${resp.status} loading 5e.tools JSON: ${url}`);
        continue;
      }
      const data = await resp.json();
      const metaSources = new Map();
      for (const s of data?._meta?.sources ?? []) {
        if (s?.json) metaSources.set(s.json, s.abbreviation || s.json);
      }

      const spells = Array.isArray(data?.spell) ? data.spell : [];
      for (const raw of spells) {
        if (!raw?.name) continue;
        const rawSrc = raw.source || "Custom";
        const displaySrc = metaSources.get(rawSrc) || rawSrc;
        const cat = detectCategory(rawSrc, category, partneredSet);

        pushSpell({
          uuid: `mizzium-json:${rawSrc}|${raw.name}`,
          name: raw.name,
          img: raw.foundryImg || "icons/svg/book.svg",
          level: Number(raw.level ?? 0),
          school: SCHOOL_MAP[raw.school] || raw.school || "",
          source: displaySrc,
          category: cat,
          extraClasses: extract5eClasses(raw),
          plutoniumFlags: { source: rawSrc, brew: cat !== "official" },
          _raw5e: raw
        });
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Failed loading 5e.tools JSON (${url}):`, err);
    }
  }
}

export async function indexSpells({ force = false } = {}) {
  const key = buildCacheKey();
  if (!force && _cache && _cacheKey === key) return _cache;

  const sourceMode = game.settings.get(MODULE_ID, "spellSource");
  const packFilter = parseListSetting("compendiumPacks");
  const partneredSet = new Set(parseListSetting("partneredSources", { lowercase: true }));

  const classMap = await buildClassListMap();
  const seen = new Set();
  const results = [];

  const pushSpell = (raw) => {
    const src = normalizeSource(raw.source, "Other");
    const dedupeKey = `${raw.name.toLowerCase().trim()}|${raw.level}|${src.toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    results.push({
      uuid: raw.uuid,
      name: raw.name,
      img: raw.img || "icons/svg/book.svg",
      level: Number(raw.level ?? 0),
      school: raw.school || "",
      source: src,
      category: detectCategory(src, raw.category || "official", partneredSet),
      isPlutonium: Boolean(raw.plutoniumFlags),
      classes: extractClassesFromSpell(raw, classMap),
      _getDoc: raw._getDoc ?? null,
      _raw5e: raw._raw5e ?? null
    });
  };

  if (sourceMode === "all" || sourceMode === "world" || sourceMode === "plutonium") {
    for (const item of game.items) {
      if (item.type !== "spell") continue;
      const plut = item.flags?.plutonium;
      if (sourceMode === "plutonium" && !plut) continue;
      const src = normalizeSource(item.system?.source, "World");
      pushSpell({
        uuid: item.uuid,
        name: item.name,
        img: item.img,
        level: item.system?.level ?? 0,
        school: item.system?.school ?? "",
        source: src,
        category: plut?.brew ? "homebrew" : detectCategory(src, "official", partneredSet),
        sourceClass: item.system?.sourceClass ?? "",
        plutoniumFlags: plut
      });
    }
  }

  if (sourceMode === "all" || sourceMode === "compendiums" || sourceMode === "plutonium") {
    for (const pack of game.packs) {
      if (pack.documentName !== "Item") continue;
      if (packFilter.length && !packFilter.includes(pack.collection)) continue;

      try {
        const index = await pack.getIndex({
          fields: ["type", "system.level", "system.school", "system.sourceClass", "system.source", "flags.plutonium"]
        });
        for (const entry of index) {
          if (entry.type !== "spell") continue;
          const plut = entry.flags?.plutonium;
          if (sourceMode === "plutonium" && !plut) continue;
          const src = normalizeSource(entry.system?.source, pack.metadata?.label || pack.collection);
          pushSpell({
            uuid: entry.uuid || `Compendium.${pack.collection}.Item.${entry._id}`,
            name: entry.name,
            img: entry.img,
            level: entry.system?.level ?? 0,
            school: entry.system?.school ?? "",
            source: src,
            category: plut?.brew ? "homebrew" : detectCategory(src, "official", partneredSet),
            sourceClass: entry.system?.sourceClass ?? "",
            plutoniumFlags: plut
          });
        }
      } catch (err) {
        console.warn(`${MODULE_ID} | Failed indexing pack ${pack.collection}:`, err);
      }
    }
  }

  if (sourceMode === "all" || sourceMode === "plutonium") {
    await readQuickInsertSpells(pushSpell, partneredSet);
    await readCustom5eToolsJson(pushSpell, partneredSet);
  }

  results.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name) || a.source.localeCompare(b.source));
  _cache = results;
  _cacheKey = key;
  return results;
}
