export type Consent = 'yes' | 'no' | 'other';

const YES = new Set(('yes y yeah yep yup yess sure ok okay okey k confirm confirmed proceed approved absolutely definitely '
  + 'haan han haa ha haanji hanji hanjee ji bilkul thik theek thek sahi pakka हाँ हां हा जी ठीक बिल्कुल 👍 ✅').split(' '));
/** "Ok thanks" can also mean "never mind", so a polite word after one of these needs a clearer yes. */
const WEAK = new Set('ok okay okey k sure'.split(' '));
/** A yes only when they are the whole message: "I am done" and "is that correct" are not. */
const ALONE = /^(done|correct)$/;
/** Words that may surround a yes without changing its meaning. Anything else makes the message "other". */
const FILLER = new Set(('please pls plz thanks thank you go ahead and place order it the this my confirm now looks look good great perfect fine alright right '
  + 'kar karo kardo krdo kr de dijiye dijiyega dena hai h bhai yaar book mangwa mangao lagao bhej bhejo lo ab है करो दीजिए ऑर्डर').split(' '));
const NO = /(?:^|\s)(no|nope|nah|not|don'?t|dont|never|stop|wait|cancel|hold|nahi|nahin|nai|mat|ruko|ruk|rehne|band|नहीं|नही|मत|रुको)(?=\s|$)/u;
/** Allowed only next to the exact total: "yes, 686 is the total amount". */
const ABOUT_TOTAL = new Set('is of amount total rs inr rupees for with to that'.split(' '));
/** "Is my order confirmed" and "do I confirm now" are questions, with or without a question mark. */
const QUESTION = /^(is|are|am|do|does|did|was|will|would|can|could|should|shall|may|what|which|how|when|where|why|who|kya|kab|kitna|kitne|kaise)\b/;
/** "Ok is it 343", "343 right": the same questions after a yes word, as speech writes them. "Yes, 343 is the total" is not one. */
const ASKS = /\bis (it|this|that)\b|(?<!\d )\bis the\b|(?<!\ball |\bis |'s )\bright$/;
/**
 * Is this message an explicit yes to the order on screen? Allow-list on purpose: one unexpected word
 * ("yes but make it two", "yes, what's the ETA?") and it is not a yes.
 */
export function classifyConsent(text: string, previewTotal?: number): Consent {
  const raw = text.toLowerCase().normalize('NFC').replace(/[’]/g, "'");
  const plain = raw.replace(/(\d),(?=\d)/g, '$1').replace(/₹/g, ' ').replace(/[.!,;:"()*_~।-]+/g, ' ').replace(/([👍✅])\p{M}*[\u{1F3FB}-\u{1F3FF}]?/gu, ' $1 ').split(/\s+/).filter(Boolean).join(' ');
  if (NO.test(` ${plain} `)) return 'no';
  if (raw.includes('?') || !plain || ASKS.test(plain) || /(^| )(ha+ ha+|haha\w*|हा हा)( |$)/.test(plain)) return 'other';
  if (ALONE.test(plain)) return 'yes';
  // "do" is "give" in "kar do" but "two" in "do kar do", so only the fixed phrases are read as a yes.
  const phrase = plain.replace(/(कर|दे|भेज|मंगा) दो(?=\s|$)/gu, 'करो')
    .replace(/\b(kar|kr|de|bhej|mangwa|manga|laga) do\b/g, 'kardo').replace(/\bdo it\b/g, 'kardo').replace(/\bplease do$/, 'kardo')
    .replace(/^i confirm\b/, 'yes confirm').replace(/\b(that|it|this)(?: is|'s) (fine|good|ok|okay|perfect|great|right)\b/g, '$2').replace(/\ball (right|good)\b/g, '$1');
  const words = phrase.split(' ');
  if (QUESTION.test(phrase) || words.length > 12 || /^(please )?confirm\b.*\b(total|amount)\b/.test(phrase)) return 'other';
  const total = previewTotal !== undefined && words.some((w) => Number(w) === previewTotal);
  let yes = /\b(go ahead|place (it|the order|my order|order)|order (it|kardo|karo)|kardo)\b|(^| )करो( |$)/.test(phrase);
  if (!yes && /\bthank/.test(phrase) && !words.some((w) => YES.has(w) && !WEAK.has(w))) return 'other';
  for (const w of words) {
    if (YES.has(w)) yes = true;
    else if (!FILLER.has(w) && !(total && (Number(w) === previewTotal || ABOUT_TOTAL.has(w)))) return 'other';
  }
  return yes ? 'yes' : 'other';
}
