import type { Lang, Level } from "@/lib/schemas";

export const LANGS: Array<{ code: Lang; label: string }> = [
  { code: "en", label: "EN" },
  { code: "mr", label: "मराठी" },
  { code: "hi", label: "हिंदी" },
];

const en = {
  platform: "Platform",
  nextTrain: "Next train",
  arrivingIn: (min: number) => (min <= 0 ? "Arriving now" : `Arriving in ${min} min`),
  arrivingSec: (s: number) => `Arriving in ${s} s`,
  thenTrain: (id: string, min: number) => `Then ${id} in ${min} min`,
  front: "Front",
  coach: "Coach",
  door: "Door",
  freeSeats: "Free seats",
  load: "Load",
  board: "Board",
  aboutFree: (n: number) => (n > 0 ? `about ${n} free seats nearby.` : "most room to stand."),
  recommended: "Recommended",
  crowded: "Crowded",
  standing: "Room to stand",
  updatedAgo: (s: number) => (s < 2 ? "Updated just now" : `Updated ${s} s ago`),
  details: "Coach details",
  hideDetails: "Hide details",
  lastUpdated: "Last updated",
  menu: "Menu",
  language: "Language",
  howItWorks: "How it works",
  howItWorksBody:
    "Cameras inside each coach count people and free seats in real time. BheedMeter picks the coach with the most free seats and the door closest to them, so you can wait at the right spot on the platform.",
  privacy: "Privacy",
  privacyBody: "We never store video. Cameras are analysed on the spot and only anonymous counts (no faces, no images) are shared.",
  close: "Close",
  invalidTicket: "Ticket not found",
  invalidTicketBody: "This link may be wrong or expired. Please check the link you received on WhatsApp.",
  noTrain: "No upcoming train",
  noTrainBody: "There is no train scheduled for this station right now. Please check the station display.",
  offline: "You're offline — showing the last known data.",
  stale: "Live data is delayed — showing the last known data.",
  legend: "Doors on platform side",
  levels: { low: "Low", medium: "Moderate", high: "Crowded", crush: "Very crowded" } satisfies Record<Level, string>,
  ticket: "Ticket",
  trainDiagram: (id: string) => `Train ${id}, front coach at the top`,
  coachAria: (c: number, level: string, free: number) => `Coach ${c}, ${level}, ${free} free seats`,
  doorAria: (d: number, status: string) => `Door ${d}: ${status}`,
  retry: "Try again",
  towards: "Direction",
};

export type Dict = typeof en;

const mr: Dict = {
  platform: "फलाट",
  nextTrain: "पुढील मेट्रो",
  arrivingIn: (min) => (min <= 0 ? "आता येत आहे" : `${min} मिनिटांत येत आहे`),
  arrivingSec: (s) => `${s} सेकंदांत येत आहे`,
  thenTrain: (id, min) => `त्यानंतर ${id} — ${num(min, "mr")} मिनिटांत`,
  front: "पुढचा भाग",
  coach: "डबा",
  door: "दरवाजा",
  freeSeats: "रिकाम्या जागा",
  load: "गर्दी",
  board: "चढा",
  aboutFree: (n) => (n > 0 ? `जवळ सुमारे ${n} रिकाम्या जागा.` : "उभे राहण्यास सर्वाधिक जागा."),
  recommended: "सुचवलेला",
  crowded: "गर्दी",
  standing: "उभे राहण्यास जागा",
  updatedAgo: (s) => (s < 2 ? "आत्ताच अद्ययावत" : `${s} सेकंदांपूर्वी अद्ययावत`),
  details: "डब्यांची माहिती",
  hideDetails: "माहिती लपवा",
  lastUpdated: "शेवटचे अद्ययावत",
  menu: "मेनू",
  language: "भाषा",
  howItWorks: "हे कसे काम करते",
  howItWorksBody:
    "प्रत्येक डब्यातील कॅमेरे प्रवासी आणि रिकाम्या जागा मोजतात. BheedMeter सर्वाधिक रिकाम्या जागा असलेला डबा आणि त्याजवळचा दरवाजा सुचवते, म्हणजे तुम्ही फलाटावर योग्य ठिकाणी थांबू शकता.",
  privacy: "गोपनीयता",
  privacyBody: "आम्ही कधीही व्हिडिओ साठवत नाही. फक्त निनावी आकडे (चेहरे किंवा प्रतिमा नाहीत) शेअर केले जातात.",
  close: "बंद करा",
  invalidTicket: "तिकीट सापडले नाही",
  invalidTicketBody: "ही लिंक चुकीची किंवा कालबाह्य असू शकते. WhatsApp वर आलेली लिंक तपासा.",
  noTrain: "पुढील मेट्रो नाही",
  noTrainBody: "या स्थानकासाठी सध्या कोणतीही मेट्रो नियोजित नाही. स्थानकावरील फलक पहा.",
  offline: "तुम्ही ऑफलाइन आहात — शेवटची माहिती दाखवत आहोत.",
  stale: "थेट माहितीला उशीर — शेवटची माहिती दाखवत आहोत.",
  legend: "फलाटाच्या बाजूचे दरवाजे",
  levels: { low: "कमी", medium: "मध्यम", high: "गर्दी", crush: "खूप गर्दी" },
  ticket: "तिकीट",
  trainDiagram: (id) => `मेट्रो ${id}, पुढचा डबा वर`,
  coachAria: (c, level, free) => `डबा ${c}, ${level}, ${free} रिकाम्या जागा`,
  doorAria: (d, status) => `दरवाजा ${d}: ${status}`,
  retry: "पुन्हा प्रयत्न करा",
  towards: "दिशा",
};

