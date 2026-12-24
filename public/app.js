let map, mapTiles, markersLayer, chart;
let mapActive=false;
let mapViewportGeneration=0;
let latestMapEventsQuery=null;
let mapBackWorkspace="overview";
let mapPickReturnWorkspace=null;
let mapPickCancelAction=null;
let manualMapPickHandler=null;
let eventSourceLayers = {};
let mapRegionLayerControl;
const mapCoverageById=new Map([
  ["stredocesky",{id:"stredocesky",label:"Středočeský kraj",coverage:"dispatch"}],
  ["praha",{id:"praha",label:"Praha",coverage:"selected"}],
  ["pardubicky",{id:"pardubicky",label:"Pardubický kraj",coverage:"dispatch"}]
]);
let hzsLayer, hzsStationsToggleEl;
let routesLayer, vehiclesLayer;

// OPS auth state (musí být nahoře kvůli TTS, které může běžet už při prvním loadu)
let currentUser = null; // {id, username, role}
const LS_GUEST_HERO_DISMISSED = "fwcz_guestHeroDismissed";

// ✅ simulace – jen NOVÉ a AKTIVNÍ události (od načtení stránky)
const seenEventIds = new Set();
const runningSims = new Map(); // eventId -> { marker, route, raf, stop }

// ✅ HZS stanice – geokódování (cache v localStorage)
let stationsReadyPromise = null;
let hzsStations = [];

// Routing (ETA) – veřejné OSRM
const OSRM_BASE = "https://router.project-osrm.org";
const MAX_STATION_AIR_KM = 20; // vzdušnou čarou

// Animace: zrychlené zobrazení (ETA se počítá reálně, animace je jen simulace)
const ANIM_MIN_MS = 25000;  // min 25 s
const ANIM_MAX_MS = 240000; // max 4 min
const ANIM_SPEEDUP = 12;
let inFlight = false;

// Simulace: fronta, aby se nové události neblokovaly (více nových událostí po sobě)
let simQueue = Promise.resolve();
function queueSimulation(ev) {
  simQueue = simQueue.then(() => startSimulationForEvent(ev)).catch(() => {});
  return simQueue;
}

// ==============================
// OPS AUDIO (gong + hlas)
// ==============================

const LS_AUDIO = "fwcz_audio_v1";
const LS_AUDIO_NEXT_SUMMARY_AT = "fwcz_audio_nextSummaryAt";
const LS_AUDIO_LAST_SHIFT_KEY = "fwcz_audio_lastShiftKey";

// ==============================
// MASTER MUTE (vypnout veškerý zvuk)
// ==============================
const LS_MASTER_MUTE = "fwcz_master_mute_v1";
let masterMute = false;

function loadMasterMute() {
  try { masterMute = (localStorage.getItem(LS_MASTER_MUTE) === "1"); } catch { masterMute = false; }
}

function saveMasterMute() {
  try { localStorage.setItem(LS_MASTER_MUTE, masterMute ? "1" : "0"); } catch {}
}

function setMuteUi() {
  const btn = document.getElementById("muteBtn");
  if (!btn) return;
  btn.setAttribute("aria-label",masterMute ? "Zapnout zvuky FireWatch" : "Ztlumit zvuky FireWatch");
  if (masterMute) {
    btn.innerHTML = dashboardIcon("VolumeX");
    btn.classList.add("isMuted");
    btn.title = "Zvuk vypnut (klikni pro zapnutí)";
  } else {
    btn.innerHTML = dashboardIcon("Volume2");
    btn.classList.remove("isMuted");
    btn.title = "Ztlumit vše (FireWatch)";
  }
}

function applyMasterMute() {
  // okamžitě zastav vše, co právě hraje
  if (masterMute) {
    try { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); } catch {}
    try {
      if (gongAudio) {
        gongAudio.pause();
        gongAudio.currentTime = 0;
      }
    } catch {}
  }
  setMuteUi();
}

function toggleMasterMute() {
  masterMute = !masterMute;
  saveMasterMute();
  applyMasterMute();
}

let latestItemsSnapshot = [];
const MY_AREA_DISTRICT_KEY="fwcz_moje_okoli_okres_v1";
let activeDistrictFilter="";
let savedMyAreaDistrict="";
let myAreaDistrictSuggestions=new Map();
let latestEventsSource = "all";
let latestEventsTotalMatching = 0;
let lastGoodItemsSnapshot = [];
let lastGoodStatsSnapshot = null;
let lastGoodLoadAt = 0;
let latestStatsSnapshot = null;

const audioState = {
  enabled: false,
  gongOnShift: true,
  volume: 0.7,
  rate: 1.05,
  quiet: false, // 22:00–06:00
  unlocked: false
};

let gongAudio = null;
let audioQueue = Promise.resolve();

// Preferovaný hlas pro TTS (pokoušíme se najít ženský cs-CZ, když existuje)
let preferredVoice = null;
let voicesReady = false;

function scoreVoiceForCzFemale(v) {
  const lang = String(v?.lang || "").toLowerCase();
  const name = String(v?.name || "").toLowerCase();
  const uri = String(v?.voiceURI || "").toLowerCase();

  let score = 0;

  // jazyk
  if (lang === "cs-cz") score += 100;
  else if (lang.startsWith("cs")) score += 70;

  // kvalita / natural
  if (v?.localService === false) score += 5; // často kvalitnější (Google/Microsoft online), ale ne vždy

  // heuristika "ženský" – WebSpeech API neobsahuje gender, proto odhad z názvu
  const femaleHints = [
    "female", "woman", "žensk", "zens", "žena", "zena",
    "eva", "tereza", "zuzana", "jana", "anna", "lenka", "katka", "katerina",
    "alena", "veronika", "monika", "petra", "lucie", "iveta", "gabriela"
  ];
  const maleHints = ["male", "man", "muž", "muz", "pavel", "jan", "petr", "ondrej", "andrej", "milan", "tomáš", "tomas"];

  if (femaleHints.some(h => name.includes(h) || uri.includes(h))) score += 30;
  if (maleHints.some(h => name.includes(h) || uri.includes(h))) score -= 10;

  // preferuj hlasy s jasným názvem jazyka/regionu
  if (name.includes("czech") || name.includes("češt") || name.includes("cest")) score += 10;

  // lehce preferuj Microsoft/Google CZ, často mají lepší výslovnost
  if (name.includes("microsoft") || name.includes("google")) score += 6;

  return score;
}

function refreshPreferredVoice() {
  if (!("speechSynthesis" in window)) return;
  const voices = window.speechSynthesis.getVoices?.() || [];
  if (!voices.length) return;

  voicesReady = true;

  // vyber nejlépe skórovaný hlas
  let best = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const sc = scoreVoiceForCzFemale(v);
    if (sc > bestScore) {
      bestScore = sc;
      best = v;
    }
  }
  preferredVoice = best || null;
}

function ensureVoicesHooked() {
  if (!("speechSynthesis" in window)) return;
  // vyvolá načtení hlasů
  try { window.speechSynthesis.getVoices(); } catch {}
  // některé prohlížeče naplní voices až po onvoiceschanged
  if (!window.__fwczVoicesHooked) {
    window.__fwczVoicesHooked = true;
    window.speechSynthesis.onvoiceschanged = () => {
      refreshPreferredVoice();
    };
  }
  // pokus o immediate refresh
  refreshPreferredVoice();
}

// OPS briefing (ručně)
let briefingCooldownUntil = 0;

function loadAudioPrefs() {
  try {
    const raw = localStorage.getItem(LS_AUDIO);
    if (!raw) return;
    const j = JSON.parse(raw);
    if (typeof j.enabled === "boolean") audioState.enabled = j.enabled;
    if (typeof j.gongOnShift === "boolean") audioState.gongOnShift = j.gongOnShift;
    if (typeof j.volume === "number") audioState.volume = clamp(j.volume, 0, 1);
    if (typeof j.rate === "number") audioState.rate = clamp(j.rate, 0.8, 1.4);
    if (typeof j.quiet === "boolean") audioState.quiet = j.quiet;
  } catch {
    // ignore
  }
}

function saveAudioPrefs() {
  try {
    localStorage.setItem(LS_AUDIO, JSON.stringify({
      enabled: audioState.enabled,
      gongOnShift: audioState.gongOnShift,
      volume: audioState.volume,
      rate: audioState.rate,
      quiet: audioState.quiet
    }));
  } catch {
    // ignore
  }
}

function isOps() {
  return !!currentUser; // ops i admin
}

function inQuietHours(now = new Date()) {
  if (!audioState.quiet) return false;
  const h = now.getHours();
  return (h >= 22 || h < 6);
}

function setAudioMsg(text, ok = true) {
  const el = document.getElementById("audioMsg");
  if (!el) return;
  el.textContent = text || "";
  el.style.color = ok ? "rgba(120,255,180,0.9)" : "rgba(255,140,140,0.95)";
}

function ensureGong() {
  if (gongAudio) return gongAudio;
  gongAudio = new Audio("gong.mp3");
  gongAudio.preload = "auto";
  return gongAudio;
}

async function unlockAudio() {
  if (masterMute) {
    audioState.unlocked = false;
    setAudioMsg("Zvuk je vypnutý (🔇). Nejprve zapni zvuk.", false);
    return;
  }
  try {
    const a = ensureGong();
    a.volume = 0;
    // některé prohlížeče vyžadují přehrání v rámci kliknutí
    await a.play();
    a.pause();
    a.currentTime = 0;
    a.volume = audioState.volume;
    audioState.unlocked = true;
    setAudioMsg("Audio odemčeno ✅", true);
  } catch {
    // TTS může fungovat i bez toho, ale gong ne
    audioState.unlocked = false;
    setAudioMsg("Nepodařilo se odemknout (zkus znovu).", false);
  }
}

function queueTask(fn) {
  audioQueue = audioQueue.then(() => fn()).catch(() => {}).then(() => new Promise(r => setTimeout(r, 250)));
  return audioQueue;
}

async function speak(text) {
  if (!text) return;
  if (masterMute) return;
  if (!("speechSynthesis" in window)) {
    setAudioMsg("TTS není v prohlížeči podporované.", false);
    return;
  }

  // některé prohlížeče potřebují, aby se voices načetly
  ensureVoicesHooked();

  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "cs-CZ";
    u.rate = clamp(audioState.rate, 0.8, 1.4);

    // preferuj ženský cs-CZ hlas, když je dostupný
    if (preferredVoice) {
      u.voice = preferredVoice;
    } else {
      const voices = window.speechSynthesis.getVoices?.() || [];
      const cz = voices.find(v => (v.lang || "").toLowerCase() === "cs-cz")
        || voices.find(v => (v.lang || "").toLowerCase().startsWith("cs"));
      if (cz) u.voice = cz;
    }

    u.onend = () => resolve();
    u.onerror = () => resolve();

    try {
      window.speechSynthesis.cancel();
    } catch {}

    window.speechSynthesis.speak(u);
  });
}

async function playGongOnce() {
  if (masterMute) return;
  if (!audioState.gongOnShift) return;
  const a = ensureGong();
  a.volume = clamp(audioState.volume, 0, 1);
  try {
    await a.play();
    await new Promise(r => {
      a.onended = () => r();
      // fallback
      setTimeout(r, 2500);
    });
  } catch {
    // ignore
  }
}

function canAnnounceNow() {
  if (masterMute) return false;
  if (!isOps()) return false;
  if (!audioState.enabled) return false;
  if (inQuietHours()) return false;
  return true;
}

function formatDurationSpeechFromMinutes(min) {
  if (!Number.isFinite(min) || min <= 0) return "0 minut";
  const totalMin = Math.round(min);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;

  const parts = [];
  if (days > 0) parts.push(days === 1 ? "1 den" : `${days} dny`);
  if (hours > 0) parts.push(hours === 1 ? "1 hodina" : `${hours} hodin`);
  if (days === 0 && mins > 0) parts.push(`${mins} minut`);
  return parts.join(" ");
}

function pickLastByPubDate(items) {
  let best = null;
  let bestT = -Infinity;
  for (const it of items || []) {
    const t = Date.parse(it.pub_date || "");
    const tt = Number.isFinite(t) ? t : -Infinity;
    if (tt > bestT) {
      bestT = tt;
      best = it;
    }
  }
  return best;
}

function pickLongestActive(items) {
  let best = null;
  let bestMin = -Infinity;
  for (const it of items || []) {
    if (!FireWatchData.isActive(it) || it.duration_min == null) continue;
    const dm = Number(it.duration_min);
    if (!Number.isFinite(dm)) continue;
    if (dm > bestMin) {
      bestMin = dm;
      best = it;
    }
  }
  return best;
}

function buildBriefingText() {
  const items = latestItemsSnapshot || [];
  const open = Number.isFinite(latestStatsSnapshot?.openCount)
    ? Number(latestStatsSnapshot.openCount)
    : items.filter(x => FireWatchData.isActive(x)).length;

  const parts = ["OPS briefing."];

  if (open <= 0) {
    parts.push("Aktuálně bez aktivních událostí.");
  } else {
    parts.push(`Aktivní události: ${open}.`);
    const longest = pickLongestActive(items);
    if (longest) {
      const meta = typeMeta(longest.event_type);
      const city = (longest.city_text || longest.place_text || "").trim();
      const dur = formatDurationSpeechFromMinutes(Number(longest.duration_min));
      const base = city ? `${meta.label} v ${city}` : meta.label;
      parts.push(`Nejdéle trvá: ${base}, ${dur}.`);
    }
  }

  const last = pickLastByPubDate(items);
  if (last) {
    const meta = typeMeta(last.event_type);
    const city = (last.city_text || last.place_text || "").trim();
    const base = city ? `${meta.label} — ${city}` : meta.label;
    parts.push(`Poslední nová: ${base}.`);
  }

  // směna (krátce, vždy na konec)
  const mode = getShiftModeFromUi?.() || "HZS";
  const s = computeShiftFor(new Date(), mode);
  const modeTxt = mode === "HZSP" ? "HZSP" : "HZS";
  if (s?.cur) parts.push(`Směna ${modeTxt}: ${s.cur}.`);

  return parts.join(" ");
}

async function speakNow(text) {
  // briefing je ruční "na povel" – jde hned, nepřidává se do fronty
  try { audioQueue = Promise.resolve(); } catch { /* ignore */ }
  return speak(text);
}

async function runBriefing() {
  if (!isOps()) return;

  const btn = document.getElementById("briefingBtn");
  const now = Date.now();
  if (now < briefingCooldownUntil) {
    // tiché odmítnutí (anti double-tap)
    return;
  }

  // cooldown 20 s
  briefingCooldownUntil = now + 20000;
  if (btn) {
    btn.disabled = true;
    btn.classList.add("isBusy");
  }

  const text = buildBriefingText();
  if (!text) {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("isBusy");
    }
    return;
  }

  try {
    await speakNow(text);
  } finally {
    // odemkni tlačítko až po cooldownu
    const wait = Math.max(0, briefingCooldownUntil - Date.now());
    setTimeout(() => {
      if (!btn) return;
      btn.disabled = false;
      btn.classList.remove("isBusy");
    }, wait);
  }
}

function buildNewEventText(ev) {
  const meta = typeMeta(ev.event_type);
  const city = ev.city_text || ev.place_text || "";
  const title = (ev.title || "").trim();

  // zkus z titulku vynechat část " - město" když je město už zvlášť
  let shortTitle = title;
  if (city && title.toLowerCase().endsWith((" - " + city).toLowerCase())) {
    shortTitle = title.slice(0, title.length - (3 + city.length));
  }

  const parts = ["Nová událost.", meta.label + "."];
  if (city) parts.push("Místo: " + city + ".");
  if (shortTitle) parts.push(shortTitle + ".");
  return parts.join(" ");
}

function buildSummaryText() {
  const open = latestStatsSnapshot?.openCount;
  const closed = latestStatsSnapshot?.closedCount;
  const top = latestStatsSnapshot?.topCities?.[0]?.city;
  const topCount = latestStatsSnapshot?.topCities?.[0]?.count;

  const parts = ["Souhrn přehledu."];
  if (Number.isFinite(open) && Number.isFinite(closed)) {
    parts.push(`Aktivní ${open}. Ukončené ${closed}.`);
  } else {
    const active = (latestItemsSnapshot || []).filter(x => FireWatchData.isActive(x)).length;
    parts.push(`Aktivní ${active}.`);
  }
  if (top && Number.isFinite(topCount)) {
    parts.push(`Nejvíc událostí má ${top}: ${topCount}.`);
  }
  return parts.join(" ");
}

function buildShiftText(mode) {
  const now = new Date();
  const s = computeShiftFor(now, mode);
  const modeTxt = mode === "HZSP" ? "HZSP" : "HZS";
  return `Střídání směn. Režim ${modeTxt}. Nyní směna ${s.cur}.`;
}

function audioOnNewEvent(ev) {
  if (!canAnnounceNow()) return;
  // nové události: BEZ gongu (podle domluvy)
  const text = buildNewEventText(ev);
  queueTask(() => speak(text));
}

function ensureSummarySchedule() {
  try {
    const raw = localStorage.getItem(LS_AUDIO_NEXT_SUMMARY_AT);
    const t = raw ? Number(raw) : 0;
    if (Number.isFinite(t) && t > Date.now()) return;
  } catch {}

  // naplánuj další souhrn za 3h od teď
  const next = Date.now() + 3 * 60 * 60 * 1000;
  try { localStorage.setItem(LS_AUDIO_NEXT_SUMMARY_AT, String(next)); } catch {}
}

function audioTickSummary() {
  if (!canAnnounceNow()) return;
  ensureSummarySchedule();

  let nextAt = 0;
  try { nextAt = Number(localStorage.getItem(LS_AUDIO_NEXT_SUMMARY_AT) || 0); } catch {}
  if (!Number.isFinite(nextAt) || nextAt <= 0) return;

  if (Date.now() < nextAt) return;

  // po 3 hodinách: jen hlas (bez gongu)
  const text = buildSummaryText();
  queueTask(() => speak(text));

  // další za 3h
  const next = Date.now() + 3 * 60 * 60 * 1000;
  try { localStorage.setItem(LS_AUDIO_NEXT_SUMMARY_AT, String(next)); } catch {}
}

function audioTickShift() {
  // směna: gong + hlas (ale jen v OPS a když není tichý režim)
  if (!canAnnounceNow()) return;

  const mode = getShiftModeFromUi();
  const boundary = shiftBoundaryHour(mode);
  const now = new Date();

  // pokud jsme přesně kolem boundary (±20 s), zkontroluj a ohlas jednou
  const hh = now.getHours();
  const mm = now.getMinutes();
  const ss = now.getSeconds();
  if (!(hh === boundary && mm === 0 && ss <= 20)) return;

  // klíč pro "už hlášeno" (mode + local date)
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const key = `${mode}-${y}-${m}-${d}`;

  try {
    const last = localStorage.getItem(LS_AUDIO_LAST_SHIFT_KEY);
    if (last === key) return;
    localStorage.setItem(LS_AUDIO_LAST_SHIFT_KEY, key);
  } catch {
    // ignore
  }

  const text = buildShiftText(mode);
  queueTask(async () => {
    // gong jen u směny (lze vypnout v UI)
    await playGongOnce();
    await speak(text);
  });
}

const TYPE = {
  fire: { emoji: "🔥", label: "požár", cls: "marker-fire" },
  traffic: { emoji: "🚗", label: "nehoda", cls: "marker-traffic" },
  tech: { emoji: "🛠️", label: "technická", cls: "marker-tech" },
  rescue: { emoji: "🚑", label: "záchrana", cls: "marker-rescue" },
  hazmat: { emoji: "☣", label: "únik nebezpečných látek", cls: "marker-other" },
  false_alarm: { emoji: "🚫", label: "planý poplach", cls: "marker-false" },
  hzs: { emoji: "🚒", label: "událost HZS", cls: "marker-rescue" },
  water: { emoji: "💧", label: "voda", cls: "marker-water" },
  electricity: { emoji: "⚡", label: "elektřina", cls: "marker-electricity" },
  transport: { emoji: "🚇", label: "veřejná doprava", cls: "marker-traffic" },
  crisis_other: { emoji: "⚠️", label: "krizová událost", cls: "marker-other" },
  other: { emoji: "❓", label: "jiné", cls: "marker-other" }
};

function typeMeta(t) {
  return TYPE[t] || TYPE.other;
}

function statusEmoji(value) {
  if (value && typeof value === "object") {
    if (FireWatchData.stateUnconfirmed(value)) return "🟡";
    if (value.closure_inferred) return "⚪";
    if (value.status_source === "source_estimated_unknown") return "🟡";
    if (value.status_source === "source_estimated_open") return "🟠";
    if (value.status_source === "source_estimated_closed") return "☑️";
    return value.is_closed ? "✅" : "🔴";
  }
  return value ? "✅" : "🔴";
}

function setStatus(text, ok = true) {
  const pill = document.getElementById("statusPill");
  pill.textContent = text;
  pill.dataset.ok = String(ok && text.startsWith("OK"));
  pill.style.background = ok ? "rgba(60, 180, 120, 0.20)" : "rgba(220, 80, 80, 0.20)";
  pill.style.borderColor = ok ? "rgba(60, 180, 120, 0.35)" : "rgba(220, 80, 80, 0.35)";
}


function normalizeEventCoords(ev) {return FireWatchData.normalizeEvents([ev])[0] || ev;}
function normalizeEventsCoords(items) {return FireWatchData.normalizeEvents(items);}
function hasValidCoords(ev) {return FireWatchData.hasCoords(ev);}

function initMap() {
  if (map) return true;
  if (!window.L || !document.getElementById("map")) return false;
  map = L.map("map", { maxZoom:18 }).setView([49.8, 15.3], 7);
  mapTiles=L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom:18,
    attribution:"&copy; OpenStreetMap"
  });

  markersLayer=L.layerGroup().addTo(map);
  mapRegionLayerControl=L.control.layers(null, {}, {collapsed:true}).addTo(map);
  for (const [id,coverage] of mapCoverageById) registerMapRegionLayer(id,coverage.label);

  // vrstvy: HZS stanice (statické), trasy a vozidla (simulace)
  hzsLayer = L.layerGroup();
  routesLayer = L.layerGroup().addTo(map);
  vehiclesLayer = L.layerGroup().addTo(map);

  // admin pick coords (klik do mapy)
  map.on("click", (e) => {
    if (!pickingCoords) return;
    const id = document.getElementById("coordsEventId")?.value?.trim();
    if (!id) return;
    const lat = Number(e.latlng.lat);
    const lon = Number(e.latlng.lng);
    const latEl = document.getElementById("coordsLat");
    const lonEl = document.getElementById("coordsLon");
    if (latEl) latEl.value = lat.toFixed(6);
    if (lonEl) lonEl.value = lon.toFixed(6);

    try {
      if (tempPickMarker) map.removeLayer(tempPickMarker);
      tempPickMarker = L.circleMarker([lat, lon], { radius: 7, weight: 2 }).addTo(map);
    } catch {}
    msg("coordsMsg", `Vybráno: ${lat.toFixed(6)}, ${lon.toFixed(6)} (událost ${id})`, true);
    setPickMode(false);
  });
  return true;
}

function registerMapRegionLayer(id,label) {
  if (!map || Object.hasOwn(eventSourceLayers,id)) return;
  const layer=L.layerGroup();
  eventSourceLayers[id]=layer;
  markersLayer.addLayer(layer);
  mapRegionLayerControl.addOverlay(layer,"Události · "+escapeHtml(label));
}

function loadMapStationsIfNeeded() {
  if (!mapActive || stationsReadyPromise) return;
  if (hzsStations.length===HZS_STATIONS_SRC.length && hzsStations.every(s=>Number.isFinite(s.lat) && Number.isFinite(s.lon))) return;
  stationsReadyPromise=loadStations().finally(()=>{stationsReadyPromise=null;});
}

let previousHszLayers=null;
function applyRoadMapMode(mode) {
  const card=document.getElementById("mapCard");
  card.dataset.mapLayer=mode;
  document.getElementById("mapHzsPane").hidden=mode==="traffic";
  const title=document.getElementById("mapWorkspaceTitle");
  title.textContent=mode==="traffic"?"Dopravní mapa":mode==="all"?"Mapa výjezdů a dopravy":"Mapa výjezdů";
  const fit=document.getElementById("mapFitBtn");
  if(fit)fit.textContent=mode==="traffic"?"Přiblížit omezení":"Přiblížit výjezdy";
  if(mode==="traffic"){
    if(!previousHszLayers)previousHszLayers=Object.values(eventSourceLayers).filter(layer=>map.hasLayer(layer));
    previousHszLayers.forEach(layer=>map.removeLayer(layer));
    if(hzsLayer&&map.hasLayer(hzsLayer))map.removeLayer(hzsLayer);
    stopAllSims();
  } else {
    previousHszLayers?.forEach(layer=>map.addLayer(layer));
    previousHszLayers=null;
    if(document.getElementById("hzsStationsToggle")?.checked&&!map.hasLayer(hzsLayer))hzsLayer.addTo(map);
  }
  safeInvalidateMap();
}

function showMapWorkspace() {
  if (mapActive) {if(mapPickCancelAction)window.FireWatchRoadMap?.focusHzs();safeInvalidateMap();return true;}
  if (!initMap()) {
    const summary=document.getElementById("mapDataSummary");
    if (summary) summary.textContent="Mapové podklady se nepodařilo načíst. Seznam výjezdů zůstává dostupný.";
    if(lastGoodLoadAt) renderMapIncidents(latestItemsSnapshot);
    return false;
  }
  mapActive=true;
  mapViewportGeneration++;
  mapTiles.addTo(map);
  if (document.getElementById("hzsStationsToggle")?.checked) hzsLayer.addTo(map);
  renderHzsStations();
  loadMapStationsIfNeeded();
  safeInvalidateMap();
  if(latestMapEventsQuery!==null) renderMap(latestItemsSnapshot,{query:latestMapEventsQuery});
  window.FireWatchRoadMap?.start(map,applyRoadMapMode);
  if(mapPickCancelAction)window.FireWatchRoadMap?.focusHzs();
  return true;
}

function hideMapWorkspace() {
  if (!mapActive) return;
  mapActive=false;
  mapViewportGeneration++;
  window.FireWatchRoadMap?.stop();
  stopAllSims();
  if (mapTiles && map?.hasLayer(mapTiles)) map.removeLayer(mapTiles);
}

function showMapForAdminPick(cancel) {
  if (mapPickCancelAction) mapPickCancelAction();
  mapPickReturnWorkspace=currentWorkspaceView==="map" ? null : currentWorkspaceView;
  mapPickCancelAction=cancel;
  setWorkspaceView("map",{updateUrl:false,focus:true});
  if (mapActive) return true;
  restoreWorkspaceAfterMapPick();
  return false;
}

function restoreWorkspaceAfterMapPick() {
  const view=mapPickReturnWorkspace;
  mapPickReturnWorkspace=null;
  mapPickCancelAction=null;
  if(view) setWorkspaceView(view,{updateUrl:false,focus:false});
}

// ==============================
// HZS STANICE (statická vrstva)
// ==============================

const HZS_STATIONS_SRC = [
  // ÚO Benešov
  { name: "Centrální hasičská stanice Benešov", address: "Pod Lihovarem 2152, Benešov" },
  { name: "Hasičská stanice Vlašim", address: "Blanická 468, Vlašim" },

  // ÚO Beroun
  { name: "Centrální hasičská stanice Beroun", address: "Pod Studánkou 1258, Beroun" },
  { name: "Hasičská stanice Hořovice", address: "Nám. B. Němcové 811, Hořovice" },

  // ÚO Kladno
  { name: "Centrální hasičská stanice Kladno", address: "Jana Palacha 1970, Kladno" },
  { name: "Hasičská stanice Rakovník", address: "Dukelských hrdinů 2502, Rakovník" },
  { name: "Hasičská stanice Roztoky", address: "Máchova 449, Roztoky" },
  { name: "Hasičská stanice Řevnice", address: "Havlíčkova 174, Řevnice" },
  { name: "Hasičská stanice Slaný", address: "Lázeňská 286, Slaný" },
  { name: "Hasičská stanice Stochov", address: "U Stadionu 527, Stochov" },
  { name: "Hasičská stanice Jílové u Prahy", address: "Rudných dolů 460, Jílové u Prahy" },

  // ÚO Kolín
  { name: "Centrální hasičská stanice Kolín", address: "Polepská 634, Kolín" },
  { name: "Hasičská stanice Český Brod", address: "Tyršova 73, Český Brod" },
  { name: "Hasičská stanice Ovčáry", address: "Průmyslová zóna Ovčáry, Ovčáry" },
  { name: "Hasičská stanice Říčany", address: "Černokostelecká 447, Říčany" },

  // ÚO Kutná Hora
  { name: "Centrální hasičská stanice Kutná Hora", address: "U Zastávky 280, Kutná Hora" },
  { name: "Hasičská stanice Čáslav", address: "Vrchovská 2015, Čáslav" },
  { name: "Hasičská stanice Uhlířské Janovice", address: "Hasičská 778, Uhlířské Janovice" },
  { name: "Hasičská stanice Zruč nad Sázavou", address: "Jiřická 77, Zruč nad Sázavou" },

  // ÚO Mělník
  { name: "Centrální hasičská stanice Mělník", address: "Bezručova 3341, Mělník" },
  { name: "Hasičská stanice Neratovice", address: "Kostomlatského sady 24, Neratovice" },
  { name: "Hasičská stanice Kralupy nad Vltavou", address: "Přemyslova 935, Kralupy nad Vltavou" },

  // ÚO Mladá Boleslav
  { name: "Centrální hasičská stanice Mladá Boleslav", address: "Laurinova 1370, Mladá Boleslav" },
  { name: "Hasičská stanice Benátky nad Jizerou", address: "Jiráskova 362, Benátky nad Jizerou" },
  { name: "Hasičská stanice Bělá pod Bezdězem", address: "Máchova 504, Bělá pod Bezdězem" },
  { name: "Hasičská stanice Mnichovo Hradiště", address: "Hřbitovní 29, Mnichovo Hradiště" },
  { name: "Hasičská stanice Stará Boleslav", address: "Svatopluka Čecha 960, Brandýs nad Labem-Stará Boleslav" },

  // ÚO Nymburk
  { name: "Centrální hasičská stanice Nymburk", address: "Tyršova 11, Nymburk" },
  { name: "Hasičská stanice Poděbrady", address: "Krátká 1000, Poděbrady" },
  { name: "Hasičská stanice Milovice", address: "Armádní 866, Milovice" },

  // ÚO Příbram
  { name: "Centrální hasičská stanice Příbram", address: "Školní 70, Příbram" },
  { name: "Hasičská stanice Dobříš", address: "Plk. Petroviče 601, Dobříš" },
  { name: "Hasičská stanice Sedlčany", address: "Kňovická 330, Sedlčany" }
];

const STREDOCESKY_REGION = "Středočeský kraj";
for (const station of HZS_STATIONS_SRC) station.region = STREDOCESKY_REGION;

const STATIONS_CACHE_KEY = "fwcz_hzs_stations_v1";

