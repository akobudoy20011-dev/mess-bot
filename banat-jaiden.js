"use strict";

const { pickFromBag, clearPool, normalizePool } = require("./banat-randomizer");
const { readSection, writeSection } = require("./banat-state-store");
const { renderTargetReply } = require("./targetName");

// Use the shared Fisher-Yates shuffle-bag selector: each distinct reply is
// consumed once per thread before the bag refills, including across restarts.
const POOL_NAME = "banat-jaiden-insult-ids";

const BASE_TEMPLATES = [
  "aaaaawagkasabiumungolsatengako?",
  "daming dada, kantutin ko ate mo",
  "kunware may pake ttko sayo",
  "lahsitaba?",
  "wag ka mapikon, subo mo na lang ttko",
  "sinabi ko ba tabaan mo?",
  "bakit andito yung titanic sa gc",
  "bilang ka gamit mataba mong daliri",
  "moka ka aspalto",
  "moka ka libro",
  "moka ka aso",
  "moka ka moka mo",
  "panget moka mo",
  "moka ka paa",
  "moka ka tuhod",
  "e moka ka kawali",
  "e moka ka uling",
  "lah, wag reklamo tababoy",
  "kunware may pake tao rito",
  "atinsyun siker sakin enoh",
  "di ka makakaisa sakin kahit tumuwad ka",
  "sabi ko kakantutin ko ate mo",
  "moka ka tsinelas",
  "moka ka halaman",
  "moka ka hamburger",
  "tamo pikon si hamburger",
  "sayang kung nag review ka na lang sana",
  "wala na, paalam kolehiyo",
  "gage bobo mo",
  "sino ba nag sabi umungol ka",
  "ingay mo",
  "wag ka tumahol sabe",
  "upuan ko moka mama mo",
  "ate mo kinakantot ko sa backseat",
  "bahayniyogawasalego",
  "uso hygiene",
  "moka ka kanal gago",
  "moka ka pokwang x wally",
  "wala ka chance saken",
  "kapatid mo tinira ko",
  "focus ka saken taba",
  "sabi ko focus ka saken, wag sa iba",
  "bilang mga 1 to oten",
  "may pOTENtial si taba",
  "bobo mo naman gago",
  "tahimik ka na lang, wala ka nang ambag",
  "ang ingay mo, wala namang sense",
  "pikon ka agad, hina ng kalaban",
  "wag ka ngang dada nang dada",
  "utak mo ba naka-leave?",
  "gago ka ba o trip mo lang?",
  "moka ka talangka",
  "moka ka basurahan",
  "moka ka timba",
  "moka ka lumang tsinelas",
  "moka ka kanal na tuyo",
  "moka ka kalderong sunog",
  "moka ka sabaw na malamig",
  "moka ka walis tambo",
  "moka ka basang karton",
  "moka ka upuang bali",
  "moka ka sirang electric fan",
  "moka ka pritong hangin",
  "moka ka kaning lamig",
  "moka ka ulam na walang lasa",
  "moka ka itlog na hilaw",
  "moka ka sardinas na walang lata",
  "moka ka suka na panis",
  "moka ka kutsarang walang hawakan",
  "moka ka medyas na nawawala pares",
  "moka ka payong na butas",
  "moka ka charger na di gumagana",
  "moka ka cellphone na walang signal",
  "moka ka load na expired",
  "moka ka piso na kinain ng vending machine",
  "moka ka traffic sa alas-dose",
  "moka ka pila na walang dulo",
  "moka ka exam na puro trick question",
  "moka ka assignment na walang pangalan",
  "moka ka notebook na puro doodle",
  "moka ka ballpen na walang tinta",
  "moka ka lapis na mapurol",
  "moka ka eraser na dumudumi lang",
  "moka ka calculator na lowbat",
  "moka ka groupmate na seen lang",
  "moka ka kagrupong nawawala pag deadline",
  "moka ka report na walang conclusion",
  "moka ka recitation na puro 'present'",
  "moka ka essay na puro paligoy-ligoy",
  "moka ka project na cramming ang ambag",
  "moka ka thesis na walang source",
  "moka ka reviewer na mali lahat",
  "moka ka quiz na blanko pero confident",
  "moka ka diploma na nakaprint sa bond paper",
  "moka ka honor student ng katangahan",
  "ikaw ba yung dahilan kaya may remedial?",
  "kahit simpleng tanong pinapahirapan mo",
  "mag-isip ka muna bago ka mag-type",
  "yung utak mo pang-display lang ba?",
  "may laman ba yan o hangin lang?",
  "nag-update ka ba? lalong bumagal utak mo",
  "kahit calculator nahihiya sa sagot mo",
  "pag nagsalita ka, nawawala yung point",
  "ang point mo parang bilog, paikot-ikot",
  "argumento mo parang lata, maingay pero walang laman",
  "wala ka nang sense, may volume ka pa",
  "puro ka yabang, saan ang resibo?",
  "angas mo pang-finals, laro mo pang-tutorial",
  "lakas mo mang-asar, iyak ka naman agad",
  "wag ka maghamon kung madaling mapikon",
  "ikaw unang nag-ingay tapos ikaw nagalit",
  "puro ka tapang sa chat, tahimik sa totoong usapan",
  "keyboard warrior na lowbat",
  "angas mo pang-caption lang",
  "bida-bida ka na naman, wala namang eksena",
  "main character ka sa kwento mong gawa-gawa",
  "kahit extra ka, wala ka pa ring linya",
  "puro ka flex, pati utak mo hiniram",
  "yabang mo naka-install, skill mo hindi",
  "mayabang ka na nga, mali ka pa",
  "di ka na nga tama, di ka pa tumitigil",
  "galing mong magpaliwanag ng mali",
  "confident na confident, sablay naman",
  "ikaw yung sagot na mali pero naka-bold",
  "mukha kang maling send sa GC",
  "mukha kang screenshot na putol yung context",
  "mukha kang meme na walang punchline",
  "mukha kang joke na di natawanan",
  "mukha kang typo sa sariling pangalan",
  "mukha kang assignment na kinopya sa mali",
  "mukha kang kanin na nakalimutang lutuin",
  "mukha kang sabaw na puro tubig",
  "mukha kang lumpiang puro hangin",
  "mukha kang hotdog na walang laman",
  "mukha kang tinapay na walang palaman",
  "mukha kang softdrinks na puro bula",
  "mukha kang fishball na nahulog sa kanal",
  "mukha kang ulam na pinasa-pasa na",
  "mukha kang leftover na ayaw na kainin",
  "mukha kang walis na puro tingting na lang",
  "mukha kang payong na binabaliktad ng hangin",
  "mukha kang pinto na ayaw bumukas",
  "mukha kang kandado na walang susi",
  "mukha kang remote na walang battery",
  "mukha kang TV na puro static",
  "mukha kang radyo na puro interference",
  "mukha kang speaker na basag ang tunog",
  "mukha kang alarm na walang tumatayo",
  "mukha kang GPS na ligaw din",
  "mukha kang mapa na baliktad",
  "mukha kang shortcut na mas nakakapagod",
  "mukha kang loading na di matatapos",
  "mukha kang error na walang solution",
  "mukha kang bug na di mahanap",
  "mukha kang app na laging nagka-crash",
  "mukha kang password na di matandaan",
  "mukha kang file na corrupted",
  "mukha kang folder na walang laman",
  "mukha kang link na expired",
  "mukha kang notification na walang kwenta",
  "mukha kang message na dinelete bago mabasa",
  "mukha kang seen na walang reply",
  "mukha kang call na binaba agad",
  "mukha kang GC na naka-mute",
  "mukha kang sticker na di bagay sa usapan",
  "mukha kang reaction na maling-mali ang timing",
  "mukha kang joke na pang-2012 pa",
  "mukha kang trend na tapos na kahapon",
  "mukha kang rerun na walang nanonood",
  "mukha kang sequel na walang nag-request",
  "mukha kang trailer na di tinuloy ang movie",
  "mukha kang ending na walang buildup",
  "mukha kang plot twist na nahulaan na",
  "mukha kang villain na di nakakatakot",
  "mukha kang boss fight na tutorial lang",
  "mukha kang side quest na walang reward",
  "mukha kang NPC na paulit-ulit ang linya",
  "mukha kang respawn na bumalik para matalo",
  "mukha kang lag na may sariling lag",
  "mukha kang ping na 999",
  "mukha kang WiFi na isang bar lang",
  "mukha kang data na ubos pero ayaw tumigil",
  "mukha kang charger na kailangan pang dasalan",
  "mukha kang powerbank na walang charge",
  "mukha kang laptop na umiinit sa calculator",
  "mukha kang printer na laging paper jam",
  "mukha kang mouse na ayaw mag-click",
  "mukha kang keyboard na puro maling pindot",
  "mukha kang headset na isang tenga lang",
  "mukha kang mic na puro hangin",
  "mukha kang webcam na takip pa rin",
  "mukha kang camera na laging malabo",
  "mukha kang flash drive na di mabasa",
  "mukha kang update na walang nagbago",
  "mukha kang backup na sira rin",
  "mukha kang settings na walang nag-aayos",
  "mukha kang tutorial na di makasunod",
  "mukha kang FAQ na walang sagot",
  "mukha kang terms and conditions na walang nagbabasa",
  "mukha kang warning na huli nang lumabas"
];

