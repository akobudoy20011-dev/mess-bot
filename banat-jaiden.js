"use strict";

const banatStateStore = require("./banat-state-store");
const { renderTargetReply } = require("./targetName");

// Jaiden replies use the same thread-wide no-repeat cycle as the classic slash Banat pool.
const STATE_SECTION = "banatJaidenPool";

const TEMPLATES = [
  "kei moka ka basahan",
  "kei moka ka basurahan",
  "kei moka ka lata",
  "kei moka ka platito",
  "kei moka ka pader",
  "kei moka ka paso",
  "kei moka ka poso",
  "kei moka ka gulong",
  "kei moka ka tsinelas",
  "kei moka ka medyas",
  "kei moka ka walis",
  "kei moka ka timba",
  "kei moka ka kaldero",
  "kei moka ka kawali",
  "kei moka ka kutsara",
  "kei moka ka tinidor",
  "kei moka ka kalan",
  "kei moka ka kalan-de-uling",
  "kei moka ka tambutso",
  "kei moka ka muffler",
  "kei moka ka semento",
  "kei moka ka h hollow block",
  "kei moka ka bubong",
  "kei moka ka yero",
  "kei moka ka tubo",
  "kei moka ka gripo",
  "kei moka ka paso ng bulaklak",
  "kei moka ka trapo",
  "kei moka ka basang sako",
  "kei moka ka lumang karton",
  "kei moka ka cabinet",
  "kei moka ka pinto",
  "kei moka ka bintana",
  "kei moka ka kurtina",
  "kei moka ka unan",
  "kei moka ka kama",
  "kei moka ka foam",
  "kei moka ka kumot",
  "kei moka ka payong",
  "kei moka ka rain coat",
  "kei moka ka plastic",
  "kei moka ka cellophane",
  "kei moka ka supot",
  "kei moka ka bayong",
  "kei moka ka kahot",
  "kei moka ka kahon",
  "kei moka ka lata ng sardinas",
  "kei moka ka bote ng patis",
  "kei moka ka Bote-garapa",
  "kei moka ka garapon",
  "kei moka ka manok",
  "kei moka ka bibe",
  "kei moka ka pusa",
  "kei moka ka aso",
  "kei moka ka kambing",
  "kei moka ka tupa",
  "kei moka ka baka",
  "kei moka ka kalabaw",
  "kei moka ka kabayo",
  "kei moka ka dagang costa",
  "kei moka ka ipis",
  "kei moka ka langgam",
  "kei moka ka lamok",
  "kei moka ka langaw",
  "kei moka ka tutubi",
  "kei moka ka palaka",
  "kei moka ka bayawak",
  "kei moka ka tuko",
  "kei moka ka butiki",
  "kei moka ka ahas",
  "kei moka ka hipon",
  "kei moka ka alimango",
  "kei moka ka tilapiya",
  "kei moka ka bangus",
  "kei moka ka galunggong",
  "kei moka ka turon",
  "kei moka ka maruya",
  "kei moka ka hopia",
  "kei moka ka monay",
  "kei moka ka pandesal",
  "kei moka ka mamon",
  "kei moka ka puto",
  "kei moka ka kutsinta",
  "kei moka ka bibingka",
  "kei moka ka sapin-sapin",
  "kei moka ka halo-halo",
  "kei moka ka mais",
  "kei moka ka kamote",
  "kei moka ka gabi",
  "kei moka ka singkamas",
  "kei moka ka talong",
  "kei moka ka kalabasa",
  "kei moka ka ampalaya",
  "kei moka ka sitaw",
  "kei moka ka bataw",
  "kei moka ka patani",
  "kei moka ka okra",
  "kei moka ka luya",
  "kei moka ka bawang",
  "kei moka ka sibuyas",
  "kei moka ka notebook",
  "kei moka ka papel",
  "kei moka ka pad paper",
  "kei moka ka ballpen",
  "kei moka ka lapis",
  "kei moka ka eraser",
  "kei moka ka ruler",
  "kei moka ka sharpener",
  "kei moka ka bag",
  "kei moka ka backpack",
  "kei moka ka case",
  "kei moka ka cellphone",
  "kei moka ka charger",
  "kei moka ka cord",
  "kei moka ka powerbank",
  "kei moka ka tv",
  "kei moka ka remote",
  "kei moka ka electric fan",
  "kei moka ka bentilador",
  "kei moka ka extension",
  "kei moka ka plaka",
  "kei moka ka radyo",
  "kei moka ka speaker",
  "kei moka ka headset",
  "kei moka ka airpods",
  "kei moka ka kalsada",
  "kei moka ka eskinita",
  "kei moka ka kanal",
  "kei moka ka imburnal",
  "kei moka ka poste",
  "kei moka ka pader",
  "kei moka ka bakod",
  "kei moka ka bridge",
  "kei moka ka tulay",
  "kei moka ka overpass",
  "kei moka ka underpass",
  "kei moka ka tricycle",
  "kei moka ka jeep",
  "kei moka ka bus",
  "kei moka ka tren",
  "kei moka ka eroplano",
  "kei moka ka bapor",
  "kei moka ka bangka",
  "kei moka ka pedicab",
  "kei moka ka kuliglig",
  "kei moka ka van",
  "kei moka ka kotse",
  "kei moka ka motor",
  "kei moka ka bisekleta",
  "kei moka ka skate board",
  "lah si payat?",
  "lah si tangkad?",
  "lah si maliit?",
  "lah si boss?",
  "lah si bibo?",
  "lah si bidang-bida?",
  "lah si bida-bida pre?",
  "wag fc saken pre",
  "wag fc saken tropa",
  "wag fc saken bro",
  "sino ka muna?",
  "kilala ba kita?",
  "kanino kang anak?",
  "sinong nagtanong sayo?",
  "may nagtanong ba pre?",
  "hanapin ko muna paki ko",
  "kunware nagets ko",
  "kunware narinig kita",
  "kunware nakikinig ako",
  "kunware interesado ako",
  "kunware tumawa ako",
  "pakisulat sa papel tapos itapon mo",
  "kwento mo sa pagong",
  "kwento mo sa pader",
  "kwento mo sa poste",
  "kwento mo sa pusa mo",
  "dikamakakapanalosakenpre",
  "dikamakakalagpasensakenpre",
  "dikamakakasabaysakenpre",
  "wagmososopaensakenbro",
  "wagmokongmamasdan",
  "wagmokongtititigan",
  "wagkangmaangas",
  "wagkangpabibo",
  "tawa kana pre",
  "tawa na ba kami?",
  "asan ang nakakatawa?",
  "nodmoko",
  "moka ka palabas",
  "moka ka pelikula",
  "moka ka horror",
  "moka ka katatakutan",
  "moka ka kontrabida",
  "moka ka extra",
  "moka ka stuntman",
  "moka ka multo",
  "moka ka tiyanak",
  "moka ka kapre",
  "moka ka tikbalang",
  "moka ka lugaw walang itlog"
;

const restoredState = banatStateStore.readSection(STATE_SECTION, {});
const usedByThread = new Map(
  Object.entries(restoredState.usedByThread || {}).map(([key, values]) => [
    key,
    new Set(Array.isArray(values) ? values.filter((value) => typeof value === "string") : []),
  ])
);
const lastByThread = new Map(Object.entries(restoredState.lastByThread || {}));
const HISTORY_LIMIT = 500;

function persistState() {
  banatStateStore.writeSection(STATE_SECTION, {
    usedByThread: Object.fromEntries(
      Array.from(usedByThread.entries(), ([key, values]) => [key, Array.from(values)])
    ),
    lastByThread: Object.fromEntries(lastByThread.entries()),
  });
}

function renderBanatJaidenTemplate(template, targetName) {
  const name = String(targetName || "").trim().slice(0, 80) || "you";
  return renderTargetReply(template, name);
}

function rememberBounded(map, key, value) {
  map.delete(key);
  map.set(key, value);
  while (map.size > HISTORY_LIMIT) map.delete(map.keys().next().value);
}

function pickBanatJaidenReply(threadID, targetName) {
  const thread = String(threadID || "global");
  const used = usedByThread.get(thread) || new Set();
  let candidates = TEMPLATES.filter((line) => !used.has(line));
  if (!candidates.length) {
    used.clear();
    candidates = TEMPLATES.slice();
  }
  const last = lastByThread.get(thread);
  if (candidates.length > 1 && last) {
    const fresh = candidates.filter((line) => line !== last);
    if (fresh.length) candidates = fresh;
  }
  const selected = candidates[Math.floor(Math.random() * candidates.length)];
  used.add(selected);
  rememberBounded(usedByThread, thread, used);
  rememberBounded(lastByThread, thread, selected);
  persistState();
  return renderBanatJaidenTemplate(selected, targetName);
}

function clearBanatJaidenPool(threadID) {
  if (threadID == null) {
    usedByThread.clear();
    lastByThread.clear();
  } else {
    const key = String(threadID || "global");
    usedByThread.delete(key);
    lastByThread.delete(key);
  }
  persistState();
}

module.exports = {
  TEMPLATES,
  renderBanatJaidenTemplate,
  pickBanatJaidenReply,
  clearBanatJaidenPool,
};