function makeStationIcon() {
  return L.divIcon({
    className: "fw-emoji-wrap",
    html: `<div class="fw-emoji" title="Stanice HZS">🚒</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12]
  });
}

function renderHzsStations() {
  if (!hzsLayer) return;
  hzsLayer.clearLayers();
  const selectedSource = document.getElementById("sourceSelect")?.value || "all";
  const visibleRegion = selectedSource === "praha" ? "Hlavní město Praha"
    : selectedSource === "pardubicky" ? "Pardubický kraj"
    : selectedSource === "stredocesky" ? STREDOCESKY_REGION : mapCoverageById.get(selectedSource)?.label || null;
  for (const s of hzsStations) {
    if (visibleRegion && s.region !== visibleRegion) continue;
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const m = L.marker([s.lat, s.lon], { icon: makeStationIcon() });
    m.bindPopup(`<b>${escapeHtml(s.name)}</b><br><span style="opacity:.8">${escapeHtml(s.address || "")}</span>`);
    m.addTo(hzsLayer);
  }
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function geocodeStation(address) {
  // Nominatim – jednoduché geocode, cacheujeme a jedeme pomalu
  const q = `${address}, Středočeský kraj, Czechia`;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const arr = await res.json();
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const it = arr[0];
  const lat = Number(it.lat);
  const lon = Number(it.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

async function loadStations() {
  try {
    // cache
    const cachedRaw = localStorage.getItem(STATIONS_CACHE_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (Array.isArray(cached) && cached.length > 0) {
        hzsStations = cached;
        renderHzsStations();
      }
    }

    // spoj zdroj + cache podle názvu
    const byName = new Map((hzsStations || []).map(s => [s.name, s]));
    hzsStations = HZS_STATIONS_SRC.map(s => ({
      name: s.name,
      address: s.address,
      region: s.region,
      lat: byName.get(s.name)?.lat,
      lon: byName.get(s.name)?.lon
    }));

    // dohledej chybějící souřadnice (pomalu, aby to nebyl spam)
    let changed = false;
    for (const s of hzsStations) {
      if (!mapActive) break;
      if (Number.isFinite(s.lat) && Number.isFinite(s.lon)) continue;
      try {
        const g = await geocodeStation(s.address);
        if (g) {
          s.lat = g.lat;
          s.lon = g.lon;
          changed = true;
          renderHzsStations();
          localStorage.setItem(STATIONS_CACHE_KEY, JSON.stringify(hzsStations));
        }
      } catch {
        // ignore
      }
      await sleep(1100);
    }

    if (changed) {
      localStorage.setItem(STATIONS_CACHE_KEY, JSON.stringify(hzsStations));
    }
  } catch {
    // ignore
  }
}

function formatDate(value) {
  const d=new Date(value);return value && Number.isFinite(d.getTime()) ? d.toLocaleString('cs-CZ',{timeZone:'Europe/Prague'}) : '—';
}

function formatDuration(min) {
  if (!Number.isFinite(min) || min <= 0) return "—";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h <= 0) return `${m} min`;
  return `${h} h ${m} min`;
}

let regionComparisonBarChart = null;
let regionComparisonTrendChart = null;
let regionComparisonPayload = null;
let regionComparisonRequest = null;
const REGION_COLORS = {stredocesky:"#60a5fa",praha:"#fbbf24",pardubicky:"#4ade80",plzensky:"#f472b6",vysocina:"#c4b5fd",ustecky:"#22d3ee",jihomoravsky:"#fb923c"};

function regionComparisonDates(preset) {
  const todayKey=eventLocalDateKey(Date.now());
  const offset=n=>FireWatchData.calendarDayOffset(todayKey,n);
  if(preset==="yesterday")return {from:offset(-1),to:offset(-1)};
  if(preset==="today")return {from:todayKey,to:todayKey};
  if(preset==="month")return {from:todayKey.slice(0,7)+"-01",to:todayKey};
  return {from:offset(preset==="30"?-29:-6),to:todayKey};
}

function comparisonSourceLabel(r){
  if(r.source_mode==="temporary_public_map")return "Částečná evidence · veřejná mapa";
  if(r.coverage==="closed")return "Jen ukončené zásahy";
  if(r.coverage==="selected")return "Jen vybrané veřejné události";
  return "Veřejný přehled výjezdů";
}

function comparisonStateLabel(r){
  if(r.data_state==="awaiting_esp")return "Čeká na první přenos z ESP";
  if(r.data_state==="no_period_data")return "Bez údajů za období";
  if(r.source_freshness==="stale")return "Zdroj nemá čerstvá data";
  if(r.data_state==="recorded")return "Částečná data za období";
  return "Evidované události";
}

function syncComparisonChoices(regions){
  const host=document.getElementById("regionCompareChoices");
  if(!host)return;
  const previous=new Map([...host.querySelectorAll("input")].map(el=>[el.value,el.checked]));
  if(regions.map(r=>r.source).join("|")===[...previous.keys()].join("|"))return;
  host.replaceChildren(...regions.map(r=>{
    const label=document.createElement("label"), input=document.createElement("input");
    input.type="checkbox"; input.dataset.regionSource=r.source; input.value=r.source;
    input.checked=previous.get(r.source)??true;
    label.append(input,document.createTextNode(r.name));return label;
  }));
}

function comparisonChartDays(from,to) {
  const start=Date.parse(from+"T00:00:00Z"),end=Date.parse(to+"T00:00:00Z");
  const count=(end-start)/86400000+1;
  return Number.isInteger(count)&&count>0&&count<=366
    ?Array.from({length:count},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10)):[];
}

function regionalRecordedTotal(r) {
  if(!Number.isFinite(r.m.total)||r.m.total<0)return null;
  return r.m.total===0&&r.data_state!=="available"?null:r.m.total;
}

function regionalChartNote(r){
  if(r.coverage==="closed")return "jen ukončené";
  if(r.coverage==="selected")return "jen vybrané";
  return r.data_state==="available"?"":"částečná data";
}

function renderRegionComparison(data) {
  const mode=document.getElementById("regionCompareMode")?.value||"jpo";
  const all=Array.isArray(data.regions)?data.regions:[];
  syncComparisonChoices(all);
  const allowed=new Set([...document.querySelectorAll("[data-region-source]:checked")].map(el=>el.value));
  const metrics=all.filter(r=>allowed.has(r.source)).map(r=>({...r,m:r[mode]||r.all||{}}));
  const values=metrics.filter(r=>regionalRecordedTotal(r)!==null);
  const number=n=>Number.isFinite(n)?n.toLocaleString("cs-CZ"):"—";
  const badge=r=>`<span class="regionCoverageBadge" data-coverage="${r.coverage==="closed"?"closed":r.coverage==="selected"?"selected":"dispatch"}">${comparisonSourceLabel(r)}</span>`;
  const status=r=>escapeHtml(comparisonStateLabel(r));
  const color=r=>REGION_COLORS[r.source]||"#94a3b8";
  const kpis=document.getElementById("regionComparisonKpis");
  if(kpis)kpis.innerHTML=metrics.map(r=>{
    const total=number(regionalRecordedTotal(r));
    return `<article class="regionKpi" style="border-left-color:${color(r)}"><h3>${escapeHtml(r.name)}</h3>
      ${badge(r)}<p class="regionKpiCount">${total==="—"?"<span>Bez údajů</span>":`<strong>${total}</strong> <span>evidovaných událostí</span>`}</p>
      <p class="hint">${status(r)}</p></article>`;
  }).join("")||"<p>Vyberte alespoň jeden kraj.</p>";
  const from=data.period?.start?.slice(0,10), to=data.period?.end?.slice(0,10);
  const table=document.getElementById("regionComparisonTable");
  if(table)table.innerHTML=metrics.map(r=>{
    const {m,last_successful_import:last}=r;
    const change=r.comparison_available&&Number.isFinite(m.change_percent)?`${m.change_percent>0?"+":""}${number(m.change_percent)} %`:"—";
    const mapLink=new URLSearchParams({view:"map",source:r.source,...(from&&to?{day:"custom",from,to}:{})});
    return `<tr><th scope="row"><b>${escapeHtml(r.name)}</b><br>${badge(r)}<br><a class="regionMapLink" href="?${escapeHtml(mapLink.toString())}" aria-label="Zobrazit na mapě: ${escapeHtml(r.name)}">Na mapě</a></th><td>${number(regionalRecordedTotal(r))}</td><td>${number(m.avg_per_day)}</td><td>${number(m.open)}</td><td>${number(m.closed)}</td><td>${number(m.unknown)}</td><td>${Number.isFinite(m.verified_gps_percent)?number(m.verified_gps_percent)+" %":"—"}</td><td>${escapeHtml(m.top_type?.name||"—")}</td><td>${change}</td><td class="regionSourceStatus">${status(r)}${last?`<br>Poslední příjem: ${escapeHtml(formatDate(last))}`:""}</td></tr>`;
  }).join("")||'<tr><td colspan="10">Není vybraný žádný kraj.</td></tr>';
  const typeBox=document.getElementById("regionComparisonTypes");
  if(typeBox){
    const typeRows=values.filter(r=>Array.isArray(r.m.types)&&r.m.types.length);
    typeBox.hidden=!typeRows.length;
    typeBox.innerHTML=typeRows.map(({name,m})=>`<div><h3>${escapeHtml(name)} · typy</h3>${m.types.slice(0,6).map(t=>`<div><span>${escapeHtml(t.name)} (${number(t.count)})</span><div class="regionTypeBar"><span style="width:${m.total&&Number.isFinite(t.count)?Math.max(0,Math.min(100,Math.round(t.count/m.total*100))):0}%"></span></div></div>`).join("")}</div>`).join("");
  }
  const disclaimer=document.getElementById("regionComparisonDisclaimer");
  disclaimer.textContent=data.disclaimer||"Srovnáváme záznamy ve FireWatchi, ne všechny zásahy v kraji.";
  document.getElementById("regionComparisonPeriod").textContent=from&&to?`${from} až ${to} · ${mode==="jpo"?"Zásahy HZS/JPO":"Všechny evidované krizové události"}`:"";
  const chartNote=document.getElementById("regionComparisonChartNote");
  const charts=document.getElementById("regionComparisonCharts");
  const chartReady=values.length>0&&typeof Chart!=="undefined";
  chartNote.textContent=chartReady
    ?"Grafy ukazují záznamy ve FireWatch, ne všechny výjezdy. Zesvětlené sloupce a přerušované čáry značí omezené pokrytí. Mezera ve vývoji není nula."
    :values.length?"Grafy se nepodařilo zobrazit. Počty jsou v přehledu a v tabulce.":"Pro vybrané kraje a období nemáme údaje do grafu.";
  charts.hidden=!chartReady;
  regionComparisonBarChart?.destroy();regionComparisonTrendChart?.destroy();
  regionComparisonBarChart=null;regionComparisonTrendChart=null;
  if(!chartReady)return;
  const bar=document.getElementById("regionComparisonBar"), trend=document.getElementById("regionComparisonTrend");
  const numberAxis={beginAtZero:true,ticks:{precision:0,color:"#cbd5e1"}};
  const labelAxis={ticks:{color:"#cbd5e1"}};
  regionComparisonBarChart=new Chart(bar,{type:"bar",data:{labels:values.map(r=>r.name),datasets:[{
    label:"Evidované události",data:values.map(regionalRecordedTotal),borderColor:values.map(color),
    borderWidth:1,backgroundColor:values.map(r=>color(r)+(regionalChartNote(r)?"60":"ff"))
  }]},options:{responsive:true,indexAxis:"y",plugins:{legend:{display:false},tooltip:{callbacks:{
    afterLabel:({dataIndex})=>regionalChartNote(values[dataIndex])
  }}},scales:{x:numberAxis,y:labelAxis}}});
  const days=comparisonChartDays(from,to);
  regionComparisonTrendChart=new Chart(trend,{type:"line",data:{labels:days,datasets:values.map(r=>{
    const counts=new Map((r.m.days||[]).map(d=>[d.day,d.count]));
    const note=regionalChartNote(r);
    return {label:note?`${r.name} · ${note}`:r.name,
      data:days.map(day=>counts.get(day)??(note?null:0)),borderColor:color(r),backgroundColor:color(r),
      borderDash:note?[5,4]:[],pointRadius:2,spanGaps:false,tension:0};
  })},options:{responsive:true,plugins:{legend:{labels:{color:"#cbd5e1"}}},scales:{x:{ticks:{color:"#cbd5e1",maxTicksLimit:12}},y:numberAxis}}});
}

async function loadRegionComparison() {
  const preset=document.getElementById("regionComparePreset")?.value||"7";
  let {from,to}=regionComparisonDates(preset);
  if(preset==="custom"){from=document.getElementById("regionCompareFrom")?.value;to=document.getElementById("regionCompareTo")?.value;}
  const status=document.getElementById("regionComparisonPeriod");
  if(!from||!to||from>to){status.textContent="Vyberte platné období od dřívějšího do pozdějšího data.";return;}
  regionComparisonRequest?.abort();
  const request=new AbortController();regionComparisonRequest=request;
  const card=document.getElementById("regionComparisonCard");
  card.setAttribute("aria-busy","true");status.textContent="Načítám přehled pokrytí a událostí…";
  try{
    const response=await fetch(`/api/analytics/regions?start=${encodeURIComponent(from)}&end=${encodeURIComponent(to)}`,{cache:"no-store",signal:request.signal});
    const data=await response.json();
    if(!response.ok||!data.ok)throw new Error(data.error||"comparison_failed");
    if(regionComparisonRequest===request){regionComparisonPayload=data;renderRegionComparison(data);}
  }catch(error){
    if(regionComparisonRequest===request&&error.name!=="AbortError"){
      status.textContent=regionComparisonPayload?"Nové období se nepodařilo načíst. Níže zůstává poslední načtené porovnání.":"Porovnání se nepodařilo načíst.";
    }
  }finally{if(regionComparisonRequest===request)card.removeAttribute("aria-busy");}
}

function wireRegionComparison(){
  const preset=document.getElementById("regionComparePreset");
  const sync=()=>{const d=regionComparisonDates(preset.value);const from=document.getElementById("regionCompareFrom"),to=document.getElementById("regionCompareTo");if(preset.value!=="custom"){from.value=d.from;to.value=d.to;}from.disabled=to.disabled=preset.value!=="custom";};
  preset.addEventListener("change",()=>{sync();if(preset.value!=="custom")loadRegionComparison();});sync();
  document.getElementById("loadRegionComparisonBtn").addEventListener("click",loadRegionComparison);
  const redraw=()=>{if(regionComparisonPayload)renderRegionComparison(regionComparisonPayload);};
  document.getElementById("regionCompareMode").addEventListener("change",redraw);
  document.getElementById("regionCompareChoices").addEventListener("change",redraw);
  if(new URLSearchParams(location.search).get("view")==="regions"&&!regionComparisonRequest)loadRegionComparison();
}

function durationPresentation(it) {
  const info=FireWatchData.durationInfo(it);
  return {text:FireWatchData.durationText(it),tooltip:info.tooltip,minutes:info.minutes,estimate:info.estimate};
}

function durationHtml(it) {
  const value=durationPresentation(it);
  return `<span class="eventDuration${value.estimate?' isEstimate':''}" data-duration-event-id="${escapeHtml(it?.id || '')}" title="${escapeHtml(value.tooltip)}">${escapeHtml(value.text)}</span>`;
}

function refreshLiveDurationLabels() {
  const rows=new Map((Array.isArray(window.latestItemsSnapshot)?window.latestItemsSnapshot:[]).map(it=>[String(it.id),it]));
  if (__eventDetailCurrentEvent?.id) rows.set(String(__eventDetailCurrentEvent.id),__eventDetailCurrentEvent);
  for (const node of document.querySelectorAll('[data-duration-event-id]')) {
    const event=rows.get(String(node.dataset.durationEventId || ''));if(!event)continue;
    const value=durationPresentation(event);node.textContent=value.text;node.title=value.tooltip;node.classList.toggle('isEstimate',value.estimate);
  }
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// build query helpers
// Pozn.: month filtr je určený jen pro statistiky měst (topCities) – NESMÍ ovlivnit /api/events ani exporty,
// jinak to vypadá jako "zmizely události" při Obnovit.

function getEventsApiLimit() {
  // Hlavní přehled musí dostat celý vybraný den, jinak se noční události z DB nedostanou do tabulky.
  return 2000;
}

function getEventsTableLimit() {
  const v = Number(document.getElementById("eventsLimitSelect")?.value || 25);
  return Number.isFinite(v) ? Math.max(10, Math.min(v, 200)) : 25;
}

function buildEventsQuery(filters) {
  const params = new URLSearchParams();
  if (filters.day && filters.day !== "all") params.set("day", filters.day);
  if (filters.type) params.set("type", filters.type);
  if (filters.city) params.set("city", filters.city);
  if (filters.district) params.set("district", filters.district);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.source && filters.source !== "all") params.set("source", filters.source);
  if (filters.day === "custom" && filters.from && filters.to) { params.set("from", filters.from); params.set("to", filters.to); }
  params.set("limit", String(getEventsTableLimit()));
  params.set("limit", String(getEventsApiLimit()));
  // month zde úmyslně není
  return params.toString();
}

function buildStatsQuery(filters) {
  const params = new URLSearchParams();
  if (filters.day && filters.day !== "all") params.set("day", filters.day);
  if (filters.type) params.set("type", filters.type);
  if (filters.city) params.set("city", filters.city);
  if (filters.district) params.set("district", filters.district);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.source && filters.source !== "all") params.set("source", filters.source);
  if (filters.day === "custom" && filters.from && filters.to) { params.set("from", filters.from); params.set("to", filters.to); }
  if (filters.month) params.set("month", filters.month);
  return params.toString();
}

function buildExportQuery(filters) {
  const params = new URLSearchParams();
  if (filters.day && filters.day !== "all") params.set("day", filters.day);
  if (filters.type) params.set("type", filters.type);
  if (filters.city) params.set("city", filters.city);
  if (filters.district) params.set("district", filters.district);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.source && filters.source !== "all") params.set("source", filters.source);
  if (filters.day === "custom" && filters.from && filters.to) { params.set("from", filters.from); params.set("to", filters.to); }
  // month zde úmyslně není (export = tabulka/události podle filtrů)
  return params.toString();
}


function eventLocalDateKey(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Prague",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(d);
  const y = parts.find(p => p.type === "year")?.value;
  const m = parts.find(p => p.type === "month")?.value;
  const day = parts.find(p => p.type === "day")?.value;
  return y && m && day ? `${y}-${m}-${day}` : "";
}

function selectedDayDateKey(dayFilter) {
  const now = new Date();
  const prg = new Date(new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Prague",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now));

  const d = new Date(now);
  if (dayFilter === "yesterday") d.setDate(d.getDate() - 1);

  return eventLocalDateKey(d.toISOString());
}

function eventBelongsToSelectedDayStrict(it, dayFilter) {
  if (!["today", "yesterday"].includes(dayFilter)) return true;

  const selected = selectedDayDateKey(dayFilter);
  const started = eventLocalDateKey(it.start_time_iso || it.pub_date || it.created_at);

  if (started === selected) return true;

  // Přenos do vybraného dne pouze pro stále aktivní významné/vyšší zásahy.
  return !!(
    FireWatchData.isActive(it) &&
    started &&
    started < selected &&
    (Number(it.alarm_level || 0) >= 2 || !!it.is_major_event)
  );
}


function getFiltersFromUi() {
  return {
    day: document.getElementById("daySelect").value,
    type: document.getElementById("typeSelect").value,
    city: document.getElementById("cityInput").value.trim(),
    district: activeDistrictFilter,
    status: document.getElementById("statusSelect").value,
    source: document.getElementById("sourceSelect")?.value || "all",
    from: document.getElementById("filterFrom")?.value || "",
    to: document.getElementById("filterTo")?.value || "",
    month: document.getElementById("monthInput")?.value || "",
    majorOnly: !!document.getElementById("majorOnlyCheck")?.checked
  };
}


// ==============================
// FireWatchCZ Web v2.2 – Významné události / stupeň poplachu
// ==============================



function isImportantCarryoverEvent(it) {
  return FireWatchData.isActive(it) && (Number(it.alarm_level || 0) >= 2 || !!it.is_major_event);
}

function carryoverBadgeHtml(it) {
  if (!isImportantCarryoverEvent(it)) return "";
  const days = Number(it.carryover_days || 0);
  if (!it.is_carryover_active && days <= 0) return "";
  const text = days > 1 ? `aktivní už ${days} dny` : "aktivní od včera";
  return `<span class="carryoverBadge">⏳ ${escapeHtml(text)}</span>`;
}

function liveDurationForEvent(it) {return FireWatchData.duration(it);}

const alarmDisplayShort = Object.freeze(["", "I. stupeň", "II. stupeň", "III. stupeň", "Zvláštní stupeň"]);
function alarmNumber(it) {
  const level=Number(it?.alarm_level || it?.alarmLevel || 0);
  return Number.isInteger(level)&&level>=1&&level<=4?level:0;
}
function missingAlarmDisplayText(it) {
  if(it?.source_kind==="plzen_public_map")return "Stupeň nepotvrzen";
  return it?.is_jpo_event===false ? "Nevztahuje se" : `${alarmDisplayShort[1]} (výchozí)`;
}
function alarmLevelBadge(it, view = "current") {
  const peak = alarmNumber(it);
  const peakText = it?.alarm_level_text || it?.alarmLevelText || "";
  const confirmed = Number(it?.editorial_alarm?.level);
  const validConfirmed = Number.isInteger(confirmed) && confirmed >= 1 && confirmed <= 4;
  const grade = ["", "I.", "II.", "III.", "zvláštní / IV."][peak] || String(peak);
  const showConfirmed = view === "current" && validConfirmed && (!peak || confirmed < peak);
  const level = showConfirmed ? confirmed : peak;
  if (!level && view === "current") {
    const applies = it?.is_jpo_event !== false;
    const cls = applies ? "alarmBadge alarm-low" : "hint";
    const hint = it?.source_kind==="plzen_public_map" ? ' title="Mapa HZS stupeň poplachu neuvádí"' : applies ? ' title="Výchozí zobrazení; zdroj stupeň poplachu neuvádí"' : "";
    return `<span class="${cls}"${hint}>${escapeHtml(missingAlarmDisplayText(it))}</span>`;
  }
  if (!level && !it?.is_major_event) return "";
  const fallbackLabel = alarmDisplayShort[level];
  const label = showConfirmed
    ? (it.editorial_alarm.label || fallbackLabel) + (peak > confirmed ? ` · nejvýše ${grade}` : "")
    : (view === "peak" && peak ? "Nejvyšší: " : "") + (peakText || (level ? fallbackLabel || `${level}. stupeň poplachu` : "významná událost"));
  const cls = level >= 4 ? "alarm-special" : level >= 3 ? "alarm-major" : level >= 2 ? "alarm-medium" : "alarm-low";
  const hint = showConfirmed ? ' title="Poslední potvrzený stupeň podle HZS"' : "";
  return `<span class="alarmBadge ${cls}"${hint}>${level >= 3 ? "🚨" : "⚠️"} ${escapeHtml(label)}</span>`;
}


function majorReasonText(it) {
  return it?.major_reason || it?.majorReason || "";
}

function statusLabelForEvent(it) {
  if (it?.activity_stale) return "Stav neověřen – zdroj bez aktualizace";
  if (FireWatchData.stateUnconfirmed(it)) return "stav nepotvrzen";
  if (it?.closure_inferred) return "pravděpodobně ukončeno";
  if (it?.manual_status_override === "active") return "ručně nastaveno: probíhá zásah";
  if (it?.manual_status_override === "completed") return "ručně nastaveno: ukončená";
  if (FireWatchData.pardubickyOnScene(it)) return "SaP na místě";
  if (it?.status_source === "explicit_open" || it?.statusSource === "explicit_open") return "probíhá zásah";
  if (it?.status_source === "explicit_closed" || it?.statusSource === "explicit_closed") return "ukončená";
  if (it?.status_source === "source_estimated_open") return "pravděpodobně probíhá";
  if (it?.status_source === "source_estimated_closed") return "pravděpodobně ukončeno";
  if (it?.status_source === "source_estimated_unknown") return "stav neupřesněn";
  return it?.is_closed ? "ukončená" : "aktivní";
}

function isMajorEventItem(it) {
  return !!it?.is_major_event || Number(it?.alarm_level || 0) >= 3;
}


function bindMajorManualButtons() {
  document.querySelectorAll(".majorManualEditBtn").forEach((btn) => {
    btn.addEventListener("click", () => openManualEventEditor(btn.getAttribute("data-event-id")));
  });
  syncAdminVisibility?.();
}

function renderMajorEvents(items = []) {
  const summary = document.getElementById("majorEventsSummary");
  const list = document.getElementById("majorEventsList");
  if (!summary || !list) return;

  const { region, rows } = eventRegionView(items);
  updateEventRegionPickers(region);
  const major = rows.filter(isMajorEventItem);
  const level3 = rows.filter(x => Number(x.alarm_level || 0) === 3).length;
  const level4 = rows.filter(x => Number(x.alarm_level || 0) >= 4).length;
  const activeMajor = major.filter(x => FireWatchData.isActive(x)).length;
  const alert = document.getElementById("fwMajor");
  if (alert) {
    const current = major.find(it => it.id && FireWatchData.isActive(it));
    alert.hidden = !current;
    alert.dataset.eventId = current ? String(current.id) : "";
    alert.querySelector("span").textContent = current
      ? [current.title || current.city_text, current.editorial_alarm?.label || current.alarm_level_text].filter(Boolean).join(" · ")
      : "";
  }

  summary.innerHTML = `
    <div class="majorKpi"><span>Významné</span><b>${major.length}</b></div>
    <div class="majorKpi alarm-major"><span>Nejvyšší: III.</span><b>${level3}</b></div>
    <div class="majorKpi alarm-special"><span>Nejvyšší: zvláštní / IV.</span><b>${level4}</b></div>
    <div class="majorKpi"><span>Aktivní významné</span><b>${activeMajor}</b></div>
  `;

  if (!major.length) {
    list.innerHTML = `<div class="muted">${regionAwaitingFirstEsp(region) && !rows.length ? "Čeká na první přenos z ESP." : "V tomto kraji nejsou při zvolených filtrech žádné významné události."}</div>`;
    return;
  }

  list.innerHTML = major.slice(0, 8).map(it => {
    const meta = typeMeta(it.event_type);
    return `
      <div class="majorEventItem ${Number(it.alarm_level || 0) >= 4 ? "alarm-special" : "alarm-major"}">
        <div>
          <b>${meta.emoji} ${escapeHtml(it.title || "")}</b>
          <span>${escapeHtml(it.city_text || it.place_text || "")} • ${statusEmoji(it)} ${escapeHtml(statusLabelForEvent(it))} ${carryoverBadgeHtml(it)}</span>
          <small>${escapeHtml(majorReasonText(it) || "významná událost")}</small>
        </div>
        <div>${alarmLevelBadge(it, "peak")} <button type="button" class="btn miniBtn adminOnly majorManualEditBtn" data-event-id="${escapeHtml(it.id || "")}">Edit</button></div>
      </div>
    `;
  }).join("");
  bindMajorManualButtons();
}




function bindInlineTableEditButtons() {
  document.querySelectorAll(".tableManualEditBtn").forEach((btn) => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const id = btn.getAttribute("data-event-id");
      if (id) openManualEventEditor(id);
    });
  });
}




function eventDetailButtonHtml(it) {
  const id = escapeHtml(it?.id || "");
  if (!id) return "";
  return `<button type="button" class="linkBtn eventDetailBtn" data-event-id="${id}">detail</button>`;
}

function detailDateText(value) {
  if (!value) return "—";
  try { return formatDate(value); } catch { return String(value); }
}

function eventDetailLine(label, value, tooltip = "") {
  return `<div class="eventDetailLine"${tooltip?` title="${escapeHtml(tooltip)}"`:''}><span>${escapeHtml(label)}</span><b>${escapeHtml(value || "—")}</b></div>`;
}

function sourceLabel(it) {
  return mapCoverageById.get(it?.source)?.label || it?.event_region || it?.region || "Středočeský kraj";
}
function sourceBadgeHtml(it) { return `<span class="sourceBadge source-${escapeHtml(it?.source || 'stredocesky')}">${escapeHtml(sourceLabel(it))}</span>`; }

function tableEditButtonHtml(it) {
  if (!isCurrentUserAdmin || !isCurrentUserAdmin()) return "";
  const id = escapeHtml(it?.id || "");
  if (!id) return "";
  return `<button type="button" class="btn miniBtn tableManualEditBtn" data-event-id="${id}">Upravit</button>`;
}


function durationBadgeHtml(it) {
  // Původ délky (RSS / sledováno / odhad) je interní informace.
  // Nezobrazuje se ve veřejném přehledu ani běžně adminovi.
  return "";
}


function compactTitleForMobile(title = "", city = "") {
  const raw = String(title || "").trim();
  const c = String(city || "").trim();
  if (!raw) return "Událost";
  if (c && raw.toLowerCase().endsWith((" - " + c).toLowerCase())) {
    return raw.slice(0, Math.max(0, raw.length - c.length - 3)).trim() || raw;
  }
  return raw;
}

function dashboardIcon(name) {
  return `<svg class="fwIcon" aria-hidden="true"><use href="/interface-icons.svg#${name}"/></svg>`;
}

const incidentIcons = new Map([
    ["fire","Flame"],["traffic","CarFront"],["road","CarFront"],["tech","Wrench"],
    ["technical","Wrench"],["rescue","HeartPulse"],["hazmat","TriangleAlert"],
    ["false_alarm","BellOff"],["hzs","Siren"],["water","Droplets"],
    ["electricity","Zap"],["transport","TrainFront"],["crisis_other","TriangleAlert"]
  ]);
function incidentIcon(it) {
  const name = incidentIcons.get(it.event_type) || "CircleHelp";
  return `<span class="fwIncidentIcon fw${name}">${dashboardIcon(name)}</span>`;
}

function eventMobileCardHtml(it) {
  const meta = typeMeta(it.event_type);
  const timeValue = it.source_updated_at || it.pub_date || it.start_time_iso || it.created_at || "";
  const city = it.city_text || it.place_text || "";
  const title = compactTitleForMobile(it.title || "", city);
  const statusText = typeof statusLabelForEvent === "function"
    ? statusLabelForEvent(it)
    : (it.is_closed ? "ukončená" : "aktivní");
  const alarmHtml = typeof alarmLevelBadge === "function" ? (alarmLevelBadge(it) || "") : "";
  const carryHtml = typeof carryoverBadgeHtml === "function" ? (carryoverBadgeHtml(it) || "") : "";
  const majorClass = typeof isMajorEventItem === "function" && isMajorEventItem(it) ? " isMajor" : "";
  const stateClass = FireWatchData.stateUnconfirmed(it) ? "" : it.is_closed ? " isClosed" : " isOpen";

  return `
    <article class="eventMobileCard${majorClass}${stateClass}">
      <div class="eventMobileTop">
        <span class="eventMobileType" title="${escapeHtml(meta.label || it.event_type || "")}">${incidentIcon(it)}</span>
        <div class="eventMobileTitleBlock">
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(city || "Místo neurčeno")} ${sourceBadgeHtml(it)}</p>
        </div>
        <span class="eventMobileState">${statusEmoji(it)} ${escapeHtml(statusText)}</span>
      </div>
      <div class="eventMobileMeta">
        <span title="${escapeHtml(it.time_label || "Čas události")}">${dashboardIcon("Clock")} ${escapeHtml(formatDate(timeValue))}</span>
        ${it.source === "stredocesky" ? `<span>${durationHtml(it)}</span>` : ""}
      </div>
      <div class="eventMobileBadges">
        ${alarmHtml || ""}
        ${carryHtml || ""}
      </div>
      <div class="eventMobileActions">
        ${eventDetailButtonHtml(it)}
        ${tableEditButtonHtml(it)}
      </div>
    </article>
  `;
}

function renderMobileEventCards(items, waitingForSource=false) {
  const box = document.getElementById("eventsMobileList");
  if (!box) return;
  const safeItems = Array.isArray(items) ? items : [];
  if (!safeItems.length) {
    box.innerHTML = `<div class="emptyMobileEvents">${waitingForSource ? "Čeká na první přenos z ESP." : "Žádné události pro aktuální filtr."}</div>`;
    return;
  }
  box.innerHTML = safeItems.map(eventMobileCardHtml).join("");
}

const DEFAULT_EVENT_LIST_REGION = "stredocesky";

function eventRegionView(items) {
  const selected = document.getElementById("sourceSelect")?.value;
  const matchingRegion = activeDistrictFilter
    ? items.find(row=>mapCoverageById.has(row?.source))?.source
    : null;
  const region = selected && selected !== "all" ? selected : matchingRegion || DEFAULT_EVENT_LIST_REGION;
  return { region, rows: FireWatchData.eventsForRegion(items, region) };
}

function updateEventRegionPickers(region) {
  document.querySelectorAll("[data-event-region]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.eventRegion === region));
  });
  document.querySelectorAll("[data-event-region-label]").forEach(element => {
    element.textContent = filterRegionLabel(region);
  });
}

let eventRegionReloadPending = false;
function wireEventRegionPickers() {
  updateEventRegionPickers(eventRegionView([]).region);
  document.querySelectorAll(".eventRegionButtons").forEach(group => group.addEventListener("click", event => {
    const button=event.target?.closest?.("[data-event-region]");
    if (!button || !group.contains(button)) return;
    const source = document.getElementById("sourceSelect");
    const region = button.dataset.eventRegion;
    if (!source || !Array.from(source.options).some(option => option.value === region)) return;
    if (source.value === region) return;
    source.value = region;
    source.dispatchEvent(new Event("change"));
    renderTable([]);
    renderMajorEvents([]);
    const info = document.getElementById("eventsTableCountInfo");
    if (info) info.textContent = "Načítám výjezdy pro vybraný kraj…";
    if (inFlight) eventRegionReloadPending = true;
    else loadAll();
  }));
}

function renderTable(items) {
  const tbody = document.getElementById("eventsTbody");
  if (!tbody) return;

  tbody.innerHTML = "";

  const { region, rows } = eventRegionView(items);
  updateEventRegionPickers(region);
  const card = document.getElementById("eventsTableCard");
  if (card) card.dataset.region = region;
  for (const button of document.querySelectorAll("#fwRegions [data-event-region]")) {
    const key = button.dataset.eventRegion;
    if (latestEventsSource === "all" || latestEventsSource === key) {
      button.dataset.count = String(FireWatchData.eventsForRegion(items, key).length);
    } else delete button.dataset.count;
  }
  const safeItems = FireWatchData.sortEvents(rows,document.getElementById('eventsSortSelect')?.value).slice(0,getEventsTableLimit());
  const waitingForSource=!rows.length && regionAwaitingFirstEsp(region);
  renderMobileEventCards(safeItems,waitingForSource);

  if (!safeItems.length) tbody.innerHTML=`<tr><td colspan="9"><div class="emptyState">${waitingForSource ? "Čeká na první přenos z ESP." : "Pro vybrané období nebyly nalezeny žádné události."}</div></td></tr>`;

  for (const it of safeItems) {
    const meta = typeMeta(it.event_type);
    const tr = document.createElement("tr");
    if (!FireWatchData.stateUnconfirmed(it)) tr.classList.add(it.is_closed ? "eventClosed" : "eventOpen");
    tr.dataset.eventId = String(it.id);

    if (typeof isMajorEventItem === "function" && isMajorEventItem(it)) {
      tr.classList.add("majorEventRow");
    }

    const timeValue = it.source_updated_at || it.pub_date || it.start_time_iso || it.created_at || "";
    const title = it.title || "";
    const city = it.city_text || it.place_text || "";
    const statusText = typeof statusLabelForEvent === "function"
      ? statusLabelForEvent(it)
      : (it.is_closed ? "ukončená" : "aktivní");

    const alarmHtml = typeof alarmLevelBadge === "function" ? (alarmLevelBadge(it) || "") : "";
    const carryHtml = typeof carryoverBadgeHtml === "function" ? (carryoverBadgeHtml(it) || "") : "";

    tr.innerHTML = `
      <td class="fwTime">${escapeHtml(formatDate(timeValue))}</td>
      <td class="fwKind" title="${escapeHtml(meta.label || it.event_type || "")}">${incidentIcon(it)}</td>
      <td class="fwName"><b>${escapeHtml(compactTitleForMobile(title, city))}</b> ${sourceBadgeHtml(it)}</td>
      <td class="fwCity"><b>${escapeHtml(city || "Místo neurčeno")}</b>${it.district_text ? `<small>okr. ${escapeHtml(it.district_text)}</small>` : ""}</td>
      <td><span class="fwState">${statusEmoji(it)} ${escapeHtml(statusText)}</span> ${carryHtml}</td>
      <td>${alarmHtml}</td>
      <td class="fwDuration">${durationHtml(it)}</td>
      <td>${eventDetailButtonHtml(it)}</td>
      <td class="adminOnly">${tableEditButtonHtml(it)}</td>
    `;

    tbody.appendChild(tr);
  }

  const info = document.getElementById("eventsTableCountInfo");
  if (info) {
    const total = latestEventsSource === region && items === latestItemsSnapshot
      ? Number(latestEventsTotalMatching || rows.length) : rows.length;
    const shown = safeItems.length;
    info.textContent = waitingForSource ? "Zdroj zatím nepotvrdil žádný přenos." : total > shown
      ? `Zobrazeno ${shown} z ${total} událostí podle aktuálních filtrů.`
      : `Zobrazeno ${shown} událostí podle aktuálních filtrů.`;
  }

  bindInlineTableEditButtons();
  syncAdminVisibility?.();
}
function makeEventIcon(eventType, it = null) {
  const meta = typeMeta(eventType);
  return L.divIcon({
    className: `fw-emoji-wrap ${meta.cls} ${it?.source === 'praha' ? 'fw-source-praha' : it?.source === 'pardubicky' ? 'fw-source-pardubicky' : 'fw-source-stredocesky'} ${isMajorEventItem(it) ? "fw-major-marker" : ""}`,
    html: `<div class="fw-emoji">${isMajorEventItem(it) ? "🚨" : meta.emoji}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12]
  });
}

let latestSourceStatus=null;
let mapHasFitted=false;
let mapEventPoints=[];
let mapEventsById=new Map();
let mapIncidentsPageSize=40;
const MAP_INCIDENTS_STEP=40;
let mapIncidentsCurrentItems=[];
let mapFocusedEventId=null;
let mapAppliedQuery=null;

function mapSelectedDay(filters, today) {
  if (filters.day === "today") return today;
  if (filters.day === "yesterday") return FireWatchData.calendarDayOffset(today, -1);
  if (filters.day === "custom" && filters.from === filters.to) return filters.from;
  return "";
}

