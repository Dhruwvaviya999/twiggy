export type Consent = 'yes' | 'no' | 'other';

const YES = new Set(('yes y yeah yep yup yess sure ok okay okey k confirm confirmed proceed approved done absolutely definitely correct '
  + 'haan han haa ha haanji hanji hanjee ji bilkul thik theek thek sahi pakka हाँ हां हा जी ठीक बिल्कुल 👍 ✅').split(' '));
/** Words that may surround a yes without changing its meaning. Anything else makes the message "other". */
const FILLER = new Set(('please pls plz thanks thank you go ahead and place order it the this that my do confirm now for me looks look good great perfect fine is all right alright '
  + 'i am im sounds to with of amount total rs inr rupees kar karo kardo krdo kr do de dijiye dijiyega dena hai h bhai yaar order book mangwa mangao lagao bhej bhejo lo ab है कर दो करो दीजिए ऑर्डर').split(' '));
const NO = /(?:^|\s)(no|nope|nah|not|don'?t|dont|never|stop|wait|cancel|hold|nahi|nahin|nai|mat|ruko|ruk|rehne|band|नहीं|मत|रुको)(?=\s|$)/u;

/**
 * Is this message an explicit yes to the order on screen? Allow-list on purpose: one unexpected word
 * ("yes but make it two", "yes, what's the ETA?") and it is not a yes.
 */
export function classifyConsent(text: string, previewTotal?: number): Consent {
  const raw = text.toLowerCase().normalize('NFC').replace(/[’]/g, "'");
  const words = raw.replace(/(\d),(?=\d)/g, '$1').replace(/₹/g, ' ').replace(/[.!,;:"()*_~-]+/g, ' ').replace(/([👍✅])\p{M}*[\u{1F3FB}-\u{1F3FF}]?/gu, ' $1 ').split(/\s+/).filter(Boolean);
  if (NO.test(` ${words.join(' ')} `)) return 'no';
  if (raw.includes('?') || words.length === 0 || words.length > 12) return 'other';
  let yes = /\b(go ahead|place (it|the order|my order|order)|order (it|kar ?do|karo)|kar ?do|do it)\b/.test(words.join(' '));
  for (const w of words) {
    if (YES.has(w)) yes = true;
    else if (!FILLER.has(w) && !(previewTotal !== undefined && Number(w) === previewTotal)) return 'other';
  }
  return yes ? 'yes' : 'other';
}