const EXTRA_OPENERS = [
  "bro, ikaw talaga",
  "teh, ang lakas mo",
  "pre, real talk",
  "beh, wag ka na",
  "boss, may tanong ako",
  "lodi kuno, bakit",
  "idol, explain mo nga",
  "tol, kahit anong anggulo",
  "mamser, parang",
  "grabe ka, parang"
];

const EXTRA_SUBJECTS = [
  "loading screen na walang progress",
  "NPC na iisa lang ang dialogue",
  "groupmate na puro seen",
  "calculator na mali ang sagot",
  "Wi-Fi na isang bar",
  "tutorial na hindi mo matapos",
  "plot twist na nahulaan na",
  "printer na puro paper jam",
  "GPS na ligaw din",
  "update na mas maraming bug"
];

const EXTRA_PUNCHLINES = [
  "pero ikaw pa ang confident.",
  "tapos ikaw pa ang may gana magyabang.",
  "parang nag-isip ka pero naka-airplane mode.",
  "may volume pero walang laman ang argumento.",
  "puro loading, wala namang output.",
  "kahit echo di na bumabalik sa point mo.",
  "nag-submit ka ng draft tapos tinawag mong final.",
  "may sariling soundtrack ang sablay mo.",
  "kahit tutorial mode, nagre-request ka ng retry.",
  "parang beta version na ayaw mag-update."
];