async function loadMapRegionOptions() {
  const sources=document.getElementById("sourceSelect");
  const mapSources=document.getElementById("mapRegionFilter");
  if (!sources || !mapSources) return;
  const knownOption=()=>sources.value;
  const intended=knownOption();
  const urlSource=new URLSearchParams(location.search).get("source");
  const unrecognized=urlSource && !mapCoverageById.has(urlSource) ? urlSource : "";
  try {
    const response=await fetch("/api/regions",{cache:"no-store",signal:AbortSignal.timeout(2500)});
    if (!response.ok) return;
    const payload=await response.json();
    if (!payload.ok || !Array.isArray(payload.regions)) return;
    for (const source of payload.regions) {
      if (!source || !/^[a-z0-9][a-z0-9_-]{0,48}$/.test(source.id) || typeof source.label!=="string" || !source.label.trim()) continue;
      const label=source.label.trim().slice(0,100);
      const coverage=["dispatch","selected","closed","manual"].includes(source.coverage) ? source.coverage : "selected";
      const success=source.last_success_at==null ? source.last_success_at : Date.parse(source.last_success_at);
      mapCoverageById.set(source.id,{id:source.id,label,coverage,fallback:source.source_mode==="temporary_public_map",lastSuccessAt:Number.isFinite(success)?success:success===null?null:undefined});
      if (!Array.from(sources.options).some(option=>option.value===source.id)) {
        sources.add(new Option(label, source.id));
        mapSources.add(new Option(label, source.id));
        for (const group of document.querySelectorAll(".eventRegionButtons")) {
          const btn=document.createElement("button");
          btn.type="button";btn.className="btn";btn.dataset.eventRegion=source.id;btn.textContent=label;
          btn.setAttribute("aria-pressed","false");
          group.appendChild(btn);
        }
        registerMapRegionLayer(source.id,label);
      }
    }
    if (unrecognized && knownOption()===intended && mapCoverageById.has(unrecognized)) sources.value=unrecognized;
    updateEventRegionPickers(eventRegionView([]).region);
    const coverage=document.querySelector(".coverageLine");
    if (coverage) coverage.replaceChildren(...Array.from(sources.options)
      .filter(option=>option.value!=="all")
      .map(option=>{const span=document.createElement("span");span.textContent=option.textContent;return span;}));
    updateMapWorkbenchControls();
    renderHzsStations();
  } catch {
    // Older servers and temporarily unavailable sources keep the three known options.
  }
}

function regionAwaitingFirstEsp(id) {
  const coverage=mapCoverageById.get(id);
  return coverage?.coverage!=="manual" && coverage?.lastSuccessAt===null;
}

function mapCoverageText(id) {
  if (id==="all") return "Pokrytí se liší podle kraje. V Praze zobrazujeme jen vybrané veřejné události.";
  const source=mapCoverageById.get(id);
  if (!source) return "";
  const parts=[];
  if (source.coverage==="manual") parts.push("Jen ručně ověřené zásahy, bez automatického zdroje.");
  if (source.fallback) parts.push("Dočasný zdroj: veřejná mapa HZS. Stav a stupeň poplachu nepotvrzeny.");
  else if (source.coverage==="selected") parts.push("Vybrané veřejné události, ne úplný seznam výjezdů HZS.");
  if (source.coverage==="closed") parts.push("Zdroj zveřejňuje jen ukončené zásahy.");
  if (regionAwaitingFirstEsp(id)) parts.push("Čeká na první přenos z ESP.");
  else if (Number.isFinite(source.lastSuccessAt)) parts.push(`Poslední ${source.fallback?"příjem z mapy":"přenos z ESP"}: ${formatDate(source.lastSuccessAt)}.`);
  return parts.length ? `${source.label}: ${parts.join(" ")}` : "";
}

function updateMapWorkbenchControls(filters=getFiltersFromUi()) {
  const picker=document.getElementById("mapDayPicker");
  if (!picker) return;
  const today=eventLocalDateKey(Date.now());
  const selectedDay=mapSelectedDay(filters, today);
  picker.value=selectedDay;
  picker.max=today;
  const next=document.getElementById("mapDayNext");
  if (next) next.disabled=!selectedDay || selectedDay>=today;
  document.getElementById("mapDayLive")?.setAttribute("aria-pressed",String(filters.day==="today"));
  const coverage=document.getElementById("mapCoverageNote");
  if (coverage) {
    coverage.textContent=mapCoverageText(filters.source);
    coverage.hidden=!coverage.textContent;
  }
  for (const [id, key] of [["mapTypeFilter","type"],["mapRegionFilter","source"],["mapStatusFilter","status"]]) {
    const control=document.getElementById(id);
    if (control) control.value=filters[key];
  }
}

function updateMapFocusedIncidentRow() {
  const rows=document.getElementById("mapIncidentsList")?.querySelectorAll("[data-map-focus-id]") || [];
  for (const row of rows) {
    const selected=row.dataset.mapFocusId===mapFocusedEventId;
    row.setAttribute("aria-pressed",String(selected));
    row.closest("li")?.classList.toggle("mapIncidentSelected",selected);
  }
}

function renderMapIncidents(items=mapIncidentsCurrentItems, options={}) {
  const list=document.getElementById("mapIncidentsList");
  const count=document.getElementById("mapIncidentsCount");
  const more=document.getElementById("mapMoreIncidents");
  if (!list || !count || !more) return;
  const byTime=FireWatchData.sortEvents(items, "active");
  const currentSource=getFiltersFromUi().source;
  const grouped=currentSource==="all";
  const groups=new Map();
  for (const item of byTime) {
    const key=sourceLabel(item);
    const group=groups.get(key) || [];
    group.push(item);
    groups.set(key,group);
  }
  const rows=grouped ? [...groups.values()].flat() : byTime;
  const shown=rows.slice(0,mapIncidentsPageSize);
  const old=list.scrollTop;
  const activeElement=document.activeElement;
  const focusedRow=activeElement?.closest?.(".mapIncident");
  const previousId=focusedRow?.dataset.incidentId;
  const previousControl=activeElement?.classList.contains("mapIncidentDetail") ? ".mapIncidentDetail" : "[data-map-focus-id]";
  let previousGroup=null;
  const html=shown.map(it=>{
    const id=escapeHtml(String(it.id));
    const meta=typeMeta(it.event_type);
    const title=escapeHtml(it.title || meta.label || "Událost");
    const place=escapeHtml(it.geo_municipality || it.city_text || it.place_text || sourceLabel(it));
    const position=mapEventsById.has(String(it.id));
    const status=escapeHtml(statusLabelForEvent(it));
    const fmtDate=formatDate(it.source_updated_at || it.start_time_iso || it.pub_date);
    const region=sourceLabel(it);
    const groupHeading=grouped && region!==previousGroup ? `<li class="mapIncidentGroup">${escapeHtml(region)}</li>` : "";
    previousGroup=region;
    return `${groupHeading}<li class="mapIncident ${!it.is_closed && FireWatchData.isActive(it) ? "mapIncidentActive" : ""}" data-incident-id="${id}">
      <div class="mapIncidentBody"><span class="mapIncidentIcon" aria-hidden="true">${escapeHtml(meta.emoji)}</span><div>
        ${position ? `<button type="button" class="mapIncidentTitle" aria-pressed="false" aria-label="Ukázat na mapě: ${title}" data-map-focus-id="${id}">${title}</button>`
         : `<b class="mapIncidentTitle">${title}</b>`}
        <small>${place} · ${status}${position ? (FireWatchData.mapLocationKind?.(it)==="exact" ? " · přesná poloha" : " · přibližná poloha") : " · bez zobrazené polohy"}</small>
        <small>${escapeHtml(fmtDate)}</small>
        ${typeof alarmLevelBadge === "function" ? alarmLevelBadge(it) : ""}
      </div></div>
      <button type="button" class="btn eventDetailBtn mapIncidentDetail" data-event-id="${id}" aria-label="Detail: ${title}">Detail</button>
    </li>`;
  }).join("");
  const waiting=regionAwaitingFirstEsp(currentSource) && !shown.length;
  const empty=`<li class="muted mapIncidentsEmpty">${waiting?"Čeká na první přenos z ESP.":"Pro tento výběr nejsou k dispozici žádné výjezdy."}</li>`;
  list.innerHTML=html || empty;
  list.scrollTop=old;
  const focusId=options.append ? shown[options.previousSize||0]?.id : previousId;
  if (focusId!=null) {
    const row=[...list.children].find(el=>el.dataset.incidentId===String(focusId));
    const target=options.append
      ? (row?.querySelector("[data-map-focus-id]") || row?.querySelector(".mapIncidentDetail"))
      : row?.querySelector(previousControl);
    target?.focus({preventScroll:!options.append});
  }
  count.textContent=waiting ? "—" : rows.length>shown.length ? `${shown.length} z ${rows.length}` : String(rows.length);
  more.hidden=shown.length>=rows.length;
  updateMapFocusedIncidentRow();
}

function wireMapWorkbench() {
  const picker=document.getElementById("mapDayPicker");
  if (!picker) return;
  const filterPairs=[["mapTypeFilter","typeSelect"],["mapRegionFilter","sourceSelect"],["mapStatusFilter","statusSelect"]];
  const applyAndReload=()=>{
    updateMapWorkbenchControls();
    toggleCustomDateFields();
    renderActiveFilterChips();
    renderHzsStations();
    mapFocusedEventId=null;
    const summary=document.getElementById("mapDataSummary");
    if (summary) summary.textContent="Načítám nový výběr…";
    document.getElementById("mapCard")?.setAttribute("aria-busy","true");
    if (inFlight) eventRegionReloadPending=true;
    else loadAll();
  };
  const setDay=(selected)=>{
    const today=eventLocalDateKey(Date.now());
    if (!FireWatchData.calendarDayOffset(selected,0) || selected>today) {updateMapWorkbenchControls();return;}
    document.getElementById("daySelect").value="custom";
    document.getElementById("filterFrom").value=selected;
    document.getElementById("filterTo").value=selected;
    applyAndReload();
  };
  for (const [id,sharedId] of filterPairs) {
    const control=document.getElementById(id);
    const shared=document.getElementById(sharedId);
    if (!control || !shared) continue;
    control.replaceChildren(...Array.from(shared.options,o=>o.cloneNode(true)));
    if (id==="mapTypeFilter") control.options[0].textContent="Všechny typy";
    if (id==="mapRegionFilter") control.options[0].textContent="Všechny kraje";
    if (id==="mapStatusFilter") control.options[0].textContent="Všechny stavy";
    control.addEventListener("change",()=>{shared.value=control.value;applyAndReload();});
  }
  document.getElementById("mapBackBtn")?.addEventListener("click",()=>{
    if (mapPickCancelAction) {mapPickCancelAction();return;}
    setWorkspaceView(mapBackWorkspace,{focus:true});
  });
  document.getElementById("mapLocateBtn")?.addEventListener("click",event=>{
    const button=event.currentTarget;
    const note=document.getElementById("mapPositionNote");
    const tell=message=>{if(note){note.textContent=message;note.hidden=!message;}};
    if (!mapActive || !navigator.geolocation) {tell("Poloha není v tomto prohlížeči dostupná.");return;}
    const generation=mapViewportGeneration;
    button.disabled=true;
    tell("Čekám na polohu…");
    const finish=message=>{
      button.disabled=false;
      if(generation!==mapViewportGeneration || !mapActive) {tell("");return false;}
      tell(message);
      return true;
    };
    navigator.geolocation.getCurrentPosition(position=>{
      const {latitude,longitude}=position.coords;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {finish("Polohu nelze určit.");return;}
      if (finish("Mapa vystředěna na vaši polohu.")) map.setView([latitude,longitude],Math.max(map.getZoom(),12));
    },()=>finish("Polohu se nepodařilo získat. Zkontrolujte oprávnění nebo vyberte kraj."),{timeout:10000,maximumAge:60000});
  });
  document.getElementById("mapPositionFilter")?.addEventListener("change",()=>{
    if(mapActive&&latestMapEventsQuery!==null)renderMap(latestItemsSnapshot,{query:latestMapEventsQuery});
  });
  picker.addEventListener("change",()=>setDay(picker.value));
  document.getElementById("mapDayPrevious")?.addEventListener("click",()=>setDay(FireWatchData.calendarDayOffset(picker.value || eventLocalDateKey(Date.now()),-1)));
  document.getElementById("mapDayNext")?.addEventListener("click",()=>setDay(FireWatchData.calendarDayOffset(picker.value,1)));
  document.getElementById("mapDayLive")?.addEventListener("click",()=>{
    document.getElementById("daySelect").value="today";
    applyAndReload();
  });
  document.getElementById("mapIncidentsList")?.addEventListener("click",event=>{
    const control=event.target?.closest?.("[data-map-focus-id]");
    if (!control) return;
    const entry=mapEventsById.get(control.dataset.mapFocusId);
    if (!entry || !map) return;
    const {marker,layer}=entry;
    if (!map.hasLayer(layer)) map.addLayer(layer);
    mapFocusedEventId=control.dataset.mapFocusId;
    const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (matchMedia("(max-width: 760px)").matches) document.getElementById("map")?.scrollIntoView?.({behavior:reduced?"instant":"smooth",block:"start"});
    map.setView(marker.getLatLng(),Math.max(map.getZoom(),11),{animate:!reduced});
    marker.openPopup();
    updateMapFocusedIncidentRow();
  });
  document.getElementById("mapMoreIncidents")?.addEventListener("click",()=>{
    const previousSize=mapIncidentsPageSize;
    mapIncidentsPageSize+=MAP_INCIDENTS_STEP;
    renderMapIncidents(mapIncidentsCurrentItems,{append:true,previousSize});
  });
  updateMapWorkbenchControls();
}

function fitEventMap() {if(!mapActive||!map)return;if(mapEventPoints.length)map.fitBounds(mapEventPoints,{padding:[32,32],maxZoom:12});else map.setView([49.8,15.3],7);}
function renderMap(items, {query}={}) {
  if(!markersLayer)return;
  const changed=mapAppliedQuery!==query;
  mapAppliedQuery=query;
  const card=document.getElementById("mapCard");
  card?.removeAttribute("aria-busy");
  if (changed) {
    mapFocusedEventId=null;
    mapIncidentsPageSize=MAP_INCIDENTS_STEP;
    const list=document.getElementById("mapIncidentsList");
    if (list) list.scrollTop=0;
  }
  const sourceLayers=typeof eventSourceLayers!=="undefined"&&Object.keys(eventSourceLayers||{}).length?eventSourceLayers:{stredocesky:markersLayer,praha:markersLayer,pardubicky:markersLayer};
  const distinctLayers=[...new Set(Object.values(sourceLayers))];
  let popupPoint=null,popupScroll=0;
  distinctLayers.forEach(layer=>layer.eachLayer(marker=>{
    if(!changed && marker.isPopupOpen?.()){
      const point=marker.getLatLng();popupPoint=point.lat+'|'+point.lng;
      popupScroll=marker.getPopup()?.getElement()?.querySelector('.fw-map-popup')?.scrollTop || 0;
    }
  }));
  distinctLayers.forEach(layer=>layer.clearLayers());mapEventPoints=[];mapEventsById=new Map();
  const normalized=FireWatchData.normalizeEvents(items),exactOnly=document.getElementById("mapPositionFilter")?.value==="exact";
  const locationFor=it=>FireWatchData.mapLocationKind?.(it) || (FireWatchData.hasCoords(it)?"approximate":"missing");
  const rows=normalized.filter(it=>!exactOnly||locationFor(it)==="exact").map(it=>locationFor(it)==="withheld" ?
    {...it,geo_reliable:false,geo_label:"Přesný bod nezobrazujeme kvůli soukromí."}:it);
  const exact=rows.filter(it=>locationFor(it)==="exact").length;
  let mapped=0;
  for(const group of FireWatchData.groupMapEvents(rows)){
    const it=group.find(FireWatchData.isActive)||group[0];mapped+=group.length;
    const icon=group.length>1?L.divIcon({className:'fw-shared-marker',html:'<span class="'+(group.some(FireWatchData.isActive)?'active':'closed')+'">'+group.length+'</span>',iconSize:[36,36]}):makeEventIcon(it.event_type,it);
    const marker=L.marker([it.lat,it.lon],{icon,zIndexOffset:1000,opacity:!group.some(FireWatchData.isActive)?0.8:1});
    const popup=group.map(ev=>'<article class="fw-map-event"><b>'+escapeHtml(ev.title)+'</b> <span class="sourceBadge source-'+escapeHtml(ev.source||'stredocesky')+'">'+escapeHtml(sourceLabel(ev))+'</span><br>'+escapeHtml(ev.geo_municipality||ev.city_text||ev.place_text||'')+(ev.district_text?' · '+escapeHtml(ev.district_text):'')+(ev.source_kind==='plzen_public_map'&&ev.city_text?' <small>· <a href="https://ags.cuzk.gov.cz/arcgis/rest/services/RUIAN/MapServer/12" target="_blank" rel="noopener noreferrer">ČÚZK / RÚIAN</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a></small>':'')+'<br><span class="fw-map-status '+(FireWatchData.isActive(ev)?'active':'closed')+'">'+escapeHtml(statusLabelForEvent(ev))+'</span><br>'+(typeof alarmLevelBadge==='function'&&alarmLevelBadge(ev)?alarmLevelBadge(ev)+'<br>':'')+escapeHtml(ev.time_label||'Čas události')+': '+escapeHtml(formatDate(ev.source_updated_at||ev.pub_date))+'<br>Začátek: '+escapeHtml(formatDate(ev.start_time_iso))+'<br>Délka: <span title="'+escapeHtml(FireWatchData.durationInfo(ev).tooltip)+'">'+escapeHtml(FireWatchData.durationText(ev))+'</span>'+(ev.is_closed && !ev.closure_inferred && ev.end_time_iso?'<br>Konec: '+escapeHtml(formatDate(ev.end_time_iso)):'')+'<br><strong class="fw-map-precision">'+escapeHtml(ev.geo_label||'Přibližná poloha')+'</strong><br><button type="button" class="eventDetailBtn" data-event-id="'+escapeHtml(ev.id)+'">Detail události</button></article>').join('');
    marker.bindPopup('<div class="fw-map-popup">'+(group.length>1?'<p>'+group.length+' událostí na stejném místě</p>':'')+popup+'</div>',{maxWidth:340,keepInView:true,autoPanPadding:[16,16]});
    const layer=sourceLayers[it.source] || sourceLayers.stredocesky;
    marker.addTo(layer);mapEventPoints.push([it.lat,it.lon]);
    for (const event of group) mapEventsById.set(String(event.id),{marker,layer});
    if(popupPoint===it.lat+'|'+it.lon){
      marker.openPopup();
      const popup=marker.getPopup()?.getElement()?.querySelector('.fw-map-popup');if(popup)popup.scrollTop=popupScroll;
    }
  }
  const summary=document.getElementById('mapDataSummary');if(summary) summary.textContent=(!rows.length && regionAwaitingFirstEsp(getFiltersFromUi().source))
    ? "Čeká na první přenos z ESP." : mapped+' na mapě · '+exact+' přesných · '+(mapped-exact)+' přibližných · '+(rows.length-mapped)+' bez zobrazené polohy';
  if ((!mapHasFitted || changed) && mapEventPoints.length && globalThis.FireWatchRoadMap?.mode()!=="traffic") {fitEventMap();mapHasFitted=true;}
  mapIncidentsCurrentItems=rows;
  renderMapIncidents(rows);
  updateMapWorkbenchControls();
}

function safeInvalidateMap() {
  if (!mapActive || !map) return;
  try { map.invalidateSize({pan:false}); } catch { /* ignore */ }
}

function renderCompactStats(summary) {
  const count=document.getElementById("compactStatsCount"), time=document.getElementById("compactStatsLastTime");
  const category=document.getElementById("compactStatsCategory"), countInCategory=document.getElementById("compactStatsCategoryCount");
  const last=document.getElementById("compactStatsLastLink");
  if(!count || !time || !category || !countInCategory || !last)return;
  const valid=Number.isSafeInteger(summary?.recorded_count)&&summary.recorded_count>=0;
  count.textContent=valid ? summary.recorded_count.toLocaleString("cs-CZ") : "—";
  const timestamp=summary?.last_event_at;
  const hasTime=valid&&summary.recorded_count>0&&typeof timestamp==="string"&&Number.isFinite(Date.parse(timestamp));
  time.textContent=hasTime?formatDate(timestamp):"—";
  if(hasTime)time.dateTime=timestamp;else time.removeAttribute("datetime");
  const id=typeof summary?.last_event_id==="string"&&summary.last_event_id.length<=512?summary.last_event_id:"";
  last.hidden=!id||!hasTime;
  last.dataset.eventId=last.hidden?"":id;
  last.textContent=last.hidden?"":String(summary.last_event_title||"Detail události").slice(0,200);
  const top=summary?.most_common_category;
  const hasCategory=valid&&summary.recorded_count>0&&typeof top?.label==="string"&&Number.isSafeInteger(top.count)&&top.count>0;
  category.textContent=hasCategory?top.label:"—";
  countInCategory.textContent=hasCategory?`${top.count.toLocaleString("cs-CZ")} z ${summary.recorded_count.toLocaleString("cs-CZ")}`:"";
  const status=document.getElementById("compactStatsStatus");
  if(status)status.textContent=!valid?"Souhrn zatím není k dispozici.":summary.recorded_count===0?"V tomto výběru nejsou zaznamenané události.":"";
}

function renderChart(byDay) {
  const ctx = document.getElementById("chartByDay");
  if (!ctx) return;

  const labels = (byDay || []).map(x => x.day);
  const data = (byDay || []).map(x => x.count);

  if (chart) {
    chart.data.labels = labels;
    chart.data.datasets[0].data = data;
    chart.update();
    return;
  }

  chart = new Chart(ctx, {
    type: "bar",
    data: {
      labels,
      datasets: [{
        label: "Výjezdy",
        data
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: { ticks: { color: "#c8d2e3" } },
        y: { ticks: { color: "#c8d2e3" }, beginAtZero: true }
      }
    }
  });
}

function renderCounts(openCount, closedCount, categorySplit = null) {
  document.getElementById("openCount").textContent = String(openCount ?? "—");
  document.getElementById("closedCount").textContent = String(closedCount ?? "—");
  const split=document.getElementById('categorySplitInfo');if(split&&categorySplit)split.textContent=`JPO / HZS: ${Number(categorySplit.jpo_count||0)} · ostatní krizové události: ${Number(categorySplit.other_crisis_count||0)}`;
}

function renderTopCities(list) {
  const wrap = document.getElementById("topCities");
  wrap.innerHTML = "";
  if (!list.length) {
    wrap.innerHTML = '<div class="emptyState">Pro zvolené období nejsou žádná data.</div>';
    return;
  }
  for (const it of list) {
    const div = document.createElement("div");
    div.className = "listItem";
    div.innerHTML = `<b>${escapeHtml(it.city)}</b><span>${escapeHtml(it.count)}×</span>`;
    wrap.appendChild(div);
  }
}

function renderSelectedCityRanking(stats = latestStatsSnapshot) {
  const period = document.getElementById("cityRankPeriod")?.value || "month";
  const periods = stats?.topCitiesPeriods || {};
  const list = periods[period] || stats?.topCities || [];
  const selectedMonth = stats?.topCitiesReference?.month || document.getElementById("monthInput")?.value || "";
  const selectedYear = stats?.topCitiesReference?.year || (selectedMonth ? Number(selectedMonth.slice(0, 4)) : new Date().getFullYear());
  const hint = document.getElementById("cityRankPeriodHint");
  if (hint) {
    hint.textContent = period === "last30"
      ? "Top 15 za posledních 30 kalendářních dní"
      : period === "year"
        ? `Top 15 za rok ${selectedYear}`
        : selectedMonth
          ? `Top 15 za měsíc ${selectedMonth}`
          : "Top 15 od začátku aktuálního měsíce";
  }
  renderTopCities(list);
}

function renderLongest(list) {
  const wrap = document.getElementById("longestList");
  wrap.innerHTML = "";
  for (const it of list) {
    const div = document.createElement("div");
    div.className = "listItem";
    div.innerHTML = `<b>${escapeHtml(it.city || it.place_text || "")}</b><span>${escapeHtml(formatDuration(it.duration_min))}</span>`;
    wrap.appendChild(div);
  }
}

// ==============================
// SIMULACE VÝJEZDU HZS (ETA)
// ==============================

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const aa = s1 * s1 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * s2 * s2;
  return 2 * R * Math.atan2(Math.sqrt(aa), Math.sqrt(1 - aa));
}

async function osrmRoute(from, to) {
  const url = `${OSRM_BASE}/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&alternatives=false&steps=false`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("OSRM failed");
  const j = await res.json();
  const r = j?.routes?.[0];
  if (!r) throw new Error("No route");
  const coords = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  return { coords, duration_s: r.duration, distance_m: r.distance };
}

function eventRegionForStationLookup(event) {
  if (event?.event_region) return event.event_region;
  if (event?.region) return event.region;
  if (event?.source === "praha") return "Hlavní město Praha";
  if (event?.source === "pardubicky") return "Pardubický kraj";
  return event?.source === "stredocesky" ? STREDOCESKY_REGION : null;
}

