/**
 * Canonical list of all 28 Indian States & 8 Union Territories.
 * Featured states appear first on the States Hub (/states).
 */
export const INDIAN_STATES = [
  { slug: 'bihar', name: 'Bihar', hindiName: 'बिहार', featured: true, order: 1 },
  { slug: 'uttar-pradesh', name: 'Uttar Pradesh', hindiName: 'उत्तर प्रदेश', featured: true, order: 2 },
  { slug: 'jharkhand', name: 'Jharkhand', hindiName: 'झारखंड', featured: true, order: 3 },
  { slug: 'delhi', name: 'Delhi NCR', hindiName: 'दिल्ली एनसीआर', featured: true, order: 4 },
  { slug: 'andhra-pradesh', name: 'Andhra Pradesh', hindiName: 'आंध्र प्रदेश', featured: false, order: 5 },
  { slug: 'arunachal-pradesh', name: 'Arunachal Pradesh', hindiName: 'अरुणाचल प्रदेश', featured: false, order: 6 },
  { slug: 'assam', name: 'Assam', hindiName: 'असम', featured: false, order: 7 },
  { slug: 'chhattisgarh', name: 'Chhattisgarh', hindiName: 'छत्तीसगढ़', featured: false, order: 8 },
  { slug: 'goa', name: 'Goa', hindiName: 'गोवा', featured: false, order: 9 },
  { slug: 'gujarat', name: 'Gujarat', hindiName: 'गुजरात', featured: false, order: 10 },
  { slug: 'haryana', name: 'Haryana', hindiName: 'हरियाणा', featured: false, order: 11 },
  { slug: 'himachal-pradesh', name: 'Himachal Pradesh', hindiName: 'हिमाचल प्रदेश', featured: false, order: 12 },
  { slug: 'karnataka', name: 'Karnataka', hindiName: 'कर्नाटक', featured: false, order: 13 },
  { slug: 'kerala', name: 'Kerala', hindiName: 'केरल', featured: false, order: 14 },
  { slug: 'madhya-pradesh', name: 'Madhya Pradesh', hindiName: 'मध्य प्रदेश', featured: false, order: 15 },
  { slug: 'maharashtra', name: 'Maharashtra', hindiName: 'महाराष्ट्र', featured: false, order: 16 },
  { slug: 'manipur', name: 'Manipur', hindiName: 'मणिपुर', featured: false, order: 17 },
  { slug: 'meghalaya', name: 'Meghalaya', hindiName: 'मेघालय', featured: false, order: 18 },
  { slug: 'mizoram', name: 'Mizoram', hindiName: 'मिज़ोरम', featured: false, order: 19 },
  { slug: 'nagaland', name: 'Nagaland', hindiName: 'नागालैंड', featured: false, order: 20 },
  { slug: 'odisha', name: 'Odisha', hindiName: 'ओडिशा', featured: false, order: 21 },
  { slug: 'punjab', name: 'Punjab', hindiName: 'पंजाब', featured: false, order: 22 },
  { slug: 'rajasthan', name: 'Rajasthan', hindiName: 'राजस्थान', featured: false, order: 23 },
  { slug: 'sikkim', name: 'Sikkim', hindiName: 'सिक्किम', featured: false, order: 24 },
  { slug: 'tamil-nadu', name: 'Tamil Nadu', hindiName: 'तमिलनाडु', featured: false, order: 25 },
  { slug: 'telangana', name: 'Telangana', hindiName: 'तेलंगाना', featured: false, order: 26 },
  { slug: 'tripura', name: 'Tripura', hindiName: 'त्रिपुरा', featured: false, order: 27 },
  { slug: 'uttarakhand', name: 'Uttarakhand', hindiName: 'उत्तराखंड', featured: false, order: 28 },
  { slug: 'west-bengal', name: 'West Bengal', hindiName: 'पश्चिम बंगाल', featured: false, order: 29 },
  { slug: 'jammu-kashmir', name: 'Jammu & Kashmir', hindiName: 'जम्मू-कश्मीर', featured: false, order: 30 },
  { slug: 'ladakh', name: 'Ladakh', hindiName: 'लद्दाख', featured: false, order: 31 },
  { slug: 'chandigarh', name: 'Chandigarh', hindiName: 'चंडीगढ़', featured: false, order: 32 },
  { slug: 'puducherry', name: 'Puducherry', hindiName: 'पुडुचेरी', featured: false, order: 33 },
  { slug: 'andaman-nicobar', name: 'Andaman & Nicobar', hindiName: 'अंडमान और निकोबार', featured: false, order: 34 },
  { slug: 'dadra-nagar-haveli-daman-diu', name: 'Dadra & Nagar Haveli and Daman & Diu', hindiName: 'दादरा और नगर हवेली', featured: false, order: 35 },
  { slug: 'lakshadweep', name: 'Lakshadweep', hindiName: 'लक्षद्वीप', featured: false, order: 36 }
];

const STATE_ALIAS_MAP = new Map([
  ['up', 'uttar-pradesh'],
  ['uttar pradesh', 'uttar-pradesh'],
  ['delhi ncr', 'delhi'],
  ['delhi-ncr', 'delhi'],
  ['new delhi', 'delhi'],
  ['new-delhi', 'delhi'],
  ['mp', 'madhya-pradesh'],
  ['madhya pradesh', 'madhya-pradesh'],
  ['wb', 'west-bengal'],
  ['west bengal', 'west-bengal'],
  ['jk', 'jammu-kashmir'],
  ['j&k', 'jammu-kashmir'],
  ['jammu and kashmir', 'jammu-kashmir'],
  ['jammu & kashmir', 'jammu-kashmir'],
  ['ap', 'andhra-pradesh'],
  ['tn', 'tamil-nadu'],
  ['hp', 'himachal-pradesh'],
  ['uk', 'uttarakhand']
]);

const STATE_BY_SLUG = new Map(INDIAN_STATES.map((s) => [s.slug, s]));
const STATE_BY_NAME = new Map(INDIAN_STATES.map((s) => [s.name.toLowerCase(), s]));

export function normalizeStateSlug(rawState) {
  if (rawState === null || rawState === undefined) return null;
  const trimmed = String(rawState).trim();
  if (!trimmed || trimmed.toLowerCase() === 'none' || trimmed.toLowerCase() === 'all') {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (STATE_BY_SLUG.has(lower)) return lower;
  if (STATE_ALIAS_MAP.has(lower)) return STATE_ALIAS_MAP.get(lower);
  if (STATE_BY_NAME.has(lower)) return STATE_BY_NAME.get(lower).slug;

  const byHindi = INDIAN_STATES.find((s) => s.hindiName === trimmed);
  if (byHindi) return byHindi.slug;

  const slugified = lower
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');

  if (STATE_BY_SLUG.has(slugified)) return slugified;
  if (STATE_ALIAS_MAP.has(slugified)) return STATE_ALIAS_MAP.get(slugified);
  return slugified || null;
}

export function getStateMeta(slug) {
  const norm = normalizeStateSlug(slug);
  if (!norm) return null;
  return STATE_BY_SLUG.get(norm) || {
    slug: norm,
    name: norm.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    hindiName: norm,
    featured: false,
    order: 999
  };
}