const EXTRA_FORMATS = [
  (opener, subject, punchline) => `${opener}: ${subject}; ${punchline}`,
  (opener, subject, punchline) => `${subject}? ${opener}... ${punchline}`,
  (opener, subject, punchline) => `${opener}, pag ikaw ang ${subject}, ${punchline}`,
  (opener, subject, punchline) => `kung usapan ay ${subject}, ikaw ang example: ${punchline}`,
  (opener, subject, punchline) => `${opener}, may award para sa ${subject}: ${punchline}`,
  (opener, subject, punchline) => `${subject} ka talaga — ${punchline} ${opener}.`,
  (opener, subject, punchline) => `imagine being ${subject}; ${punchline} ${opener}.`,
  (opener, subject, punchline) => `${opener}, parang ${subject} na... ${punchline}`,
  (opener, subject, punchline) => `sa dami ng sinabi mo, ${subject} ang dating — ${punchline}`,
  (opener, subject, punchline) => `${opener}: ${punchline} Ikaw yung ${subject}.`,
];

function generateExtraBanatLines() {
  const lines = [];
  for (let i = 0; i < EXTRA_OPENERS.length; i++) {
    for (let j = 0; j < EXTRA_SUBJECTS.length; j++) {
      for (let k = 0; k < EXTRA_PUNCHLINES.length; k++) {
        const formatIndex = (i * 7 + j * 3 + k) % EXTRA_FORMATS.length;
        lines.push(EXTRA_FORMATS[formatIndex](
          EXTRA_OPENERS[i],
          EXTRA_SUBJECTS[j],
          EXTRA_PUNCHLINES[k]
        ));
      }
    }
  }
  return lines;
}

const TEMPLATES = normalizePool([...BASE_TEMPLATES, ...generateExtraBanatLines()]);

// Stable within this ordered catalog: IDs are internal keys, never sent to chat.
// Keep the catalog order intact when possible so existing IDs remain meaningful.
const INSULTS = TEMPLATES.map((text, index) => ({
  id: `J${String(index + 1).padStart(4, "0")}`,
  text,
}));
const INSULT_BY_ID = new Map(INSULTS.map((insult) => [insult.id, insult]));

function getInsultById(id) {
  return INSULT_BY_ID.get(String(id || "").trim()) || null;
}

function renderBanatJaidenTemplate(template, targetName) {
  const name = String(targetName || "").trim().slice(0, 80) || "you";
  return renderTargetReply(template, name);
}