function pickStationsWithin20km(eventLat, eventLon, event = null) {
  const out = [];
  const eventRegion = eventRegionForStationLookup(event);
  if (!eventRegion) return out;
  for (const s of hzsStations) {
    if (s.region !== eventRegion) continue;
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const km = haversineKm(eventLat, eventLon, s.lat, s.lon);
    if (km <= MAX_STATION_AIR_KM) out.push({ station: s, km });
  }
  out.sort((a, b) => a.km - b.km);
  return out;
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function pickAnimMsFromEta(eta_s) {
  // ETA reálně, animace zrychleně: (eta / speedup) ohraničená min/max
  const ms = (eta_s * 1000) / ANIM_SPEEDUP;
  return clamp(ms, ANIM_MIN_MS, ANIM_MAX_MS);
}

function makeVehicleIcon() {
  return L.divIcon({
    className: "fw-emoji-wrap",
    html: `<div class="fw-emoji" title="Simulované vozidlo">🚒</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12]
  });
}


// --- Simulation helpers: more realistic movement (slow down on curves) ---
function haversineMeters(a, b) {
  const R = 6371000;
  const toRad = (x) => (x * Math.PI) / 180;
  const lat1 = toRad(a[0]), lon1 = toRad(a[1]);
  const lat2 = toRad(b[0]), lon2 = toRad(b[1]);
  const dLat = lat2 - lat1;
  const dLon = lon2 - lon1;
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos(lat1) * Math.cos(lat2) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}


function bearingDeg(a, b) {
  // bearing from point a to b (degrees, 0 = north)
  const toRad = (x) => (x * Math.PI) / 180;
  const toDeg = (x) => (x * 180) / Math.PI;
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const dLon = toRad(b[1] - a[1]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const brng = Math.atan2(y, x);
  return (toDeg(brng) + 360) % 360;
}


function turnSeverity(prev, cur, next) {
  // returns 0..1 (0 = straight, 1 = sharp turn)
  try {
    const v1x = cur[1] - prev[1];
    const v1y = cur[0] - prev[0];
    const v2x = next[1] - cur[1];
    const v2y = next[0] - cur[0];

    const n1 = Math.hypot(v1x, v1y);
    const n2 = Math.hypot(v2x, v2y);
    if (n1 === 0 || n2 === 0) return 0;

    const dot = (v1x * v2x + v1y * v2y) / (n1 * n2);
    const c = clamp(dot, -1, 1);
    // 1 - cos(theta): 0..2
    const sev = (1 - c) / 2; // normalize to 0..1
    return clamp(sev, 0, 1);
  } catch {
    return 0;
  }
}


function buildRouteTiming(coords) {
  // Builds a per-segment time profile to make motion feel more realistic:
  // - slows down in sharp turns
  // - respects simple accel/decel limits (forward/backward pass)
  //
  // Returns:
  //  - coords: original coords
  //  - cdf: cumulative "time weights" at each point (seconds, relative)
  //  - segW: per-segment time weight (seconds, relative)
  //  - totalW: total time weight
  const pts = Array.isArray(coords) ? coords : [];
  const n = pts.length;
  if (n <= 1) return { coords: pts, cdf: [0], segW: [0], totalW: 1 };

  // --- Tunables (feel) ---
  const BASE_V = 22;        // m/s ~ 80 km/h on straights (relative)
  const MIN_V = 6;          // m/s ~ 22 km/h minimum (tight turns / town)
  const TURN_K = 0.75;      // how much turns reduce vmax (0..1)
  const A = 1.8;            // m/s^2 accel/decel limit (comfort)
  const MIN_DIST = 1;       // meters (avoid zeros)

  // Distances between points
  const dist = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    dist[i] = Math.max(MIN_DIST, haversineMeters(pts[i - 1], pts[i]));
  }

  // Max speed at each point based on local curvature (turn severity)
  const vmax = new Array(n).fill(BASE_V);
  vmax[0] = BASE_V;
  vmax[n - 1] = BASE_V;
  for (let i = 1; i < n - 1; i++) {
    const sev = turnSeverity(pts[i - 1], pts[i], pts[i + 1]); // 0..1
    // Reduce speed in turns. sev=0 => BASE_V, sev=1 => BASE_V*(1-TURN_K)
    const v = BASE_V * (1 - TURN_K * sev);
    vmax[i] = clamp(v, MIN_V, BASE_V);
  }

  // Apply accel constraints: forward + backward pass (classic speed profile)
  const v = vmax.slice();
  // Forward pass (accel)
  for (let i = 1; i < n; i++) {
    const vReach = Math.sqrt(Math.max(0, v[i - 1] * v[i - 1] + 2 * A * dist[i]));
    v[i] = Math.min(v[i], vReach);
  }
  // Backward pass (decel)
  for (let i = n - 2; i >= 0; i--) {
    const vReach = Math.sqrt(Math.max(0, v[i + 1] * v[i + 1] + 2 * A * dist[i + 1]));
    v[i] = Math.min(v[i], vReach);
  }

  // Segment time weights (seconds, relative). Use trapezoid v_avg.
  const segW = new Array(n).fill(0);
  const cdf = new Array(n).fill(0);
  let sum = 0;
  for (let i = 1; i < n; i++) {
    const vAvg = Math.max(0.5, (v[i - 1] + v[i]) / 2);
    const dt = dist[i] / vAvg;
    segW[i] = dt;
    sum += dt;
    cdf[i] = sum;
  }

  const totalW = sum > 0 ? sum : 1;
  return { coords: pts, cdf, segW, totalW };
}


function binarySearchCdf(cdf, x) {
  // returns index in coords for a given cumulative weight x
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function stopSimulation(eventId) {
  const sim = runningSims.get(eventId);
  if (!sim) return;
  try { sim.stop?.(); } catch {}
  try { vehiclesLayer.removeLayer(sim.vehicleMarker); } catch {}
  try { routesLayer.removeLayer(sim.routeLine); } catch {}
  runningSims.delete(eventId);
}

function stopAllSims() {
  for (const id of [...runningSims.keys()]) stopSimulation(id);
}

function updateSimsFromItems(items) {
  // ukončené už nesimulujeme
  const openIds = new Set(items.filter(x => FireWatchData.isActive(x)).map(x => x.id));

  // stop sims které už nejsou open
  for (const id of [...runningSims.keys()]) {
    if (!openIds.has(id)) stopSimulation(id);
  }

  // start sims pro nové open události (od načtení stránky)
  for (const it of items) {
    if (!FireWatchData.isActive(it)) continue;
    if (!it.id) continue;
    if (!hasValidCoords(it)) continue;

    // viděli jsme už? (jen nové)
    if (seenEventIds.has(it.id)) continue;

    seenEventIds.add(it.id);

    // 🔊 OPS audio: NOVÁ + AKTIVNÍ událost = jen hlas (bez gongu)
    audioOnNewEvent?.(it);

    if (mapActive) queueSimulation(it);
  }
}

async function startSimulationForEvent(ev) {
  if (!mapActive || runningSims.has(ev.id)) return;
  const generation=mapViewportGeneration;
  const mapStillVisible=()=>mapActive&&generation===mapViewportGeneration;

  try {
    await stationsReadyPromise; // počkej na stanice (geocoding)
    if (!mapStillVisible()) return;
    const candidates = pickStationsWithin20km(ev.lat, ev.lon, ev);
    if (candidates.length === 0) return;

    // vyber nejrychlejší ETA mezi kandidáty (OSRM)
    let best = null;
    for (const c of candidates.slice(0, 10)) { // limit kvůli requestům
      if (!mapStillVisible()) return;
      try {
        const r = await osrmRoute([c.station.lat, c.station.lon], [Number(ev.lat), Number(ev.lon)]);
        if (!best || r.duration_s < best.route.duration_s) {
          best = { station: c.station, route: r };
        }
      } catch {
        // ignore
      }
    }

    if (!best || !mapStillVisible()) return;

    // route line
    const line = L.polyline(best.route.coords, {
      weight: 4,
      opacity: 0.75
    }).addTo(routesLayer);

    const vehicle = L.marker(best.route.coords[0], { icon: makeVehicleIcon() }).addTo(vehiclesLayer);

    const animMs = pickAnimMsFromEta(best.route.duration_s);

    // build a more realistic time profile (slow down on curves)
    const timing = buildRouteTiming(best.route.coords);

    let start = null;
    let rafId = null;

    const step = (ts) => {
      if (!start) start = ts;
      const p = clamp((ts - start) / animMs, 0, 1);

      // map progress -> route position using timing weights (time profile)
      const target = p * timing.totalW;
      const i = binarySearchCdf(timing.cdf, target);
      if (i <= 0) {
        vehicle.setLatLng(timing.coords[0]);
      } else {
        const t0 = timing.cdf[i - 1];
        const dt = timing.segW[i] || (timing.cdf[i] - t0) || 1;
        const s = clamp((target - t0) / dt, 0, 1);

        // smooth within segment for nicer accel/decel feel
        const ss = s * s * (3 - 2 * s); // smoothstep

        const a = timing.coords[i - 1];
        const b = timing.coords[i];
        const lat = a[0] + (b[0] - a[0]) * ss;
        const lon = a[1] + (b[1] - a[1]) * ss;
        vehicle.setLatLng([lat, lon]);

        // optional: rotate icon to heading (works for divIcon)
        try {
          const brg = bearingDeg(a, b);
          const el = vehicle.getElement && vehicle.getElement();
          const inner = el ? el.querySelector('.fw-emoji') : null;
          if (inner) inner.style.transform = `rotate(${brg}deg)`;
        } catch {}
      }

      if (p < 1) rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);

    const stop = () => {
      if (rafId) cancelAnimationFrame(rafId);
    };

    runningSims.set(ev.id, {
      vehicleMarker: vehicle,
      routeLine: line,
      stop
    });
  } finally {
      }
}

// ==============================
// DATA LOAD
// ==============================

async function loadAll(options = {}) {
  if (inFlight) return;
  inFlight = true;

  const isAutoRefresh = options?.auto === true;

  try {
    if (!isAutoRefresh) setStatus("načítám…", true);

    const filters = getFiltersFromUi();
    if(filters.day === "custom" && (!filters.from || !filters.to || filters.from > filters.to)) {
      throw new Error("Neplatné vlastní období");
    }
    if(!isAutoRefresh) syncUrlWithFilters();
    updateWorkspaceContext();
    const qEvents = buildEventsQuery(filters);
    const qStats = buildStatsQuery(filters);

    const [eventsRes, statsRes] = await Promise.all([
      fetch(`/api/events${qEvents ? `?${qEvents}&_=${Date.now()}` : `?_=${Date.now()}`}`, { cache: "no-store", signal:AbortSignal.timeout(15000) }),
      fetch(`/api/stats${qStats ? `?${qStats}&_=${Date.now()}` : `?_=${Date.now()}`}`, { cache: "no-store", signal:AbortSignal.timeout(15000) })
    ]);

    if (!eventsRes.ok || !statsRes.ok) throw new Error("bad http");

    let eventsJson = await eventsRes.json();
    const statsJson = await statsRes.json();
    // Discard a superseded response if a map or region control changed while loading.
    if (eventRegionReloadPending && qEvents !== buildEventsQuery(getFiltersFromUi())) return;

    const items=FireWatchData.normalizeEvents(eventsJson.items);
    latestEventsTotalMatching=Number(eventsJson.total_matching ?? items.length);
    latestEventsSource=filters.source;

    // snapshot pro audio souhrn
    latestItemsSnapshot = items;
    collectMyAreaDistricts(items);
    latestStatsSnapshot = statsJson;
    window.latestItemsSnapshot = items;
    window.latestStatsSnapshot = statsJson;

    lastGoodItemsSnapshot=items;
    lastGoodStatsSnapshot=statsJson;
    lastGoodLoadAt=Date.now();
    latestSourceStatus=eventsJson.data_status || null;
    updateWorkspaceContext();

    renderTable(items);
    renderMajorEvents(items);
    updateCommandOverview(items, statsJson);
    latestMapEventsQuery=qEvents;
    if(mapActive) renderMap(items, {query:qEvents});
    else if(currentWorkspaceView==="map") renderMapIncidents(items);

    // ✅ simulace výjezdu HZS (jen NOVÉ + AKTIVNÍ)
    updateSimsFromItems(items);

    renderCompactStats(statsJson.summary);
    renderChart(statsJson.byDay || []);
    renderCounts(statsJson.openCount, statsJson.closedCount, statsJson.categorySplit);
    if (typeof renderActiveClosedTypeBreakdown === "function") {
      renderActiveClosedTypeBreakdown(items);
    }
    renderSelectedCityRanking(statsJson);
    renderLongest(statsJson.longest || []);

    const missing = items.filter(x => !hasValidCoords(x)).length;
    setStatus(`OK • ${items.length} záznamů • bez souřadnic ${missing}`, true);
  } catch (e) {
    console.warn("[loadAll] refresh failed:", e);
    document.getElementById("mapCard")?.removeAttribute("aria-busy");
    const mapError=document.getElementById("mapDataSummary");
    if (mapError && lastGoodItemsSnapshot.length) mapError.textContent="Výběr se nepodařilo načíst. Zůstávají poslední dostupná data.";

    // Při chybě refreshu zachovej poslední dobrá data, ať web nespadne do prázdna.
    if (lastGoodItemsSnapshot.length > 0) {
      const ageMin = Math.round((Date.now() - lastGoodLoadAt) / 60000);
      setStatus(`Chyba obnovení • poslední data před ${ageMin} min`, false);
      const health=document.getElementById("overviewDataHealth");if(health){health.textContent="Data se nepodařilo obnovit. Zobrazuji poslední úspěšné načtení.";health.className="warn";}
      const signal=document.getElementById("dataSourceSignal");if(signal){signal.textContent="● Chyba obnovení";signal.className="v29Signal warn";}
    } else {
      setStatus("chyba načítání", false);
      const tbody=document.getElementById("eventsTbody"),mobile=document.getElementById("eventsMobileList"),info=document.getElementById("eventsTableCountInfo"),mapSummary=document.getElementById("mapDataSummary");
      if(tbody)tbody.innerHTML='<tr><td colspan="9"><div class="errorState">Události se nepodařilo načíst. Zkuste obnovení za chvíli.</div></td></tr>';
      if(mobile)mobile.innerHTML='<div class="errorState">Události se nepodařilo načíst. Zkuste obnovení za chvíli.</div>';
      if(info)info.textContent="Část zdrojů je dočasně nedostupná.";
      if(mapSummary)mapSummary.textContent="Mapová data se nepodařilo načíst.";
    }
  } finally {
    inFlight = false;
    if (eventRegionReloadPending) {
      eventRegionReloadPending = false;
      loadAll();
    }
  }
}

function resetFilters() {
  activeDistrictFilter="";
  updateMyAreaControls();
  const dayEl = document.getElementById("daySelect");
  if (dayEl) dayEl.value = "today";
  document.getElementById("typeSelect").value = "";
  document.getElementById("cityInput").value = "";
  document.getElementById("statusSelect").value = "all";
  const sourceEl=document.getElementById("sourceSelect");if(sourceEl)sourceEl.value="all";
  const monthEl = document.getElementById("monthInput");
  if (monthEl) monthEl.value = "";
  const fromEl=document.getElementById("filterFrom"),toEl=document.getElementById("filterTo");
  if(fromEl)fromEl.value="";if(toEl)toEl.value="";toggleCustomDateFields();
}

function exportWithFilters(kind) {
  const filters = getFiltersFromUi();
  const q = buildExportQuery(filters);
  const url = kind === "pdf"
    ? `/api/export.pdf${q ? `?${q}` : ""}`
    : `/api/export.csv${q ? `?${q}` : ""}`;
  const button=document.getElementById(kind==="pdf"?"exportPdfBtn":"exportCsvBtn");
  if(button?.disabled)return;const original=button?.textContent;
  if(button){button.disabled=true;button.textContent=kind==="pdf"?"Připravuji PDF…":"Připravuji CSV…";button.title=`Export: ${filterPeriodLabel(filters)}, ${filterRegionLabel(filters.source)}`;}
  window.open(url, "_blank");
  window.setTimeout(()=>{if(button){button.disabled=false;button.textContent=original;}},1200);
}




function setReportsMessage(text, isError = false) {
  const detail = document.getElementById("reportDetail");
  if (!detail) return;
  detail.innerHTML = `<div class="${isError ? "err" : "muted"}">${escapeHtml(String(text || ""))}</div>`;
}

// ==============================
// ARCHIV ANALYTICKÝCH SOUHRNŮ
// ==============================

function defaultReportKey(type) {
  const key = new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Prague', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
  const d = new Date(key+'T00:00:00Z');
  if(type==='day') {d.setUTCDate(d.getUTCDate()-1); return d.toISOString().slice(0,10);}
  if(type==='week') {d.setUTCDate(d.getUTCDate()-7); d.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7));const y=d.getUTCFullYear();const week=Math.ceil(((d-new Date(Date.UTC(y,0,1)))/86400000+1)/7);return y+'-W'+String(week).padStart(2,'0');}
  d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-1);return d.toISOString().slice(0,7);
}
function reportDate(value, options={}) {
  const d=new Date(String(value||'').slice(0,10)+'T00:00:00Z');
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('cs-CZ',{timeZone:'UTC',...options}) : '—';
}
function reportPeriod(rep) {
  if(rep.period_type==='month')return reportDate(rep.period_start,{month:'long',year:'numeric'});
  if(rep.period_type==='day')return reportDate(rep.period_start);
  return reportDate(rep.period_start)+'–'+reportDate(rep.period_end);
}
let archiveState={type:'day',rows:[],groups:[],total:0,loading:false,generation:0};
function archiveParams(offset=0) {
  const p=new URLSearchParams({type:archiveState.type,limit:'30',offset:String(offset),include_empty:document.getElementById('reportsHideEmpty')?.checked?'false':'true'});
  for(const [id,key] of [['reportsFrom','from'],['reportsTo','to'],['reportsSearch','q']]) {const value=document.getElementById(id)?.value.trim();if(value)p.set(key,value);}
  return p;
}
function renderArchiveRows(){
  const box=document.getElementById('reportsList');if(!box)return;
  const row=rep=>'<button class="reportItem '+(Number(rep.total_events)===0?'reportEmpty':'')+'" data-report-type="'+escapeHtml(rep.period_type)+'" data-report-key="'+escapeHtml(rep.period_key)+'"><span><small>'+escapeHtml(reportTypeName(rep.period_type))+'</small><b>'+escapeHtml(reportPeriod(rep))+'</b></span><span class="reportItemNums">'+Number(rep.total_events||0)+' událostí <small>'+Number(rep.open_count||0)+' aktivních</small></span><span aria-hidden="true">→</span></button>';
  if(!archiveState.rows.length)box.innerHTML='<div class="emptyState">Pro vybrané období nebyly nalezeny souhrny. Zkuste upravit filtry.</div>';
  else if(archiveState.type==='day'){
    const current=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit'}).format(new Date());
    const months=[...new Set(archiveState.rows.map(r=>r.period_start.slice(0,7)))];
    const oldOpen=new Set([...box.querySelectorAll('details[open]')].map(d=>d.dataset.month));
    box.innerHTML=months.map((month,index)=>{const rows=archiveState.rows.filter(r=>r.period_start.startsWith(month));const group=archiveState.groups.find(g=>g.month_key===month)||{};return (index===0 || months[index-1].slice(0,4)!==month.slice(0,4) ? '<h3 class="reportYear">'+month.slice(0,4)+'</h3>' : '')+'<details class="reportMonth" data-month="'+month+'" '+(month===current||oldOpen.has(month)?'open':'')+'><summary><b>'+escapeHtml(reportDate(month+'-01',{month:'long',year:'numeric'}))+'</b><span>'+Number(group.report_count||rows.length)+' souhrnů · '+Number(group.event_count||0)+' událostí</span></summary><div>'+rows.map(row).join('')+'</div></details>';}).join('');
  }else box.innerHTML=archiveState.rows.map(row).join('');
  box.querySelectorAll('.reportItem').forEach(btn=>btn.addEventListener('click',()=>openReportDetail(btn.dataset.reportType,btn.dataset.reportKey)));
  document.getElementById('reportsCount').textContent='Načteno '+archiveState.rows.length+' z '+archiveState.total+' souhrnů';
  const more=document.getElementById('reportsMoreBtn');more.hidden=archiveState.rows.length>=archiveState.total;more.disabled=archiveState.loading;
}

function reportTypeName(type) {
  if (type === "month") return "měsíční";
  if (type === "week") return "týdenní";
  if (type === "day") return "denní";
  return type;
}

async function loadReportsArchive(append=false) {
  append=append===true;
  const box=document.getElementById('reportsList');if(!box)return;
  const generation=++archiveState.generation;archiveState.loading=true;
  const more=document.getElementById('reportsMoreBtn');more.disabled=true;
  if(!append){archiveState.rows=[];box.innerHTML='<div class="loadingState" role="status">Načítám souhrny…</div>';}
  try{
    const r=await fetch('/api/reports?'+archiveParams(append?archiveState.rows.length:0),{cache:'no-store',signal:AbortSignal.timeout(15000)});const j=await r.json();if(!r.ok||!j.ok)throw new Error('archive_failed');
    if(generation!==archiveState.generation)return;
    archiveState.rows=append?[...archiveState.rows,...j.reports]:j.reports;archiveState.total=j.total;archiveState.groups=j.groups||[];archiveState.loading=false;renderArchiveRows();
  }catch(e){if(generation!==archiveState.generation)return;archiveState.loading=false;box.innerHTML='<div class="errorState" role="alert">Archiv se nepodařilo načíst. Zkontrolujte období a zkuste „Obnovit“.</div>';more.disabled=false;}
}

function renderReportDetail(rep) {
  const box = document.getElementById("reportDetail");
  if (!box || !rep) return;

  const d = rep.data || {};
  box.innerHTML = `
    <div class="reportDetailHead">
      <div>
        <h3>${escapeHtml(rep.title || "Souhrn")}</h3>
        <p>${escapeHtml(reportPeriod(rep))}</p>
      </div>
      <div class="btnRow">
        <a class="btn primary" target="_blank" href="/api/reports/${encodeURIComponent(rep.period_type)}/${encodeURIComponent(rep.period_key)}.pdf">Export PDF / tisk</a>
        <button class="btn" onclick="window.print()">Tisk stránky</button>
      </div>
    </div>

    <p class="reportSummary">${escapeHtml(String(d.summary || "").replace(/\d{4}-\d{2}-\d{2}/g,date=>reportDate(date)))}</p>

    <div class="reportKpis">
      <div><span>Celkem</span><b>${Number(rep.total_events || 0)}</b></div>
      <div><span>Aktivní</span><b>${Number(rep.open_count || 0)}</b></div>
      <div><span>Ukončené</span><b>${Number(rep.closed_count || 0)}</b></div>
      <div><span>Bez GPS</span><b>${Number(rep.missing_coords_count || 0)}</b></div>
      <div><span>JPO / HZS</span><b>${Number(d.jpo_events ?? rep.total_events ?? 0)}</b></div>
      <div><span>Ostatní krizové</span><b>${Number(d.other_crisis_events || 0)}</b></div>
      <div><span>Průměr / den</span><b>${Number(d.avg_per_day || 0)}</b></div>
    </div>

    <div class="reportColumns">
      <div class="reportPanel">
        <h4>Typy událostí</h4>
        ${(d.type_stats || []).slice(0, 12).map(x => `<div class="reportRow"><span>${escapeHtml(x.name)}</span><b>${x.count} (${x.percent} %)</b></div>`).join("") || "<p class='muted'>Bez dat</p>"}
      </div>
      <div class="reportPanel">
        <h4>TOP města</h4>
        ${(d.top_cities || []).slice(0, 12).map(x => `<div class="reportRow"><span>${escapeHtml(x.name)}</span><b>${x.count}</b></div>`).join("") || "<p class='muted'>Bez dat</p>"}
      </div>
      <div class="reportPanel">
        <h4>Nejvytíženější dny</h4>
        ${(d.busiest_days || []).slice(0, 10).map(x => `<div class="reportRow"><span>${escapeHtml(reportDate(x.day))}</span><b>${x.count}</b></div>`).join("") || "<p class='muted'>Bez dat</p>"}
      </div>
      <div class="reportPanel">
        <h4>Nejdelší zásahy</h4>
        ${(d.longest || []).slice(0, 10).map(x => `<div class="reportLong"><b>${escapeHtml(x.duration_text || "")}</b><span>${escapeHtml(reportDate(x.date))} • ${escapeHtml(x.type || "")} • ${escapeHtml(x.city || "")}<br>${escapeHtml(x.title || "")}</span></div>`).join("") || "<p class='muted'>Bez dat</p>"}
      </div>
    </div>
  `;
}

async function openReportDetail(type, key) {
  const box = document.getElementById("reportDetail");
  if (box) box.innerHTML = `<div class="muted">Načítám souhrn…</div>`;

  try {
    const r = await fetch(`/api/reports/${encodeURIComponent(type)}/${encodeURIComponent(key)}`, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "report detail failed");
    renderReportDetail(j.report);
  } catch (e) {
    if (box) box.innerHTML = `<div class="err">Souhrn se nepodařilo otevřít.</div>`;
  }
}

async function generateSelectedReport() {
  const typeEl = document.getElementById("reportTypeSelect");
  const keyEl = document.getElementById("reportKeyInput");
  if (!typeEl || !keyEl) return;

  const type = typeEl.value;
  const key = keyEl.value.trim() || defaultReportKey(type);
  keyEl.value = key;

  try {
    const r = await fetch("/api/reports/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, key, force: true })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "generate failed");
    await loadReportsArchive();
    renderReportDetail(j.report);
  } catch (e) {
    alert("Souhrn se nepodařilo vygenerovat: " + (e.message || e));
  }
}

async function runReportsAutomationNow() {
  try {
    const r = await fetch("/api/reports/automation/run", { method: "POST" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "automation failed");
    await loadReportsArchive();
  } catch (e) {
    alert("Automatika souhrnů se nepodařila spustit: " + (e.message || e));
  }
}

function wireReportsArchive() {
  const card=document.getElementById('reportsArchiveCard');if(!card||card.dataset.wired)return;card.dataset.wired='1';
  const typeEl=document.getElementById('reportTypeSelect'),keyEl=document.getElementById('reportKeyInput');
  keyEl.value=defaultReportKey(typeEl.value);typeEl.addEventListener('change',()=>keyEl.value=defaultReportKey(typeEl.value));
  document.querySelectorAll('[data-archive-type]').forEach(btn=>btn.addEventListener('click',()=>{archiveState.type=btn.dataset.archiveType;document.querySelectorAll('[data-archive-type]').forEach(x=>x.setAttribute('aria-pressed',String(x===btn)));loadReportsArchive();}));
  document.getElementById('reportsFilters').addEventListener('submit',ev=>{ev.preventDefault();loadReportsArchive();});
  document.getElementById('reportsHideEmpty').addEventListener('change',()=>loadReportsArchive());
  document.getElementById('reportsMoreBtn').addEventListener('click',()=>loadReportsArchive(true));
  document.getElementById('refreshReportsBtn').addEventListener('click',()=>loadReportsArchive());
  document.getElementById('generateReportBtn').addEventListener('click',generateSelectedReport);
  document.getElementById('runReportsAutomationBtn').addEventListener('click',runReportsAutomationNow);
  loadReportsArchive();
}

// ==============================
// LANDING PAGE / PUBLIC PRESENTATION
// ==============================

const LS_LANDING_DISMISSED = "fwcz_landingDismissed";

function setLandingVisible(visible) {
  const landing = document.getElementById("landingPage");
  if (!landing) return;
  landing.style.display = visible ? "" : "none";
  document.body.classList.toggle("landingVisible", visible);
}

function showLandingPage() {
  localStorage.removeItem(LS_LANDING_DISMISSED);
  setLandingVisible(true);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openDashboardFromLanding() {
  localStorage.setItem(LS_LANDING_DISMISSED, "1");
  setLandingVisible(false);
  if(typeof setWorkspaceView==="function")setWorkspaceView("overview",{focus:true});
}

function initLandingPage() {
  const shouldHide = localStorage.getItem(LS_LANDING_DISMISSED) === "1";
  setLandingVisible(!shouldHide);

  document.getElementById("landingDashboardBtn")?.addEventListener("click", openDashboardFromLanding);
  document.getElementById("landingHomeBtn")?.addEventListener("click", showLandingPage);

  document.getElementById("landingLoginBtn")?.addEventListener("click", () => {
    openDashboardFromLanding();
    document.getElementById("loginBtn")?.click();
  });

  document.getElementById("landingRegisterBtn")?.addEventListener("click", () => {
    openDashboardFromLanding();
    document.getElementById("registerBtn")?.click();
  });
}




// ==============================
// FireWatchCZ Web v1.5 – Statistiky PRO
// ==============================

function signText(n) {
  const num = Number(n || 0);
  if (num > 0) return `+${num}`;
  return String(num);
}

function signClass(n) {
  const num = Number(n || 0);
  if (num > 0) return "up";
  if (num < 0) return "down";
  return "same";
}

function formatHour(hour) {
  return `${String(hour).padStart(2, "0")}:00`;
}

function renderStatsPro(stats) {
  const showTrend=stats.comparison?.comparable===true;
  const summary = document.getElementById("statsProSummary");
  const typeBox = document.getElementById("statsProTypeTrend");
  const cityBox = document.getElementById("statsProCityGrowth");
  const hoursBox = document.getElementById("statsProHours");
  const heatBox = document.getElementById("statsProHeatmap");

  if (summary) {
    summary.innerHTML = `
      <div class="statsProKpi">
        <span>Aktuální období</span>
        <b>${Number(stats.current?.total || 0)}</b>
        <small>${escapeHtml(stats.current?.start || "")} – ${escapeHtml(stats.current?.end || "")}</small>
      </div>
      <div class="statsProKpi">
        <span>Předchozí období</span>
        <b>${Number(stats.previous?.total || 0)}</b>
        <small>${escapeHtml(stats.previous?.start || "")} – ${escapeHtml(stats.previous?.end || "")}</small>
      </div>
      <div class="statsProKpi ${showTrend?signClass(stats.comparison.diff):''}">
        <span>Rozdíl</span>
        <b>${showTrend?signText(stats.comparison.diff):'—'}</b>
        <small>${showTrend?`${Number(stats.comparison.diffPercent)} %`:escapeHtml(stats.comparison?.note||"Bez srovnatelného období")}</small>
      </div>
      <div class="statsProKpi">
        <span>Aktivní / ukončené</span>
        <b>${Number(stats.current?.open || 0)} / ${Number(stats.current?.closed || 0)}</b>
        <small>Bez GPS: ${Number(stats.current?.missingCoords || 0)}</small>
      </div>
      <div class="statsProKpi">
        <span>Nejaktivnější hodina</span>
        <b>${formatHour(stats.busiestHour?.hour || 0)}</b>
        <small>${Number(stats.busiestHour?.count || 0)} událostí</small>
      </div>
    `;
  }

  if (typeBox) {
    const rows = stats.typeTrend || [];
    typeBox.innerHTML = rows.length ? rows.map(x => `
      <div class="statsProRow">
        <span>${escapeHtml(x.name)}</span>
        <b>${Number(x.current || 0)}</b>
        ${showTrend?`<em class="${signClass(x.diff)}">${signText(x.diff)} / ${Number(x.percent || 0)} %</em>`:""}
      </div>
    `).join("") : `<div class="muted">Bez dat</div>`;
  }

  if (cityBox) {
    const rows = stats.cityGrowth || [];
    cityBox.innerHTML = rows.length ? rows.map(x => `
      <div class="statsProRow">
        <span>${escapeHtml(x.name)}</span>
        <b>${Number(x.current || 0)}</b>
        ${showTrend?`<em class="${signClass(x.diff)}">${signText(x.diff)}</em>`:""}
      </div>
    `).join("") : `<div class="muted">Bez dat</div>`;
  }

  if (hoursBox) {
    const rows = stats.hourStats || [];
    const max = Math.max(1, ...rows.map(x => Number(x.count || 0)));
    hoursBox.innerHTML = rows.map(x => `
      <div class="hourBar" title="${formatHour(x.hour)} – ${Number(x.count || 0)} událostí">
        <span>${String(x.hour).padStart(2, "0")}</span>
        <i style="height:${Math.max(4, Math.round((Number(x.count || 0) / max) * 92))}%"></i>
        <b>${Number(x.count || 0)}</b>
      </div>
    `).join("");
  }

  if (heatBox) {
    const rows = stats.heatmap || [];
    const max = Math.max(1, ...rows.map(x => Number(x.count || 0)));
    heatBox.innerHTML = rows.map(x => {
      const count = Number(x.count || 0);
      const level = count <= 0 ? 0 : Math.max(1, Math.ceil((count / max) * 5));
      return `<div class="heatCell level${level}" title="${escapeHtml(x.day)} – ${count} událostí">
        <span>${escapeHtml(String(x.day || "").slice(8, 10))}</span>
        <b>${count}</b>
      </div>`;
    }).join("");
  }
}

async function loadStatsPro() {
  const preset = document.getElementById("statsProPreset")?.value || "month";
  const btn = document.getElementById("loadStatsProBtn");
  const old = btn?.textContent || "Načíst PRO statistiky";
  const summary = document.getElementById("statsProSummary");
  const typeBox = document.getElementById("statsProTypeTrend");
  const cityBox = document.getElementById("statsProCityGrowth");
  const hoursBox = document.getElementById("statsProHours");
  const heatBox = document.getElementById("statsProHeatmap");

  if (summary) summary.innerHTML = `<div class="statsProLoading">Načítám PRO statistiky…</div>`;
  if (typeBox) typeBox.innerHTML = `<div class="muted">Načítám…</div>`;
  if (cityBox) cityBox.innerHTML = `<div class="muted">Načítám…</div>`;
  if (hoursBox) hoursBox.innerHTML = `<div class="muted">Načítám…</div>`;
  if (heatBox) heatBox.innerHTML = `<div class="muted">Načítám…</div>`;

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Načítám…";
    }

    const r = await fetch(`/api/stats/pro?preset=${encodeURIComponent(preset)}&_=${Date.now()}`, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "stats pro failed");

    renderStatsPro(j.stats);
  } catch (e) {
    const summary = document.getElementById("statsProSummary");
    if (summary) summary.innerHTML = `<div class="err">Statistiky PRO se nepodařilo načíst: ${escapeHtml(String(e.message || e))}</div>`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

function wireStatsPro() {
  document.getElementById("loadStatsProBtn")?.addEventListener("click", loadStatsPro);
  document.getElementById("statsProPreset")?.addEventListener("change", loadStatsPro);
  loadStatsPro();
}



// ==============================
// FireWatchCZ Web v1.6 – Notifikace a odběry
// ==============================

const FW_WATCH_SETTINGS_KEY = "fwcz_watchSettings_v1";
const FW_WATCH_SEEN_KEY = "fwcz_watchSeenEvents_v1";
const FW_WATCH_HISTORY_KEY = "fwcz_watchHistory_v1";

const FW_TYPE_ALIASES = {
  fire: ["fire", "požár", "pozar"],
  traffic: ["traffic", "dopravní", "nehoda", "dn"],
  tech: ["tech", "technická", "technicka"],
  rescue: ["rescue", "záchrana", "zachrana"],
  false_alarm: ["false_alarm", "planý", "plany", "poplach"],
  other: ["other", "jiné", "jine"]
};

function loadWatchSettings() {
  try {
    return JSON.parse(localStorage.getItem(FW_WATCH_SETTINGS_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveWatchSettings(settings) {
  localStorage.setItem(FW_WATCH_SETTINGS_KEY, JSON.stringify(settings || {}));
}

function loadWatchSeen() {
  try {
    const arr = JSON.parse(localStorage.getItem(FW_WATCH_SEEN_KEY) || "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveWatchSeen(set) {
  const arr = [...set].slice(-500);
  localStorage.setItem(FW_WATCH_SEEN_KEY, JSON.stringify(arr));
}

function loadWatchHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(FW_WATCH_HISTORY_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveWatchHistory(arr) {
  localStorage.setItem(FW_WATCH_HISTORY_KEY, JSON.stringify((arr || []).slice(0, 30)));
}

function normalizeWatchText(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function eventTypeKey(ev) {
  const raw = normalizeWatchText(ev.event_type || ev.type || ev.kind || ev.category || ev.title || "");
  for (const [key, aliases] of Object.entries(FW_TYPE_ALIASES)) {
    if (aliases.some(a => raw.includes(normalizeWatchText(a)))) return key;
  }
  return "other";
}

function eventCityText(ev) {
  return String(ev.city_text || ev.place_text || ev.city || ev.place || ev.title || "");
}

function watchEventMatches(ev, settings) {
  if (!settings || settings.enabled === false) return false;

  const cities = Array.isArray(settings.cities) ? settings.cities : [];
  const types = Array.isArray(settings.types) ? settings.types : [];

  const cityOk = !cities.length || cities.some(city => {
    const wanted = normalizeWatchText(city);
    const hay = normalizeWatchText(`${eventCityText(ev)} ${ev.title || ""}`);
    return wanted && hay.includes(wanted);
  });

  const typeKey = eventTypeKey(ev);
  const typeOk = !types.length || types.includes(typeKey);

  return cityOk && typeOk;
}

function watchNotificationTitle(ev) {
  const type = fwPrettyType?.(ev.event_type || ev.type || "other") || "událost";
  return `Nová událost: ${String(type).replace(/^[^\s]+\s*/, "")}`;
}

function watchNotificationBody(ev) {
  const city = ev.city_text || ev.place_text || "neznámé místo";
  return `${ev.title || "Nová událost"}\n${city}`;
}

async function requestBrowserNotifications() {
  if (!("Notification" in window)) {
    setWatchMsg("Tento prohlížeč nepodporuje webové notifikace.", false);
    return false;
  }

  if (Notification.permission === "granted") {
    setWatchMsg("Notifikace jsou povolené.", true);
    return true;
  }

  if (Notification.permission === "denied") {
    setWatchMsg("Notifikace jsou v prohlížeči zakázané. Povol je v nastavení webu/prohlížeče.", false);
    return false;
  }

  const result = await Notification.requestPermission();
  const ok = result === "granted";
  setWatchMsg(ok ? "Notifikace povoleny." : "Notifikace nebyly povoleny.", ok);
  return ok;
}

function showWatchBrowserNotification(ev) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;

  const n = new Notification(watchNotificationTitle(ev), {
    body: watchNotificationBody(ev),
    tag: `fwcz-event-${ev.id || ev.link || ev.title}`,
    renotify: false,
    icon: "/favicon.ico"
  });

  n.onclick = () => {
    window.focus();
    try {
      document.getElementById("eventsTable")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch {}
    n.close();
  };
}

function setWatchMsg(text, ok = true) {
  const el = document.getElementById("watchMsg");
  if (!el) return;
  el.textContent = text || "";
  el.style.color = ok ? "rgba(120,255,180,0.9)" : "rgba(255,140,140,0.95)";
}

function readWatchForm() {
  const citiesRaw = document.getElementById("watchCitiesInput")?.value || "";
  const cities = citiesRaw
    .split(",")
    .map(x => x.trim())
    .filter(Boolean);

  const types = [...document.querySelectorAll(".watchTypeCheck:checked")]
    .map(x => x.value);

  return {
    enabled: true,
    cities,
    types,
    savedAt: new Date().toISOString()
  };
}

function fillWatchForm(settings) {
  const cityInput = document.getElementById("watchCitiesInput");
  if (cityInput) cityInput.value = (settings.cities || []).join(", ");

  document.querySelectorAll(".watchTypeCheck").forEach(ch => {
    ch.checked = Array.isArray(settings.types) && settings.types.includes(ch.value);
  });
}

function renderWatchSummary() {
  const settings = loadWatchSettings();
  const box = document.getElementById("watchSummary");
  if (!box) return;

  const cities = settings.cities?.length ? settings.cities.join(", ") : "všechna města";
  const types = settings.types?.length
    ? settings.types.map(t => {
        if (t === "fire") return "🔥 požár";
        if (t === "traffic") return "🚗 dopravní nehoda";
        if (t === "tech") return "🛠 technická pomoc";
        if (t === "rescue") return "🚑 záchrana";
        if (t === "false_alarm") return "🚫 planý poplach";
        return "❓ jiné";
      }).join(", ")
    : "všechny typy";

  const perm = ("Notification" in window) ? Notification.permission : "nepodporováno";

  box.innerHTML = `
    <div><b>Města:</b> ${escapeHtml(cities)}</div>
    <div><b>Typy:</b> ${escapeHtml(types)}</div>
    <div><b>Notifikace:</b> ${escapeHtml(perm)}</div>
  `;
}

function renderWatchHistory() {
  const box = document.getElementById("watchHistory");
  if (!box) return;

  const hist = loadWatchHistory();
  if (!hist.length) {
    box.innerHTML = "Zatím žádné upozornění.";
    return;
  }

  box.innerHTML = hist.slice(0, 8).map(item => `
    <div class="watchHistoryItem">
      <b>${escapeHtml(item.title || "Událost")}</b>
      <span>${escapeHtml(item.city || "")} • ${escapeHtml(item.time || "")}</span>
    </div>
  `).join("");
}

function addWatchHistory(ev) {
  const hist = loadWatchHistory();
  const item = {
    id: ev.id || ev.link || ev.title,
    title: ev.title || "Událost",
    city: ev.city_text || ev.place_text || "",
    time: new Date().toLocaleString("cs-CZ")
  };
  hist.unshift(item);
  saveWatchHistory(hist);
  renderWatchHistory();
}

function processWatchNotifications(items, { initial = false } = {}) {
  if (!Array.isArray(items) || !items.length) return;

  const settings = loadWatchSettings();
  if (!settings || settings.enabled === false) return;

  const seen = loadWatchSeen();

  // První načtení: jen si zapamatujeme současné události, aby web neposlal hromadu starých upozornění.
  if (initial && seen.size === 0) {
    items.forEach(ev => seen.add(String(ev.id || ev.link || ev.title || "")));
    saveWatchSeen(seen);
    return;
  }

  for (const ev of items) {
    const id = String(ev.id || ev.link || ev.title || "");
    if (!id || seen.has(id)) continue;

    seen.add(id);

    if (watchEventMatches(ev, settings)) {
      showWatchBrowserNotification(ev);
      addWatchHistory(ev);
    }
  }

  saveWatchSeen(seen);
}

function saveWatchFromUi() {
  const settings = readWatchForm();
  saveWatchSettings(settings);
  renderWatchSummary();
  setWatchMsg("Sledování uloženo. Upozornění se zobrazí u nových odpovídajících událostí.", true);
}

async function testWatchNotification() {
  const ok = await requestBrowserNotifications();
  if (!ok) return;

  showWatchBrowserNotification({
    id: "test-" + Date.now(),
    event_type: "fire",
    title: "Testovací upozornění FireWatch CZ",
    city_text: "Testovací město"
  });

  setWatchMsg("Testovací notifikace odeslána.", true);
}

function wireWatchNotifications() {
  const settings = loadWatchSettings();
  fillWatchForm(settings);
  renderWatchSummary();
  renderWatchHistory();

  document.getElementById("saveWatchBtn")?.addEventListener("click", saveWatchFromUi);
  document.getElementById("enableBrowserNotifBtn")?.addEventListener("click", requestBrowserNotifications);
  document.getElementById("testWatchNotifBtn")?.addEventListener("click", testWatchNotification);
}




// ==============================
// FireWatchCZ Web v2.0 – Professional layout
// ==============================

const WORKSPACE_VIEWS = {
  overview: { title:"Přehled zásahů", description:"Aktuální situace, aktivní a významné zásahy, mapa a poslední události.", sections:["commandOverviewCard","majorEventsCard","eventsTableCard"] },
  events: { title:"Události", description:"Přehledný seznam se stavem, krajem, zdrojem, délkou a ověřením polohy.", sections:["eventsTableCard"] },
  map: { title:"Mapa událostí", description:"Ověřené a přibližné polohy podle krajů a stavu. Události bez polohy zůstávají v seznamu.", sections:["mapCard"] },
  analytics: { title:"Analytika", description:"Trendy, typy, vytížená období, kvalita dat a počasí v jednom pracovním pohledu.", sections:["dailyStatsCard","activeClosedCard","cityRankCard","longestEventsCard","statsProCard","regionalWeatherCard","watchCard"] },
  regions: { title:"Porovnání krajů", description:"Oddělené srovnání zásahů HZS/JPO a všech evidovaných krizových událostí.", sections:["regionComparisonCard"] },
  reports: { title:"Reporty a archiv", description:"Denní, týdenní a měsíční analytické souhrny s filtrováním a PDF exportem.", sections:["reportsArchiveCard"] },
  dispatchStories: { title:"Zprávy ze zásahů", description:"Ověřené aktualizace a odkazy u vybraných zásahů.", sections:["dispatchStoriesCard"] },
  supporters: { title:"Podporovatelé", description:"Poděkování lidem, kteří pomáhají udržet FireWatch CZ v provozu.", sections:["supportersCard"] }
};
const WORKSPACE_SECTION_IDS = [...new Set(Object.values(WORKSPACE_VIEWS).flatMap(view=>view.sections))];
let currentWorkspaceView = "overview";

function filterPeriodLabel(filters=getFiltersFromUi()) {
  return ({today:"Dnes",yesterday:"Včera",last7:"Posledních 7 dní",last30:"Posledních 30 dní",all:"Všechny dostupné"})[filters.day]
    || (filters.day === "custom" && filters.from && filters.to ? `${filters.from} až ${filters.to}` : "Vlastní období");
}
function filterRegionLabel(source=getFiltersFromUi().source) {
  return mapCoverageById.get(source)?.label || "Všechny kraje";
}
function updateWorkspaceContext() {
  const view=WORKSPACE_VIEWS[currentWorkspaceView] || WORKSPACE_VIEWS.overview;
  const filters=getFiltersFromUi();
  document.getElementById("workspaceTitle").textContent=view.title;
  document.getElementById("workspaceDescription").textContent=view.description;
  document.getElementById("workspacePeriod").textContent=filterPeriodLabel(filters);
  document.getElementById("workspaceRegion").textContent=filterRegionLabel(filters.source);
  const freshness=document.getElementById("workspaceFreshness");
  const sourceTime=latestSourceStatus?.last_success || latestSourceStatus?.last_successful_import;
  if(freshness) freshness.textContent=sourceTime ? `Aktualizováno ${formatDate(sourceTime)}` : (lastGoodLoadAt ? `Načteno ${new Date(lastGoodLoadAt).toLocaleTimeString("cs-CZ",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Prague"})}` : "Načítám…");
}
function setWorkspaceView(name,{updateUrl=true,focus=false}={}) {
  if(!WORKSPACE_VIEWS[name]) name="overview";
  const oldView=currentWorkspaceView;
  if (name==="map" && oldView!=="map") mapBackWorkspace=oldView;
  if (name!=="map" && oldView==="map") hideMapWorkspace();
  currentWorkspaceView=name;
  const visible=new Set(WORKSPACE_VIEWS[name].sections);
  for(const id of WORKSPACE_SECTION_IDS){const el=document.getElementById(id);if(el)el.hidden=!visible.has(id);}
  const supporters=document.getElementById("supportersCard");
  if(supporters){supporters.classList.toggle("supportersHidden",name!=="supporters");supporters.setAttribute("aria-hidden",String(name!=="supporters"));}
  document.body.dataset.workspace=name;
  document.querySelectorAll(".fwSidebarNav [data-workspace], .fwPrimaryNav [data-workspace], .fwSecondaryMobileNav [data-workspace]").forEach(button=>{const active=button.dataset.workspace===name;button.classList.toggle("is-active",active);button.setAttribute("aria-current",active?"page":"false");});
  updateWorkspaceContext();
  updateMapWorkbenchControls();
  if(name==="regions"&&!regionComparisonPayload&&!regionComparisonRequest)loadRegionComparison();
  if(name==="dispatchStories") window.FireWatchStories?.open();
  if (name!=="overview" || focus) setLandingVisible(false);
  if (name==="map") showMapWorkspace();
  document.querySelector(".skipLink")?.setAttribute("href",name==="map"?"#mapWorkspaceTitle":"#workspaceTitle");
  if(updateUrl) syncUrlWithFilters();
  if(focus){window.scrollTo({top:0,behavior:name==="map"||matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});document.getElementById(name==="map"?"mapWorkspaceTitle":"workspaceTitle")?.focus?.({preventScroll:true});}
}

function syncUrlWithFilters() {
  const f=getFiltersFromUi(),params=new URLSearchParams();
  if(currentWorkspaceView!=="overview")params.set("view",currentWorkspaceView);
  const story=new URLSearchParams(location.search).get("story");
  if(currentWorkspaceView==="dispatchStories" && story)params.set("story",story);
  if(f.day!=="today")params.set("day",f.day);
  if(f.day==="custom"&&f.from&&f.to){params.set("from",f.from);params.set("to",f.to);}
  if(f.type)params.set("type",f.type);if(f.city)params.set("q",f.city);if(f.district)params.set("district",f.district);if(f.status!=="all")params.set("status",f.status);if(f.source!=="all")params.set("source",f.source);if(f.month)params.set("month",f.month);
  history.replaceState(null,"",`${location.pathname}${params.size?`?${params}`:""}`);
  renderActiveFilterChips();
}
function restoreUiFromUrl() {
  const p=new URLSearchParams(location.search),set=(id,value,allowed)=>{const el=document.getElementById(id);if(el&&value&&(!allowed||allowed.includes(value)))el.value=value;};
  set("daySelect",p.get("day"),["today","yesterday","last7","last30","custom","all"]);set("typeSelect",p.get("type"));set("cityInput",p.get("q"));set("statusSelect",p.get("status"),["all","open","closed"]);set("sourceSelect",p.get("source"),["all",...mapCoverageById.keys()]);set("monthInput",p.get("month"));set("filterFrom",p.get("from"));set("filterTo",p.get("to"));
  activeDistrictFilter=FireWatchData.cleanDistrict(p.get("district"));
  updateMyAreaControls();
  return WORKSPACE_VIEWS[p.get("view")]?p.get("view"):"overview";
}
function toggleCustomDateFields() {
  const custom=document.getElementById("daySelect")?.value==="custom";
  document.querySelectorAll(".customDateField").forEach(el=>el.hidden=!custom);
}
function renderActiveFilterChips() {
  const box=document.getElementById("activeFilterChips");if(!box)return;const f=getFiltersFromUi(),chips=[];
  chips.push({key:"day",label:`Období: ${filterPeriodLabel(f)}`});
  if(f.source!=="all")chips.push({key:"source",label:`Oblast: ${filterRegionLabel(f.source)}`});
  if(f.status!=="all")chips.push({key:"status",label:`Stav: ${f.status==="open"?"aktivní":"ukončené"}`});
  if(f.type)chips.push({key:"type",label:`Typ: ${document.getElementById("typeSelect")?.selectedOptions[0]?.textContent||f.type}`});
  if(f.city)chips.push({key:"city",label:`Hledání: ${f.city}`});
  if(f.district)chips.push({key:"district",label:`Okres: ${f.district}`});
  box.innerHTML=chips.map((chip,index)=>`<button type="button" class="filterChip" data-filter-key="${chip.key}" ${index===0&&chip.key==="day"?'data-period-chip="true"':''}>${escapeHtml(chip.label)}${chip.key==="day"&&f.day==="today"?'':' <span aria-hidden="true">×</span>'}</button>`).join("");
}

function collectMyAreaDistricts(items) {
  for (const item of items) {
    const district=FireWatchData.cleanDistrict(item.district_text);
    if (district && myAreaDistrictSuggestions.size<100) myAreaDistrictSuggestions.set(FireWatchData.districtKey(district),district);
  }
  const list=document.getElementById("myAreaDistrictOptions");
  if (list) list.replaceChildren(...[...myAreaDistrictSuggestions.values()].sort((a,b)=>a.localeCompare(b,"cs")).map(d=>new Option(d,d)));
}

function updateMyAreaControls() {
  const button=document.getElementById("myAreaToggle");
  if (!button) return;
  const isSavedActive=!!savedMyAreaDistrict && FireWatchData.districtKey(activeDistrictFilter)===FireWatchData.districtKey(savedMyAreaDistrict);
  button.setAttribute("aria-pressed",String(isSavedActive));
  button.textContent=savedMyAreaDistrict ? `◎ Moje okolí: ${savedMyAreaDistrict}` : "◎ Moje okolí";
}

function setMyAreaFilter(value,{allRegions=false}={}) {
  activeDistrictFilter=FireWatchData.cleanDistrict(value);
  if (activeDistrictFilter && allRegions) {
    const source=document.getElementById("sourceSelect");
    if (source) source.value="all";
    renderHzsStations();
  }
  updateMyAreaControls();
  updateMapWorkbenchControls();
  renderActiveFilterChips();
  syncUrlWithFilters();
  if(inFlight) eventRegionReloadPending=true;
  else loadAll();
}

function wireMyAreaFilter() {
  const toggle=document.getElementById("myAreaToggle");
  const edit=document.getElementById("myAreaEdit");
  const form=document.getElementById("myAreaForm");
  const input=document.getElementById("myAreaDistrict");
  const error=document.getElementById("myAreaError");
  if (!toggle || !edit || !form || !input || !error) return;
  try {savedMyAreaDistrict=FireWatchData.cleanDistrict(localStorage.getItem(MY_AREA_DISTRICT_KEY));} catch {}
  const show=()=>{
    form.hidden=false;edit.setAttribute("aria-expanded","true");
    input.value=savedMyAreaDistrict;error.textContent="";input.focus();
  };
  const hide=()=>{form.hidden=true;edit.setAttribute("aria-expanded","false");};
  toggle.addEventListener("click",()=>{
    if (!savedMyAreaDistrict) {show();return;}
    const same=FireWatchData.districtKey(activeDistrictFilter)===FireWatchData.districtKey(savedMyAreaDistrict);
    setMyAreaFilter(same?"":savedMyAreaDistrict,{allRegions:true});
  });
  edit.addEventListener("click",()=>form.hidden?show():hide());
  form.addEventListener("submit",event=>{
    event.preventDefault();
    const district=FireWatchData.cleanDistrict(input.value);
    if (!district) {error.textContent="Zadejte platný název okresu.";input.focus();return;}
    savedMyAreaDistrict=district;
    try {localStorage.setItem(MY_AREA_DISTRICT_KEY,district);} catch {}
    hide();
    setMyAreaFilter(district,{allRegions:true});
    toggle.focus();
  });
  updateMyAreaControls();
}

function wireProfessionalLayout() {
  syncAdminVisibility();rerenderCurrentTableForAdminButtons();
  const initialView=restoreUiFromUrl();toggleCustomDateFields();setWorkspaceView(initialView,{updateUrl:false});renderActiveFilterChips();
  document.querySelectorAll("[data-scroll-target]").forEach(btn=>btn.addEventListener("click",()=>{
    const id=btn.dataset.scrollTarget,workspace=btn.dataset.workspace || Object.entries(WORKSPACE_VIEWS).find(([,view])=>view.sections.includes(id))?.[0];
    if(id==="adminBtn"){document.getElementById("adminBtn")?.click();return;}
    showMenu(false);
    if (workspace) setWorkspaceView(workspace,{focus:true});
    if (!btn.dataset.workspace && id) document.getElementById(id)?.scrollIntoView({block:"start"});
  }));
  const filters=document.getElementById("mainFilters"),filterToggle=document.getElementById("filterToggleBtn");
  function showFilters(open) {
    filters.classList.toggle("isOpen",open);
    filterToggle.setAttribute("aria-expanded",String(open));
  }
  filterToggle.addEventListener("click",()=>showFilters(!filters.classList.contains("isOpen")));
  document.getElementById("applyAdvanced").addEventListener("click",()=>document.getElementById("applyBtn").click());
  document.getElementById("daySelect").addEventListener("change",event=>{
    if(event.target.value==="custom") showFilters(true);
    else if(inFlight) eventRegionReloadPending=true;
    else loadAll();
  });
  const more=document.getElementById("fwMore"), tools=document.getElementById("fwTools");
  const menuButtons=document.querySelectorAll("[data-fw-menu]");
  const exportsPanel=document.querySelector(".fwExport");
  const search=document.getElementById("cityInput");
  if ("ResizeObserver" in window) new ResizeObserver(([entry])=>{
    search.placeholder=entry.contentRect.width>190?"Hledat město nebo událost":"Hledat…";
  }).observe(search);
  function showMenu(open) {
    more.hidden=tools.hidden=!open;
    menuButtons.forEach(btn=>btn.setAttribute("aria-expanded",String(open)));
  }
  menuButtons.forEach(btn=>btn.addEventListener("click",()=>{
    showMenu(more.hidden);
    if(!more.hidden) window.scrollTo({top:0,behavior:"instant"});
  }));
  document.addEventListener("click",event=>{
    if(!event.target.closest("[data-fw-menu],#fwTools")) showMenu(false);
    if(!event.target.closest(".fwExport") || event.target.closest(".fwExport button")) exportsPanel.open=false;
  });
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"){showMenu(false);exportsPanel.open=false;}
  });
  document.getElementById("fwRegions").addEventListener("click",event=>{
    event.target.closest("button")?.scrollIntoView({inline:"nearest",block:"nearest"});
  });
  for(const container of ["eventsTbody","eventsMobileList"]) {
    document.getElementById(container).addEventListener("click",event=>{
      if(event.target.closest("button,a,input,select") || window.getSelection()?.toString())return;
      event.target.closest("tr,.eventMobileCard")?.querySelector(".eventDetailBtn")?.click();
    });
  }
  document.getElementById("daySelect")?.addEventListener("change",()=>{toggleCustomDateFields();updateWorkspaceContext();renderActiveFilterChips();});
  document.getElementById("activeFilterChips")?.addEventListener("click",event=>{const key=event.target.closest("[data-filter-key]")?.dataset.filterKey;if(!key)return;if(key==="district"){setMyAreaFilter("");return;}if(key==="day"&&getFiltersFromUi().day==="today")return;const ids={day:"daySelect",source:"sourceSelect",status:"statusSelect",type:"typeSelect",city:"cityInput"};const defaults={day:"today",source:"all",status:"all",type:"",city:""};document.getElementById(ids[key]).value=defaults[key];toggleCustomDateFields();loadAll();});
  let searchTimer;document.getElementById("cityInput")?.addEventListener("input",()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{renderActiveFilterChips();},250);});
  window.addEventListener("popstate",()=>{const view=restoreUiFromUrl();toggleCustomDateFields();setWorkspaceView(view,{updateUrl:false});loadAll();});
}




// ==============================
// FireWatchCZ Web v2.1 – Regionální počasí × události
// ==============================

let __regionalWeatherLastData = null;

function riskLevelClass(level) {
  const l = String(level || "").toLowerCase();
  if (l.includes("vysok")) return "high";
  if (l.includes("střed") || l.includes("stred")) return "medium";
  if (l.includes("zvý") || l.includes("zvys")) return "elevated";
  return "normal";
}

function riskText(risk) {
  if (!risk) return "běžné";
  const impacts = Array.isArray(risk.impacts) && risk.impacts.length ? ` • ${risk.impacts.join(", ")}` : "";
  return `${risk.level || "běžné"} (${Number(risk.score || 0)}/100)${impacts}`;
}

function formatRegionalWeatherDay(day) {
  if (!day) return "—";
  return String(day).split("-").reverse().join(".");
}

function renderRegionalWeather(data) {
  __regionalWeatherLastData = data;
  updateCommandOverview(window.latestItemsSnapshot || [], window.latestStatsSnapshot || null);

  const summaryBox = document.getElementById("regionalWeatherSummary");
  const highlightsBox = document.getElementById("regionalWeatherHighlights");
  const zonesBox = document.getElementById("regionalWeatherZones");
  const detailBox = document.getElementById("regionalWeatherDetail");

  const summary = data.summary || {};
  const zones = data.zones || [];

  if (summaryBox) {
    summaryBox.innerHTML = `
      <div class="regionalWeatherLead">
        <b>${escapeHtml(!zones.length ? "Data o počasí nejsou dostupná." : summary.text || "Regionální počasí načteno.")}</b>
        <span>Zdroj: ${escapeHtml(data.source || "Open‑Meteo")} • období ${escapeHtml(data.period?.start || "")} – ${escapeHtml(data.period?.end || "")}</span>
      </div>
    `;
  }

  if (highlightsBox && !zones.length) highlightsBox.innerHTML = "";
  if (detailBox && !zones.length) detailBox.innerHTML = "";
  if (highlightsBox && zones.length) {
    const strongestWind = summary.strongestWind;
    const strongestRain = summary.strongestRain;
    const mostEvents = summary.mostEvents;
    const highestRisk = summary.highestRisk;
    const tomorrowRisk = summary.tomorrowHighestRisk;

    highlightsBox.innerHTML = `
      <div class="regionalWeatherKpi">
        <span>💨 Nejvyšší vítr</span>
        <b>${escapeHtml(strongestWind?.zoneName || "—")}</b>
        <small>${Math.round(Number(strongestWind?.current?.gustKmh || 0))} km/h nárazy</small>
      </div>
      <div class="regionalWeatherKpi">
        <span>🌧️ Nejvíce srážek teď</span>
        <b>${escapeHtml(strongestRain?.zoneName || "—")}</b>
        <small>${Number(strongestRain?.current?.rainMm || 0).toFixed(1)} mm</small>
      </div>
      <div class="regionalWeatherKpi">
        <span>📍 Nejvíce událostí</span>
        <b>${escapeHtml(mostEvents?.zoneName || "—")}</b>
        <small>${Number(mostEvents?.events?.total || 0)} za období</small>
      </div>
      <div class="regionalWeatherKpi ${riskLevelClass(highestRisk?.current?.risk?.level)}">
        <span>⚠️ Aktuální riziko</span>
        <b>${escapeHtml(highestRisk?.zoneName || "—")}</b>
        <small>${escapeHtml(riskText(highestRisk?.current?.risk))}</small>
      </div>
      <div class="regionalWeatherKpi ${riskLevelClass(tomorrowRisk?.tomorrow?.risk?.level)}">
        <span>🔮 Zítra / 24 h</span>
        <b>${escapeHtml(tomorrowRisk?.zoneName || "—")}</b>
        <small>${escapeHtml(riskText(tomorrowRisk?.tomorrow?.risk))}</small>
      </div>
    `;
  }

  if (zonesBox) {
    zonesBox.innerHTML = zones.map(zone => {
      const risk = zone.current?.risk || {};
      const todayRisk = zone.today?.risk || null;
      const tomorrowRisk = zone.tomorrow?.risk || null;
      return `
        <button type="button" class="regionalZoneCard ${riskLevelClass(risk.level)}" data-weather-zone="${escapeHtml(zone.zoneId)}">
          <div class="regionalZoneHead">
            <strong>${escapeHtml(zone.zoneName)}</strong>
            <span>${escapeHtml(zone.current?.weatherEmoji || "🌡️")} ${escapeHtml(zone.current?.weatherLabel || "")}</span>
          </div>
          <div class="regionalZoneMetrics">
            <span>🌡️ ${Number(zone.current?.temp || 0).toFixed(1)} °C</span>
            <span>💨 ${Math.round(Number(zone.current?.gustKmh || 0))} km/h</span>
            <span>🌧️ ${Number(zone.current?.rainMm || 0).toFixed(1)} mm</span>
            <span>📍 ${Number(zone.events?.total || 0)} událostí</span>
          </div>
          <div class="regionalZoneRisk">
            Dnes: ${escapeHtml(riskText(todayRisk || risk))}
          </div>
          <div class="regionalZoneTomorrow">
            Zítra: ${escapeHtml(riskText(tomorrowRisk))}
          </div>
        </button>
      `;
    }).join("");

    zonesBox.querySelectorAll("[data-weather-zone]").forEach(btn => {
      btn.addEventListener("click", () => {
        const zone = zones.find(z => z.zoneId === btn.getAttribute("data-weather-zone"));
        if (zone) renderRegionalWeatherDetail(zone);
      });
    });
  }

  if (detailBox && zones.length && !detailBox.innerHTML.trim()) {
    renderRegionalWeatherDetail(zones[0], { scroll: false });
  }
}

function renderRegionalWeatherDetail(zone, opts = {}) {
  const box = document.getElementById("regionalWeatherDetail");
  if (!box || !zone) return;

  const insights = zone.insights || [];
  const todayWindows = zone.today?.hourlyRisk || [];
  const tomorrowWindows = zone.tomorrow?.hourlyRisk || [];
  const daily = zone.daily || [];

  box.innerHTML = `
    <div class="regionalDetailHead">
      <div>
        <h3>${escapeHtml(zone.zoneName)}</h3>
        <p>Detail počasí, dnešního rizika, zítřejšího výhledu a vazby na události.</p>
      </div>
      <div class="regionalDetailBadge ${riskLevelClass(zone.current?.risk?.level)}">
        ${escapeHtml(riskText(zone.current?.risk))}
      </div>
    </div>

    <div class="regionalDetailGrid">
      <div class="regionalDetailPanel">
        <h4>Dnešní vývoj</h4>
        ${todayWindows.length ? todayWindows.map(w => `
          <div class="regionalWeatherWindow ${riskLevelClass(w.level)}">
            <b>${escapeHtml(w.window)}</b>
            <span>${escapeHtml(w.weatherEmoji || "")} ${escapeHtml(w.weatherLabel || "")} • ${escapeHtml(riskText(w))}</span>
            <small>nárazy ${Math.round(Number(w.maxGustKmh || 0))} km/h • déšť ${Number(w.rainMm || 0).toFixed(1)} mm</small>
          </div>
        `).join("") : `<div class="muted">Bez hodinové analýzy.</div>`}
      </div>

      <div class="regionalDetailPanel">
        <h4>Následující den</h4>
        ${tomorrowWindows.length ? tomorrowWindows.map(w => `
          <div class="regionalWeatherWindow ${riskLevelClass(w.level)}">
            <b>${escapeHtml(w.window)}</b>
            <span>${escapeHtml(w.weatherEmoji || "")} ${escapeHtml(w.weatherLabel || "")} • ${escapeHtml(riskText(w))}</span>
            <small>nárazy ${Math.round(Number(w.maxGustKmh || 0))} km/h • déšť ${Number(w.rainMm || 0).toFixed(1)} mm</small>
          </div>
        `).join("") : `<div class="muted">Bez výhledu.</div>`}
      </div>
    </div>

    <div class="regionalDetailGrid">
      <div class="regionalDetailPanel">
        <h4>Self analytika regionu</h4>
        ${insights.map(item => `
          <div class="regionalWeatherInsight ${escapeHtml(item.level || "info")}">
            <span>${escapeHtml(item.icon || "🌡️")}</span>
            <div>
              <b>${escapeHtml(item.title || "")}</b>
              <p>${escapeHtml(item.text || "")}</p>
            </div>
          </div>
        `).join("")}
      </div>

      <div class="regionalDetailPanel">
        <h4>Události v regionu</h4>
        <div class="regionalEventStats">
          <div><span>Celkem</span><b>${Number(zone.events?.total || 0)}</b></div>
          <div><span>Technická</span><b>${Number(zone.events?.tech || 0)}</b></div>
          <div><span>Dopravní</span><b>${Number(zone.events?.traffic || 0)}</b></div>
          <div><span>Požár</span><b>${Number(zone.events?.fire || 0)}</b></div>
          <div><span>GPS</span><b>${Number(zone.events?.assignedByGps || 0)}</b></div>
          <div><span>Alias</span><b>${Number(zone.events?.assignedByAlias || 0)}</b></div>
        </div>
      </div>
    </div>

    <div class="regionalDetailPanel">
      <h4>Denní přehled počasí × události</h4>
      <div class="regionalDailyRows">
        ${daily.slice(-14).reverse().map(day => `
          <div class="regionalDailyRow ${riskLevelClass(day.risk?.level)}">
            <span><b>${escapeHtml(formatRegionalWeatherDay(day.day))}</b><small>${escapeHtml(day.weatherEmoji || "")} ${escapeHtml(day.weatherLabel || "")}</small></span>
            <span>🌡️ ${Number(day.avgTemp || 0).toFixed(1)} °C</span>
            <span>💨 ${Math.round(Number(day.maxGustKmh || 0))} km/h</span>
            <span>🌧️ ${Number(day.rainMm || 0).toFixed(1)} mm</span>
            <span>📍 ${Number(day.events?.total || 0)} událostí</span>
          </div>
        `).join("")}
      </div>
    </div>
  `;

  if (opts.scroll !== false) { try { box.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch {} }
}

async function loadRegionalWeather() {
  const btn = document.getElementById("loadRegionalWeatherBtn");
  const old = btn?.textContent || "Načíst regionální počasí";
  const days = document.getElementById("regionalWeatherDays")?.value || "30";
  const summary = document.getElementById("regionalWeatherSummary");
  const zones = document.getElementById("regionalWeatherZones");
  const detail = document.getElementById("regionalWeatherDetail");
  const highlights = document.getElementById("regionalWeatherHighlights");

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Načítám…";
    }

    if (summary) summary.innerHTML = `<div class="regionalWeatherLoading">Načítám počasí pro regiony Středočeského kraje…</div>`;
    if (zones) zones.innerHTML = "";
    if (detail) detail.innerHTML = "";
    if (highlights) highlights.innerHTML = "";

    const r = await fetch(`/api/weather/regions/anomalies?days=${encodeURIComponent(days)}&_=${Date.now()}`, { cache: "no-store" });
    const j = await r.json();

    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "regional weather failed");

    renderRegionalWeather(j.weather);
  } catch (e) {
    renderRegionalWeather({ zones: [] });
    if (summary) summary.innerHTML = `<div class="err">Regionální počasí se nepodařilo načíst: ${escapeHtml(String(e.message || e))}</div>`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

function wireRegionalWeather() {
  document.getElementById("loadRegionalWeatherBtn")?.addEventListener("click", loadRegionalWeather);
  document.getElementById("regionalWeatherDays")?.addEventListener("change", loadRegionalWeather);
  loadRegionalWeather();
}




// ==============================
// FireWatchCZ Web v2.2 – zpětný přepočet významných událostí
// ==============================


function setMajorBackfillStatus(text) {
  ["majorBackfillStatus", "adminMajorBackfillStatus"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text || "";
  });
}

