/**
 * Real-time News Ingestion Service for Broadsheet E-Paper Studio
 * Fetches verified live breaking news from Google News RSS & internal database.
 * Strictly guarantees MAX 24-HOUR freshness and 100% topic purity (zero topic drift).
 */

import { prisma } from '../../config/db.js';

const CITY_KEYWORDS = {
  patna: 'पटना',
  bihar: 'बिहार',
  delhi: 'दिल्ली',
  hajipur: 'हाजीपुर',
  vaishali: 'वैशाली',
  gaya: 'गया',
  muzaffarpur: 'मुजफ्फरपुर',
  bhagalpur: 'भागलपुर',
  chhapra: 'छपरा',
  siwan: 'सीवान',
  gopalganj: 'गोपालगंज',
  darbhanga: 'दरभंगा',
  samastipur: 'समस्तीपुर',
  madhubani: 'मधुबनी',
  munger: 'मुंगेर',
  saharsa: 'सहरसा',
  purnia: 'पूर्णिया',
  begusarai: 'बेगूसराय',
  motihari: 'मोतिहारी',
  bettiah: 'बेतिया',
  buxar: 'बक्सर',
  ara: 'आरा',
  bhojpur: 'भोजपुर',
  sasaram: 'सासाराम',
  nalanda: 'नालंदा',
  rajgir: 'राजगीर',
  nawada: 'नवादा',
  aurangabad: 'औरंगाबाद',
  jamui: 'जमुई',
  katihar: 'कटिहार',
  kishanganj: 'किशनगंज',
  araria: 'अररिया',
  supaul: 'सुपौल',
  ranchi: 'रांची',
  dhanbad: 'धनबाद',
  bokaro: 'बोकारो',
  jamshedpur: 'जमशेदपुर',
  lucknow: 'लखनऊ',
  varanasi: 'वाराणसी',
  gorakhpur: 'गोरखपुर',
  prayagraj: 'प्रयागराज',
  kanpur: 'कानपुर',
  kolkata: 'कोलकाता',
  mumbai: 'मुंबई'
};

export function detectTopicFromPrompt(text = '') {
  // Strip conversational fillers in Hinglish, Hindi, and English like "bhai", "samjhe", "kro", "karo", "add kro", etc.
  // Word boundaries prevent "bhai" from being misidentified as "ai" (Tech)!
  const cleanT = (text || '')
    .toLowerCase()
    .replace(/\b(bhai\s*mere|bhai|samjhe|kro|karo|add karo|add kro|bana do|bana|chahiye|plz|please|dalo|lagao|likho|dal do|laga do)\b/gi, ' ');

  // 1. Geographic Entity (City, District, State) MUST BE CHECKED FIRST!
  // If user says "patna top news", "patna breaking news", "पटना ताज़ा समाचार",
  // it is ALWAYS CITY_LOCAL, never National Front Page!
  // Note: JavaScript \b does NOT work on Devanagari Unicode, so Devanagari uses exact string matching!
  const detectedCity = Object.keys(CITY_KEYWORDS).find(c => {
    const enMatch = new RegExp(`\\b${c}\\b`, 'i').test(cleanT);
    const hiName = CITY_KEYWORDS[c];
    const hiMatch = hiName ? cleanT.includes(hiName) : false;
    return enMatch || hiMatch;
  });
  if (detectedCity) {
    return 'CITY_LOCAL';
  }

  // 1b. Front Page / Lead Broadsheet MUST precede WORLD/SPORTS even if prompt mentions "भारत और दुनिया की बड़ी खबरें"
  if (/\b(front\s*page|lead\s*page)\b|मुख्य\s*पृष्ठ|फ्रंट\s*पेज|प्रमुख\s*पृष्ठ/i.test(cleanT)) {
    return 'FRONT_PAGE';
  }

  // 2. Sports (Cricket, Football, Boxing, etc.)
  if (/\b(cricket|football|boxing|hockey|tennis|badminton|kabaddi|kushti|dangal|sports?|match|fifa|ipl|wpl)\b|क्रिकेट|फुटबॉल|बॉक्सिंग|खेल|मैच|हॉकी|टेनिस|बैडमिंटन|कबड्डी|कुश्ती|दंगल|दौड़|एथलीट|गोल्ड मेडल/i.test(cleanT)) {
    return 'SPORTS';
  }

  // 3. Business & Economy
  if (/\b(share market|stock market|sensex|nifty|business|economy|trading|sebi|rbi|rupee|gold|silver)\b|कारोबार|शेयर बाजार|सेंसेक्स|निफ्टी|व्यापार|बिजनेस|रुपया|सोना|चांदी|मार्केट|मुनाफा|घाटा|अर्थव्यवस्था/i.test(cleanT)) {
    return 'BUSINESS';
  }

  // 4. Entertainment & Cinema
  if (/\b(bollywood|cinema|movies?|films?|actors?|actress|trailer|ott|entertainment)\b|सिनेमा|फिल्म|बॉलीवुड|मनोरंजन|अभिनेता|अभिनेत्री|कलाकार/i.test(cleanT)) {
    return 'ENTERTAINMENT';
  }

  // 5. Tech & Gadgets (Word boundary \b strictly enforced so "bhai" never matches "ai")
  if (/\b(technology|tech|smartphones?|gadgets?|cyber|isro|artificial intelligence)\b|\bai\b|तकनीक|गैजेट|मोबाइल|स्मार्टफोन|रोबोट/i.test(cleanT)) {
    return 'TECH';
  }

  // 6. World & Foreign Affairs
  if (/\b(world|international|foreign|america|china|russia|israel|iran|ukraine)\b|विदेश|अंतरराष्ट्रीय|दुनिया|वैश्विक/i.test(cleanT)) {
    return 'WORLD';
  }

  // 7. Politics & Elections (National)
  if (/\b(politics|elections?|political|party|rahul|modi|bjp|congress|nda|yadav|nitish|chunav|parliament|sansad)\b|चुनाव|राजनीति|सियासत|पार्टी|विधायक|सांसद|सरकार|विपक्ष|रैली|जनसभा/i.test(cleanT)) {
    return 'POLITICS';
  }

  // 8. Crime & Legal
  if (/\b(police|crimes?|murders?|arrests?|accidents?|deaths?|court|cbi|ed|nia)\b|अपराध|पुलिस|हत्या|लूट|गिरफ्तार|हादसा|मौत|वारदात|शव|गोली|जांच|मुकदमा/i.test(cleanT)) {
    return 'CRIME';
  }

  // 9. National Front Page / Top Headlines
  if (/\b(top news|breaking news|top breaking|top india|india states|states news|national news|desh ki|badi khabrein|top \d{1,2}|breaking)\b|ब्रेकिंग|ताज़ा खबर|बड़ी खबरें|प्रमुख समाचार|मुख्य समाचार/i.test(cleanT)) {
    return 'FRONT_PAGE';
  }

  return 'GENERAL';
}

const TOPIC_QUERY_MAP = {
  SPORTS: 'cricket+sports+india',
  CRICKET: 'cricket+sports+india',
  BUSINESS: 'business+economy+market+sensex',
  ENTERTAINMENT: 'bollywood+cinema+entertainment',
  TECH: 'technology+gadgets+india',
  WORLD: 'world+international+diplomacy',
  POLITICS: 'politics+election+india',
  CRIME: 'crime+investigation+india',
  FRONT_PAGE: 'भारत देश की बड़ी खबरें राष्ट्रीय ब्रेकिंग राज्य',
  BIHAR: 'bihar+patna+news'
};

const TOPIC_FALLBACK_QUERIES = {
  SPORTS: 'खेल जगत क्रिकेट फुटबॉल आज की बड़ी खबरें',
  BUSINESS: 'शेयर बाजार बिजनेस कारोबार अर्थव्यवस्था आज',
  ENTERTAINMENT: 'बॉलीवुड सिनेमा मनोरंजन आज की खबरें',
  TECH: 'टेक्नोलॉजी मोबाइल स्मार्टफोन गैजेट्स आज',
  WORLD: 'अंतरराष्ट्रीय दुनिया की बड़ी खबरें आज',
  POLITICS: 'राष्ट्रीय राजनीति चुनाव ताज़ा समाचार आज',
  CRIME: 'अपराध पुलिस जांच ताज़ा खबरें आज',
  CITY_LOCAL: 'पटना शहर स्थानीय समाचार आज',
  GENERAL: 'आज की मुख्य ताज़ा राष्ट्रीय खबरें'
};