const hi: Dict = {
  platform: "प्लेटफ़ॉर्म",
  nextTrain: "अगली मेट्रो",
  arrivingIn: (min) => (min <= 0 ? "अभी आ रही है" : `${min} मिनट में आ रही है`),
  arrivingSec: (s) => `${s} सेकंड में आ रही है`,
  thenTrain: (id, min) => `इसके बाद ${id} — ${min} मिनट में`,
  front: "आगे",
  coach: "डिब्बा",
  door: "दरवाज़ा",
  freeSeats: "खाली सीटें",
  load: "भीड़",
  board: "चढ़ें",
  aboutFree: (n) => (n > 0 ? `पास में लगभग ${n} खाली सीटें।` : "खड़े होने की सबसे ज़्यादा जगह।"),
  recommended: "सुझाया गया",
  crowded: "भीड़",
  standing: "खड़े होने की जगह",
  updatedAgo: (s) => (s < 2 ? "अभी अपडेट हुआ" : `${s} सेकंड पहले अपडेट`),
  details: "डिब्बों की जानकारी",
  hideDetails: "जानकारी छिपाएँ",
  lastUpdated: "अंतिम अपडेट",
  menu: "मेनू",
  language: "भाषा",
  howItWorks: "यह कैसे काम करता है",
  howItWorksBody:
    "हर डिब्बे के कैमरे यात्रियों और खाली सीटों की गिनती करते हैं। BheedMeter सबसे ज़्यादा खाली सीटों वाला डिब्बा और उसके पास का दरवाज़ा बताता है, ताकि आप प्लेटफ़ॉर्म पर सही जगह खड़े हो सकें।",
  privacy: "गोपनीयता",
  privacyBody: "हम कभी वीडियो सेव नहीं करते। केवल गुमनाम गिनती (कोई चेहरा या तस्वीर नहीं) साझा की जाती है।",
  close: "बंद करें",
  invalidTicket: "टिकट नहीं मिला",
  invalidTicketBody: "यह लिंक गलत या पुराना हो सकता है। WhatsApp पर मिला लिंक जाँचें।",
  noTrain: "कोई आगामी मेट्रो नहीं",
  noTrainBody: "इस स्टेशन के लिए अभी कोई मेट्रो निर्धारित नहीं है। स्टेशन डिस्प्ले देखें।",
  offline: "आप ऑफ़लाइन हैं — अंतिम ज्ञात जानकारी दिखा रहे हैं।",
  stale: "लाइव डेटा में देरी — अंतिम ज्ञात जानकारी दिखा रहे हैं।",
  legend: "प्लेटफ़ॉर्म की तरफ़ के दरवाज़े",
  levels: { low: "कम", medium: "मध्यम", high: "भीड़", crush: "बहुत भीड़" },
  ticket: "टिकट",
  trainDiagram: (id) => `मेट्रो ${id}, आगे का डिब्बा ऊपर`,
  coachAria: (c, level, free) => `डिब्बा ${c}, ${level}, ${free} खाली सीटें`,
  doorAria: (d, status) => `दरवाज़ा ${d}: ${status}`,
  retry: "फिर कोशिश करें",
  towards: "दिशा",
};

/** Marathi: render digits in Devanagari inside templated strings (but not in train IDs). */
const KEEP_LATIN = new Set<keyof Dict>(["thenTrain", "trainDiagram"]);
function devanagariDigits(dict: Dict): Dict {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(dict)) {
    out[k] =
      typeof v === "function" && !KEEP_LATIN.has(k as keyof Dict)
        ? (...args: unknown[]) => num((v as (...a: unknown[]) => string)(...args), "mr")
        : v;
  }
  return out as Dict;
}

export const DICTS: Record<Lang, Dict> = { en, mr: devanagariDigits(mr), hi };

export function t(lang: Lang): Dict {
  return DICTS[lang] ?? en;
}

/** Format numbers with Devanagari digits for Marathi. */
export function num(n: number | string, lang: Lang): string {
  if (lang !== "mr") return String(n);
  const d = ["०", "१", "२", "३", "४", "५", "६", "७", "८", "९"];
  return String(n).replace(/\d/g, (x) => d[Number(x)]);
}