async function runMajorEventsBackfill(event) {
  if (!window.confirm("Přepočet může změnit uložené stupně a stavy výjezdů. Pokračovat?")) return;
  const btn = event?.currentTarget || document.getElementById("majorBackfillBtn");
  const status = document.getElementById("majorBackfillStatus");
  const adminStatus = document.getElementById("adminMajorBackfillStatus");
  const old = btn?.textContent || "Přepočítat významné události";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Přepočítávám…";
    }
    setMajorBackfillStatus("Procházím uložené události v databázi…");

    const r = await fetch("/api/admin/major-events/backfill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ limit: 10000 })
    });
    const j = await r.json();

    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "backfill failed");

    setMajorBackfillStatus(`Hotovo: zkontrolováno ${j.scanned}, upraveno ${j.updated}, významné ${j.major}, znovu otevřeno ${j.reopened}.`);

    await loadAll();
  } catch (e) {
    setMajorBackfillStatus(`Nepodařilo se přepočítat: ${String(e.message || e)}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

async function reloadMajorEventsFromServer() {
  const status = document.getElementById("majorBackfillStatus");
  try {
    setMajorBackfillStatus("Načítám významné události…");
    const r = await fetch("/api/admin/major-events?limit=50", { credentials: "include", cache: "no-store" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "major list failed");
    renderMajorEvents(j.items || []);
    setMajorBackfillStatus(`Načteno ${Number(j.items?.length || 0)} významných událostí.`);
  } catch (e) {
    setMajorBackfillStatus(`Nepodařilo se načíst významné události: ${String(e.message || e)}`);
  }
}

function wireMajorEventsBackfill() {
  document.getElementById("majorBackfillBtn")?.addEventListener("click", runMajorEventsBackfill);
  document.getElementById("adminMajorBackfillBtn")?.addEventListener("click", runMajorEventsBackfill);
  document.getElementById("majorReloadBtn")?.addEventListener("click", reloadMajorEventsFromServer);
  document.getElementById("adminMajorReloadBtn")?.addEventListener("click", reloadMajorEventsFromServer);
}




// ==============================
// FireWatchCZ v2.3 – přehlednější hlavní stránka
// ==============================

function updateCommandOverview(items = [], stats = null) {
  const status = document.getElementById("commandOverviewStatus");
  const lastUpdate = document.getElementById("overviewLastUpdate");
  const mapCount = document.getElementById("overviewMapCount");
  const majorCount = document.getElementById("overviewMajorCount");
  const openCount = document.getElementById("overviewOpenCount");
  const closedCount = document.getElementById("overviewClosedCount");
  const totalCount = document.getElementById("overviewTotalCount");
  const missingCount = document.getElementById("overviewMissingCount");
  const weatherRisk = document.getElementById("overviewWeatherRisk");
  const primary = document.getElementById("overviewPrimaryIncident");
  const filterLabel = document.getElementById("overviewFilterLabel");
  const dataHealth = document.getElementById("overviewDataHealth");

  const safeItems = Array.isArray(items) ? items : [];
  const mapped = safeItems.filter(x => typeof hasValidCoords === "function" ? hasValidCoords(x) : (Number.isFinite(Number(x.lat)) && Number.isFinite(Number(x.lon)))).length;
  const missing = Math.max(0, safeItems.length - mapped);
  const major = safeItems.filter(x => typeof isMajorEventItem === "function" ? isMajorEventItem(x) : false).length;
  const open = safeItems.filter(x => FireWatchData.isActive(x)).length;
  const closed = safeItems.filter(x => !!x.is_closed).length;
  const carryover = safeItems.filter(x => typeof isImportantCarryoverEvent === "function" && isImportantCarryoverEvent(x) && (x.is_carryover_active || Number(x.carryover_days || 0) > 0)).length;

  if (mapCount) mapCount.textContent = `${mapped}`;
  if (majorCount) majorCount.textContent = `${major}`;
  if (openCount) openCount.textContent = `${open}`;
  if (closedCount) closedCount.textContent = `${closed}`;
  if (totalCount) totalCount.textContent = `${safeItems.length}`;
  if (missingCount) missingCount.textContent = `${missing}`;

  if (status) {
    const state = open > 0 ? "AKTIVNÍ PROVOZ" : "KLIDOVÝ PŘEHLED";
    status.textContent = `${state} • ${safeItems.length} záznamů`;
  }

  if (lastUpdate) {
    try {
      lastUpdate.textContent = `aktualizováno ${new Intl.DateTimeFormat("cs-CZ", { timeZone:"Europe/Prague", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(lastGoodLoadAt || Date.now()))}`;
    } catch {
      lastUpdate.textContent = "aktualizováno nyní";
    }
  }

  if (filterLabel) {
    const f = typeof getFiltersFromUi === "function" ? getFiltersFromUi() : {};
    const dayMap = { today: "dnes", yesterday: "včera", last7:"7 dní", last30:"30 dní", custom:`${f.from||"?"}–${f.to||"?"}`, all: "vše" };
    const statusMap = { all: "vše", open: "aktivní", closed: "ukončené" };
    filterLabel.textContent = `Filtr: ${dayMap[f.day] || f.day || "—"} • ${f.type || "vše"} • ${statusMap[f.status] || f.status || "vše"}${f.city ? ` • ${f.city}` : ""}`;
  }

  if(dataHealth){
    const time=latestSourceStatus?.last_success;
    const stale=!time || Date.now()-new Date(time).getTime()>20*60000;
    dataHealth.textContent=time ? 'Poslední import: '+formatDate(time)+(stale?' · zdroj může být zastaralý':'') : 'Poslední úspěšný import zatím není známý';dataHealth.className=stale?'warn':'ok';
    const signal=document.getElementById('dataSourceSignal');if(signal){signal.textContent=stale?'● Ověřte čerstvost zdroje':'● Zdroj aktualizován';signal.className='v29Signal '+(stale?'warn':'ok');}
  }

  if (primary) {
    const openSorted = safeItems
      .filter(x => FireWatchData.isActive(x))
      .map(x => ({ ...x, __duration: typeof liveDurationForEvent === "function" ? Number(liveDurationForEvent(x) || 0) : Number(x.duration_min || 0) }))
      .sort((a, b) => b.__duration - a.__duration);

    if (openSorted.length) {
      const it = openSorted[0];
      const meta = typeof typeMeta === "function" ? typeMeta(it.event_type) : { emoji: "•" };
      primary.innerHTML = `<strong>${meta.emoji || "•"} ${escapeHtml(it.title || "Aktivní zásah")}</strong><span>${escapeHtml(it.city_text || it.place_text || "")} • ${durationHtml(it)}${carryover ? ` • přesah ${carryover}` : ""}</span>`;
    } else {
      primary.innerHTML = `<strong>✅ Bez aktivního zásahu</strong><span>${closed} ukončených v aktuálním filtru</span>`;
    }
  }

  if (weatherRisk && __regionalWeatherLastData?.summary?.highestRisk) {
    const z = __regionalWeatherLastData.summary.highestRisk;
    const coverage = __regionalWeatherLastData.coverage;
    weatherRisk.textContent = coverage?.status === "partial"
      ? `Počasí: ${coverage.available} z ${coverage.total} oblastí`
      : `Počasí: ${z.zoneName || "bez zvýšeného rizika"}`;
  } else if (weatherRisk) {
    weatherRisk.textContent = __regionalWeatherLastData ? "Počasí: data nejsou dostupná" : "Počasí: načítá se";
  }
}






let __manualMapPickMode = false;
let __manualMapPickMarker = null;

function setManualCoords(lat, lon) {
  const latInput = document.getElementById("manualEventLat");
  const lonInput = document.getElementById("manualEventLon");
  if (latInput) latInput.value = Number(lat).toFixed(6);
  if (lonInput) lonInput.value = Number(lon).toFixed(6);

  const hint = document.getElementById("manualCoordsHint");
  if (hint) hint.textContent = `Vybraná pozice: ${Number(lat).toFixed(6)}, ${Number(lon).toFixed(6)}`;

  if (map && window.L) {
    if (__manualMapPickMarker) {
      __manualMapPickMarker.setLatLng([Number(lat), Number(lon)]);
    } else {
      __manualMapPickMarker = L.marker([Number(lat), Number(lon)], {
        title: "Ručně vybraná poloha výjezdu"
      }).addTo(map);
    }
  }
}

function clearManualCoordsInputs() {
  const latInput = document.getElementById("manualEventLat");
  const lonInput = document.getElementById("manualEventLon");
  if (latInput) latInput.value = "";
  if (lonInput) lonInput.value = "";

  const hint = document.getElementById("manualCoordsHint");
  if (hint) hint.textContent = "Souřadnice budou ponechané prázdné / smažou se po uložení.";

  if (__manualMapPickMarker && map) {
    try { map.removeLayer(__manualMapPickMarker); } catch {}
    __manualMapPickMarker = null;
  }
}

function startManualMapPick() {
  if (!showMapForAdminPick(restoreManualModalAfterMapPick)) {
    const hint=document.getElementById("manualCoordsHint");
    if(hint) hint.textContent="Mapu se nepodařilo otevřít. Souřadnice lze zadat ručně.";
    return;
  }
  __manualMapPickMode = true;

  const back = document.getElementById("manualEventModalBackdrop");
  if (back) back.style.display = "none";

  const restore = document.getElementById("restoreAdminPanelBtn");
  if (restore) {
    restore.style.display = "";
    restore.textContent = "Zpět k úpravě výjezdu";
  }

  const hint = document.getElementById("manualCoordsHint");
  if (hint) hint.textContent = "Režim výběru na mapě aktivní. Klikni do mapy na místo výjezdu.";

  map.getContainer().classList.add("mapPickMode");
  manualMapPickHandler=ev=>{
    setManualCoords(ev.latlng.lat,ev.latlng.lng);
    restoreManualModalAfterMapPick();
  };
  map.once("click",manualMapPickHandler);
}

function restoreManualModalAfterMapPick() {
  __manualMapPickMode = false;
  if(map&&manualMapPickHandler) map.off("click",manualMapPickHandler);
  manualMapPickHandler=null;
  map?.getContainer().classList.remove("mapPickMode");
  restoreWorkspaceAfterMapPick();
  const modal = document.getElementById("manualEventModalBackdrop");
  if (modal) modal.style.display = "flex";
  const restore = document.getElementById("restoreAdminPanelBtn");
  if (restore) restore.style.display = "none";
}

// ==============================
// FireWatchCZ Web v2.4 – ruční editace události
// ==============================

let __manualEventCurrentId = null;

function toLocalDateTimeInput(value) {return FireWatchData.pragueInput(value);}
function fromLocalDateTimeInput(value) {return FireWatchData.pragueIso(value);}

function syncManualEndInput() {
  const mode = document.getElementById("manualEventStatusMode")?.value || "auto";
  const end = document.getElementById("manualEventEnd");
  const endLabel = document.getElementById("manualEventEndLabel");
  const endHint = document.getElementById("manualEventEndHint");

  if (!end) return;

  if (mode === "open") {
    end.value = "";
    end.disabled = true;
    endLabel?.classList.add("is-disabled");
    if (endHint) endHint.textContent = "Aktivní zásah nemá konec. Délka se počítá průběžně od začátku do aktuálního času.";
  } else {
    end.disabled = false;
    endLabel?.classList.remove("is-disabled");
    if (endHint) endHint.textContent = "U aktivního zásahu se konec nevyplňuje. Doplní se až po ukončení.";
  }
}

function updateManualEventComputed() {
  syncManualEndInput();

  const box = document.getElementById("manualEventComputed");
  if (!box) return;

  const mode = document.getElementById("manualEventStatusMode")?.value || "auto";
  const startValue = document.getElementById("manualEventStart")?.value || "";
  const endValue = document.getElementById("manualEventEnd")?.value || "";

  const start = startValue ? new Date(startValue) : null;
  const end = endValue ? new Date(endValue) : null;

  if (!start || Number.isNaN(start.getTime())) {
    box.textContent = "Délka se spočítá po zadání začátku zásahu.";
    return;
  }

  if (mode === "open") {
    const minutes = Math.max(0, Math.round((new Date() - start) / 60000));
    box.textContent = `Zásah je nastavený jako AKTIVNÍ. Konec není potřeba zadávat. Průběžná délka: ${formatDuration(minutes)}.`;
    return;
  }

  if (mode === "closed") {
    if (!end || Number.isNaN(end.getTime())) {
      box.textContent = "U ukončeného zásahu můžeš zadat konec. Když ho necháš prázdný, při uložení se použije aktuální čas.";
      return;
    }
    if (end < start) {
      box.textContent = "Pozor: konec zásahu je před začátkem.";
      return;
    }
    const minutes = Math.max(0, Math.round((end - start) / 60000));
    box.textContent = `Nová délka zásahu: ${formatDuration(minutes)}.`;
    return;
  }

  box.textContent = "Automatika ponechá aktuální stav, ručně se uloží hlavně stupeň poplachu a významnost.";
}

async function openManualEventEditor(id) {
  if (!id) return;
  __manualEventCurrentId = id;

  const back = document.getElementById("manualEventModalBackdrop");
  const status = document.getElementById("manualEventStatus");
  const info = document.getElementById("manualEventInfo");
  const closeOnly = document.getElementById("manualEventCloseOnlyBtn");
  if (closeOnly) closeOnly.hidden = true;

  try {
    if (back) back.style.display = "flex";
    if (status) status.textContent = "Načítám událost…";

    const r = await fetch(`/api/admin/events/${encodeURIComponent(id)}/manual`, {
      credentials: "include",
      cache: "no-store"
    });
    const j = await r.json();

    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "manual event load failed");

    const ev = j.event;
    if (closeOnly) closeOnly.hidden = !(ev.source === "stredocesky" && ev.source_kind === "esp" && !ev.is_closed && !ev.end_time_iso && !ev.manual_status_override);

    if (info) {
      info.innerHTML = `
        <b>${escapeHtml(ev.title || "")}</b>
        <span>${escapeHtml(ev.city_text || ev.place_text || "")} • ${escapeHtml(ev.status_text || "")}</span>
        <small>ID: ${escapeHtml(ev.id || "")}</small>
      `;
    }

    const mode = ev.status_source === "manual"
      ? (ev.is_closed ? "closed" : "open")
      : "auto";

    document.getElementById("manualEventStatusMode").value = mode;
    document.getElementById("manualEventAlarmLevel").value = ev.alarm_level ? String(ev.alarm_level) : "";
    document.getElementById("manualEventIsMajor").checked = !!ev.is_major_event;
    document.getElementById("manualEventMajorReason").value = ev.major_reason || "";
    document.getElementById("manualEventStart").value = toLocalDateTimeInput(ev.start_time_iso);
    document.getElementById("manualEventEnd").value = toLocalDateTimeInput(ev.end_time_iso);

    const latInput = document.getElementById("manualEventLat");
    const lonInput = document.getElementById("manualEventLon");
    const lat = FireWatchData.coordinate(ev.lat);
    const lon = FireWatchData.coordinate(ev.lon);
    if (latInput) latInput.value = Number.isFinite(lat) ? lat.toFixed(6) : "";
    if (lonInput) lonInput.value = Number.isFinite(lon) ? lon.toFixed(6) : "";

    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      setManualCoords(lat, lon);
    } else {
      const hint = document.getElementById("manualCoordsHint");
      if (hint) hint.textContent = "Tento výjezd zatím nemá uloženou pozici. Zadej souřadnice nebo klikni na mapu.";
      if (__manualMapPickMarker && map) {
        try { map.removeLayer(__manualMapPickMarker); } catch {}
        __manualMapPickMarker = null;
      }
    }

    if (status) status.textContent = "";
    syncManualEndInput();
    updateManualEventComputed();
  } catch (e) {
    if (status) status.textContent = `Nepodařilo se načíst událost: ${String(e.message || e)}`;
  }
}

function closeManualEventEditor() {
  const back = document.getElementById("manualEventModalBackdrop");
  if (back) back.style.display = "none";
  __manualEventCurrentId = null;
}

async function saveManualEventEditor(statusOnly = false) {
  if (!__manualEventCurrentId) return;

  const status = document.getElementById("manualEventStatus");
  const btn = document.getElementById(statusOnly ? "manualEventCloseOnlyBtn" : "manualEventSaveBtn");
  const old = btn?.textContent || "Uložit a přepočítat";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Ukládám…";
    }
    if (status) status.textContent = "Ukládám ruční úpravu…";

    const manualStatusMode = document.getElementById("manualEventStatusMode")?.value || "auto";
    const payload = {
      statusMode: manualStatusMode,
      alarmLevel: document.getElementById("manualEventAlarmLevel")?.value || "",
      isMajorEvent: !!document.getElementById("manualEventIsMajor")?.checked,
      majorReason: document.getElementById("manualEventMajorReason")?.value || "",
      startTimeIso: fromLocalDateTimeInput(document.getElementById("manualEventStart")?.value || ""),
      endTimeIso: manualStatusMode === "open" ? null : fromLocalDateTimeInput(document.getElementById("manualEventEnd")?.value || ""),
      lat: document.getElementById("manualEventLat")?.value || "",
      lon: document.getElementById("manualEventLon")?.value || "",
      clearCoords: !document.getElementById("manualEventLat")?.value && !document.getElementById("manualEventLon")?.value
    };

    const r = await fetch(`/api/admin/events/${encodeURIComponent(__manualEventCurrentId)}/manual`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(statusOnly ? {statusOnly:true,statusMode:'closed'} : payload)
    });
    const j = await r.json();

    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "manual event save failed");

    if (status) status.textContent = "Uloženo. Přepočítávám přehled…";
    await loadAll(true);
    closeManualEventEditor();
  } catch (e) {
    if (status) status.textContent = `Nepodařilo se uložit: ${String(e.message || e)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}



function wireManualEventEditorDelegated() {
  if (window.__manualEventDelegatedBound) return;
  window.__manualEventDelegatedBound = true;

  document.addEventListener("click", (ev) => {
    const target = ev.target;
    if (!target) return;

    if (target.closest?.("#manualEventCloseBtn") || target.closest?.("#manualEventCancelBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      closeManualEventEditor();
      return;
    }

    if (target.closest?.("#manualEventCloseOnlyBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      saveManualEventEditor(true);
      return;
    }

    if (target.closest?.("#manualEventSaveBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      saveManualEventEditor();
      return;
    }

    if (target.closest?.("#manualPickOnMapBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      startManualMapPick();
      return;
    }

    if (target.closest?.("#manualClearCoordsBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      clearManualCoordsInputs();
      return;
    }

    if (target.closest?.("#restoreAdminPanelBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      restoreManualModalAfterMapPick();
      return;
    }
  });

  document.addEventListener("change", (ev) => {
    const id = ev.target?.id;
    if (["manualEventStatusMode", "manualEventStart", "manualEventEnd"].includes(id)) {
      updateManualEventComputed();
    }
  });

  document.addEventListener("input", (ev) => {
    const id = ev.target?.id;
    if (["manualEventStart", "manualEventEnd"].includes(id)) {
      updateManualEventComputed();
    }
  });
}


function wireManualEventEditor() {
  wireManualEventEditorDelegated();
  document.getElementById("manualEventCloseBtn")?.addEventListener("click", (ev) => { ev.preventDefault(); closeManualEventEditor(); });
  document.getElementById("manualEventCancelBtn")?.addEventListener("click", (ev) => { ev.preventDefault(); closeManualEventEditor(); });
  document.getElementById("manualEventSaveBtn")?.addEventListener("click", (ev) => { ev.preventDefault(); saveManualEventEditor(); });
  document.getElementById("manualPickOnMapBtn")?.addEventListener("click", (ev) => { ev.preventDefault(); startManualMapPick(); });
  document.getElementById("manualClearCoordsBtn")?.addEventListener("click", (ev) => { ev.preventDefault(); clearManualCoordsInputs(); });
  document.getElementById("restoreAdminPanelBtn")?.addEventListener("click", (ev) => { ev.preventDefault(); restoreManualModalAfterMapPick(); });

  ["manualEventStatusMode", "manualEventStart", "manualEventEnd"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", updateManualEventComputed);
    document.getElementById(id)?.addEventListener("input", updateManualEventComputed);
  });

  document.getElementById("manualEventAlarmLevel")?.addEventListener("change", () => {
    const level = Number(document.getElementById("manualEventAlarmLevel")?.value || 0);
    const isMajor = document.getElementById("manualEventIsMajor");
    const reason = document.getElementById("manualEventMajorReason");
    if (isMajor && level >= 3) isMajor.checked = true;
    if (reason && level >= 3 && !reason.value.trim()) {
      reason.value = level >= 4 ? "IV. / zvláštní stupeň poplachu" : "III. stupeň poplachu";
    }
  });
}




// ==============================
// FireWatchCZ v2.4 fix – viditelný admin seznam pro ruční úpravy
// ==============================

let __manualQuickItems = [];


function renderManualQuickListTarget(listId, statusId, searchId, items = __manualQuickItems) {
  const list = document.getElementById(listId);
  const status = document.getElementById(statusId);
  if (!list) return;

  const q = String(document.getElementById(searchId)?.value || "").toLowerCase().trim();
  const filtered = items.filter((it) => {
    if (!q) return true;
    return `${it.title || ""} ${it.city_text || ""} ${it.place_text || ""} ${it.status_text || ""}`.toLowerCase().includes(q);
  });

  if (status) status.textContent = `${filtered.length} / ${items.length} událostí`;

  if (!filtered.length) {
    list.innerHTML = `<div class="muted">Žádná událost pro zadaný filtr.</div>`;
    return;
  }

  list.innerHTML = filtered.slice(0, 80).map((it) => {
    const meta = typeMeta(it.event_type);
    const alarm = alarmLevelBadge(it, "peak");
    return `
      <div class="manualQuickItem ${isMajorEventItem(it) ? "is-major" : ""}">
        <div>
          <b>${meta.emoji} ${escapeHtml(it.title || "")}</b>
          <span>${escapeHtml(it.city_text || it.place_text || "")} • ${statusEmoji(it)} ${escapeHtml(statusLabelForEvent(it))}</span>
          <small>${escapeHtml(formatDate(it.pub_date))} ${alarm ? " • " : ""}${alarm}</small>
        </div>
        <button type="button" class="btn primary miniBtn manualQuickEditBtn" data-event-id="${escapeHtml(it.id || "")}">Upravit stav / stupeň</button>
      </div>
    `;
  }).join("");

  list.querySelectorAll(".manualQuickEditBtn").forEach((btn) => {
    btn.addEventListener("click", () => openManualEventEditor(btn.getAttribute("data-event-id")));
  });
}


function renderManualQuickList(items = __manualQuickItems) {
  renderManualQuickListTarget("manualQuickList", "manualQuickStatus", "manualQuickSearch", items);
  renderManualQuickListTarget("adminManualQuickList", "adminManualQuickStatus", "adminManualQuickSearch", items);
}

async function loadManualQuickEvents() {
  const btns = [
    document.getElementById("manualQuickLoadBtn"),
    document.getElementById("adminManualQuickLoadBtn")
  ].filter(Boolean);
  const old = btns.map((b) => b.textContent);
  const status = document.getElementById("manualQuickStatus");

  try {
    btns.forEach((b) => {
      b.disabled = true;
      b.textContent = "Načítám…";
    });
    if (status) status.textContent = "Načítám poslední události…";

    // Použijeme aktuální veřejný endpoint s limitem; admin edit je stále chráněný vlastním endpointem.
    const params = new URLSearchParams({
      day: "all",
      type: "all",
      status: "all",
      limit: "300",
      _: String(Date.now())
    });

    const r = await fetch(`/api/events?${params.toString()}`, { credentials: "include", cache: "no-store" });
    const j = await r.json();

    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "events load failed");

    __manualQuickItems = Array.isArray(j.items) ? j.items : [];
    renderManualQuickList(__manualQuickItems);

    const adminList = document.getElementById("adminManualQuickList");
    const adminModalVisible = document.getElementById("modalBackdrop")?.style.display !== "none" && adminList;
    if (!adminModalVisible) {
      const card = document.getElementById("manualEventQuickCard");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (e) {
    if (status) status.textContent = `Nepodařilo se načíst: ${String(e.message || e)}`;
  } finally {
    btns.forEach((b, i) => {
      b.disabled = false;
      b.textContent = old[i] || "Načíst";
    });
  }
}

function wireManualQuickEditList() {
  document.getElementById("manualQuickLoadBtn")?.addEventListener("click", loadManualQuickEvents);
  document.getElementById("adminManualQuickLoadBtn")?.addEventListener("click", loadManualQuickEvents);
  document.getElementById("manualQuickSearch")?.addEventListener("input", () => renderManualQuickList());
  document.getElementById("adminManualQuickSearch")?.addEventListener("input", () => renderManualQuickList());
}




// ==============================
// FireWatchCZ v2.5 – vlastní detail události a poznámky
// ==============================

let __eventDetailCurrentId = null;
let __eventDetailCurrentEvent = null;

async function openEventDetailModal(id) {
  if (!id) return;
  __eventDetailCurrentId = id;

  const back = document.getElementById("eventDetailModalBackdrop");
  const status = document.getElementById("eventDetailStatus");
  const header = document.getElementById("eventDetailHeader");
  const summary = document.getElementById("eventDetailSummary");
  const publicText = document.getElementById("eventDetailPublicText");

  try {
    if (back) back.style.display = "flex";
    if (status) status.textContent = "Načítám detail…";
    if (header) header.innerHTML = "";
    if (summary) summary.innerHTML = "";
    if (publicText) publicText.innerHTML = `<div class="muted">Načítám…</div>`;

    const r = await fetch(`/api/events/${encodeURIComponent(id)}/detail`, {
      credentials: "include",
      cache: "no-store"
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "detail load failed");

    const ev = j.event;
    __eventDetailCurrentEvent = ev;
    const plan=ev.response_plan,planUrl=plan?.source?.url?FireWatchData.safeLink(plan.source.url):'';
    const planNames=Array.isArray(plan?.units)&&plan.units.length ? plan.units.join(", ") : "";
    const planNote=planNames
      ? (plan.kind==="baseline_only"
        ? "Zdroj stupeň neuvádí. Zobrazen je výchozí I. stupeň plánu."
        : "Výpis plánu pro "+plan.grade+" stupeň.")+" Nejde o potvrzené vyslání ani přítomnost na místě."
      : "Pro toto místo a stupeň nemáme ověřený výpis jednotek. Podívej se do oficiálního plánu kraje.";

    const meta = typeMeta(ev.event_type);
    if (header) {
      header.innerHTML = `
        <div>
          <h3>${meta.emoji} ${escapeHtml(ev.title || "")}</h3>
          <p>${escapeHtml(ev.geo_municipality || ev.city_text || ev.place_text || "")} • ${statusEmoji(ev)} ${escapeHtml(statusLabelForEvent(ev))}</p>
        </div>
        <div>${alarmLevelBadge(ev)}</div>
      `;
    }

    if (summary) {
      summary.innerHTML = `
        ${eventDetailLine(ev.time_label || "Čas události", detailDateText(ev.source_updated_at || ev.pub_date || ev.created_at))}
        ${ev.reported_at ? eventDetailLine("Ohlášeno zdrojem", detailDateText(ev.reported_at)) : ""}
        ${eventDetailLine("Začátek", detailDateText(ev.start_time_iso))}
        ${eventDetailLine("Konec", !ev.closure_inferred && ev.is_closed && (ev.end_time_source || ["rss_end_time","esp_duration","explicit","manual"].includes(ev.duration_source)) ? detailDateText(ev.end_time_iso) : "—")}
        ${ev.registered_at ? eventDetailLine("První registrace", detailDateText(ev.registered_at)) : ev.duration_is_estimate && ev.first_seen_at ? eventDetailLine("První zachycení FireWatch", detailDateText(ev.first_seen_at)) : ""}
        ${!ev.closure_inferred && ev.closed_observed_at ? eventDetailLine("Zjištěné ukončení", detailDateText(ev.closed_observed_at)) : ""}
        ${ev.duration_source === "first_seen_to_closed_observed_estimate" && ev.status_changed_at ? eventDetailLine("Ukončení zaznamenáno FireWatch", detailDateText(ev.status_changed_at)) : ""}
        ${eventDetailLine("Obec", ev.geo_municipality || ev.city_text || "")}
        ${eventDetailLine("Část obce / ulice", [ev.city_part, ev.street].filter(Boolean).join(" · ") || "—")}
        ${eventDetailLine("Místo / upřesnění", ev.geo_detail || ev.place_text || "—")}
        ${eventDetailLine("Okres", ev.district_text || "—")}
        ${ev.source_kind === "plzen_public_map" && ev.city_text ? '<div class="hint">Obec a okres: výřez <a href="https://ags.cuzk.gov.cz/arcgis/rest/services/RUIAN/MapServer/12" target="_blank" rel="noopener noreferrer">ČÚZK / RÚIAN</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. Nejde o adresu zásahu.</div>' : ""}
        ${eventDetailLine("Poloha", ev.geo_label || "Poloha na mapě nebyla spolehlivě určena.")}
        ${eventDetailLine("Typ", `${meta.emoji} ${meta.label || ev.event_type || ""}`)}
        ${eventDetailLine("Podtyp", ev.subtype || "—")}
        ${eventDetailLine("Stav", FireWatchData.pardubickyOnScene(ev) ? "SaP na místě (síly a prostředky na místě)" : statusLabelForEvent(ev))}
        ${ev.source === "pardubicky" && ev.esp_first_observed_open ? eventDetailLine("První potvrzení aktivity (ESP)", detailDateText(ev.esp_first_observed_at)) : ""}
        ${ev.source === "pardubicky" && ev.esp_closed_observed_at ? eventDetailLine("Potvrzení ukončení (ESP)", detailDateText(ev.esp_closed_observed_at)) : ""}
        ${ev.manual_status_override || ev.activity_stale ? eventDetailLine("Poslední stav zdroje", ev.source_status || "neznámý") : ""}
        ${ev.activity_stale ? eventDetailLine("Poslední potvrzení aktivity", detailDateText(ev.esp_observed_at || ev.first_seen_at)) : ""}
        ${ev.reconciliation_error === "esp_rss_missing" ? eventDetailLine("Ověření zdroje", "Záznam už není v aktuálním RSS; ukončení nebylo potvrzeno.") : ev.source_record_unavailable ? eventDetailLine("Ověření zdroje", "Zdrojový záznam již není dostupný; poslední známý stav byl zachován.") : ev.reconciliation_error ? eventDetailLine("Ověření zdroje", "Dočasně se nepodařilo ověřit; poslední známý stav byl zachován.") : ""}
        ${eventDetailLine("Zdroj / oblast", `${sourceLabel(ev)}${ev.region ? ` · ${ev.region}` : ""}`)}
        ${eventDetailLine("Stanice", ev.station_id ? (ev.station_name || ev.station_id) : "Stanice není v databázi")}
        ${eventDetailLine(ev.source === "pardubicky" ? "Jednotky podle HZS" : "Jednotky uvedené zdrojem", Array.isArray(ev.responding_units) && ev.responding_units.length ? ev.responding_units.join(", ") : "—")}
        ${planNames ? eventDetailLine("Předurčené jednotky podle plánu", planNames) : ""}
        ${planNames ? eventDetailLine("Území v poplachovém plánu", plan.place) : ""}
        ${planUrl ? eventDetailLine("Výklad plánu", planNote) : ""}
        ${planUrl ? '<div class="eventDetailLine"><span>Zdroj plánu</span><a target="_blank" rel="noopener noreferrer" href="'+escapeHtml(planUrl)+'">'+escapeHtml(plan.source.title)+'</a></div>' : ""}
        ${ev.cross_region_assistance ? eventDetailLine("Mezikrajská výpomoc", "Potvrzena zdrojem nebo ručním ověřením") : ""}
        ${eventDetailLine("Kategorie", `${typeMeta(ev.event_type).label}${ev.is_jpo_event === false ? " · ostatní krizová událost" : " · JPO / HZS"}`)}
        ${ev.closure_inferred ? eventDetailLine("Vyhodnocení stavu", "Pravděpodobně ukončeno – starý záznam bez potvrzené aktivity. Čas ukončení není známý.") : ""}
        ${ev.source==="stredocesky" ? `<div class="eventDetailLine"><span>Délka</span><b>${durationHtml(ev)}</b></div>` : ""}
        ${eventDetailLine(ev.editorial_alarm ? "Nejvyšší vyhlášený stupeň" : "Stupeň poplachu", alarmNumber(ev) ? ev.alarm_level_text || alarmDisplayShort[alarmNumber(ev)] : missingAlarmDisplayText(ev))}
        ${ev.editorial_alarm ? eventDetailLine("Poslední potvrzený stupeň podle HZS", ev.editorial_alarm.label) : ""}
        ${ev.editorial_alarm?.url ? '<div class="eventDetailLine"><span>Zdroj aktualizace stupně</span><a target="_blank" rel="noopener noreferrer" href="'+escapeHtml(ev.editorial_alarm.url)+'">HZS Středočeského kraje</a></div>' : ""}
        ${eventDetailLine("Význam", ev.major_reason || (ev.is_major_event ? "významná událost" : ""))}
      `;
    }

    const savedText = ev.manual_detail_text || "";
    const savedSource = ev.manual_detail_source || "";
    if (publicText) {
      publicText.innerHTML = savedText
        ? `<div class="manualPublicText">${escapeHtml(savedText).replace(/\n/g, "<br>")}</div>${savedSource ? `<div class="manualPublicSource">Zdroj/poznámka: ${escapeHtml(savedSource)}</div>` : ""}${ev.manual_detail_updated_at ? `<div class="manualPublicUpdated">Upraveno: ${escapeHtml(detailDateText(ev.manual_detail_updated_at))}</div>` : ""}`
        : `<div class="muted">Zatím není uložený vlastní detail. Admin ho může doplnit z veřejně dostupných informací.</div>`;
    }

    const textInput = document.getElementById("eventDetailTextInput");
    const sourceInput = document.getElementById("eventDetailSourceInput");
    if (textInput) textInput.value = savedText;
    if (sourceInput) sourceInput.value = savedSource;

    const sourceLink = document.getElementById("eventDetailSourceLink");
    if (sourceLink && FireWatchData.safeLink(ev.link)) {
      sourceLink.href = FireWatchData.safeLink(ev.link);
      sourceLink.style.display = "";
    } else if (sourceLink) {
      sourceLink.removeAttribute("href");
      sourceLink.style.display = "none";
    }

    syncAdminVisibility?.();
    if (status) status.textContent = "";
  } catch (e) {
    if (publicText) publicText.innerHTML = `<div class="err">Detail se nepodařilo načíst: ${escapeHtml(String(e.message || e))}</div>`;
    if (status) status.textContent = "";
  }
}

function closeEventDetailModal() {
  const back = document.getElementById("eventDetailModalBackdrop");
  if (back) back.style.display = "none";
  __eventDetailCurrentId = null;
  __eventDetailCurrentEvent = null;
}

async function saveEventDetailText() {
  if (!__eventDetailCurrentId) return;

  const btn = document.getElementById("eventDetailSaveBtn");
  const status = document.getElementById("eventDetailStatus");
  const old = btn?.textContent || "Uložit detail";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Ukládám…";
    }
    if (status) status.textContent = "Ukládám vlastní detail…";

    const payload = {
      manualDetailText: document.getElementById("eventDetailTextInput")?.value || "",
      manualDetailSource: document.getElementById("eventDetailSourceInput")?.value || ""
    };

    const r = await fetch(`/api/admin/events/${encodeURIComponent(__eventDetailCurrentId)}/detail`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload)
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "detail save failed");

    if (status) status.textContent = "Uloženo.";
    await openEventDetailModal(__eventDetailCurrentId);
    await loadAll();
  } catch (e) {
    if (status) status.textContent = `Nepodařilo se uložit: ${String(e.message || e)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

function findEventIdFromDetailRow(el) {
  const direct = el?.getAttribute?.("data-event-id");
  if (direct) return direct;

  const tr = el?.closest?.("tr");
  if (!tr) return null;
  if (tr.dataset.eventId) return tr.dataset.eventId;

  const editBtn = tr.querySelector?.(".tableManualEditBtn, .manualEditEventBtn");
  if (editBtn?.getAttribute("data-event-id")) return editBtn.getAttribute("data-event-id");

  const allRows = Array.from(document.querySelectorAll("#eventsTbody tr"));
  const idx = allRows.indexOf(tr);
  const items = window.latestItemsSnapshot || [];
  return idx >= 0 && items[idx]?.id ? items[idx].id : null;
}

function wireEventDetailModal() {
  if (window.__eventDetailModalBound) return;
  window.__eventDetailModalBound = true;

  document.addEventListener("click", (ev) => {
    const detailBtn = ev.target?.closest?.(".eventDetailBtn");
    if (detailBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      openEventDetailModal(detailBtn.getAttribute("data-event-id"));
      return;
    }

    const oldDetailAnchor = ev.target?.closest?.("a");
    if (oldDetailAnchor && oldDetailAnchor.textContent?.trim()?.toLowerCase() === "detail" && oldDetailAnchor.closest?.("#eventsTbody")) {
      ev.preventDefault();
      ev.stopPropagation();
      const id = findEventIdFromDetailRow(oldDetailAnchor);
      if (id) openEventDetailModal(id);
      return;
    }


    if (ev.target?.closest?.("#eventDetailCloseBtn") || ev.target?.closest?.("#eventDetailCancelBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      closeEventDetailModal();
      return;
    }

    if (ev.target?.closest?.("#eventDetailSaveBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      saveEventDetailText();
      return;
    }

    if (ev.target?.closest?.("#eventDetailEditEventBtn")) {
      ev.preventDefault();
      ev.stopPropagation();
      if (__eventDetailCurrentId) openManualEventEditor(__eventDetailCurrentId);
      return;
    }
  });
}










async function recheckEventStatusesAdmin() {
  if (!window.confirm("Přepočet může změnit stavy v databázi. Nejde o živé ověření zdroje. Pokračovat?")) return;
  const status = document.getElementById("adminMajorBackfillStatus") || document.getElementById("adminDurationRecomputeStatus");
  const btn = document.getElementById("adminRecheckStatusesBtn");
  const old = btn?.textContent || "Přepočítat stavy z uložených dat";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Kontroluji…";
    }
    if (status) status.textContent = "Přepočítávám stavy z uložených dat…";

    const r = await fetch("/api/admin/recheck-event-statuses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ limit: 10000 })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "recheck failed");

    if (status) {
      status.textContent = `Hotovo: zkontrolováno ${Number(j.scanned || 0)}, opraveno ${Number(j.changed || 0)}, znovu otevřeno ${Number(j.reopened || 0)}.`;
    }
    await loadAll(true);
  } catch (e) {
    if (status) status.textContent = `Kontrola stavů selhala: ${String(e.message || e)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

function wireStatusRecheckAdminButton() {
  document.getElementById("adminRecheckStatusesBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    recheckEventStatusesAdmin();
  });
}

async function recomputeObservedDurationsAdmin() {
  if (!window.confirm("Přepočet může změnit uložené délky výjezdů. Pokračovat?")) return;
  const status = document.getElementById("adminDurationRecomputeStatus");
  const btn = document.getElementById("adminRecomputeDurationsBtn");
  const old = btn?.textContent || "Přepočítat sledované délky";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Přepočítávám…";
    }
    if (status) status.textContent = "Přepočítávám sledované délky zásahů…";

    const r = await fetch("/api/admin/recompute-observed-durations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ limit: 5000 })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "recompute failed");

    if (status) status.textContent = `Hotovo: zpětný bezpečný přepočet ${Number(j.recomputed || 0)} událostí. Nové délky se budou počítat při přechodu aktivní → ukončená.`;
    await loadAll(true);
  } catch (e) {
    if (status) status.textContent = `Přepočet se nepodařil: ${String(e.message || e)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

async function clearBogusDurationsAdmin() {
  if (!window.confirm("Tato operace odstraní chybně dopočítané délky z databáze. Pokračovat?")) return;
  const status = document.getElementById("adminDurationRecomputeStatus");
  const btn = document.getElementById("adminClearBogusDurationsBtn");
  const old = btn?.textContent || "Vyčistit krátké falešné délky";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Čistím…";
    }
    if (status) status.textContent = "Mažu chybně dopočítané sledované délky z předchozí verze…";

    const r = await fetch("/api/admin/clear-observed-durations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ maxMinutes: 20 })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "clear failed");

    if (status) status.textContent = `Hotovo: vyčištěno ${Number(j.cleared || 0)} událostí.`;
    await loadAll(true);
  } catch (e) {
    if (status) status.textContent = `Čištění se nepodařilo: ${String(e.message || e)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

function wireDurationAdminButtons() {
  document.getElementById("adminRecomputeDurationsBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    recomputeObservedDurationsAdmin();
  });

  document.getElementById("adminClearBogusDurationsBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    clearBogusDurationsAdmin();
  });
}

// ==============================
// FireWatchCZ – ruční doplnění výjezdu + diagnostika příjmu
// ==============================

let __manualCreatePickMode = false;
let __manualCreatePickMarker = null;

function manualCreateToIso(value) {return FireWatchData.pragueIso(value);}

function setManualCreateCoords(lat, lon) {
  const latInput = document.getElementById("manualCreateLat");
  const lonInput = document.getElementById("manualCreateLon");
  if (latInput) latInput.value = Number(lat).toFixed(6);
  if (lonInput) lonInput.value = Number(lon).toFixed(6);
  const msg = document.getElementById("manualCreateMsg");
  if (msg) msg.textContent = `Vybraná poloha: ${Number(lat).toFixed(6)}, ${Number(lon).toFixed(6)}`;

  if (map && window.L) {
    if (__manualCreatePickMarker) {
      __manualCreatePickMarker.setLatLng([Number(lat), Number(lon)]);
    } else {
      __manualCreatePickMarker = L.marker([Number(lat), Number(lon)], { title: "Ručně přidávaný výjezd" }).addTo(map);
    }
  }
}

function startManualCreateMapPick() {
  const adminModal=document.getElementById("adminModal");
  const msg=document.getElementById("manualCreateMsg");
  const restore=()=>{
    map?.off("click",pick);
    map?.getContainer().classList.remove("mapPickMode");
    restoreWorkspaceAfterMapPick();
    if(adminModal) adminModal.style.display="";
  };
  const cancel=()=>{
    restore();
    if(msg) msg.textContent="Výběr na mapě zrušen.";
  };
  const pick=ev=>{
    setManualCreateCoords(ev.latlng.lat,ev.latlng.lng);
    restore();
  };
  if(!showMapForAdminPick(cancel)) {
    if(msg) msg.textContent="Mapu se nepodařilo otevřít. Souřadnice lze zadat ručně.";
    return;
  }
  if(adminModal) adminModal.style.display="none";
  if(msg) msg.textContent="Klikni na mapě na místo výjezdu.";
  map.getContainer().classList.add("mapPickMode");
  map.once("click",pick);
}

function fillManualCreateStartDefault() {
  const start = document.getElementById("manualCreateStart");
  if (!start || start.value) return;
  start.value=FireWatchData.pragueInput(new Date().toISOString());
}

async function submitManualCreateEvent() {
  const btn = document.getElementById("manualCreateSubmitBtn");
  const msg = document.getElementById("manualCreateMsg");
  const old = btn?.textContent || "Přidat výjezd";

  try {
    const title = document.getElementById("manualCreateTitle")?.value?.trim() || "";
    if (!title) {
      if (msg) msg.textContent = "Vyplň název události.";
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = "Ukládám…";
    }
    if (msg) msg.textContent = "Ukládám ručně doplněný výjezd…";

    const payload = {
      title,
      cityText: document.getElementById("manualCreateCity")?.value || "",
      placeText: document.getElementById("manualCreatePlace")?.value || "",
      eventType: document.getElementById("manualCreateType")?.value || "other",
      statusMode: document.getElementById("manualCreateStatus")?.value || "unknown",
      source: document.getElementById("manualCreateRegion")?.value || "stredocesky",
      sourceUrl: document.getElementById("manualCreateSourceUrl")?.value?.trim() || "",
      alarmLevel: document.getElementById("manualCreateAlarm")?.value || "",
      isMajorEvent: !!document.getElementById("manualCreateMajor")?.checked,
      startTimeIso: manualCreateToIso(document.getElementById("manualCreateStart")?.value || ""),
      endTimeIso: manualCreateToIso(document.getElementById("manualCreateEnd")?.value || ""),
      lat: document.getElementById("manualCreateLat")?.value || "",
      lon: document.getElementById("manualCreateLon")?.value || "",
      manualDetailText: document.getElementById("manualCreateDetail")?.value || ""
    };

    const r = await fetch("/api/admin/events/manual-create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload)
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || j.detail || "manual create failed");

    if (msg) msg.textContent = `Výjezd uložen. ID: ${j.id}`;
    ["manualCreateTitle", "manualCreateCity", "manualCreatePlace", "manualCreateLat", "manualCreateLon", "manualCreateDetail", "manualCreateSourceUrl"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    await loadAll(true);
    await loadIngestDiagnostics();
  } catch (e) {
    if (msg) msg.textContent = `Nepodařilo se uložit: ${String(e.message || e)}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

function formatDiagTime(value) {
  if (!value) return "—";
  try { return new Intl.DateTimeFormat("cs-CZ", { timeZone:"Europe/Prague",dateStyle: "short", timeStyle: "medium" }).format(new Date(value)); }
  catch { return String(value); }
}

function batteryRuntimeLabel(runtime) {
  function duration(minutes) {
    const hours = Math.floor(minutes / 60), remainder = minutes % 60;
    return hours ? `${hours} h${remainder ? ` ${remainder} min` : ""}` : `${remainder} min`;
  }
  switch (runtime?.state) {
    case "estimate": {
      const min = runtime.min_minutes, max = runtime.max_minutes;
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max <= min || max > 1440) break;
      return `Odhad do rezervy 5 %: ${min ? `${duration(min)} až ` : "do "}${duration(max)}`;
    }
    case "stale": return "Výdrž: chybí čerstvé měření.";
    case "low": return "Nízká baterie: brzy připoj napájení.";
    case "learning": return "Výdrž: sbírám průběh vybíjení.";
    case "voltage_rising": {
      const rise = runtime.rise_mv, minutes = runtime.trend_minutes;
      return Number.isInteger(rise) && rise > 0 && Number.isInteger(minutes) && minutes > 0
        ? `Napětí stoupá o ${rise} mV za ${duration(minutes)}. Pravděpodobně se nabíjí.`
        : "Napětí stoupá. Pravděpodobně se nabíjí.";
    }
    case "discharging": {
      const drop = runtime.drop_mv, minutes = runtime.trend_minutes;
      return Number.isInteger(drop) && drop > 0 && Number.isInteger(minutes) && minutes > 0
        ? `Baterie klesá o ${drop} mV za ${duration(minutes)}. Na odhad výdrže zatím chybí data.`
        : "Baterie klesá. Na odhad výdrže zatím chybí data.";
    }
    case "not_discharging": return "Výdrž: z měření zatím není patrný souvislý pokles.";
  }
  return "Výdrž: čekám na měření baterie.";
}

function renderEspDeviceStatus(payload) {
  const device = payload?.device || null;
  const online = !!payload?.online;
  const state = document.getElementById("espOnlineState");
  const percentEl = document.getElementById("espBatteryPercent");
  const voltageEl = document.getElementById("espBatteryVoltage");
  const fill = document.getElementById("espBatteryFill");
  const shell = fill?.closest?.(".espBatteryShell");
  const percent = device?.battery_percent == null ? Number.NaN : Number(device.battery_percent);
  const batteryPercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : null;

  if (state) {
    state.textContent = !device ? "ESP zatím bez telemetrie" : online ? "ESP online" : "ESP offline";
    state.className = `espOnlineState ${!device ? "isUnknown" : online ? "isOnline" : "isOffline"}`;
  }
  if (percentEl) percentEl.textContent = batteryPercent == null ? "— %" : `${batteryPercent} %`;
  if (voltageEl) voltageEl.textContent = device?.battery_mv != null && Number.isFinite(Number(device.battery_mv))
    ? `${(Number(device.battery_mv) / 1000).toFixed(2)} V` : "— V";
  if (fill) {
    fill.style.width = `${batteryPercent ?? 0}%`;
    fill.classList.toggle("isLow", batteryPercent != null && batteryPercent <= 20);
  }
  if (shell) shell.setAttribute("aria-valuenow", String(batteryPercent ?? 0));
  const runtime = payload?.battery_runtime;
  const runtimeLine = document.getElementById("espBatteryRuntime");
  if (runtimeLine) runtimeLine.textContent = batteryRuntimeLabel(runtime);
  const measured = document.getElementById("espBatteryMeasured");
  if (measured) measured.textContent = runtime?.observed_at
    ? `Vzorek pro odhad: ${formatDiagTime(runtime.observed_at)}` : "";
  const firmware = document.getElementById("espFirmware");
  if (firmware) firmware.textContent = `Firmware ${device?.firmware || "—"}`;
  const seen = document.getElementById("espLastSeen");
  if (seen) seen.textContent = formatDiagTime(device?.last_seen_at);
  const rss = document.getElementById("espLastRss");
  if (rss) rss.textContent = formatDiagTime(device?.last_rss_at);
}

async function refreshEspDeviceStatus() {
  try {
    const response = await fetch("/api/admin/esp-status", {
      credentials: "include", cache: "no-store", signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const payload = await response.json();
      if (payload.ok && currentUser?.role === "admin") renderEspDeviceStatus(payload);
      return;
    }
  } catch {}
  const runtime = document.getElementById("espBatteryRuntime");
  if (runtime) runtime.textContent = "Výdrž: stav se nepodařilo obnovit.";
}

async function loadIngestDiagnostics() {
  const summary = document.getElementById("ingestDiagnosticsSummary");
  const log = document.getElementById("ingestDiagnosticsLog");

  try {
    if (summary) summary.textContent = "Načítám diagnostiku…";

    void refreshEspDeviceStatus();
    const r = await fetch("/api/admin/ingest-diagnostics?limit=20", { credentials: "include", cache: "no-store" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "diagnostics failed");

    const latestEvent = j.latestEvent;
    const latestIngestAt = j.latestIngestAt;
    const counts = j.counts || {};
    const rss = j.rssWorker || {};

    const lastEventTime = latestEvent?.created_at || latestEvent?.last_seen_at || latestEvent?.pub_date || null;
    let gapText = "";
    if (lastEventTime) {
      const diffMin = Math.round((Date.now() - new Date(lastEventTime).getTime()) / 60000);
      if (Number.isFinite(diffMin)) {
        gapText = diffMin > 120 ? `⚠ možná mezera ${Math.floor(diffMin/60)} h ${diffMin%60} min` : `OK • poslední data před ${diffMin} min`;
      }
    }

    if (summary) {
      summary.innerHTML = `
        <div><b>Poslední ingest:</b> ${escapeHtml(formatDiagTime(latestIngestAt))}</div>
        <div><b>Poslední událost v DB:</b> ${escapeHtml(latestEvent?.title || "—")}</div>
        <div><b>Čas poslední události:</b> ${escapeHtml(formatDiagTime(lastEventTime))}</div>
        <div><b>Počty:</b> 1 h: ${Number(counts.last1h || 0)} • 6 h: ${Number(counts.last6h || 0)} • 24 h: ${Number(counts.last24h || 0)}</div>
        <div><b>Stav:</b> ${escapeHtml(gapText || "—")}</div>
        <div><b>RSS worker:</b> ${rss.enabled ? (rss.running ? "právě běží" : "zapnutý") : "vypnutý"} • ${rss.proxyEnabled ? "přes proxy" : "přímé připojení"}</div>
        <div><b>Poslední RSS cyklus:</b> HTTP ${rss.lastHttpStatus ?? "—"} • ${Number(rss.lastResponseBytes || 0)} B • ${rss.lastDurationMs ?? "—"} ms • položek ${Number(rss.lastFetchedItems || 0)}</div>
        ${rss.lastError ? `<div><b>Poslední RSS chyba:</b> ${escapeHtml(rss.lastError.type || "network_error")} • HTTP ${rss.lastError.httpStatus ?? "—"} • ${rss.lastError.durationMs ?? "—"} ms</div>` : ""}
      `;
    }

    if (log) {
      const rows = Array.isArray(j.logs) ? j.logs : [];
      log.innerHTML = rows.length
        ? rows.map((x) => `
          <div class="ingestLogItem">
            <b>${escapeHtml(formatDiagTime(x.created_at))}</b>
            <span>${escapeHtml(x.source || "unknown")} • přijato ${Number(x.received_count || 0)} • přijato do DB ${Number(x.accepted_count || 0)} • nové ${Number(x.new_count || 0)} • aktualizace ${Number(x.updated_count || 0)} • přeskočeno ${Number(x.skipped_count || 0)} (starší ${Number(x.skipped_older_count || 0)})${x.error_text ? ` • chyba: ${escapeHtml(x.error_text)}` : ""}</span>
          </div>
        `).join("")
        : `<div class="muted">Zatím není žádný ingest log. Začne se plnit po nasazení této verze.</div>`;
    }
  } catch (e) {
    if (summary) summary.textContent = `Diagnostiku se nepodařilo načíst: ${String(e.message || e)}`;
  }
}

async function testRssConnectionFromAdmin() {
  const button = document.getElementById("testRssConnectionBtn");
  const result = document.getElementById("rssConnectionTestResult");
  if (!result) return;
  result.style.display = "grid";
  result.textContent = "Testuji RSS připojení…";
  if (button) button.disabled = true;
  try {
    const response = await fetch("/api/admin/rss-test", { method: "POST", credentials: "include", cache: "no-store" });
    const data = await response.json();
    const error = data.error || null;
    result.innerHTML = `
      <div><b>Spojení:</b> ${data.success ? "úspěšné" : "neúspěšné"}</div>
      <div><b>HTTP status:</b> ${data.httpStatus ?? "—"}</div>
      <div><b>Velikost odpovědi:</b> ${Number(data.responseBytes || 0)} B</div>
      <div><b>Nalezené RSS položky:</b> ${Number(data.itemCount || 0)}</div>
      <div><b>Délka požadavku:</b> ${data.durationMs ?? "—"} ms</div>
      <div><b>Chyba:</b> ${error ? escapeHtml(`${error.type}: ${error.message}`) : "—"}</div>
    `;
  } catch {
    result.innerHTML = `<div><b>Spojení:</b> neúspěšné</div><div><b>Chyba:</b> admin_test_failed</div>`;
  } finally {
    if (button) button.disabled = false;
  }
}

async function searchAdminEventsDb() {
  const box = document.getElementById("adminEventSearchInput");
  const results = document.getElementById("adminEventSearchResults");
  const q = box?.value?.trim() || "";

  if (!q) {
    if (results) results.innerHTML = `<div class="muted">Zadej název, město nebo ID.</div>`;
    return;
  }

  try {
    if (results) results.innerHTML = `<div class="muted">Hledám…</div>`;
    const filters = getFiltersFromUi?.() || {};
    const current = buildEventsQuery(filters);
    const r = await fetch(`/api/admin/events/search?q=${encodeURIComponent(q)}&limit=50${current ? `&${current}` : ""}`, {
      credentials: "include",
      cache: "no-store"
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.detail || j.error || "search failed");

    const items = Array.isArray(j.items) ? j.items : [];
    if (!items.length) {
      if (results) results.innerHTML = `<div class="muted">Nic nenalezeno.</div>`;
      return;
    }

    if (results) {
      results.innerHTML = items.map((it) => `
        <div class="adminSearchItem">
          <b>${escapeHtml(it.title || "")}</b>
          <span>${escapeHtml(it.city_text || it.place_text || "")} • ${escapeHtml(formatDate(it.source_updated_at || it.pub_date || it.start_time_iso || it.created_at))} • ${it.is_closed ? "ukončená" : "aktivní"} • GPS: ${it.lat != null && it.lon != null ? "ano" : "ne"} • v hlavním přehledu: ${it.visible_in_current_overview ? "ano" : "ne"}</span>
          <small>ID: ${escapeHtml(it.id || "")}${it.source_kind === "manual" ? " • admin: ručně doplněno" : ""}</small>
        </div>
      `).join("");
    }
  } catch (e) {
    if (results) results.innerHTML = `<div class="err">Vyhledávání selhalo: ${escapeHtml(String(e.message || e))}</div>`;
  }
}

function wireManualCreateAndDiagnostics() {
  document.getElementById("manualCreatePickMapBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    startManualCreateMapPick();
  });
  document.getElementById("manualCreateSubmitBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    submitManualCreateEvent();
  });
  document.getElementById("loadIngestDiagnosticsBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    loadIngestDiagnostics();
  });
  document.getElementById("testRssConnectionBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    testRssConnectionFromAdmin();
  });
  document.getElementById("adminEventSearchBtn")?.addEventListener("click", (ev) => {
    ev.preventDefault();
    searchAdminEventsDb();
  });
  document.getElementById("adminEventSearchInput")?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      searchAdminEventsDb();
    }
  });
  document.getElementById("adminBtn")?.addEventListener("click", () => {
    fillManualCreateStartDefault();
    setTimeout(() => loadIngestDiagnostics(), 150);
  });
}

// UI events
document.getElementById("compactStatsLastLink")?.addEventListener("click",event=>{
  const id=event.currentTarget.dataset.eventId;if(id)openEventDetailModal(id);
});
document.getElementById("refreshBtn").addEventListener("click", () => loadAll());
document.getElementById("applyBtn").addEventListener("click", () => {
  document.getElementById("mainFilters").classList.remove("isOpen");
  document.getElementById("filterToggleBtn").setAttribute("aria-expanded","false");
  if (inFlight) eventRegionReloadPending=true;
  else loadAll();
});
document.getElementById("resetBtn").addEventListener("click", () => { resetFilters(); loadAll(); });
document.getElementById("exportCsvBtn").addEventListener("click", () => exportWithFilters("csv"));
document.getElementById("exportPdfBtn").addEventListener("click", () => exportWithFilters("pdf"));
document.getElementById("sourceSelect")?.addEventListener("change", () => {renderHzsStations();updateWorkspaceContext();renderActiveFilterChips();});
document.getElementById("daySelect")?.addEventListener("change",()=>{if(document.getElementById("daySelect").value==="custom"&&!document.getElementById("filterFrom")?.value){const now=new Date(),from=new Date(now.getTime()-6*86400000),iso=d=>new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Prague",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);document.getElementById("filterFrom").value=iso(from);document.getElementById("filterTo").value=iso(now);}toggleCustomDateFields();updateWorkspaceContext();renderActiveFilterChips();});
document.getElementById("cityInput")?.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();loadAll();}});
document.getElementById("cityRankPeriod")?.addEventListener("change",()=>renderSelectedCityRanking());

// map resize on responsive changes
let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => safeInvalidateMap(), 120);
});
window.addEventListener("orientationchange", () => safeInvalidateMap());

initLandingPage();
wireProfessionalLayout();
wireEventRegionPickers();
wireMapWorkbench();
wireMyAreaFilter();
wireManualEventEditor();
wireManualCreateAndDiagnostics();
wireDurationAdminButtons();
wireStatusRecheckAdminButton();
wireEventDetailModal();
wireManualQuickEditList();
wireRegionalWeather();
wireRegionComparison();
wireMajorEventsBackfill();
wireWatchNotifications();



// FireWatchCZ v1.5 fix – safe initialization for Statistiky PRO
(function fwStatsProSafeInit() {
  function start() {
    const card = document.getElementById("statsProCard");
    if (!card || typeof wireStatsPro !== "function") return;

    if (card.dataset.fwStatsProWired === "1") {
      if (typeof loadStatsPro === "function") loadStatsPro();
      return;
    }

    card.dataset.fwStatsProWired = "1";
    wireStatsPro();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();

// Station overlays and their lookups start only inside the map workspace.
hzsStationsToggleEl=document.getElementById("hzsStationsToggle");
hzsStationsToggleEl?.addEventListener("change",()=>{
  if (!mapActive || !hzsLayer || !map) return;
  if (hzsStationsToggleEl.checked) {
    hzsLayer.addTo(map);
    renderHzsStations();
    loadMapStationsIfNeeded();
  } else map.removeLayer(hzsLayer);
});

loadMapRegionOptions().finally(()=>loadAll());

window.FireWatchLiveTab.start({
  refresh() {
    if (currentUser?.role === "admin" &&
        document.getElementById("modalBackdrop")?.style.display !== "none" &&
        document.getElementById("adminModal")?.style.display !== "none") void refreshEspDeviceStatus();
    if (mapPickCancelAction) return; // Do not interrupt an admin placing a pin.
    if (mapActive && getFiltersFromUi().day === "today") void loadMapRegionOptions();
    void loadAll({ auto: true });
  }
});

// Only visible clocks refresh each second; no extra API/network request.
setInterval(() => {
  refreshLiveDurationLabels();
}, 1000);

// ==============================
// OPS / ADMIN + SHIFT UI (frontend)
// ==============================

const LS_SHIFT_MODE = "fwcz_shiftMode"; // lokální preference pro device
let serverDefaultShiftMode = "HZS";
// currentUser je definovaný nahoře

function apiFetch(url, opt = {}) {
  const o = { ...opt };
  o.credentials = "include";
  o.headers = { "Content-Type": "application/json", ...(o.headers || {}) };
  return fetch(url, o);
}


async function loadServerSettings() {
  try {
    const r = await fetch("/api/settings", { credentials: "include", cache: "no-store" });
    const j = await r.json();
    if (r.ok && j.ok && (j.default_shift_mode === "HZS" || j.default_shift_mode === "HZSP")) {
      serverDefaultShiftMode = j.default_shift_mode;
      const sel = document.getElementById("shiftModeSelect");
      if (sel && !localStorage.getItem(LS_SHIFT_MODE)) {
        sel.value = serverDefaultShiftMode;
      }
    }
  } catch {
    // ignore
  }
}


async function sendVisitPing() {
  try {
    // server si sám určí mode (public/ops/admin) podle session cookie
    await fetch("/api/visit", { method: "POST", credentials: "include" });
  } catch {
    // ignore
  }
}

function setModePill(modeText, roleText = "") {
  const el = document.getElementById("modePill");
  if (!el) return;
  el.textContent = roleText ? `${modeText} • ${roleText}` : modeText;

  if (modeText === "OPS") {
    el.style.background = "rgba(60, 180, 120, 0.20)";
    el.style.borderColor = "rgba(60, 180, 120, 0.35)";
  } else if (modeText === "HOST") {
    el.style.background = "rgba(90, 160, 255, 0.16)";
    el.style.borderColor = "rgba(90, 160, 255, 0.34)";
  } else {
    el.style.background = "rgba(255,255,255,0.06)";
    el.style.borderColor = "rgba(255,255,255,0.12)";
  }
}



// FireWatchCZ security/UI fix – admin menu only for admin role
function isCurrentUserAdmin() {
  return String(currentUser?.role || "").toLowerCase() === "admin";
}

function syncAdminVisibility() {
  const isAdmin = isCurrentUserAdmin();
  window.FireWatchStories?.auth(isAdmin);
  showEl("reportAuthorControls",!!currentUser && (currentUser.permissions?.canCreateReports === true || ["admin","editor"].includes(currentUser.role)));

  // Horní tlačítko Admin
  showEl("adminBtn", isAdmin);

  // Levé sidebar menu Admin
  document.querySelectorAll(".adminOnlyNav, [data-admin-only='true']").forEach((el) => {
    el.style.display = isAdmin ? "" : "none";
    el.setAttribute("aria-hidden", isAdmin ? "false" : "true");
  });

  // Admin-only ovládací prvky uvnitř karet
  document.querySelectorAll(".adminOnly").forEach((el) => {
    el.style.display = isAdmin ? "" : "none";
    el.setAttribute("aria-hidden", isAdmin ? "false" : "true");
  });
}


function showEl(id, on) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.display = on ? "" : "none";
}


let fwLastTypeBreakdownRows = [];

function fwPrettyType(type) {
  const t = String(type || "").toLowerCase();
  if (t.includes("fire") || t.includes("pož")) return "🔥 požár";
  if (t.includes("traffic") || t.includes("nehod") || t.includes("doprav")) return "🚗 dopravní nehoda";
  if (t.includes("rescue") || t.includes("zách")) return "🚑 záchrana";
  if (t.includes("false") || t.includes("plan") || t.includes("poplach")) return "🚫 planý poplach";
  if (t.includes("tech") || t.includes("techn")) return "🛠 technická pomoc";
  return "❓ jiné";
}

function fwIsClosedEvent(ev) {
  if (ev?.is_closed === true) return true;
  if (ev?.is_closed === false) return false;

  const status = String(ev?.status || ev?.state || ev?.stav || "").toLowerCase();
  if (status.includes("ukon") || status.includes("closed") || status.includes("done") || status.includes("resolved")) return true;
  if (ev?.ended_at || ev?.closed_at || ev?.end_at || ev?.finished_at || ev?.resolved_at) return true;
  return false;
}

function renderActiveClosedTypeBreakdown(rows) {
  const box = document.getElementById("activeClosedTypeBreakdown");
  if (!box || !Array.isArray(rows)) return;

  // Důležité: po refreshi se někdy zavolal záložní render s prázdným polem
  // a smazal správně vykreslená data. Prázdná data tedy ignorujeme,
  // pokud už máme poslední platný stav.
  if (rows.length > 0) {
    fwLastTypeBreakdownRows = rows;
  } else if (fwLastTypeBreakdownRows.length > 0) {
    rows = fwLastTypeBreakdownRows;
  } else {
    box.innerHTML = "";
    return;
  }

  const map = new Map();

  rows.forEach((ev) => {
    const type = fwPrettyType(ev.event_type || ev.type || ev.kind || ev.category);
    if (!map.has(type)) map.set(type, { active: 0, closed: 0 });
    if (fwIsClosedEvent(ev)) map.get(type).closed += 1;
    else map.get(type).active += 1;
  });

  const items = [...map.entries()]
    .sort((a, b) => ((b[1].active + b[1].closed) - (a[1].active + a[1].closed)));

  if (!items.length) return;

  box.innerHTML = items.map(([type, stats]) => `
    <div class="typeBreakdownItem">
      <div class="typeBreakdownTitle">${type}</div>
      <div class="typeBreakdownNums">
        <span><b>${stats.active}</b> aktivní</span>
        <span><b>${stats.closed}</b> ukončené</span>
      </div>
    </div>
  `).join("");
}

function syncPublicGuestUi() {
  const isLogged = !!currentUser;
  const isGuest = !isLogged;
  const hero = document.getElementById("publicGuestHero");
  if (hero) {
    const dismissed = localStorage.getItem(LS_GUEST_HERO_DISMISSED) === "1";
    hero.style.display = (isGuest && !dismissed) ? "" : "none";
  }

  document.body.classList.toggle("isGuestMode", isGuest);
  document.body.classList.toggle("isLoggedMode", isLogged);
}



function rerenderCurrentTableForAdminButtons() {
  if (Array.isArray(window.latestItemsSnapshot)) {
    try {
      renderTable(window.latestItemsSnapshot);
    } catch {}
  }
}

async function refreshMe() {
  try {
    const r = await apiFetch("/api/auth/me", { method: "GET" });
    if (!r.ok) throw new Error("no auth");
    const j = await r.json();
    if (!j.ok || !j.user) throw new Error("no user");
    currentUser = j.user;
  } catch {
    currentUser = null;
  }

  if (currentUser) {
    const role = String(currentUser.role || "public");
    const isOps = (role === "ops" || role === "admin");

    setModePill(isOps ? "OPS" : "ÚČET", role);

    showEl("loginBtn", false);
    showEl("registerBtn", false);
    showEl("logoutBtn", true);
    showEl("requestOpsBtn", !isOps && role === "public");
    showEl("audioBtn", isOps);
    showEl("briefingBtn", isOps);
  } else {
    setModePill("HOST");
    showEl("loginBtn", true);
    showEl("registerBtn", true);
    showEl("logoutBtn", false);
    showEl("requestOpsBtn", false);
    showEl("audioBtn", false);
    showEl("briefingBtn", false);
  }

  syncAdminVisibility();
  syncPublicGuestUi();
}

function selectAdminPanelSection(view, { resetScroll = true } = {}) {
  const panel = document.getElementById("adminModal");
  const buttons = [...(panel?.querySelectorAll("[data-admin-view]") || [])];
  const selected = buttons.find(button => button.dataset.adminView === view);
  if (!selected) return null;
  buttons.forEach(button => button.setAttribute("aria-pressed", String(button === selected)));
  panel.querySelectorAll("[data-admin-panel]").forEach(section => {
    section.hidden = section.dataset.adminPanel !== view;
  });
  const body = panel.querySelector(".modalBody");
  if (resetScroll && body) body.scrollTop = 0;
  return selected;
}

function openModal(which) {
  syncAdminVisibility?.();
  if (which === "admin" && !isCurrentUserAdmin()) {
    alert("Admin panel je dostupný pouze pro uživatele s rolí admin.");
    return;
  }

  const back = document.getElementById("modalBackdrop");
  const login = document.getElementById("loginModal");
  const reg = document.getElementById("registerModal");
  const admin = document.getElementById("adminModal");
  const audio = document.getElementById("audioModal");
  if (!back || !login || !admin) return;

  back.style.display = "";
  login.style.display = which === "login" ? "" : "none";
  if (reg) reg.style.display = which === "register" ? "" : "none";
  admin.style.display = which === "admin" ? "" : "none";
  if (audio) audio.style.display = which === "audio" ? "" : "none";

  if (which === "login") {
    document.getElementById("loginMsg").textContent = "";
    setTimeout(() => document.getElementById("loginUser")?.focus(), 30);
  } else if (which === "register") {
    document.getElementById("regMsg").textContent = "";
    setTimeout(() => document.getElementById("regUser")?.focus(), 30);
  } else if (which === "admin") {
    admin.querySelector("[data-admin-view][aria-pressed=true]")?.focus({preventScroll:true});
    // load extra admin widgets
    loadOpsRequests();
    loadMissingCoords();
  } else if (which === "audio") {
    syncAudioUi();
    setAudioMsg(audioState.unlocked ? "Audio připraveno." : "Tip: na mobilu/tabletu klikni na „Odemknout“.");
  }
}

function closeModals() {
  const back = document.getElementById("modalBackdrop");
  const login = document.getElementById("loginModal");
  const reg = document.getElementById("registerModal");
  const admin = document.getElementById("adminModal");
  const audio = document.getElementById("audioModal");
  if (back) back.style.display = "none";
  if (login) login.style.display = "none";
  if (reg) reg.style.display = "none";
  if (admin) admin.style.display = "none";
  if (audio) audio.style.display = "none";
}

function msg(id, text, ok = true) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || "";
  el.style.color = ok ? "rgba(120,255,180,0.9)" : "rgba(255,140,140,0.95)";
}

// ---------- Audio UI (OPS) ----------
function syncAudioUi() {
  const en = document.getElementById("audioEnabled");
  const vol = document.getElementById("audioVolume");
  const rate = document.getElementById("audioRate");
  const gongSel = document.getElementById("audioGongOnShift");
  const quietSel = document.getElementById("audioQuiet");

  if (en) en.checked = !!audioState.enabled;
  if (vol) vol.value = String(Math.round(clamp(audioState.volume, 0, 1) * 100));
  if (rate) rate.value = String(Math.round(clamp(audioState.rate, 0.8, 1.4) * 100));
  if (gongSel) gongSel.value = audioState.gongOnShift ? "on" : "off";
  if (quietSel) quietSel.value = audioState.quiet ? "on" : "off";
}

function wireAudioUiOnce() {
  const en = document.getElementById("audioEnabled");
  const unlockBtn = document.getElementById("audioUnlockBtn");
  const closeBtn = document.getElementById("audioCloseBtn");
  const vol = document.getElementById("audioVolume");
  const rate = document.getElementById("audioRate");
  const gongSel = document.getElementById("audioGongOnShift");
  const quietSel = document.getElementById("audioQuiet");

  if (closeBtn) closeBtn.addEventListener("click", closeModals);

  if (en) en.addEventListener("change", () => {
    audioState.enabled = !!en.checked;
    saveAudioPrefs();
    ensureSummarySchedule();
    setAudioMsg(audioState.enabled ? "Audio zapnuto." : "Audio vypnuto.");
  });

  if (unlockBtn) unlockBtn.addEventListener("click", () => unlockAudio());

  if (vol) vol.addEventListener("input", () => {
    audioState.volume = clamp((Number(vol.value) || 0) / 100, 0, 1);
    saveAudioPrefs();
  });

  if (rate) rate.addEventListener("input", () => {
    audioState.rate = clamp((Number(rate.value) || 100) / 100, 0.8, 1.4);
    saveAudioPrefs();
  });

  if (gongSel) gongSel.addEventListener("change", () => {
    audioState.gongOnShift = (gongSel.value === "on");
    saveAudioPrefs();
  });

  if (quietSel) quietSel.addEventListener("change", () => {
    audioState.quiet = (quietSel.value === "on");
    saveAudioPrefs();
  });

  document.getElementById("audioTestNew")?.addEventListener("click", () => {
    queueTask(() => speak("Test. Nová událost. Technická. Místo: Nehvizdy."));
  });
  document.getElementById("audioTestSummary")?.addEventListener("click", () => {
    queueTask(() => speak("Test. Souhrn přehledu. Aktivní tři. Ukončené deset."));
  });
  document.getElementById("audioTestShift")?.addEventListener("click", () => {
    queueTask(async () => {
      await playGongOnce();
      await speak("Test. Střídání směn. Nyní směna A.");
    });
  });
}


async function doRegister() {
  msg("regMsg", "Registruji…", true);
  const u = (document.getElementById("regUser")?.value || "").trim();
  const p = (document.getElementById("regPass")?.value || "");
  const requestOps = !!document.getElementById("regRequestOps")?.checked;

  if (!u || !p) return msg("regMsg", "Doplň uživatelské jméno a heslo.", false);
  if (p.length < 6) return msg("regMsg", "Heslo musí mít aspoň 6 znaků.", false);

  try {
    const r = await apiFetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: u, password: p, request_ops: requestOps })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "register failed");

    msg("regMsg", requestOps ? "Hotovo. Účet vytvořen a žádost o OPS odeslána (čeká na schválení adminem)." : "Hotovo. Účet vytvořen (PUBLIC).", true);
    await refreshMe();
    closeModals();
    await loadAll();
  } catch (e) {
    const em = String(e.message || e);
    const map = {
      username_taken: "Toto uživatelské jméno už existuje.",
      bad_username: "Neplatné uživatelské jméno (povoleno: 3–32 znaků, písmena/čísla/._-).",
      bad_password: "Neplatné heslo (min. 6 znaků)."
    };
    msg("regMsg", map[em] || em, false);
  }
}

async function requestOpsAccess() {
  if (!currentUser || String(currentUser.role) !== "public") return;
  const btn = document.getElementById("requestOpsBtn");
  if (btn) btn.disabled = true;
  try {
    const r = await apiFetch("/api/auth/request-ops", { method: "POST" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "request failed");
    // jednoduchá feedback hláška přes status pill
    setStatus("Žádost o OPS odeslána (čeká na schválení).", true);
  } catch (e) {
    setStatus("Žádost o OPS se nepodařila.", false);
  } finally {
    if (btn) btn.disabled = false;
  }
}


async function doLogin() {
  msg("loginMsg", "Přihlašuji…", true);
  const u = (document.getElementById("loginUser")?.value || "").trim();
  const p = (document.getElementById("loginPass")?.value || "").trim();

  if (!u || !p) {
    msg("loginMsg", "Doplň username + heslo.", false);
    return;
  }

  try {
    const r = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: u, password: p })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || "login failed");

    msg("loginMsg", "OK ✅", true);
    closeModals();
    await refreshMe();
  await sendVisitPing();
  } catch (e) {
    msg("loginMsg", `Chyba: ${String(e.message || e)}`, false);
  }
}

async function doLogout() {
  try {
    await apiFetch("/api/auth/logout", { method: "POST" });
  } catch {}
  await refreshMe();
  await sendVisitPing();
  closeModals();
}

// ---------- Admin ----------
function renderUsersTable(users) {
  const tbody = document.getElementById("usersTbody");
  if (!tbody) return;
  tbody.innerHTML = "";

  for (const u of users) {
    const tr = document.createElement("tr");

    const roleSelect = `
      <select aria-label="Role: ${escapeHtml(u.username)}" data-role-user="${u.id}" class="miniSelect" style="min-width:110px;">
        <option value="public" ${u.role === "public" ? "selected" : ""}>public</option>
        <option value="ops" ${u.role === "ops" ? "selected" : ""}>ops</option>
        <option value="editor" ${u.role === "editor" ? "selected" : ""}>editor</option>
        <option value="custom" ${u.role === "custom" ? "selected" : ""}>custom</option>
        <option value="admin" ${u.role === "admin" ? "selected" : ""}>admin</option>
      </select>
    `;

    const enabledBox = `<input type="checkbox" aria-label="Aktivní účet: ${escapeHtml(u.username)}" data-enabled-user="${u.id}" ${u.is_enabled ? "checked" : ""} />`;

    const lastLogin = u.last_login_at ? formatDate(u.last_login_at) : "—";

    tr.innerHTML = `
      <td>${escapeHtml(u.id)}</td>
      <td>${escapeHtml(u.username)}</td>
      <td>${roleSelect}</td>
      <td style="text-align:center;">${enabledBox}</td>
      <td>${escapeHtml(lastLogin)}</td>
      <td>
        <button class="btn" data-reset-user="${u.id}">Nastavit heslo</button>
      </td>
    `;
    tbody.appendChild(tr);
  }

  // wire events
  tbody.querySelectorAll("[data-role-user]").forEach(sel => {
    sel.addEventListener("change", async (e) => {
      const id = e.target.getAttribute("data-role-user");
      const role = e.target.value;
      await adminPatchUser(id, { role });
    });
  });
  tbody.querySelectorAll("[data-enabled-user]").forEach(ch => {
    ch.addEventListener("change", async (e) => {
      const id = e.target.getAttribute("data-enabled-user");
      const enabled = !!e.target.checked;
      await adminPatchUser(id, { is_enabled:enabled });
    });
  });
  tbody.querySelectorAll("[data-reset-user]").forEach(btn => {
    btn.addEventListener("click", async (e) => {
      const id = e.target.getAttribute("data-reset-user");
      const newPass = prompt("Nové heslo (min 6 znaků):");
      if (!newPass) return;
      await adminPatchUser(id, { password: newPass });
    });
  });
}

async function adminLoadAll() {
  if (!currentUser || currentUser.role !== "admin") {
    msg("adminUsersMsg", "Nemáš admin oprávnění.", false);
    return;
  }

  msg("adminUsersMsg", "Načítám…", true);
  try {
    // users
    const r = await apiFetch("/api/admin/users", { method: "GET" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "load users failed");
    renderUsersTable(j.users || []);
    msg("adminUsersMsg", `OK • ${j.users?.length || 0} uživatelů`, true);
  } catch (e) {
    msg("adminUsersMsg", `Chyba: ${String(e.message || e)}`, false);
  }

  void loadAdminTicker();
  // settings
  try {
    const r2 = await apiFetch("/api/admin/settings", { method: "GET" });
    const j2 = await r2.json();
    if (r2.ok && j2.ok && j2.default_shift_mode) {
      document.getElementById("adminDefaultShift").value = j2.default_shift_mode;
    }
  } catch {
    // ignore
  }
}

async function adminLoadVisitsStats() {
  if (!currentUser || currentUser.role !== "admin") return;

  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v;
  };

  try {
    const r = await apiFetch("/api/admin/visits/stats", { method: "GET" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "load visits failed");

    setVal("visitsToday", String(j.today?.grand ?? "0"));
    setVal("visits7", String(j.last7?.grand ?? "0"));
    setVal("visits30", String(j.last30?.grand ?? "0"));

    const hint = (obj) => {
      const t = obj?.totals || {};
      const p = Number(t.public || 0);
      const o = Number(t.ops || 0);
      const a = Number(t.admin || 0);
      return `Public ${p} • OPS ${o} • Admin ${a}`;
    };
    msg("visitsMsg", `${hint(j.last30)}`, true);
  } catch (e) {
    msg("visitsMsg", `Chyba: ${String(e.message || e)}`, false);
  }
}


async function adminCreateUser() {
  msg("adminCreateMsg", "", true);
  const username = (document.getElementById("newUser")?.value || "").trim();
  const password = document.getElementById("newPass")?.value || "";
  const role = document.getElementById("newRole")?.value || "ops";
  const enabled = !!document.getElementById("newEnabled")?.checked;

  if (!username || !password || password.length < 6) {
    msg("adminCreateMsg", "Vyplň username + heslo (min 6).", false);
    return;
  }

  try {
    const r = await apiFetch("/api/admin/users", {
      method: "POST",
      body: JSON.stringify({ username, password, role, is_enabled:enabled })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "create failed");
    msg("adminCreateMsg", "Uživatel vytvořen ✅", true);
    document.getElementById("newPass").value = "";
    await adminLoadAll();
    await adminLoadVisitsStats();
  } catch (e) {
    msg("adminCreateMsg", `Chyba: ${String(e.message || e)}`, false);
  }
}

async function adminPatchUser(id, patch) {
  msg("adminUsersMsg", "Ukládám…", true);
  try {
    const r = await apiFetch(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "update failed");
    msg("adminUsersMsg", "Uloženo ✅", true);
    await adminLoadAll();
    await adminLoadVisitsStats();
  } catch (e) {
    msg("adminUsersMsg", `Chyba: ${String(e.message || e)}`, false);
  }
}

const adminTickerForm = document.getElementById("adminTickerForm");
let adminTickerBusy = false;
function showAdminTicker(data) {
  document.getElementById("adminTickerText").value = data.text;
  const until = data.until && new Date(data.until).toLocaleString("cs-CZ", {timeZone:"Europe/Prague"});
  document.getElementById("adminTickerStatus").textContent = data.active
    ? "Zveřejněno do " + until + " (čas v ČR)." : "Ruční oznámení není v liště viditelné.";
  document.getElementById("adminTickerPublish").disabled = false;
  document.getElementById("adminTickerDisable").disabled = !data.active;
}
async function loadAdminTicker() {
  if (!adminTickerForm || adminTickerBusy) return;
  adminTickerBusy = true;
  try {
    const response = await apiFetch("/api/admin/ticker-notice", {cache:"no-store"});
    if (!response.ok) throw new Error();
    showAdminTicker(await response.json());
  } catch {
    document.getElementById("adminTickerStatus").textContent = "Oznámení se nepodařilo načíst.";
  } finally { adminTickerBusy = false; }
}
async function saveAdminTicker(enabled) {
  if (currentUser?.role !== "admin" || adminTickerBusy) return;
  const text = document.getElementById("adminTickerText").value.trim();
  const status = document.getElementById("adminTickerStatus");
  if (enabled && !text) { status.textContent = "Napiš text oznámení."; return; }
  adminTickerBusy = true;
  status.textContent = "Ukládám…";
  try {
    const hours = Number(document.getElementById("adminTickerHours").value);
    const response = await apiFetch("/api/admin/ticker-notice", {
      method:"PUT", body:JSON.stringify({enabled,text,hours})
    });
    if (!response.ok) throw new Error();
    showAdminTicker(await response.json());
    document.dispatchEvent(new Event("firewatch:ticker-changed"));
  } catch { status.textContent = "Oznámení se nepodařilo uložit."; }
  finally { adminTickerBusy = false; }
}
adminTickerForm?.addEventListener("submit",event=>{event.preventDefault();void saveAdminTicker(true);});
document.getElementById("adminTickerDisable")?.addEventListener("click",()=>void saveAdminTicker(false));

async function adminSaveSettings() {
  const val = document.getElementById("adminDefaultShift")?.value || "HZS";
  msg("adminSettingsMsg", "Ukládám…", true);
  try {
    const r = await apiFetch("/api/admin/settings", {
      method: "PUT",
      body: JSON.stringify({ default_shift_mode: val })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "save failed");
    msg("adminSettingsMsg", "Uloženo ✅", true);

    serverDefaultShiftMode = val;
    const sel = document.getElementById("shiftModeSelect");
    if (sel && !localStorage.getItem(LS_SHIFT_MODE)) {
      sel.value = val;
    }
  } catch (e) {
    msg("adminSettingsMsg", `Chyba: ${String(e.message || e)}`, false);
  }
}

// ---------- Shift logic ----------
// Reference: 2026-02-06 je směna C, další den A, další B.
const SHIFT_ORDER = ["A", "B", "C"]; // index 0..2
const REF_DATE_YYYY_MM_DD = "2026-02-06";
const REF_SHIFT = "C";

function parseYmd(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
}

function shiftBoundaryHour(mode) {
  return mode === "HZSP" ? 6 : 7;
}

function floorToShiftDayLocal(now, boundaryHour) {
  // "Shift day" začíná v boundaryHour:00 místního času.
  const d = new Date(now);
  const h = d.getHours();
  const res = new Date(d);
  if (h < boundaryHour) {
    res.setDate(res.getDate() - 1);
  }
  res.setHours(0, 0, 0, 0);
  return res;
}

function diffDaysLocal(a, b) {
  // rozdíl dnů mezi local dates (midnight)
  const aa = new Date(a); aa.setHours(0,0,0,0);
  const bb = new Date(b); bb.setHours(0,0,0,0);
  const ms = aa.getTime() - bb.getTime();
  return Math.round(ms / 86400000);
}

function computeShiftFor(now, mode) {
  const boundary = shiftBoundaryHour(mode);
  const shiftDay = floorToShiftDayLocal(now, boundary);

  // reference date as local midnight of same day
  const refUtc = parseYmd(REF_DATE_YYYY_MM_DD);
  const refLocal = new Date(refUtc.getUTCFullYear(), refUtc.getUTCMonth(), refUtc.getUTCDate(), 0,0,0,0);

  const dDays = diffDaysLocal(shiftDay, refLocal);
  const refIdx = SHIFT_ORDER.indexOf(REF_SHIFT);
  const idx = ((refIdx + dDays) % 3 + 3) % 3;
  const cur = SHIFT_ORDER[idx];
  const next1 = SHIFT_ORDER[(idx + 1) % 3];
  const next2 = SHIFT_ORDER[(idx + 2) % 3];

  // countdown to next boundary
  const nextBoundary = new Date(shiftDay);
  nextBoundary.setDate(nextBoundary.getDate() + 1);
  nextBoundary.setHours(boundary, 0, 0, 0);

  return { cur, next1, next2, nextBoundary };
}

function fmtCountdown(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const two = (v) => (v < 10 ? `0${v}` : String(v));
  return `${hh}h ${two(mm)}m ${two(ss)}s`;
}

function getShiftModeFromUi() {
  const sel = document.getElementById("shiftModeSelect");
  return sel?.value || "HZS";
}

function tickShiftUi() {
  const now = new Date();
  const mode = getShiftModeFromUi();
  const s = computeShiftFor(now, mode);

  const elNow = document.getElementById("shiftNow");
  const elCd = document.getElementById("shiftCountdown");
  const elN3 = document.getElementById("shiftNext3");

  if (elNow) elNow.textContent = s.cur;
  if (elCd) elCd.textContent = `Předání za ${fmtCountdown(s.nextBoundary.getTime() - now.getTime())}`;
  if (elN3) elN3.textContent = `Dnes ${s.cur} • Zítra ${s.next1} • Pozítří ${s.next2}`;

  // 🔊 předání směny (OPS): gong + hlas (lze vypnout)
  audioTickShift();
}

async function loadPublicSettings() {
  try {
    const r = await fetch("/api/settings", { credentials: "include", cache: "no-store" });
    const j = await r.json();
    if (j.ok && j.default_shift_mode) serverDefaultShiftMode = j.default_shift_mode;
  } catch {
    // ignore
  }

  const sel = document.getElementById("shiftModeSelect");
  if (!sel) return;
  const local = localStorage.getItem(LS_SHIFT_MODE);
  sel.value = local || serverDefaultShiftMode;
  sel.addEventListener("change", () => {
    localStorage.setItem(LS_SHIFT_MODE, sel.value);
    tickShiftUi();
  });
}

// ---------- Fullscreen + TV ----------

// ---------- Admin: OPS requests ----------
async function loadOpsRequests() {
  if (!currentUser || currentUser.role !== "admin") return;
  const tbody = document.getElementById("opsReqTbody");
  if (!tbody) return;

  msg("opsReqMsg", "Načítám…", true);
  try {
    const r = await apiFetch("/api/admin/ops-requests?limit=100", { method: "GET" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "load failed");
    const rows = j.rows || [];
    tbody.innerHTML = "";
    for (const row of rows) {
      const tr = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.textContent = String(row.id);
      tr.appendChild(tdId);

      const tdUser = document.createElement("td");
      tdUser.textContent = row.username || String(row.user_id);
      tr.appendChild(tdUser);

      const tdTs = document.createElement("td");
      tdTs.textContent = row.requested_at ? new Date(row.requested_at).toLocaleString("cs-CZ") : "—";
      tr.appendChild(tdTs);

      const tdAct = document.createElement("td");
      const okBtn = document.createElement("button");
      okBtn.className = "btn primary";
      okBtn.textContent = "Schválit OPS";
      okBtn.addEventListener("click", async () => {
        okBtn.disabled = true;
        try {
          const rr = await apiFetch(`/api/admin/ops-requests/${row.id}/approve`, { method: "POST" });
          const jj = await rr.json();
          if (!rr.ok || !jj.ok) throw new Error(jj.error || "approve failed");
          msg("opsReqMsg", "Schváleno.", true);
          await refreshMe();
          await adminLoadAll();
          await loadOpsRequests();
        } catch (e) {
          msg("opsReqMsg", String(e.message || e), false);
        } finally {
          okBtn.disabled = false;
        }
      });

      const noBtn = document.createElement("button");
      noBtn.className = "btn";
      noBtn.textContent = "Zamítnout";
      noBtn.style.marginLeft = "8px";
      noBtn.addEventListener("click", async () => {
        noBtn.disabled = true;
        try {
          const rr = await apiFetch(`/api/admin/ops-requests/${row.id}/reject`, { method: "POST" });
          const jj = await rr.json();
          if (!rr.ok || !jj.ok) throw new Error(jj.error || "reject failed");
          msg("opsReqMsg", "Zamítnuto.", true);
          await loadOpsRequests();
        } catch (e) {
          msg("opsReqMsg", String(e.message || e), false);
        } finally {
          noBtn.disabled = false;
        }
      });

      tdAct.appendChild(okBtn);
      tdAct.appendChild(noBtn);
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    }

    msg("opsReqMsg", rows.length ? `Čeká ${rows.length} žádostí.` : "Žádné čekající žádosti.", true);
  } catch (e) {
    msg("opsReqMsg", String(e.message || e), false);
    tbody.innerHTML = "";
  }
}

// ---------- Admin: Missing coordinates ----------
let pickingCoords = false;
let tempPickMarker = null;

// while picking, we temporarily close modals so Leaflet receives clicks
let pickReturnModal = null;
let pickOverlayEl = null;

function ensurePickOverlay() {
  if (pickOverlayEl) return pickOverlayEl;
  const el = document.createElement("div");
  el.id = "pickOverlay";
  el.style.position = "fixed";
  el.style.left = "14px";
  el.style.bottom = "14px";
  el.style.zIndex = "99999";
  el.style.background = "rgba(15, 20, 28, 0.92)";
  el.style.border = "1px solid rgba(255,255,255,0.12)";
  el.style.borderRadius = "12px";
  el.style.padding = "10px 12px";
  el.style.backdropFilter = "blur(8px)";
  el.style.display = "none";
  el.style.maxWidth = "360px";
  el.innerHTML = `
    <div style="font-weight:600; margin-bottom:6px;">Výběr souřadnic</div>
    <div id="pickOverlayText" style="opacity:.9; font-size:13px; line-height:1.25;">
      Klikni do mapy pro výběr bodu.
    </div>
    <div style="display:flex; gap:8px; margin-top:8px; justify-content:flex-end;">
      <button id="pickOverlayCancel" class="btn">Zrušit</button>
    </div>
  `;
  document.body.appendChild(el);

  // cancel pick
  el.querySelector("#pickOverlayCancel")?.addEventListener("click", () => {
    stopPickMode(true);
    msg("coordsMsg", "Výběr zrušen.", true);
  });

  pickOverlayEl = el;
  return el;
}

function startPickMode() {
  const id = document.getElementById("coordsEventId")?.value?.trim();
  if (!id) return msg("coordsMsg", "Nejdřív vyber událost.", false);
  if (!showMapForAdminPick(()=>stopPickMode(true))) return msg("coordsMsg","Mapu se nepodařilo otevřít.",false);

  pickingCoords = true;
  pickReturnModal = "admin";

  // close modals so map can receive click
  closeModals();

  const btn = document.getElementById("pickOnMapBtn");
  if (btn) btn.textContent = "Klikni do mapy…";

  const ov = ensurePickOverlay();
  const t = ov.querySelector("#pickOverlayText");
  if (t) t.textContent = `Klikni do mapy pro výběr bodu (událost ${id}).`;
  ov.style.display = "";

  msg("coordsMsg", "Klikni do mapy pro výběr bodu.", true);
}

function stopPickMode(reopen = false) {
  pickingCoords = false;

  const btn = document.getElementById("pickOnMapBtn");
  if (btn) btn.textContent = "Vybrat na mapě";

  if (pickOverlayEl) pickOverlayEl.style.display = "none";

  restoreWorkspaceAfterMapPick();
  if (reopen && pickReturnModal) {
    openModal(pickReturnModal);
  }
  pickReturnModal = null;
}

function setPickMode(on) {
  if (on) startPickMode();
  else stopPickMode(true);
}


function showCoordsEditorForEvent(ev) {
  const card = document.getElementById("coordsEditorCard");
  const title = document.getElementById("coordsSelectedTitle");
  const meta = document.getElementById("coordsSelectedMeta");

  if (card) card.style.display = "";
  if (title) title.textContent = ev?.title || ev?.id || "Vybraná událost";
  if (meta) {
    const city = ev?.city_text || ev?.place_text || "bez města";
    const status = ev?.status_text || (ev?.is_closed ? "ukončená" : "aktivní");
    meta.textContent = `${ev?.id || ""} • ${city} • ${status} • ${ev?.geo_label || ""} • ${ev?.geo_failure_reason || ""} • dotaz: ${ev?.geo_query || "—"}`;
  }

  document.getElementById("coordsEventId").value = String(ev?.id || "");
  document.getElementById("coordsLat").value = "";
  document.getElementById("coordsLon").value = "";
  if(document.getElementById("coordsVerified"))document.getElementById("coordsVerified").checked=false;

  setPickMode(false);
  msg("coordsMsg", `Vybrána událost: ${ev?.id || ""}. Můžeš zadat GPS, načíst návrhy nebo vybrat bod v mapě.`, true);

  try { card?.scrollIntoView({ behavior: "smooth", block: "center" }); } catch {}
}

function minimizeAdminForMapPick() {
  const back = document.getElementById("modalBackdrop");
  const admin = document.getElementById("adminModal");
  const restore = document.getElementById("restoreAdminPanelBtn");

  if (!document.getElementById("coordsEventId")?.value?.trim()) {
    msg("coordsMsg", "Nejdřív vyber událost.", false);
    return;
  }

  if (back) back.style.display = "none";
  if (admin) admin.style.display = "none";
  if (restore) restore.style.display = "";

  setPickMode(true);
  msg("coordsMsg", "Klikni do mapy na místo události. Potom se vrať tlačítkem „Zpět do adminu“.", true);
}

function restoreAdminPanelAfterMapPick() {
  const back = document.getElementById("modalBackdrop");
  const admin = document.getElementById("adminModal");
  const restore = document.getElementById("restoreAdminPanelBtn");

  if (back) back.style.display = "";
  if (admin) admin.style.display = "";
  if (restore) restore.style.display = "none";

  try {
    document.getElementById("coordsEditorCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch {}
}

async function loadMissingCoords() {
  if (!currentUser || currentUser.role !== "admin") return;
  const tbody = document.getElementById("missingCoordsTbody");
  const info = document.getElementById("missingCoordsInfo");
  if (!tbody) return;

  if (info) info.textContent = "Načítám…";
  try {
    const r = await apiFetch("/api/admin/events-missing-coords?limit=80", { method: "GET" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "load failed");
    const rows = j.rows || [];
    tbody.innerHTML = "";
    for (const ev of rows) {
      const tr = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.textContent = String(ev.id);
      tr.appendChild(tdId);

      const tdTitle = document.createElement("td");
      tdTitle.textContent = String(ev.title || "—");
      tr.appendChild(tdTitle);

      const tdCity = document.createElement("td");
      tdCity.textContent = String(ev.city_text || ev.place_text || "—");
      tr.appendChild(tdCity);

      const tdSt = document.createElement("td");
      tdSt.textContent = String(ev.status_text || (ev.is_closed ? "ukončená" : "aktivní") || "—");
      tr.appendChild(tdSt);

      const tdAct = document.createElement("td");
      const pickBtn = document.createElement("button");
      pickBtn.className = "btn";
      pickBtn.textContent = "Vybrat / edit";
      pickBtn.addEventListener("click", () => {
        showCoordsEditorForEvent(ev);
        // posuň mapu aspoň na Středočeský kraj, ať se kliká pohodlně
        try { map?.setView([49.9, 15.0], 9); } catch {}
      });
      tdAct.appendChild(pickBtn);
      tr.appendChild(tdAct);

      tbody.appendChild(tr);
    }
    if (info) info.textContent = rows.length ? `Nalezeno ${rows.length} událostí bez souřadnic pro vybraný den.` : "Pro vybraný den nejsou žádné události bez souřadnic.";
  } catch (e) {
    if (info) info.textContent = "Chyba načítání.";
    tbody.innerHTML = "";
    msg("coordsMsg", String(e.message || e), false);
  }
}

async function autoGeocodeMissingCoords() {
  if (!currentUser || currentUser.role !== "admin") return;
  if (!window.confirm("FireWatch se pokusí vyhledat a uložit souřadnice až u 10 událostí bez GPS. Pokračovat?")) return;
  const btn = document.getElementById("autoGeocodeMissingBtn");
  const oldText = btn?.textContent || "Auto doplnit GPS";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Doplňuji…";
    }

    const day = document.getElementById("daySelect")?.value || "today";

    msg("coordsMsg", `Zkouším automaticky dohledat souřadnice pro prvních 10 chybějících událostí ve vybraném dni (${day})…`, true);

    const r = await apiFetch(`/api/admin/geocode-missing?limit=10&day=${encodeURIComponent(day)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit: 10, day })
    });

    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "auto geocode failed");

    msg("coordsMsg", `Hotovo. Zkontrolováno ${j.checked}, doplněno ${j.fixed}.`, true);

    await loadMissingCoords();
    await loadAll(true);
  } catch (e) {
    msg("coordsMsg", `Auto doplnění GPS selhalo: ${String(e.message || e)}`, false);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }
}




async function loadGeoSuggestionsForSelected() {
  const id = document.getElementById("coordsEventId")?.value?.trim();
  const box = document.getElementById("geoSuggestionsBox");
  if (!id) {
    msg("coordsMsg", "Nejprve vyber událost bez souřadnic.", false);
    return;
  }
  if (box) box.innerHTML = `<div class="hint">Načítám návrhy GPS…</div>`;

  try {
    const r = await apiFetch(`/api/admin/geocode-suggestions/${encodeURIComponent(id)}`);
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "suggestions failed");

    const suggestions = j.suggestions || [];
    if (!suggestions.length) {
      if (box) box.innerHTML = `<div class="hint">Žádný spolehlivý návrh: ${escapeHtml(j.failure_reason || "nenalezeno")}. Dotaz: ${escapeHtml((j.queries || []).join(" → "))}. Zkus vybrat bod ručně v mapě.</div>`;
      return;
    }

    if (box) {
      box.innerHTML = suggestions.map((s, idx) => `
        <button class="geoSuggestionItem" data-lat="${escapeHtml(String(s.lat))}" data-lon="${escapeHtml(String(s.lon))}" data-source="${escapeHtml(s.source || "suggestion")}" data-note="${escapeHtml(s.query || "")}">
          <span>
            <b>Návrh ${idx + 1}</b>
            <small>${escapeHtml(s.label || s.query || "")}</small>
            <small>${escapeHtml(s.precision || "")} • ${escapeHtml(s.query || "")} • jistota ${Number(s.confidence || 0)} %</small>
          </span>
          <span>${Number(s.lat).toFixed(5)}, ${Number(s.lon).toFixed(5)}</span>
        </button>
      `).join("");

      box.querySelectorAll(".geoSuggestionItem").forEach(btn => {
        btn.addEventListener("click", () => {
          document.getElementById("coordsLat").value = btn.dataset.lat || "";
          document.getElementById("coordsLon").value = btn.dataset.lon || "";
          msg("coordsMsg", `Návrh vložen do polí. Potvrď tlačítkem Uložit.`, true);
          try {
            map?.setView([Number(btn.dataset.lat), Number(btn.dataset.lon)], 13);
          } catch {}
        });
      });
    }
  } catch (e) {
    if (box) box.innerHTML = "";
    msg("coordsMsg", `Návrhy GPS se nepodařilo načíst: ${String(e.message || e)}`, false);
  }
}


async function saveCoordsForSelected() {
  const id = document.getElementById("coordsEventId")?.value?.trim();
  const lat = FireWatchData.coordinate(document.getElementById("coordsLat")?.value);
  const lon = FireWatchData.coordinate(document.getElementById("coordsLon")?.value);
  if (!id) return msg("coordsMsg", "Nejdřív vyber událost.", false);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return msg("coordsMsg", "Zadej platné lat/lon.", false);

  try {
    const r = await apiFetch(`/api/admin/events/${encodeURIComponent(id)}/coords`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat, lon, verified:document.getElementById("coordsVerified")?.checked===true })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "save failed");
    msg("coordsMsg", "Uloženo.", true);
    setPickMode(false);
    if (tempPickMarker) { try { map.removeLayer(tempPickMarker); } catch {} tempPickMarker = null; }
    await loadMissingCoords();
    await loadAll(); // refresh map + lists
  } catch (e) {
    msg("coordsMsg", String(e.message || e), false);
  }
}

async function clearCoordsForSelected() {
  const id = document.getElementById("coordsEventId")?.value?.trim();
  if (!id) return msg("coordsMsg", "Nejdřív vyber událost.", false);
  try {
    const r = await apiFetch(`/api/admin/events/${encodeURIComponent(id)}/coords`, { method: "DELETE" });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || "clear failed");
    msg("coordsMsg", "Souřadnice smazány.", true);
    setPickMode(false);
    if (tempPickMarker) { try { map.removeLayer(tempPickMarker); } catch {} tempPickMarker = null; }
    await loadMissingCoords();
    await loadAll();
  } catch (e) {
    msg("coordsMsg", String(e.message || e), false);
  }
}

function wireMissingCoordsUiOnce() {
  document.getElementById("reloadMissingCoordsBtn")?.addEventListener("click", loadMissingCoords);
  document.getElementById("autoGeocodeMissingBtn")?.addEventListener("click", autoGeocodeMissingCoords);
  document.getElementById("pickOnMapBtn")?.addEventListener("click", () => {
    if (pickingCoords) return setPickMode(false);
    setPickMode(true);
  });
  document.getElementById("saveCoordsBtn")?.addEventListener("click", saveCoordsForSelected);
  document.getElementById("loadGeoSuggestionsBtn")?.addEventListener("click", loadGeoSuggestionsForSelected);
  document.getElementById("minimizeAdminForMapBtn")?.addEventListener("click", minimizeAdminForMapPick);
  document.getElementById("scrollToCoordsEditorBtn")?.addEventListener("click", () => document.getElementById("coordsEventId")?.scrollIntoView({ behavior: "smooth", block: "center" }));
  document.getElementById("restoreAdminPanelBtn")?.addEventListener("click", restoreAdminPanelAfterMapPick);
  document.getElementById("clearCoordsBtn")?.addEventListener("click", clearCoordsForSelected);
}

function toggleFullscreen() {
  const doc = document;
  const el = document.documentElement;
  if (!doc.fullscreenElement) {
    el.requestFullscreen?.();
  } else {
    doc.exitFullscreen?.();
  }
}

function toggleTvMode() {
  document.body.classList.toggle("tvMode");
  safeInvalidateMap();
}

// Wire UI
(async function initOpsFrontend() {
  // TTS voices
  ensureVoicesHooked();

  // audio prefs
  loadAudioPrefs();

  // master mute
  loadMasterMute();
  applyMasterMute();
  wireAudioUiOnce();
  syncAudioUi();

  // buttons
  document.getElementById("loginBtn")?.addEventListener("click", () => openModal("login"));
  document.getElementById("registerBtn")?.addEventListener("click", () => openModal("register"));
  document.getElementById("requestOpsBtn")?.addEventListener("click", requestOpsAccess);
  document.getElementById("logoutBtn")?.addEventListener("click", doLogout);
  document.getElementById("adminBtn")?.addEventListener("click", async () => {
    openModal("admin");
    await adminLoadAll();
    await adminLoadVisitsStats();
    await loadReconciliationAdmin();
  });
  document.getElementById("audioBtn")?.addEventListener("click", () => openModal("audio"));
  document.getElementById("briefingBtn")?.addEventListener("click", runBriefing);
  document.getElementById("fullscreenBtn")?.addEventListener("click", toggleFullscreen);
  document.getElementById("muteBtn")?.addEventListener("click", toggleMasterMute);
  document.getElementById("tvModeBtn")?.addEventListener("click", toggleTvMode);

  // modal close
  document.getElementById("modalBackdrop")?.addEventListener("click", closeModals);
  document.getElementById("loginCloseBtn")?.addEventListener("click", closeModals);
  document.getElementById("loginCancelBtn")?.addEventListener("click", closeModals);
  document.getElementById("registerCloseBtn")?.addEventListener("click", closeModals);
  document.getElementById("regCancelBtn")?.addEventListener("click", closeModals);
  document.getElementById("regSubmitBtn")?.addEventListener("click", doRegister);
  // allow enter in register
  document.getElementById("regPass")?.addEventListener("keydown", (e) => { if (e.key === "Enter") doRegister(); });
  wireMissingCoordsUiOnce();
  const adminPanel = document.getElementById("adminModal");
  adminPanel?.querySelectorAll("[data-admin-view]").forEach(button => {
    button.addEventListener("click", () => selectAdminPanelSection(button.dataset.adminView));
  });
  adminPanel?.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeModals();
    document.getElementById("adminBtn")?.focus();
  });
  document.getElementById("adminCloseBtn")?.addEventListener("click", closeModals);

  // login submit
  document.getElementById("loginSubmitBtn")?.addEventListener("click", doLogin);
  document.getElementById("loginPass")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") doLogin();
  });

  // admin actions
  document.getElementById("createUserBtn")?.addEventListener("click", adminCreateUser);
  document.getElementById("adminSaveSettings")?.addEventListener("click", adminSaveSettings);

  // settings + shift
  await loadPublicSettings();
  tickShiftUi();
  setInterval(tickShiftUi, 1000);

  // 🔊 souhrn každé 3 hodiny (OPS): tick každých 30 s
  ensureSummarySchedule();
  setInterval(audioTickSummary, 30000);

  // auth state
  await syncPublicGuestUi();