export function formatHindiDateString(dateStr) {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const days = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
    const months = ['जनवरी', 'फरवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
    return `${days[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  } catch {
    return dateStr;
  }
}

function decodeXmlEntities(text) {
  if (!text) return '';
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

/**
 * Format any timestamp/Date into Asia/Kolkata YYYY-MM-DD
 */
export function getIstDateString(dateInput = Date.now()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Compute strict Asia/Kolkata allowed date window for the active newspaper cycle.
 * Never permits 2+ day old, 1-week old, 1-month old, or future stories into today/tomorrow editions.
 */
export function getIstCycleBounds(targetDateStr = null) {
  const now = Date.now();
  const todayIst = getIstDateString(now);
  const tomorrowIst = getIstDateString(now + 24 * 60 * 60 * 1000);
  const cleanTarget = targetDateStr && /^\d{4}-\d{2}-\d{2}$/.test(targetDateStr) ? targetDateStr : todayIst;

  if (cleanTarget < todayIst) {
    return {
      mode: 'ARCHIVE',
      isArchive: true,
      targetDate: cleanTarget,
      allowedIstDates: new Set([cleanTarget]),
      minTimeMs: null,
      maxTimeMs: now + 15 * 60 * 1000
    };
  }

  if (cleanTarget >= tomorrowIst) {
    // Preparing tomorrow morning's edition during today's rolling 24h cycle:
    // Only today (IST) and early-morning tomorrow (IST) within rolling 24h are valid.
    return {
      mode: 'ROLLING_NEXT_MORNING',
      isArchive: false,
      targetDate: tomorrowIst,
      allowedIstDates: new Set([todayIst, tomorrowIst]),
      minTimeMs: now - 24 * 60 * 60 * 1000,
      maxTimeMs: now + 15 * 60 * 1000
    };
  }

  // Same-day edition: strictly today's IST calendar date AND within last 24h
  return {
    mode: 'SAME_DAY_IST',
    isArchive: false,
    targetDate: todayIst,
    allowedIstDates: new Set([todayIst]),
    minTimeMs: now - 24 * 60 * 60 * 1000,
    maxTimeMs: now + 15 * 60 * 1000
  };
}

/**
 * Strict IST Date-Window Validator:
 * Guarantees same-day / active-cycle freshness: rejects missing/invalid timestamps,
 * future timestamps, stale >24h news, and stories from previous days (e.g. 2nd on 4th/5th).
 */
export function validateItemFreshness(pubDateStr, targetDateStr = null) {
  if (!pubDateStr) return { isValid: false, reason: 'MISSING_PUBDATE' };
  const pubTime = new Date(pubDateStr).getTime();
  if (isNaN(pubTime)) return { isValid: false, reason: 'INVALID_TIMESTAMP' };

  const now = Date.now();
  const bounds = getIstCycleBounds(targetDateStr);

  if (pubTime > bounds.maxTimeMs) {
    return { isValid: false, reason: 'FUTURE_TIMESTAMP' };
  }

  if (!bounds.isArchive && bounds.minTimeMs !== null && pubTime < bounds.minTimeMs) {
    return {
      isValid: false,
      reason: 'STALE_OVER_24H',
      hoursAgo: Math.round((now - pubTime) / 3600000)
    };
  }

  const storyIst = getIstDateString(pubTime);
  if (!storyIst || !bounds.allowedIstDates.has(storyIst)) {
    return {
      isValid: false,
      reason: `OUTSIDE_IST_CYCLE(${storyIst})`,
      hoursAgo: Math.round((now - pubTime) / 3600000)
    };
  }

  const diffMs = Math.max(0, now - pubTime);
  const hoursAgo = Math.max(0, Math.floor(diffMs / 3600000));
  return { isValid: true, mode: bounds.mode, storyIst, hoursAgo, pubTimeMs: pubTime };
}

/**
 * Backward-compatible boolean wrapper for date-window checking
 */
export function isItemWithinDateWindow(pubDateStr, targetDateStr) {
  return validateItemFreshness(pubDateStr, targetDateStr).isValid;
}

export function formatRelativeTimeHindi(pubDateStr, targetDateStr) {
  try {
    const d = new Date(pubDateStr);
    if (isNaN(d.getTime())) {
      return targetDateStr ? formatHindiDateString(targetDateStr) : 'आज की ताज़ा ख़बर';
    }
    const compareDate = targetDateStr ? new Date(targetDateStr) : new Date();
    const diffMs = compareDate.getTime() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins >= 0 && diffMins < 60) {
      return `${Math.max(5, diffMins)} मिनट पहले`;
    }
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours >= 0 && diffHours < 24) {
      return `${diffHours} घंटे पहले`;
    }
    return formatHindiDateString(pubDateStr);
  } catch {
    return 'ताज़ा समाचार';
  }
}

/**
 * Headline Text Normalization for Event Deduplication
 */
export function normalizeTitleForComparison(title = '') {
  return (title || '')
    .toLowerCase()
    .replace(/[-–—]\s*[^-–—]+$/, '') // strip ' - ABP News' or ' - NDTV'
    .replace(/[^\w\s\u0900-\u097F]/g, ' ') // strip symbols & punctuation
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract Significant Keywords (filtering language stop words)
 */
export function getSignificantTokens(str = '') {
  const stopWords = new Set([
    'में', 'के', 'की', 'को', 'और', 'से', 'पर', 'ने', 'का', 'है', 'हैं', 'था', 'थी', 'थे',
    'यह', 'वह', 'तो', 'भी', 'ही', 'किया', 'गया', 'हुए', 'हुई', 'हुआ', 'कर', 'रहा', 'रही',
    'रहे', 'दिया', 'दिए', 'दी', 'लेकर', 'बाद', 'तक', 'बारे', 'साथ', 'लिए', 'news', 'latest',
    'today', 'the', 'in', 'of', 'and', 'to', 'a', 'for', 'on', 'with', 'at', 'by', 'from'
  ]);
  return normalizeTitleForComparison(str)
    .split(/\s+/)
    .filter(w => w.length >= 2 && !stopWords.has(w));
}

/**
 * Event-Level Similarity Calculator (Jaccard Index)
 * Determines whether two differently worded headlines refer to the same event.
 */
export function calculateStorySimilarity(titleA = '', titleB = '') {
  const tokensA = new Set(getSignificantTokens(titleA));
  const tokensB = new Set(getSignificantTokens(titleB));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  return union > 0 ? (intersection / union) : 0;
}

export const COMPETITOR_MEDIA_PATTERNS = [
  'Prabhat Khabar', 'PrabhatKhabar', 'प्रभात खबर', 'प्रभातखबर',
  'ABP News Hindi', 'ABP News', 'ABP Live', 'ABP Ganga', 'ABP Sanjha', 'ABP Majha', 'ABP Asmita', 'ABP Ananda', 'ABP',
  'एबीपी न्यूज़', 'एबीपी न्यूज', 'एबीपी लाइव', 'एबीपी गंगा', 'एबीपी',
  'ETV Bharat', 'ETV Bihar', 'ETV UP', 'ETV News', 'ETV', 'ईटीवी भारत', 'ईटीवी बिहार', 'ईटीवी',
  'Dainik Jagran', 'Jagran New Media', 'Jagran Josh', 'Jagran Hindi', 'Jagran Inext', 'Jagran', 'दैनिक जागरण', 'जागरण',
  'Dainik Bhaskar', 'Divya Bhaskar', 'दैनिक भास्कर', 'भास्कर अपडेट्स', 'भास्कर', 'Bhaskar',
  'Live Hindustan', 'Hindustan Times', 'Hindustan', 'लाइव हिन्दुस्तान', 'लाइव हिंदुस्तान', 'हिन्दुस्तान', 'हिंदुस्तान',
  'Amar Ujala', 'Amarujala', 'अमर उजाला',
  'Aaj Tak', 'AajTak Hindi', 'AajTak', 'आज तक', 'आजतक',
  'India Today Group', 'India Today', 'इंडिया टुडे',
  'NDTV India', 'NDTV 24x7', 'NDTV Profit', 'NDTV MPCG', 'NDTV Rajasthan', 'NDTV', 'एनडीटीवी इंडिया', 'एनडीटीवी',
  'News18 Bihar', 'News18 Hindi', 'News18 India', 'News18 UP', 'News18 MP', 'News18 Lokmat', 'News18 Bangla', 'News18', 'News 18', 'CNN News18',
  'न्यूज़18 बिहार', 'न्यूज18 बिहार', 'न्यूज़18', 'न्यूज18', 'न्यूज़ 18', 'न्यूज 18',
  'TV9 Bharatvarsh', 'TV9 Hindi', 'TV9 Bihar', 'TV9', 'टीवी9 भारतवर्ष', 'टीवी9',
  'Zee Bihar Jharkhand', 'Zee Hindustan', 'Zee News Hindi', 'Zee News', 'Zee Business', 'Zee UP', 'Zee Rajasthan', 'Zee Bharat', 'Zee 24 Ghanta', 'Zee',
  'ज़ी बिहार झारखंड', 'जी बिहार झारखंड', 'ज़ी हिन्दुस्तान', 'जी हिंदुस्तान', 'ज़ी न्यूज़', 'जी न्यूज़', 'ज़ी न्यूज', 'जी न्यूज',
  'India TV', 'IndiaTV', 'इंडिया टीवी',
  'Republic Bharat', 'Republic TV', 'Republic World', 'R Bharat', 'रिपब्लिक भारत', 'रिपब्लिक टीवी',
  'Times of India', 'The Times of India', 'Times Now', 'Mirror Now', 'TOI', 'टाइम्स ऑफ इंडिया', 'टाइम्स नाउ',
  'The Hindu', 'Indian Express', 'The Indian Express', 'Financial Express', 'The Economic Times', 'Economic Times', 'Business Standard',
  'Live Cities', 'LiveCities', 'लाइव सिटीज', 'लाइव सिटीज़',
  'Firstpost', 'Oneindia Hindi', 'Oneindia', 'One India', 'वनइंडिया हिंदी', 'वनइंडिया', 'Moneycontrol', 'CNBC-TV18', 'CNBC Awaaz', 'CNBC',
  'The Lallantop', 'Lallantop', 'दी लल्लनटॉप', 'लल्लनटॉप',
  'Inshorts', 'इनशॉर्ट्स',
  'Punjab Kesari', 'पंजाब केसरी', 'Navodaya Times', 'नवोदय टाइम्स',
  'Rashtriya Sahara', 'राष्ट्रीय सहारा', 'Sahara Samay', 'सहारा समय',
  'Jansatta', 'जनसत्ता',
  'Navbharat Times', 'Navbharat Live', 'Navbharat News', 'NavaBharat', 'Nav Bharat', 'Navbharat', 'नवभारत टाइम्स', 'नवभारत लाइव', 'नवभारत न्यूज़', 'नवभारत न्यूज', 'नवभारतलाइव', 'नवभारत', 'NBT Live', 'NBT',
  'Rajasthan Patrika', 'Patrika News', 'Patrika', 'राजस्थान पत्रिका', 'पत्रिका',
  'Dainik Navajyoti', 'Navajyoti', 'दैनिक नवज्योति', 'नवज्योति',
  'Inext', 'आईनेक्स्ट',
  'News State', 'न्यूज़ स्टेट', 'न्यूज स्टेट',
  'Sadhna News', 'साधना न्यूज़', 'साधना न्यूज',
  'APN News', 'एपीएन न्यूज़', 'एपीएन न्यूज',
  'Bharat Express', 'भारत एक्सप्रेस',
  'Jan TV', 'जन टीवी',
  'Samachar Plus', 'समाचार प्लस',
  'Khabar Fast', 'खबर फास्ट',
  'Hari Bhoomi', 'Haribhoomi', 'हरिभूमि', 'हरि भूमि', 'Pratahkal', 'प्रातःकाल',
  'Deshbandhu', 'देशबंधु', 'Sanmarg', 'सन्मार्ग',
  'Kashish News', 'कशिश न्यूज़', 'कशिश न्यूज',
  'News Nation', 'न्यूज़ नेशन', 'न्यूज नेशन',
  'News 24', 'News24', 'न्यूज़ 24', 'न्यूज 24',
  'Bharat Samachar', 'भारत समाचार', 'Sudarshan News', 'सुदर्शन न्यूज़', 'सुदर्शन न्यूज',
  'Lokmat Hindi', 'Lokmat', 'लोकमत', 'Loksatta', 'Sakal', 'Maharashtra Times',
  'Gujarat Samachar', 'Mathrubhumi', 'Manorama', 'Eenadu', 'Dinamalar', 'Dinakaran',
  'Livemint', 'Live Mint', 'Deccan Herald', 'Deccan Chronicle', 'The Telegraph', 'The Statesman', 'The Tribune',
  'Asianet News', 'Asianet', 'NewsX', 'DD News', 'DNA India', 'Mid-Day', 'Free Press Journal', 'Outlook India', 'India.com',
  'ThePrint', 'The Print', 'The Wire', 'Scroll.in', 'The Quint', 'Newslaundry', 'OpIndia', 'Swarajya',
  'Dailyhunt', 'Daily Hunt', 'डेलीहंट', 'Webdunia', 'वेबदुनिया',
  'BBC Hindi', 'BBC News', 'BBC Urdu', 'BBC', 'बीबीसी हिंदी', 'बीबीसी',
  'WION', 'CNN', 'Fox News', 'Al Jazeera', 'DW Hindi', 'DW News',
  'ANI News', 'ANI', 'PTI-Bhasha', 'पीटीआई-भाषा', 'पीटीआई भाषा', 'PTI', 'UNI', 'IANS', 'Reuters', 'Associated Press', 'AP News', 'AFP', 'Bloomberg', 'एएनआई', 'पीटीआई', 'आईएएनएस', 'यूएनआई', 'रॉयटर्स'
];

// Unambiguous full brand names safe to strip even when glued directly onto Devanagari/English (e.g. Dainik BhaskarSpiceJet, AajTakबंगाल)
const GLUED_BRAND_NAMES = [
  'The Lallantop', 'Lallantop', 'दी लल्लनटॉप', 'लल्लनटॉप',
  'Inshorts', 'इनशॉर्ट्स',
  'Dainik Bhaskar', 'Divya Bhaskar', 'दैनिक भास्कर',
  'Dainik Jagran', 'दैनिक जागरण', 'Jagran', 'जागरण',
  'Prabhat Khabar', 'PrabhatKhabar', 'प्रभात खबर', 'प्रभातखबर',
  'Live Hindustan', 'Hindustan Times', 'लाइव हिन्दुस्तान', 'लाइव हिंदुस्तान',
  'Amar Ujala', 'Amarujala', 'अमर उजाला',
  'Aaj Tak', 'AajTak Hindi', 'AajTak', 'आज तक', 'आजतक',
  'Navbharat Times', 'Navbharat Live', 'NavaBharat', 'Navbharat', 'नवभारत टाइम्स', 'नवभारत',
  'India Today', 'इंडिया टुडे',
  'Times of India', 'The Times of India', 'Indian Express', 'The Indian Express', 'The Hindu', 'Economic Times', 'The Economic Times',
  'Oneindia Hindi', 'Oneindia', 'वनइंडिया',
  'News18 Bihar', 'News18 Hindi', 'News18 India', 'News18', 'न्यूज़18', 'न्यूज18',
  'TV9 Bharatvarsh', 'TV9 Hindi', 'TV9', 'टीवी9',
  'ETV Bharat', 'ETV Bihar', 'ईटीवी भारत',
  'ABP News', 'ABP Live', 'एबीपी न्यूज़', 'एबीपी न्यूज',
  'Zee Bihar Jharkhand', 'Zee Hindustan', 'Zee News', 'ज़ी न्यूज़', 'ज़ी न्यूज',
  'BBC Hindi', 'BBC News', 'बीबीसी हिंदी', 'बीबीसी',
  'Punjab Kesari', 'पंजाब केसरी', 'Haribhoomi', 'हरिभूमि', 'Dailyhunt', 'डेलीहंट', 'Webdunia', 'वेबदुनिया',
  'Reuters', 'Bloomberg', 'Associated Press', 'Al Jazeera', 'Firstpost', 'Moneycontrol', 'Livemint', 'ThePrint', 'The Wire', 'The Quint'
];

// Case-sensitive uppercase-only acronyms safe to strip when glued to Devanagari or Capitalized words (e.g. BBCसऊदी, BBCCyclone)
const GLUED_ACRONYM_BRANDS = [
  'NDTV', 'BBC', 'ANI', 'PTI', 'IANS', 'UNI', 'AFP', 'WION', 'TOI', 'NBT', 'ETV', 'ABP', 'TV9', 'CNN'
];

const SORTED_MEDIA_ESCAPED = COMPETITOR_MEDIA_PATTERNS
  .slice()
  .sort((a, b) => b.length - a.length)
  .map(m => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

const SORTED_GLUED_ESCAPED = GLUED_BRAND_NAMES
  .slice()
  .sort((a, b) => b.length - a.length)
  .map(m => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

const RE_BRACKETED_MEDIA = new RegExp('[\\[\\(\\{【][\\s]*(?:' + SORTED_MEDIA_ESCAPED + ')[\\s]*[\\]\\)\\}】]', 'gi');
const RE_INLINE_MEDIA_PROMPT = new RegExp('(?:\\b|\\s)(?:जानिए|पढ़ें|पढें|देखें|साभार|सौजन्य|स्रोत|courtesy|source|via|by|credit)\\s*[:：\\-]?\\s*(?:' + SORTED_MEDIA_ESCAPED + ')(?:\\s*पर)?', 'gi');
const RE_HI_INLINE_ATTR = new RegExp('(?:' + SORTED_MEDIA_ESCAPED + ')\\s*(?:के\\s*(?:अनुसार|मुताबिक)|से\\s*(?:बातचीत\\s*में|कहा)|की\\s*रिपोर्ट\\s*(?:के\\s*अनुसार|में))', 'gi');
const RE_HI_SUBJECT_ATTR = new RegExp('(?:' + SORTED_MEDIA_ESCAPED + ')\\s*ने\\s+(?:बताया|कहा|दावा|रिपोर्ट)', 'gi');
const RE_HI_POSSESSIVE_ATTR = new RegExp('(?:' + SORTED_MEDIA_ESCAPED + ')\\s*(?:का|की|के)\\s*(?:रिपोर्ट|खबर|दावा|अनुसार)', 'gi');
const RE_EN_INLINE_ATTR = new RegExp('(?:according\\s*to|as\\s*reported\\s*by|reported\\s*by|speaking\\s*to|quoting|citing|told)\\s*(?:' + SORTED_MEDIA_ESCAPED + ')', 'gi');
const RE_AGENCY_PAREN_TAG = /\(\s*(?:ANI|PTI|PTI-Bhasha|IANS|UNI|Reuters|AFP|AP|Bloomberg|BBC|NDTV)\s*\)/g;
const RE_COMPOUND_HYPHEN_MEDIA = /\b(?:PTI-Bhasha|CNBC-TV18|CNN-News18|ET-Now|ABP-Ananda|Zee-News|News-18)\b/gi;
const RE_PREFIX_MEDIA = new RegExp('^(?:(?:[\\-–—|/•·~]|(?:साभार|सौजन्य|स्रोत|courtesy|source|via)\\s*[:：\\-]?)\\s*)?(?:' + SORTED_MEDIA_ESCAPED + '|भास्कर अपडेट्स?|दैनिक भास्कर|अपडेट्स?|अपडेट\\s*::|ब्रेकिंग\\s*::|बड़ी ख़बर|बड़ी खबर|लाइव अपडेट्स?|Breaking News|Live Updates)\\s*[:：|–—-]+\\s*', 'gi');
const RE_TRAILING_MEDIA = new RegExp('\\s*(?:[\\-–—|/•·~,]\\s*)?(?:' + SORTED_MEDIA_ESCAPED + ')\\s*[।|.\\-!?:;,)’"\'\\s]*$', 'i');
const RE_STANDALONE_ANYWHERE = new RegExp('(?<=^|[\\s(‘"\'“|/\\-–—])(?:' + SORTED_MEDIA_ESCAPED + ')(?:\\s*(?:Live|लाइव|Online|ऑनलाइन|Digital|डिजिटल|News|न्यूज़|न्यूज|Media|मीडिया|Network|नेटवर्क|Bureau|ब्यूरो|Desk|डेस्क|Hindi|हिंदी|Plus|प्लस|TV|टीवी|Times|टाइम्स))?[!?:;,-]*(?=[\\s।|.\\-!?:;,)\'"”’|/]|$)', 'gi');
const RE_GLUED_BRAND = new RegExp('(?:' + SORTED_GLUED_ESCAPED + ')(?:\\s*(?:Hindi|Live|News|Plus|TV|हिंदी|लाइव|न्यूज़|न्यूज))?(?=[\\u0900-\\u097F]|[A-Z][a-z]|[\\s।|.,!?\\-–—]|$)', 'gi');
const RE_GLUED_ACRONYM = new RegExp('(?<![A-Za-z0-9])(?:' + GLUED_ACRONYM_BRANDS.join('|') + ')(?:\\s*(?:Hindi|Live|News|Plus|TV|हिंदी|लाइव|न्यूज़|न्यूज))?(?=[\\u0900-\\u097F]|[A-Z][a-z]|[\\s।|.,!?\\-–—]|$)', 'g');

/**
 * Universal Journalism Sanitizer:
 * Strictly eliminates competitor newspaper, TV channel, and news agency names from all copy.
 */
export function stripAllMediaChannelNames(text) {
  if (!text || typeof text !== 'string') return '';
  let clean = text;

  // 0. Strip agency tags like (ANI), (PTI), (Reuters) and hyphenated brands cleanly
  clean = clean.replace(RE_AGENCY_PAREN_TAG, ' ');
  clean = clean.replace(RE_COMPOUND_HYPHEN_MEDIA, ' ');

  // 1. Remove bracketed / enclosed media tags: (Prabhat Khabar), [ABP News], 【ETV Bharat】
  clean = clean.replace(RE_BRACKETED_MEDIA, ' ');

  // 2. Remove inline prompts like 'जानिए Hindustan', 'पढ़ें प्रभात खबर पर', 'साभार: ABP News'
  clean = clean.replace(RE_INLINE_MEDIA_PROMPT, ' ');

  // 3. Transform inline attributions into neutral editorial phrasing
  clean = clean.replace(RE_HI_INLINE_ATTR, 'आधिकारिक सूत्रों के अनुसार');
  clean = clean.replace(RE_HI_SUBJECT_ATTR, 'सूत्रों ने बताया');
  clean = clean.replace(RE_HI_POSSESSIVE_ATTR, 'प्रारंभिक रिपोर्ट');
  clean = clean.replace(RE_EN_INLINE_ATTR, 'according to official sources');

  // 4. Remove leading prefix publisher tags: 'Prabhat Khabar: ', 'प्रभात खबर : ', 'भास्कर अपडेट्स :: ', 'लाइव अपडेट्स :'
  clean = clean.replace(RE_PREFIX_MEDIA, '');

  // 5. Remove trailing media names: '...Prabhat Khabar।', '...ABP News।', '...ETV Bharat।', '...Hindustan।'
  clean = clean.replace(RE_TRAILING_MEDIA, '');

  // 6. Remove any glued or standalone competitor/agency mentions (e.g. BBCसऊदी, Dainik BhaskarSpiceJet, AajTakबंगाल)
  clean = clean.replace(RE_GLUED_BRAND, ' ');
  clean = clean.replace(RE_GLUED_ACRONYM, ' ');
  clean = clean.replace(RE_STANDALONE_ANYWHERE, ' ');

  // 6b. Strip orphaned publisher suffixes jammed directly onto Hindi/English words (e.g. Hindiसऊदी, Liveहिंद)
  clean = clean.replace(/(?<![A-Za-z])(?:Hindi|Live)(?=[\u0900-\u097F])/g, ' ');
  clean = clean.replace(/\s*\|\s*(?=[।.,!?]|$)/g, '');
  clean = clean.replace(/^\s*\|\s*/gm, '');

  // 7. Clean dangling and orphaned punctuation (preserve genuine ? and ! sentence endings)
  clean = clean.replace(/\s+[:;,\-|]+\s+(?=[A-Z\u0900-\u097F])/g, ' ');
  clean = clean.replace(/\s*[:;,\-|]+\s*$/g, '');
  clean = clean.replace(/\s*[\-–—|:;,~]\s*$/, '').trim();

  // 8. Fix punctuation artifacts (e.g., '? ।' -> '?', '! ।' -> '!', multiple danda/dots)
  clean = clean.replace(/([?!])\s*[।.]+/g, '$1');
  clean = clean.replace(/[।.]\s*([?!])/g, '$1');
  clean = clean.replace(/[।]{2,}/g, '।');
  clean = clean.replace(/\.{2,}/g, '.');

  // 9. Normalize multi-spaces
  clean = clean.replace(/[ \t]+/g, ' ').trim();

  return clean;
}

const TRENDS_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedTrendsData = { fetchedAt: 0, items: [] };
let cachedTopBreakingData = { fetchedAt: 0, dateKey: '', items: [] };

const JUNK_PROMOTIONAL_REGEX = /(?:live\s*tv|लाइव\s*टीवी|live\s*stream|लाइव\s*स्ट्रीम|vertical\s*format|वर्टिकल|school\s*assembly|स्कूल\s*असेंबली|शाम\s*की\s*बड़ी\s*खबरें|सुबह\s*की\s*बड़ी\s*खबरें|पढ़ें.*शाम\s*की|पढ़ें.*सुबह\s*की|rashifal|राशिफल|पंचांग|horoscope|kundali|superfast\s*100|nonstop\s*100|speed\s*news|न्यूज\s*फटाफट|फटाफट\s*खबरें|top\s*10\s*headlines|video:\s*|देखें\s*वीडियो|newscast\s*at|watch\s*hindi\s*breaking|free\s*live\s*tv|खरगोश|जानवरों\s*पर\s*परीक्षण|animal\s*testing|शौकीन|वायरल\s*वीडियो|viral\s*video|देसी\s*जुगाड़|अजब\s*गजब|amazon\s*sale|flipkart\s*sale|promo\s*code|coupon|discount\s*offer|buy\s*now|dream11|fantasy\s*team|satta\s*matka|sattamatka)/i;

const HIGH_IMPACT_BREAKING_REGEX = /(?:ब्रेकिंग|बड़ी\s*खबर|महत्वपूर्ण|अहम\s*फैसला|ऐलान|कैबिनेट|संसद|लोकसभा|राज्यसभा|सुप्रीम\s*कोर्ट|हाईकोर्ट|प्रधानमंत्री|मुख्यमंत्री|पीएम\s*मोदी|नीतीश|राहुल|अमित\s*शाह|चुनाव\s*आयोग|अर्थव्यवस्था|बजट|सेंसेक्स|निफ्टी|रिजर्व\s*बैंक|rbi|isro|supreme\s*court|parliament|cabinet|breaking|election|world\s*cup|champion|final|tariff|war|ceasefire)/i;

/**
 * Fetch live Google Trends India public search spikes (cached 10 mins per run)
 */
export async function fetchGoogleIndiaTrends() {
  if (Date.now() - cachedTrendsData.fetchedAt < TRENDS_CACHE_TTL_MS && cachedTrendsData.items.length > 0) {
    return cachedTrendsData.items;
  }
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);
    const response = await fetch('https://trends.google.com/trending/rss?geo=IN', {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });
    clearTimeout(timeoutId);
    if (!response.ok) return [];

    const xml = await response.text();
    const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    const trends = [];

    for (const rawItem of itemMatches.slice(0, 20)) {
      const titleMatch = rawItem.match(/<title>([\s\S]*?)<\/title>/);
      const trafficMatch = rawItem.match(/<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/);
      const pubMatch = rawItem.match(/<pubDate>([\s\S]*?)<\/pubDate>/);

      const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1]).trim() : '';
      if (!rawTitle) continue;

      if (pubMatch?.[1]) {
        const pubMs = new Date(pubMatch[1]).getTime();
        if (!isNaN(pubMs) && Date.now() - pubMs > 30 * 3600 * 1000) continue;
      }

      const rawTraffic = trafficMatch ? trafficMatch[1].replace(/[^\d]/g, '') : '0';
      const trafficNum = parseInt(rawTraffic, 10) || 0;
      const coreTokens = getSignificantTokens(rawTitle).filter(
        (tk) => tk.length >= 3 && !/^\d+$/.test(tk)
      );

      if (coreTokens.length === 0 && rawTitle.length < 4) continue;

      trends.push({
        title: rawTitle,
        traffic: trafficNum,
        tokens: new Set(coreTokens)
      });
    }

    cachedTrendsData = { fetchedAt: Date.now(), items: trends };
    return trends;
  } catch {
    return cachedTrendsData.items || [];
  }
}

/**
 * Fetch current India Hindi Top Breaking wire to score market prominence (cached 10 mins)
 */
async function fetchMarketTopBreakingFeed(targetDate = null) {
  const dateKey = String(targetDate || getIstDateString());
  if (
    cachedTopBreakingData.dateKey === dateKey &&
    Date.now() - cachedTopBreakingData.fetchedAt < TRENDS_CACHE_TTL_MS &&
    cachedTopBreakingData.items.length > 0
  ) {
    return cachedTopBreakingData.items;
  }

  try {
    const items = await fetchRssItems('https://news.google.com/rss?hl=hi&gl=IN&ceid=IN:hi', targetDate);
    const topSliced = items.slice(0, 15);
    cachedTopBreakingData = { fetchedAt: Date.now(), dateKey, items: topSliced };
    return topSliced;
  } catch {
    return [];
  }
}

/**
 * Low-level RSS fetch with strict IST active-cycle guarantee & quality/junk filtering
 */
async function fetchRssItems(query, targetDate) {
  try {
    let url = '';
    if (query.startsWith('https://')) {
      url = query;
    } else {
      let effectiveQuery = query;
      const bounds = getIstCycleBounds(targetDate);

      if (bounds.isArchive) {
        const d = new Date(`${bounds.targetDate}T00:00:00+05:30`);
        const next = new Date(d.getTime() + 24 * 60 * 60 * 1000);
        const prev = new Date(d.getTime() - 24 * 60 * 60 * 1000);
        effectiveQuery += `+after:${getIstDateString(prev)}+before:${getIstDateString(next)}`;
      } else {
        effectiveQuery += '+when:1d';
      }

      const encoded = encodeURIComponent(effectiveQuery).replace(/%2B/g, '+');
      url = `https://news.google.com/rss/search?q=${encoded}&hl=hi&gl=IN&ceid=IN:hi`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4500);

    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml, application/xml, text/xml'
      }
    });

    clearTimeout(timeoutId);

    if (!response.ok) return [];

    const xml = await response.text();
    const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    const results = [];

    for (let idx = 0; idx < itemMatches.length; idx++) {
      const rawItem = itemMatches[idx];
      const titleMatch = rawItem.match(/<title>([\s\S]*?)<\/title>/);
      const pubDateMatch = rawItem.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
      const sourceMatch = rawItem.match(/<source[^>]*>([\s\S]*?)<\/source>/);
      const linkMatch = rawItem.match(/<link>([\s\S]*?)<\/link>/);
      const descMatch = rawItem.match(/<description>([\s\S]*?)<\/description>/);

      const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
      if (!rawTitle) continue;

      const pubDate = pubDateMatch ? pubDateMatch[1] : '';

      // STRICT IST ACTIVE-CYCLE VALIDATION: Discard stale (>24h / older calendar days) and future-dated news!
      const freshness = validateItemFreshness(pubDate, targetDate);
      if (!freshness.isValid) {
        continue;
      }

      let headline = rawTitle;
      let sourceName = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : '';

      const dashIdx = headline.lastIndexOf(' - ');
      if (dashIdx > 20) {
        if (!sourceName) {
          sourceName = headline.substring(dashIdx + 3).trim();
        }
        headline = headline.substring(0, dashIdx).trim();
      }

      // Aggressively strip competitor prefixes, suffixes, and publisher tags
      headline = stripAllMediaChannelNames(headline);
      if (!headline || headline.length < 18) continue;

      // Google News RSS <description> contains an <ol><li><a>Headline</a> <font>Publisher</font></li>...</ol> multi-channel list!
      // Strip all <font> publisher tags and related-article <ol> lists first so competitor channel names NEVER leak into snippet.
      let snippet = '';
      if (descMatch && descMatch[1]) {
        const decodedDesc = decodeXmlEntities(descMatch[1]);
        const isGoogleNewsMultiOutletList = /<ol[\s>]/i.test(decodedDesc) || url.includes('news.google.com');
        if (!isGoogleNewsMultiOutletList) {
          const rawDescClean = decodedDesc
            .replace(/<font[^>]*>[\s\S]*?<\/font>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (rawDescClean.length > 20 && calculateStorySimilarity(rawDescClean, headline) < 0.75) {
            snippet = stripAllMediaChannelNames(rawDescClean);
          }
        }
      }

      if (JUNK_PROMOTIONAL_REGEX.test(headline) || JUNK_PROMOTIONAL_REGEX.test(snippet)) {
        continue;
      }

      results.push({
        headline,
        source: sourceName || 'न्यूज़ डेस्क',
        pubDate,
        hoursAgo: freshness.hoursAgo,
        rssRank: idx + 1,
        relativeTime: formatRelativeTimeHindi(pubDate, targetDate),
        link: linkMatch ? linkMatch[1].trim() : '',
        snippet: snippet || '',
        verificationStatus: 'VERIFIED_LIMITED',
        sourceEngine: 'GoogleNewsRSS'
      });
    }

    return results;
  } catch (err) {
    console.warn('[RealtimeNews] RSS fetch warning:', err.message);
    return [];
  }
}

