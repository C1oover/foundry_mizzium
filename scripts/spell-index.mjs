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

export function isValidSpellDoc(doc) {
  return Boolean(
    doc
    && typeof doc === "object"
    && !Array.isArray(doc)
    && typeof doc.name === "string"
    && doc.name.length > 0
    && doc.system
  );
}

function getQuickInsertSize() {
  const idx = globalThis.QuickInsert?.searchLib?.index;
  if (!idx) return 0;
  if (typeof idx.getSize === "function") return idx.getSize();
  const ev = idx.everything;
  if (Array.isArray(ev)) return ev.length;
  if (ev instanceof Map || ev instanceof Set) return ev.size;
  if (ev && typeof ev === "object") return Object.keys(ev).length;
  return 0;
}

function buildCacheKey() {
  return JSON.stringify({
    source: game.settings.get(MODULE_ID, "spellSource"),
    packs: game.settings.get(MODULE_ID, "compendiumPacks"),
    dynamicQI: game.settings.get(MODULE_ID, "useDynamicQuickInsert"),
    qiSize: getQuickInsertSize(),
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

function isPlutoniumFauxUuid(uuid) {
  if (!uuid || typeof uuid !== "string") return false;
  if (uuid.startsWith("Compendium.plutonium-faux-id--")) return true;
  return Boolean(game.modules.get("plutonium")?.api?.util?.uuidFauxCompendium?.isCustomUuid?.(uuid));
}

/**
 * Look up cached spell metadata by UUID or entry object (survives F5 reloads for Plutonium/JSON UUIDs).
 */
export async function getSpellMeta(uuidOrEntry) {
  if (!uuidOrEntry) return null;
  if (typeof uuidOrEntry === "object" && uuidOrEntry.name && uuidOrEntry.level !== undefined) {
    return uuidOrEntry;
  }

  const uuid = String(uuidOrEntry);
  if (!_cache) await indexSpells();
  const cached = _cache?.find(s => s.uuid === uuid);
  if (cached) return cached;

  // Recover name/source from a Plutonium faux UUID even if cache didn't contain it
  const plutFaux = game.modules.get("plutonium")?.api?.util?.uuidFauxCompendium;
  if (plutFaux?.isCustomUuid?.(uuid)) {
    const info = plutFaux.getCustomUuidInfo?.(uuid);
    if (info?.text) {
      const [rawName, rawSource] = info.text.split("|").map(s => s.trim());
      const byUid = _cache?.find(s => s._uid?.toLowerCase() === info.text.toLowerCase());
      if (byUid) return byUid;
      if (rawName) {
        const byName = _cache?.find(
          s => s.name.toLowerCase() === rawName.toLowerCase()
            && (!rawSource || s.source.toLowerCase() === rawSource.toLowerCase())
        );
        if (byName) return byName;
        return {
          uuid,
          _uid: info.text,
          name: rawName,
          source: rawSource || "Plutonium",
          level: 0,
          img: "icons/svg/book.svg",
          classes: [],
          isPlutonium: true
        };
      }
    }
  }

  // Real Foundry World / Compendium document
  if (!isPlutoniumFauxUuid(uuid) && !uuid.startsWith("mizzium-")) {
    const doc = await fromUuid(uuid).catch(() => null);
    if (isValidSpellDoc(doc)) {
      return {
        uuid: doc.uuid || uuid,
        name: doc.name,
        img: doc.img || "icons/svg/book.svg",
        level: Number(doc.system?.level ?? 0),
        school: doc.system?.school ?? "",
        source: normalizeSource(doc.system?.source, "World"),
        classes: doc.system?.sourceClass ? [doc.system.sourceClass.toLowerCase()] : [],
        isPlutonium: Boolean(doc.flags?.plutonium)
      };
    }
  }

  return null;
}

/**
 * Resolve a real Foundry Item5e spell document (or fallback 5e.tools JSON Item data).
 * Strictly rejects Plutonium's `{ richTooltip }` stub object.
 */
export async function resolveSpellDoc(uuidOrEntry) {
  if (!uuidOrEntry) return null;

  if (typeof uuidOrEntry === "string" && !isPlutoniumFauxUuid(uuidOrEntry) && !uuidOrEntry.startsWith("mizzium-")) {
    const direct = await fromUuid(uuidOrEntry).catch(() => null);
    if (isValidSpellDoc(direct)) return direct;
  }

  const entry = await getSpellMeta(uuidOrEntry);
  if (!entry) return null;

  if (typeof entry._getDoc === "function") {
    try {
      const doc = await entry._getDoc();
      if (isValidSpellDoc(doc)) return doc;
    } catch (err) {
      console.warn(`${MODULE_ID} | Dynamic getter failed:`, err);
    }
  }

  if (entry.uuid && !isPlutoniumFauxUuid(entry.uuid) && !String(entry.uuid).startsWith("mizzium-")) {
    const doc = await fromUuid(entry.uuid).catch(() => null);
    if (isValidSpellDoc(doc)) return doc;
  }

  if (entry._raw5e) {
    return buildFallbackItemData(entry);
  }

  return null;
}

/**
 * Import a Plutonium spell directly onto an actor via Plutonium's public importer API.
 * Returns the newly created Item5e document or null.
 */
export async function importPlutoniumSpellToActor(uuidOrEntry, actor) {
  const api = game.modules.get("plutonium")?.api;
  const pImportEntry = api?.importer?.spell?.pImportEntry;
  const ImportOpts = api?.importer?.ImportOpts;
  if (!pImportEntry || !ImportOpts || !actor) return null;

  const entry = await getSpellMeta(uuidOrEntry);
  if (!entry) return null;

  const candidates = [];
  if (entry._raw5e) candidates.push(entry._raw5e);
  if (entry.name && entry.source) candidates.push({ name: entry.name, source: entry.source });
  if (entry._uid) candidates.push(entry._uid);

  for (const payload of candidates) {
    try {
      const summary = await pImportEntry(payload, new ImportOpts({ actor }));
      const doc = summary?.imported?.[0]?.document;
      if (isValidSpellDoc(doc)) return doc;
    } catch (err) {
      console.warn(`${MODULE_ID} | Plutonium pImportEntry attempt failed:`, err);
    }
  }

  return null;
}

async function buildClassListMap(uuidToName) {
  const byUuid = new Map();
  const byName = new Map();

  const register = (classId, uuid) => {
    const id = String(classId).toLowerCase().trim();
    if (!id || !uuid) return;
    if (!byUuid.has(uuid)) byUuid.set(uuid, new Set());
    byUuid.get(uuid).add(id);

    const resolvedName = uuidToName.get(uuid);
    if (resolvedName) {
      const key = resolvedName.toLowerCase().trim();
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
        for (const uuid of list.uuids ?? []) register(cls, uuid);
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
      for (const uuid of page.system?.spells ?? []) register(clsId, uuid);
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

function isSrdEntry(entry) {
  const src = (entry.source || "").toLowerCase();
  return src.includes("srd") || String(entry.uuid ?? "").startsWith("Compendium.dnd5e.spells");
}

async function readQuickInsertSpells(pushSpell, partneredSet) {
  if (!game.settings.get(MODULE_ID, "useDynamicQuickInsert")) return;
  const qi = globalThis.QuickInsert;
  if (!qi) return;

  const plutFaux = game.modules.get("plutonium")?.api?.util?.uuidFauxCompendium;
  const rawEverything = qi.searchLib?.index?.everything;

  let allItems = [];
  if (Array.isArray(rawEverything)) allItems = rawEverything;
  else if (rawEverything instanceof Map) allItems = [...rawEverything.values()];
  else if (rawEverything instanceof Set) allItems = [...rawEverything];
  else if (rawEverything && typeof rawEverything === "object") allItems = Object.values(rawEverything);
  else if (typeof qi.search === "function") allItems = qi.search("", null, 8000).map(r => r.item ?? r);

  for (const item of allItems) {
    if (!item) continue;

    if ((item._tag === "spell" || (item._page === "spells.html" && item._documentType === "Item")) && item._name) {
      const uid = item._uid || `${item._name}|${item._source || "PHB"}`;
      const src = item._source || (uid.includes("|") ? uid.split("|").pop().trim() : "Plutonium");
      let uuid = null;
      if (plutFaux?.getCustomUuid) {
        try {
          uuid = plutFaux.getCustomUuid({ tag: item._tag || "spell", text: uid });
        } catch {
          uuid = null;
        }
      }
      uuid = uuid || `mizzium-plut:${uid}`;

      pushSpell({
        uuid,
        _uid: uid,
        name: item._name,
        img: item._img || "icons/svg/book.svg",
        level: Number(item._extras?.level ?? 0),
        school: item._extras?.school || "",
        source: src,
        category: detectCategory(src, "official", partneredSet),
        plutoniumFlags: { source: src },
        _getDoc: typeof item.get === "function" ? () => item.get() : null
      });
      continue;
    }

    if (item.subType === "spell" && item.name && item.uuid) {
      pushSpell({
        uuid: item.uuid,
        name: item.name,
        img: item.img || "icons/svg/book.svg",
        level: Number(item.system?.level ?? 0),
        school: item.system?.school || "",
        source: normalizeSource(item.system?.source, item.packageName || item.package || "Compendium"),
        category: "official",
        sourceClass: item.system?.sourceClass ?? "",
        _getDoc: typeof item.get === "function" ? () => item.get() : null
      });
    }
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
          _uid: `${raw.name}|${rawSrc}`,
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

  const uuidToName = new Map();
  const packIndexes = [];

  for (const item of game.items) {
    if (item.type === "spell") uuidToName.set(item.uuid, item.name);
  }

  for (const pack of game.packs) {
    if (pack.documentName !== "Item") continue;
    try {
      const index = await pack.getIndex({
        fields: ["type", "system.level", "system.school", "system.sourceClass", "system.source", "flags.plutonium"]
      });
      for (const entry of index) {
        if (entry.type !== "spell") continue;
        const u = entry.uuid || `Compendium.${pack.collection}.Item.${entry._id}`;
        uuidToName.set(u, entry.name);
      }
      if (!packFilter.length || packFilter.includes(pack.collection)) {
        packIndexes.push({ pack, index });
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | Failed indexing pack ${pack.collection}:`, err);
    }
  }

  const classMap = await buildClassListMap(uuidToName);
  const seenMap = new Map();
  const nonSrdNameLvl = new Set();

  const pushSpell = (raw) => {
    const src = normalizeSource(raw.source, "Other");
    const entry = {
      uuid: raw.uuid,
      _uid: raw._uid ?? null,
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
    };

    const nameLvl = `${raw.name.toLowerCase().trim()}|${entry.level}`;
    if (!isSrdEntry(entry)) {
      nonSrdNameLvl.add(nameLvl);
      seenMap.delete(`${nameLvl}|__srd__`);
      seenMap.set(`${nameLvl}|${src.toLowerCase()}`, entry);
    } else if (!nonSrdNameLvl.has(nameLvl)) {
      seenMap.set(`${nameLvl}|__srd__`, entry);
    }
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
    for (const { pack, index } of packIndexes) {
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
    }
  }

  if (sourceMode === "all" || sourceMode === "plutonium") {
    await readQuickInsertSpells(pushSpell, partneredSet);
    await readCustom5eToolsJson(pushSpell, partneredSet);
  }

  const results = [...seenMap.values()];
  results.sort((a, b) => a.level - b.level || a.name.localeCompare(b.name) || a.source.localeCompare(b.source));
  _cache = results;
  _cacheKey = key;
  return results;
}