refreshMe();
  await sendVisitPing();
})();


// FireWatchCZ guest-mode safety wiring.
// This fallback keeps top-bar buttons working even if earlier init code changes.
(function firewatchSafetyWireButtons() {
  function byId(id) { return document.getElementById(id); }
  function on(id, fn) {
    const el = byId(id);
    if (!el) return;
    if (el.dataset.fwSafetyWired === "1") return;
    el.dataset.fwSafetyWired = "1";
    el.addEventListener("click", fn);
  }

  on("guestContinueBtn", () => {
    localStorage.setItem(LS_GUEST_HERO_DISMISSED, "1");
    syncPublicGuestUi?.();
  });

  on("guestLoginBtn", () => byId("loginBtn")?.click());
  on("guestRegisterBtn", () => byId("registerBtn")?.click());

  syncPublicGuestUi?.();
})();


// -----------------------------------------------------------------------------
// FireWatchCZ login/register fallback
// Keeps login and registration working in public/guest mode.
// -----------------------------------------------------------------------------
// FireWatchCZ Reports Archive - safe wiring fallback
// -----------------------------------------------------------------------------
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',wireReportsArchive,{once:true});else wireReportsArchive();

document.getElementById("eventsLimitSelect")?.addEventListener("change", () => renderTable(latestItemsSnapshot));