// Classify the structure of a line, not its subject matter. Avoiding the
// same family in consecutive replies makes the 1,200-line pool feel less
// repetitive even when the exact wording differs.
function getTemplateFamily(template) {
  const text = String(template || "").trim().toLowerCase();
  if (/^moka ka\b/.test(text)) return "moka-object";
  if (/^mukha kang\b/.test(text)) return "mukha-comparison";
  if (/^imagine being\b/.test(text)) return "imagine-being";
  if (/^kung usapan ay\b/.test(text)) return "conditional-example";
  if (/^sa dami ng sinabi\b/.test(text)) return "conversation-recap";
  if (/\bmay award para sa\b/.test(text)) return "award";
  if (/\bpag ikaw ang\b/.test(text) || /, pag ikaw ang /.test(text)) return "conditional-address";
  if (/\bparang\b/.test(text) && /^(?:bro|teh|pre|beh|boss|lodi|idol|tol|mamser|grabe)/.test(text)) return "addressed-analogy";
  if (/^jaiden\b|^target\b/.test(text)) return "jaiden-callout";
  if (/\?/.test(text)) return "question";
  if (/^muka kang\b/.test(text)) return "muka-comparison";
  if (/^bro\b|^teh\b|^pre\b|^beh\b|^boss\b|^lodi\b|^idol\b|^tol\b|^mamser\b|^grabe\b/.test(text)) return "addressed-opener";
  if (/^kung\b/.test(text)) return "conditional";
  if (/^may award\b/.test(text)) return "award";
  if (/^mukha\b|^muka\b/.test(text)) return "appearance-comparison";
  if (/^moka\b/.test(text)) return "moka";
  return "other";
}

const FAMILY_HISTORY_SECTION = "jaiden-family-history";
const MAX_RECENT_FAMILIES = 2;
const MAX_THREAD_HISTORIES = 1000;

function readFamilyHistory() {
  return readSection(FAMILY_HISTORY_SECTION, {});
}

function pickBanatJaidenReply(threadID, targetName) {
  const thread = String(threadID || "global");
  const historyByThread = readFamilyHistory();
  const recentFamilies = Array.isArray(historyByThread[thread])
    ? historyByThread[thread]
    : [];
  const blockedFamilies = new Set(recentFamilies.slice(-MAX_RECENT_FAMILIES));
  const eligibleIds = INSULTS
    .filter((insult) => !blockedFamilies.has(getTemplateFamily(insult.text)))
    .map((insult) => insult.id);

  // Select stable IDs rather than raw text. The durable shuffle bag records
  // exactly which catalog entry was consumed, even when rendered formatting
  // or target-name replacement changes the outgoing message.
  const selectedId =
    pickFromBag(thread, POOL_NAME, INSULTS.map((insult) => insult.id), {
      eligibleValues: eligibleIds,
    }) ||
    pickFromBag(thread, POOL_NAME, INSULTS.map((insult) => insult.id));
  const selectedInsult = getInsultById(selectedId);
  if (!selectedInsult) return null;
  const selected = selectedInsult.text;

  historyByThread[thread] = [
    ...recentFamilies,
    getTemplateFamily(selected),
  ].slice(-MAX_RECENT_FAMILIES);
  const keys = Object.keys(historyByThread);
  if (keys.length > MAX_THREAD_HISTORIES) {
    keys
      .sort((a, b) => Number(historyByThread[a]?.at || 0) - Number(historyByThread[b]?.at || 0))
      .slice(0, keys.length - MAX_THREAD_HISTORIES)
      .forEach((key) => delete historyByThread[key]);
  }
  writeSection(FAMILY_HISTORY_SECTION, historyByThread);
  return renderBanatJaidenTemplate(selected, targetName);
}

function clearBanatJaidenPool(threadID) {
  // Clear only this selector's bag, not unrelated Banat / trigger bags.
  const thread = threadID == null ? null : String(threadID || "global");
  clearPool(POOL_NAME, thread);
  const history = readFamilyHistory();
  if (thread == null) {
    writeSection(FAMILY_HISTORY_SECTION, {});
  } else {
    delete history[thread];
    writeSection(FAMILY_HISTORY_SECTION, history);
  }
}

module.exports = {
  TEMPLATES,
  INSULTS,
  getInsultById,
  getTemplateFamily,
  renderBanatJaidenTemplate,
  pickBanatJaidenReply,
  clearBanatJaidenPool,
};