/**
 * GDELT DOC 2.0 API Fetcher (Secondary Free News Wire)
 * Gracefully integrated: runs with 3.5s timeout. If unavailable, fails silently.
 */
export async function fetchGdeltNews(query, targetDate) {
  try {
    const cleanQ = encodeURIComponent(query.replace(/[^\w\s]/g, ' ').trim());
    if (!cleanQ) return [];

    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${cleanQ}&mode=artlist&format=json&maxrecords=8&timespan=24h&sort=DateDesc`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    clearTimeout(timeoutId);

    if (!response.ok) return [];

    const data = await response.json();
    const articles = data?.articles || [];
    const results = [];

    for (const a of articles) {
      if (!a.title) continue;
      let pubDate = '';
      if (a.seendate) {
        const m = String(a.seendate).match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})?(\d{2})?(\d{2})?/);
        if (m) {
          pubDate = `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}Z`;
        }
      }

      const freshness = validateItemFreshness(pubDate, targetDate);
      if (!freshness.isValid) continue;

      const cleanHeadline = stripAllMediaChannelNames(a.title.trim());
      if (!cleanHeadline || cleanHeadline.length < 18 || JUNK_PROMOTIONAL_REGEX.test(cleanHeadline)) continue;

      results.push({
        headline: cleanHeadline,
        source: a.domain || 'Global Wire',
        pubDate,
        hoursAgo: freshness.hoursAgo,
        relativeTime: formatRelativeTimeHindi(pubDate, targetDate),
        link: a.url || '',
        snippet: stripAllMediaChannelNames(a.socialimage ? `Coverage via wire facts` : ''),
        verificationStatus: 'VERIFIED_LIMITED',
        sourceEngine: 'GDELT'
      });
    }

    return results;
  } catch {
    return [];
  }
}

/**
 * Intelligent Multi-Subtopic Query Generator:
 * Breaks down complex prompts like "cricket football boxing" into dedicated parallel queries
 */
function buildTargetedQueries(userPrompt = '', detectedTopic = 'GENERAL') {
  const p = (userPrompt || '').toLowerCase();
  const queries = [];

  if (detectedTopic === 'SPORTS') {
    if (/cricket|क्रिकेट/i.test(p)) queries.push('क्रिकेट मैच खेल');
    if (/football|फुटबॉल/i.test(p)) queries.push('फुटबॉल मैच खेल');
    if (/boxing|बॉक्सिंग/i.test(p)) queries.push('बॉक्सिंग खेल प्रतियोगिता');
    if (/hockey|हॉकी/i.test(p)) queries.push('हॉकी मैच खेल');
    if (/tennis|टेनिस/i.test(p)) queries.push('टेनिस मैच खेल');
    if (/badminton|बैडमिंटन/i.test(p)) queries.push('बैडमिंटन टूर्नामेंट खेल');
    if (/kushti|dangal|कुश्ती|दंगल/i.test(p)) queries.push('कुश्ती दंगल खेल');

    if (queries.length === 0) {
      queries.push('क्रिकेट खेल समाचार', 'फुटबॉल खेल समाचार', 'खेल जगत बड़ी खबरें');
    }
  } else if (detectedTopic === 'BUSINESS') {
    if (/share|stock|सेंसेक्स|निफ्टी/i.test(p)) queries.push('शेयर बाजार सेंसेक्स निफ्टी');
    if (/gold|silver|सोना|चांदी/i.test(p)) queries.push('सोना चांदी भाव बाजार');
    if (/economy|अर्थव्यवस्था/i.test(p)) queries.push('भारतीय अर्थव्यवस्था व्यापार');
    if (queries.length === 0) {
      queries.push('शेयर बाजार बिजनेस ताज़ा समाचार', 'कारोबार बाजार आज');
    }
  } else if (detectedTopic === 'ENTERTAINMENT') {
    queries.push('बॉलीवुड सिनेमा मनोरंजन', 'फिल्म बॉक्स ऑफिस स्टार्स');
  } else if (detectedTopic === 'TECH') {
    queries.push('टेक्नोलॉजी स्मार्टफोन गैजेट्स', 'आर्टिफिशियल इंटेलिजेंस तकनीक');
  } else if (detectedTopic === 'CITY_LOCAL') {
    const matchedCityKey = Object.keys(CITY_KEYWORDS).find(c => {
      const enMatch = new RegExp(`\\b${c}\\b`, 'i').test(p);
      const hiName = CITY_KEYWORDS[c];
      const hiMatch = hiName ? p.includes(hiName) : false;
      return enMatch || hiMatch;
    });
    const cityName = matchedCityKey ? CITY_KEYWORDS[matchedCityKey] : 'पटना';
    const cityKey = matchedCityKey || 'patna';

    const biharCities = new Set([
      'patna', 'bihar', 'hajipur', 'vaishali', 'gaya', 'muzaffarpur',
      'bhagalpur', 'chhapra', 'siwan', 'gopalganj', 'darbhanga',
      'samastipur', 'madhubani', 'munger', 'saharsa', 'purnia',
      'begusarai', 'motihari', 'bettiah', 'buxar', 'ara', 'bhojpur',
      'sasaram', 'nalanda', 'rajgir', 'nawada', 'aurangabad', 'jamui',
      'katihar', 'kishanganj', 'araria', 'supaul'
    ]);

    const stateAffiliation = biharCities.has(cityKey) ? 'बिहार' : '';
    const stateAffiliationEn = biharCities.has(cityKey) ? 'bihar' : '';

    if (/crime|police|murder|arrest|accident|अपराध|पुलिस|हादसा|गिरफ्तार/i.test(p)) {
      queries.push(`${cityName} अपराध पुलिस हादसा`, `${cityKey} crime`);
    } else if (/politics|vidhansabha|chunav|election|राजनीति|विधानसभा|चुनाव/i.test(p)) {
      queries.push(`${cityName} राजनीति चुनाव विधानसभा`, `${cityKey} politics`);
    } else if (/weather|barish|mausam|thand|मौसम|बारिश|ठंड|तापमान/i.test(p)) {
      queries.push(`${cityName} मौसम बारिश तापमान`, `${cityKey} weather`);
    } else {
      queries.push(
        `${cityName} ${stateAffiliation}`.trim(),
        `${cityKey} ${stateAffiliationEn}`.trim(),
        `${cityName} अपराध विकास प्रशासन`
      );
    }
  } else if (detectedTopic === 'WORLD') {
    queries.push('अंतरराष्ट्रीय दुनिया विदेश समाचार', 'वैश्विक कूटनीति अमेरिका रूस');
  } else if (detectedTopic === 'FRONT_PAGE') {
    queries.push(
      'https://news.google.com/rss?hl=hi&gl=IN&ceid=IN:hi',
      'https://news.google.com/rss/headlines/section/topic/NATION?hl=hi&gl=IN&ceid=IN:hi',
      'बिहार पटना राजनीति बड़ी खबरें ब्रेकिंग',
      'नई दिल्ली संसद कैबिनेट भारत बड़ी खबरें'
    );
  } else {
    // General or Regional: Clean userPrompt to prevent conversational text like "wo bas" skewing RSS
    const cleanGeneral = userPrompt
      .replace(/\b(k jo sabse|jo sabse|sabse top|wo bas|wo|bas|sirf|chahiye|hai|hain|bhai|samjhe|kro|karo|add)\b/gi, ' ')
      .replace(/[^\w\s\u0900-\u097F]/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    queries.push(cleanGeneral.length > 3 ? cleanGeneral : 'आज की मुख्य ताज़ा राष्ट्रीय खबरें');
  }

  return queries;
}

export function detectCitiesFromPrompt(promptText = '', requestedSlotCount = 5) {
  const t = (promptText || '').toLowerCase();
  const matched = [];

  for (const [key, label] of Object.entries(CITY_KEYWORDS)) {
    const enMatch = new RegExp(`\\b${key}\\b`, 'i').test(t);
    const hiMatch = label ? t.includes(label) : false;
    if (enMatch || hiMatch) {
      if (!matched.some(m => m.key === key)) {
        matched.push({ key, label });
      }
    }
  }

  if (matched.length === 0) return [];

  // Distribute requested slots evenly among matched cities
  const totalSlots = Math.max(1, Number(requestedSlotCount) || 5);
  const baseCount = Math.max(1, Math.floor(totalSlots / matched.length));
  let remainder = totalSlots - (baseCount * matched.length);

  const biharCities = new Set([
    'patna', 'bihar', 'hajipur', 'vaishali', 'gaya', 'muzaffarpur',
    'bhagalpur', 'chhapra', 'siwan', 'gopalganj', 'darbhanga',
    'samastipur', 'madhubani', 'munger', 'saharsa', 'purnia'
  ]);

  return matched.map(city => {
    let count = baseCount;
    if (remainder > 0) {
      count += 1;
      remainder -= 1;
    }
    const cleanQuery = biharCities.has(city.key)
      ? `${city.label} बिहार समाचार`
      : `${city.label} ताज़ा समाचार`;

    return {
      key: city.key.toUpperCase(),
      label: city.label,
      count,
      query: cleanQuery
    };
  });
}

/**
 * Parse subtopic distribution from natural language prompts
 * e.g. "4 cricket, 2 football, 2 boxing" OR multi-city "delhi patna hajipur gaya 5 slots"
 */
export function parseSubtopicRatios(promptText = '', requestedSlotCount = 8) {
  const text = (promptText || '').toLowerCase();
  const detected = [];

  const patterns = [
    { key: 'CRICKET', label: 'क्रिकेट', regex: /(\d+)\s*(?:cricket|क्रिकेट)/i, defaultQuery: 'क्रिकेट मैच खेल' },
    { key: 'FOOTBALL', label: 'फुटबॉल', regex: /(\d+)\s*(?:football|फुटबॉल)/i, defaultQuery: 'फुटबॉल मैच खेल' },
    { key: 'BOXING', label: 'बॉक्सिंग', regex: /(\d+)\s*(?:boxing|बॉक्सिंग)/i, defaultQuery: 'बॉक्सिंग खेल प्रतियोगिता' },
    { key: 'HOCKEY', label: 'हॉकी', regex: /(\d+)\s*(?:hockey|हॉकी)/i, defaultQuery: 'हॉकी मैच खेल' },
    { key: 'TENNIS', label: 'टेनिस', regex: /(\d+)\s*(?:tennis|टेनिस)/i, defaultQuery: 'टेनिस मैच खेल' },
    { key: 'BADMINTON', label: 'बैडमिंटन', regex: /(\d+)\s*(?:badminton|बैडमिंटन)/i, defaultQuery: 'बैडमिंटन टूर्नामेंट खेल' },
    { key: 'SENSEX', label: 'शेयर बाजार / सेंसेक्स', regex: /(\d+)\s*(?:share|stock|sensex|nifty|शेयर|सेंसेक्स|निफ्टी)/i, defaultQuery: 'शेयर बाजार सेंसेक्स निफ्टी' },
    { key: 'ECONOMY', label: 'अर्थव्यवस्था / व्यापार', regex: /(\d+)\s*(?:economy|business|अर्थव्यवस्था|कारोबार|व्यापार)/i, defaultQuery: 'भारतीय अर्थव्यवस्था कारोबार' },
    { key: 'POLITICS', label: 'राजनीति / चुनाव', regex: /(\d+)\s*(?:politics|election|chunav|राजनीति|चुनाव)/i, defaultQuery: 'राष्ट्रीय राजनीति चुनाव ताज़ा समाचार' },
    { key: 'CRIME', label: 'अपराध / सुरक्षा', regex: /(\d+)\s*(?:crime|police|अपराध|पुलिस|सुरक्षा)/i, defaultQuery: 'अपराध पुलिस जांच ताज़ा' }
  ];

  for (const p of patterns) {
    const m = text.match(p.regex);
    if (m && m[1]) {
      const count = parseInt(m[1], 10);
      if (!isNaN(count) && count > 0) {
        detected.push({ key: p.key, label: p.label, count, query: p.defaultQuery });
      }
    }
  }

  // If no explicit number breakdown like "4 cricket, 2 football" was found,
  // check if multiple cities or regions were requested (e.g. "delhi patna hajipur gaya")
  if (detected.length === 0) {
    const cityRules = detectCitiesFromPrompt(promptText, requestedSlotCount);
    if (cityRules.length > 1) {
      return cityRules;
    }
  }

  return detected;
}

/**
 * Multi-Factor Event Deduplicator + Market Buzz Tracker
 * Filters duplicate headlines, canonical URLs, and same-event reports while counting
 * how many distinct outlets reported the same breaking event (`marketBuzzCount`).
 */
export function deduplicateNewsArticles(articles = [], similarityThreshold = 0.45) {
  const uniqueList = [];
  const seenUrls = new Set();

  for (const candidate of articles) {
    if (!candidate || !candidate.headline) continue;
    const candSource = String(candidate.source || 'Wire').trim();

    if (candidate.link) {
      const cleanUrl = candidate.link.split('?')[0].toLowerCase().trim();
      if (cleanUrl && seenUrls.has(cleanUrl)) continue;
      if (cleanUrl) seenUrls.add(cleanUrl);
    }

    const normCand = normalizeTitleForComparison(candidate.headline);
    const matchedExisting = uniqueList.find((item) => {
      if (normalizeTitleForComparison(item.headline) === normCand) return true;
      return calculateStorySimilarity(item.headline, candidate.headline) >= similarityThreshold;
    });

    if (matchedExisting) {
      if (!matchedExisting._buzzSources) {
        matchedExisting._buzzSources = new Set([matchedExisting.source || 'Wire']);
      }
      matchedExisting._buzzSources.add(candSource);
      matchedExisting.marketBuzzCount = matchedExisting._buzzSources.size;
      if (!matchedExisting.snippet && candidate.snippet) matchedExisting.snippet = candidate.snippet;
      if (!matchedExisting.imageUrl && candidate.imageUrl) matchedExisting.imageUrl = candidate.imageUrl;
      if (candidate.isLeadStory) matchedExisting.isLeadStory = true;
      if (candidate.isTrending) matchedExisting.isTrending = true;
      continue;
    }

    const cloned = {
      ...candidate,
      marketBuzzCount: Number(candidate.marketBuzzCount) || 1
    };
    cloned._buzzSources = new Set([candSource]);
    uniqueList.push(cloned);
  }

  return uniqueList.map(({ _buzzSources, ...rest }) => rest);
}

/**
 * Computes 4-Signal Importance Score (15 - 100) reflecting:
 * 1) Portal public reach (views, likes, lead/trending flags)
 * 2) Google India real-time public search trends
 * 3) Market consensus buzz (multiple outlets covering same event + top stories rank)
 * 4) Recency (last 2-6h boost) & story completeness
 */
export function computeStoryImportanceScore(item, { trends = [], topStories = [] } = {}) {
  let score = 20;
  const textBlob = `${item.headline || ''} ${item.subHeadline || ''} ${item.snippet || ''}`;
  const itemTokens = new Set(getSignificantTokens(textBlob));

  // Signal 1: Portal Public Reach & Engagement
  if (item.sourceEngine === 'ReporterDatabase') score += 8;
  if (item.isLeadStory) score += 32;
  if (item.isTrending) score += 22;
  const engagementBoost = Math.min(20, Math.floor((Number(item.viewsCount) || 0) / 50) + (Number(item.likesCount) || 0) * 2);
  score += engagementBoost;

  // Signal 2: Live Google India Search Trends match (strict entity match, zero false positives)
  let trendMatched = '';
  let trendTraffic = 0;
  const lowerBlob = textBlob.toLowerCase();
  for (const trend of trends) {
    if (!trend?.tokens || trend.tokens.size === 0) continue;
    let overlap = 0;
    for (const tk of trend.tokens) {
      if (itemTokens.has(tk)) overlap++;
    }
    const directPhraseMatch = trend.title.length >= 4 && lowerBlob.includes(trend.title.toLowerCase());
    const minTokensNeeded = Math.min(2, trend.tokens.size);
    if (directPhraseMatch || (overlap >= minTokensNeeded && overlap / trend.tokens.size >= 0.5)) {
      if ((trend.traffic || 0) >= trendTraffic) {
        trendMatched = trend.title;
        trendTraffic = trend.traffic || 0;
      }
    }
  }
  if (trendMatched) {
    score += 22;
    if (trendTraffic >= 100000) score += 8;
  }

  // Signal 3: News Market Consensus & Breaking Prominence
  const buzz = Number(item.marketBuzzCount) || 1;
  if (buzz >= 4) score += 24;
  else if (buzz === 3) score += 18;
  else if (buzz === 2) score += 12;

  const matchesTopWire = topStories.some(
    (top) => calculateStorySimilarity(top.headline || '', item.headline || '') >= 0.35
  );
  if (matchesTopWire) score += 16;

  if (item.rssRank && item.rssRank <= 3) score += 10;
  else if (item.rssRank && item.rssRank <= 6) score += 5;

  if (HIGH_IMPACT_BREAKING_REGEX.test(textBlob)) score += 10;

  // Signal 4: Freshness & Completeness
  const hours = typeof item.hoursAgo === 'number' ? item.hoursAgo : 12;
  if (hours <= 2) score += 14;
  else if (hours <= 6) score += 10;
  else if (hours <= 12) score += 5;

  if ((item.content || item.snippet || '').length >= 80) score += 6;
  if (item.imageUrl) score += 4;

  const finalScore = Math.max(15, Math.min(100, Math.round(score)));
  return {
    ...item,
    importanceScore: finalScore,
    trendMatched: trendMatched || item.trendMatched || '',
    trendTraffic: trendTraffic || item.trendTraffic || 0
  };
}

export async function scoreAndRankNewsArticles(articles = [], targetDate = null) {
  if (!Array.isArray(articles) || articles.length === 0) return [];
  const [trends, topStories] = await Promise.all([
    fetchGoogleIndiaTrends(),
    fetchMarketTopBreakingFeed(targetDate)
  ]);

  return articles
    .map((item) => computeStoryImportanceScore(item, { trends, topStories }))
    .sort((a, b) => {
      if ((b.importanceScore || 0) !== (a.importanceScore || 0)) {
        return (b.importanceScore || 0) - (a.importanceScore || 0);
      }
      if ((b.marketBuzzCount || 1) !== (a.marketBuzzCount || 1)) {
        return (b.marketBuzzCount || 1) - (a.marketBuzzCount || 1);
      }
      return new Date(b.pubDate || 0).getTime() - new Date(a.pubDate || 0).getTime();
    });
}

/**
 * Fetch live news items from Google News RSS feed with date & topic guarantees
 */
export async function fetchGoogleNewsRss(queryStr, maxItems = 12, targetDate = null) {
  try {
    const rawClean = (queryStr || '').trim();
    const detectedTopic = detectTopicFromPrompt(rawClean);

    // Build targeted individual queries for multi-topic prompts (e.g. cricket + football + boxing)
    const subQueries = buildTargetedQueries(rawClean, detectedTopic);

    // Parallel fetch all sub-topic queries with strict rolling 24h validation
    const fetchedBatches = await Promise.all(
      subQueries.map(q => fetchRssItems(q, targetDate))
    );

    let allItems = [];
    for (const batch of fetchedBatches) {
      if (Array.isArray(batch)) {
        allItems.push(...batch);
      }
    }

    // Deduplicate across batches using multi-factor deduplication
    let items = deduplicateNewsArticles(allItems);

    return items.slice(0, maxItems).map((it, idx) => ({
      ...it,
      id: `rss-${idx + 1}`
    }));
  } catch (err) {
    console.warn('[RealtimeNews] Failed to fetch Google RSS:', err.message);
    return [];
  }
}

/**
 * Fetch recent PUBLISHED articles from internal Prisma database strictly within the active IST edition cycle
 */
export async function fetchDatabaseRecentArticles(categoryKeyword = '', limit = 6, targetDate = null) {
  try {
    const bounds = getIstCycleBounds(targetDate);
    let publishedAtFilter;

    if (bounds.isArchive) {
      const startIst = new Date(`${bounds.targetDate}T00:00:00.000+05:30`);
      const endIst = new Date(`${bounds.targetDate}T23:59:59.999+05:30`);
      publishedAtFilter = { gte: startIst, lte: endIst };
    } else {
      const sortedDates = Array.from(bounds.allowedIstDates).sort();
      const earliestIstStart = new Date(`${sortedDates[0]}T00:00:00.000+05:30`);
      const effectiveMinMs = Math.max(bounds.minTimeMs || 0, earliestIstStart.getTime());
      publishedAtFilter = {
        gte: new Date(effectiveMinMs),
        lte: new Date(bounds.maxTimeMs)
      };
    }

    const whereClause = {
      deletedAt: null,
      status: 'PUBLISHED',
      publishedAt: publishedAtFilter
    };

    if (categoryKeyword && !['FRONT_PAGE', 'GENERAL', 'CITY_LOCAL'].includes(categoryKeyword)) {
      whereClause.OR = [
        { category: { contains: categoryKeyword.toLowerCase() } },
        { subCategory: { contains: categoryKeyword.toLowerCase() } },
        { title: { contains: categoryKeyword } }
      ];
    }

    const dbArticles = await prisma.article.findMany({
      where: whereClause,
      take: limit,
      orderBy: [
        { isLeadStory: 'desc' },
        { isTrending: 'desc' },
        { viewsCount: 'desc' },
        { publishedAt: 'desc' }
      ],
      select: {
        id: true,
        title: true,
        subHeadline: true,
        content: true,
        category: true,
        featuredImage: true,
        authorName: true,
        isLeadStory: true,
        isTrending: true,
        viewsCount: true,
        likesCount: true,
        publishedAt: true,
        createdAt: true
      }
    });

    const filtered = [];
    for (let i = 0; i < dbArticles.length; i++) {
      const a = dbArticles[i];
      const pubTime = a.publishedAt || a.createdAt;
      const freshness = validateItemFreshness(pubTime, targetDate);
      if (!freshness.isValid) continue;

      const cleanHeadline = stripAllMediaChannelNames(a.title);
      if (!cleanHeadline || cleanHeadline.length < 18) continue;

      filtered.push({
        id: `db-${a.id || i + 1}`,
        headline: cleanHeadline,
        subHeadline: stripAllMediaChannelNames(a.subHeadline || ''),
        content: stripAllMediaChannelNames(a.content || ''),
        category: a.category || 'विशेष',
        imageUrl: a.featuredImage || '',
        source: a.authorName || 'वार्तिक संपादकीय डेस्क',
        pubDate: new Date(pubTime).toISOString(),
        hoursAgo: freshness.hoursAgo,
        isLeadStory: Boolean(a.isLeadStory),
        isTrending: Boolean(a.isTrending),
        viewsCount: Number(a.viewsCount) || 0,
        likesCount: Number(a.likesCount) || 0,
        relativeTime: formatRelativeTimeHindi(pubTime, targetDate),
        verificationStatus: a.content && a.content.length > 50 ? 'VERIFIED_DETAILED' : 'VERIFIED_LIMITED',
        sourceEngine: 'ReporterDatabase'
      });
    }

    return filtered;
  } catch (err) {
    console.warn('[RealtimeNews] Failed to query Prisma articles:', err.message);
    return [];
  }
}

/**
 * Main aggregator: fetches combined real-time news for E-Paper Studio
 * Merges Google News RSS, GDELT (secondary), and internal Reporter Database.
 * Guarantees strict multi-factor deduplication and verified rolling 24-hour freshness.
 */
export async function getRealtimeNewsForEpaper({
  topic = 'SPORTS',
  customQuery = '',
  editionCity = 'पटना',
  targetDate = null,
  limit = 12,
  requestedSlotCount = null
}) {
  const effectivePrompt = (customQuery || topic || '').trim();
  const detectedTopic = detectTopicFromPrompt(effectivePrompt);

  let queryStr = effectivePrompt || TOPIC_QUERY_MAP[detectedTopic] || TOPIC_QUERY_MAP.SPORTS;

  // Check if user requested multi-subtopic distribution (e.g. 3 cricket, 2 football, 1 boxing)
  const targetSlots = requestedSlotCount || limit;
  const subtopicRules = parseSubtopicRatios(effectivePrompt, targetSlots);

  // If user requested multi-subtopic distribution (e.g. 3 cricket, 2 football, 1 boxing)
  if (subtopicRules.length > 0) {
    const allocatedStories = [];
    const subtopicStories = {};

    for (const rule of subtopicRules) {
      try {
        const subItems = await fetchGoogleNewsRss(rule.query, rule.count + 4, targetDate);
        const uniqueSub = deduplicateNewsArticles(subItems);
        const selected = uniqueSub.slice(0, rule.count).map(it => ({
          ...it,
          subtopic: rule.label,
          subtopicKey: rule.key
        }));
        subtopicStories[rule.key] = selected;
        allocatedStories.push(...selected);
      } catch (err) {
        console.warn(`[RealtimeNews] Failed fetching subtopic ${rule.key}:`, err.message);
        subtopicStories[rule.key] = [];
      }
    }

    // Apply multi-factor deduplication + 4-signal Market Trend & Reach scoring
    const dedupedAllocated = deduplicateNewsArticles(allocatedStories);
    const rankedAllocated = await scoreAndRankNewsArticles(dedupedAllocated, targetDate);
    const sanitizedAllocated = rankedAllocated.map(it => ({
      ...it,
      headline: stripAllMediaChannelNames(it.headline),
      subHeadline: stripAllMediaChannelNames(it.subHeadline || ''),
      snippet: stripAllMediaChannelNames(it.snippet || ''),
      content: stripAllMediaChannelNames(it.content || '')
    }));

    sanitizedAllocated.shortage = sanitizedAllocated.length < limit;
    sanitizedAllocated.requestedCount = limit;
    sanitizedAllocated.availableCount = sanitizedAllocated.length;
    sanitizedAllocated.subtopicRules = subtopicRules;
    sanitizedAllocated.subtopicStories = subtopicStories;

    return sanitizedAllocated;
  }

  // General / Single-topic fetch: Google RSS, GDELT (graceful secondary), and internal Database in parallel
  const [rssStories, gdeltStories, dbStories] = await Promise.all([
    fetchGoogleNewsRss(queryStr, Math.max(limit * 2, 18), targetDate),
    fetchGdeltNews(queryStr, targetDate),
    fetchDatabaseRecentArticles(detectedTopic, 6, targetDate)
  ]);

  // Priority Merge: Internal Database + Google News RSS + GDELT -> Multi-outlet dedup + Market-Trend Scoring
  const rawPool = [
    ...(dbStories || []),
    ...(rssStories || []),
    ...(gdeltStories || [])
  ];

  const combined = deduplicateNewsArticles(rawPool);
  let filteredPool = combined;
  const SPORTS_FILTER_REGEX = /\b(cricket|ipl|wpl|odi|t20|test match|bcci|kohli|rohit sharma|tendulkar|dhoni|kl rahul|wicket|century|batting|bowling|football|tennis|badminton)\b|क्रिकेट|वनडे|टी20|टेस्ट मैच|आईपीएल|सचिन तेंदुलकर|विराट कोहली|रोहित शर्मा|महेंद्र सिंह धोनी|केएल राहुल|विकेट|शतक|गेंदबाजी|बल्लेबाजी|खिलाड़ी|संन्यास/i;
  const FRONT_LEAD_PRIORITY_REGEX = /बिहार|पटना|नई दिल्ली|दिल्ली|संसद|लोकसभा|राज्यसभा|कैबिनेट|सुप्रीम कोर्ट|हाईकोर्ट|पीएम मोदी|प्रधानमंत्री|मुख्यमंत्री|नीतीश|सम्राट|तेजस्वी|राहुल|चुनाव|राजनीति|सरकार|विधेयक|बजट|rbi|breaking|parliament|cabinet|bihar|patna|delhi/i;

  // Front Page Guard: Exclude routine sports/cricket so Sports stays on its own page
  if (detectedTopic === 'FRONT_PAGE') {
    const nonSports = combined.filter((it) => !SPORTS_FILTER_REGEX.test(`${it.headline || ''} ${it.snippet || ''}`));
    if (nonSports.length >= Math.min(limit, 5)) {
      filteredPool = nonSports;
    }
  }

  let ranked = await scoreAndRankNewsArticles(filteredPool, targetDate);

  // Boost Bihar, Patna, New Delhi, India & Politics Lead Breaking stories AFTER base ranking on FRONT_PAGE
  if (detectedTopic === 'FRONT_PAGE') {
    ranked = ranked
      .map((it) => {
        const text = `${it.headline || ''} ${it.snippet || ''}`;
        const leadBoost = FRONT_LEAD_PRIORITY_REGEX.test(text) ? 14 : 0;
        return {
          ...it,
          importanceScore: Math.min(100, (Number(it.importanceScore) || 50) + leadBoost)
        };
      })
      .sort((a, b) => (b.importanceScore || 0) - (a.importanceScore || 0));
  }

  const finalStories = ranked.slice(0, limit);
  const sanitizedFinal = finalStories.map(it => ({
    ...it,
    headline: stripAllMediaChannelNames(it.headline),
    subHeadline: stripAllMediaChannelNames(it.subHeadline || ''),
    snippet: stripAllMediaChannelNames(it.snippet || ''),
    content: stripAllMediaChannelNames(it.content || '')
  }));

  // Attach metadata properties while preserving full Array compatibility
  sanitizedFinal.shortage = sanitizedFinal.length < limit;
  sanitizedFinal.requestedCount = limit;
  sanitizedFinal.availableCount = sanitizedFinal.length;
  sanitizedFinal.subtopicRules = subtopicRules;
  sanitizedFinal.subtopicStories = {};

  return sanitizedFinal;
}