// FireWatch CZ v2.11 – Podporovatelé jako samostatná záložka.
// Sekce se nezobrazuje v běžném průchodu stránkou, otevře se až kliknutím v menu.
function setupSupportersTab() {
  const supporters = document.getElementById("supportersCard");
  if (!supporters) return;
  supporters.classList.toggle("supportersHidden",currentWorkspaceView!=="supporters");
  supporters.setAttribute("aria-hidden",String(currentWorkspaceView!=="supporters"));
}

document.addEventListener("DOMContentLoaded", setupSupportersTab);

document.getElementById("eventsSortSelect")?.addEventListener("change",()=>renderTable(latestItemsSnapshot));
document.getElementById("mapFitBtn")?.addEventListener("click",()=>window.FireWatchRoadMap?.mode()==="traffic"?window.FireWatchRoadMap.fit():fitEventMap());
document.getElementById("mapResetBtn")?.addEventListener("click",()=>map?.setView([49.8,15.3],7));

// Keyboard dismissal and a focus trap shared by existing dialogs.
document.addEventListener("keydown",event=>{
  const modal=[...document.querySelectorAll(".modal")].find(el=>el.getClientRects().length>0);
  if(!modal)return;
  if(event.key==="Escape"){closeModals();document.getElementById("eventDetailCloseBtn")?.click();document.getElementById("manualEventCloseBtn")?.click();}
  if(event.key==="Tab"){const controls=[...modal.querySelectorAll("button,a[href],input,select,textarea,[tabindex=\"0\"]")].filter(el=>!el.disabled&&el.getClientRects().length);if(!controls.length)return;const first=controls[0],last=controls.at(-1);if(event.shiftKey&&(document.activeElement===first||!modal.contains(document.activeElement))){event.preventDefault();last.focus();}else if(!event.shiftKey&&(document.activeElement===last||!modal.contains(document.activeElement))){event.preventDefault();first.focus();}}
});

let geoRepairPreview=null;
document.getElementById('loadGeoDiagnosticsBtn')?.addEventListener('click',async()=>{
  try{const response=await apiFetch('/api/admin/geocode-diagnostics');const data=await response.json();if(!response.ok)throw new Error(data.error);
    document.getElementById('geoDiagnosticsInfo').textContent=data.suspicious+' podezřelých z '+data.scanned+' kontrolovaných · '+data.without_reliable_coordinates+' bez spolehlivé polohy'+(data.complete?'':' (omezený vzorek)');
    document.getElementById('geoDiagnosticsList').innerHTML=data.items.map(ev=>'<button type="button" class="geoAuditSelect" data-id="'+escapeHtml(ev.id)+'">'+escapeHtml(ev.city_text||ev.place_text||ev.id)+' · '+escapeHtml(ev.geo_diagnostic_reasons.join(', '))+(ev.geo_protected?' · chráněná ruční/ověřená poloha':'')+'</button>').join('');
  }catch(error){document.getElementById('geoDiagnosticsInfo').textContent=error.message;}
});
document.getElementById('geoDiagnosticsList')?.addEventListener('click',event=>{const button=event.target.closest('.geoAuditSelect');if(!button)return;document.getElementById('coordsEventId').value=button.dataset.id;geoRepairPreview=null;document.getElementById('applyGeoRepairBtn').disabled=true;});
document.getElementById('previewGeoRepairBtn')?.addEventListener('click',async()=>{
  const id=document.getElementById('coordsEventId').value.trim();if(!id)return msg('coordsMsg','Vyber událost.',false);
  try{const response=await apiFetch('/api/admin/geocode-repair/'+encodeURIComponent(id),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dry_run:true,refresh:true})});const data=await response.json();if(!response.ok)throw new Error(data.error);
    geoRepairPreview={id,...data};document.getElementById('applyGeoRepairBtn').disabled=!data.can_apply;
    msg('coordsMsg','Náhled: '+(data.proposal.display_name||data.proposal.failure_reason)+' · '+data.proposal.precision+' · dotaz: '+(data.proposal.query||'—')+(data.can_apply?' · lze bezpečně opravit':' · změna chráněna nebo bez lepšího výsledku'),data.can_apply);
  }catch(error){msg('coordsMsg',error.message,false);}
});
document.getElementById('applyGeoRepairBtn')?.addEventListener('click',async()=>{
  if(!geoRepairPreview?.can_apply)return;const preview=geoRepairPreview;
  try{const response=await apiFetch('/api/admin/geocode-repair/'+encodeURIComponent(preview.id),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dry_run:false,expected:preview.expected,proposal_fingerprint:preview.proposal_fingerprint})});const data=await response.json();if(!response.ok)throw new Error(data.error);msg('coordsMsg',data.applied?'Oprava uložena s auditním záznamem.':'Oprava nebyla provedena.',data.applied);geoRepairPreview=null;document.getElementById('applyGeoRepairBtn').disabled=true;await loadAll();await loadMissingCoords();}catch(error){msg('coordsMsg',error.message,false);}
});

async function loadReconciliationAdmin() {
  const tbody=document.getElementById('reconciliationJobsTbody');
  const status=document.getElementById('reconciliationStatus');
  if(!tbody)return;
  try{
    const response=await fetch('/api/admin/reconciliation',{credentials:'include',cache:'no-store'});
    const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error||'Načtení selhalo');
    tbody.innerHTML=(data.jobs||[]).map(job=>`<tr>
      <td>${escapeHtml(job.source)} · ${escapeHtml(job.scope)}${job.dry_run?' · náhled':''}</td>
      <td>${escapeHtml(job.status)}</td>
      <td>${Number(job.checked_count||0)} / ${Number(job.total_count||0)}</td>
      <td>${Number(job.updated_count||0)} (${Number(job.status_change_count||0)} stavů)</td>
      <td>${Number(job.unchanged_count||0)}</td><td>${Number(job.failed_count||0)} / ${Number(job.missing_count||0)}</td>
      <td>${job.status==='running'?`<button class="btn miniBtn reconciliationPause" data-id="${escapeHtml(job.id)}">Pozastavit</button>`:job.status==='paused'?`<button class="btn miniBtn reconciliationResume" data-id="${escapeHtml(job.id)}">Pokračovat</button>`:'—'}</td>
    </tr>`).join('')||'<tr><td colspan="7">Zatím nebyla spuštěna žádná kontrola.</td></tr>';
    document.getElementById('reconciliationTransitions').innerHTML=(data.transitions||[]).map(item=>`<div><b>${escapeHtml(item.event_id)}</b>: ${escapeHtml(item.previous_normalized_status||'—')} → ${escapeHtml(item.new_normalized_status||'—')} · ${escapeHtml(new Date(item.checked_at).toLocaleString('cs-CZ'))}</div>`).join('')||'Bez zaznamenaných změn.';
    if(status)status.textContent='Stav synchronizace byl obnoven.';
  }catch(error){if(status)status.textContent=`Stav se nepodařilo načíst: ${String(error.message||error)}`;}
}

async function createReconciliationAdminJob({active=false}={}){
  const status=document.getElementById('reconciliationStatus');
  const body={source:active?'all':document.getElementById('reconciliationSource')?.value||'all',scope:active?'active':document.getElementById('reconciliationScope')?.value||'recent48',dry_run:active?false:document.getElementById('reconciliationDryRun')?.checked===true};
  if(!body.dry_run && !window.confirm("Synchronizace bez náhledu může změnit uložené události. Pokračovat?"))return;
  try{
    if(status)status.textContent='Zařazuji kontrolu do fronty…';
    const response=await fetch('/api/admin/reconciliation/jobs',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify(body)});
    const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error||'Spuštění selhalo');
    if(status)status.textContent=`Kontrola byla zařazena. Zpracuje ji nejbližší bezpečný běh (${data.job.id}).`;
    await loadReconciliationAdmin();
  }catch(error){if(status)status.textContent=`Kontrolu se nepodařilo zařadit: ${String(error.message||error)}`;}
}

document.getElementById('reconciliationStartBtn')?.addEventListener('click',()=>createReconciliationAdminJob());
document.getElementById('reconciliationActiveBtn')?.addEventListener('click',()=>createReconciliationAdminJob({active:true}));
document.getElementById('reconciliationRefreshBtn')?.addEventListener('click',loadReconciliationAdmin);
document.getElementById('reconciliationAuditBtn')?.addEventListener('click',async()=>{
  const status=document.getElementById('reconciliationStatus');
  try{const response=await fetch('/api/admin/reconciliation/audit',{credentials:'include',cache:'no-store'});const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error||'Audit selhal');
    status.textContent=`Audit pouze ke čtení: ${data.issues.length} podezřelých záznamů, ${data.duplicates.length} duplicitních dvojic zdroj + ID.`;
  }catch(error){status.textContent=`Audit selhal: ${String(error.message||error)}`;}
});
document.getElementById('reconciliationJobsTbody')?.addEventListener('click',async event=>{
  const button=event.target.closest('.reconciliationPause,.reconciliationResume');if(!button)return;
  const action=button.classList.contains('reconciliationPause')?'pause':'resume';
  const response=await fetch(`/api/admin/reconciliation/jobs/${encodeURIComponent(button.dataset.id)}/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:'{}'});
  if(response.ok)await loadReconciliationAdmin();
});

