// Did he ask for Ed's nudes? Ed (2.1.347): send them the moment he does.
// This one SENDS, so it is strict: a "don't", an offer of his own, or a bare
// "pics?" / "face pic?" is not a yes. Doubt means no. Same rules as
// peach-dollar peach/src/peach-nude-ask-core.js: change both together.
const PHOTO = '(?:pics?|pix|pictures?|photos?|vids?|videos?|fotos?)';
const NUDE = '(?:nudes?|noods?|nudez|desnudos?|packs?)';
const PART = '(?:dick|cock|penis|ass|butt|booty|hole|bussy|verga|pinga|polla|culo)';
const THING = `(?:${NUDE}|${PART}(?:\\s+${PHOTO})?|(?:naked|dirty|nude|x|xxx|nsfw)\\s+${PHOTO}|(?:u|you)\\s+naked)`;
const FILL = "(?:\\s+(?:me|us|some|sum|more|any|other|a|the|those|them|that|this|ur|your|ya|yours|few|couple|of|hot|sexy|good|mas|tus?|unas?|unos?|algunas?|el|la|las|los|rn|now|and|face|body))*";
const END = "(?![a-z0-9'])";
const ASKS = [
  // "nudes?", "more nudes", "got nudes", "nudes pls", "dick pic?"
  new RegExp(`^(?:(?:hey|yo|hi|so|and|lol|ok|any|more|got|u got|you got|u have|you have|do (?:u|you) have|have|tienes|tenes|y)\\s+)*(?:(?:any|more|ur|your)\\s+)*(?:${NUDE}|${PART}\\s+${PHOTO}|(?:naked|dirty|nude|x|xxx|nsfw)\\s+${PHOTO})(?:\\s+(?:pls|plz|please|bro|babe|man|too|lol|rn))*$`),
  // "trade nudes ?", "wanna trade?", "swap pics"
  new RegExp(`\\b(?:trade|trading|swap|exchange|intercambiamos|cambiamos)${FILL}\\s+(?:${THING}|${PHOTO})${END}`),
  /^(?:(?:hey|yo|hi|so|lol|u|you|wanna|want to|down to|u down to|you down to|do (?:u|you) wanna|let'?s)\s+)*(?:trade|swap)(?:\s+(?:rn|now|first|lol|bro|babe))*$/,
  // "send nudes", "show me that ass", "can u send a dick pic", "manda nudes"
  new RegExp(`\\b(?:send|show|shoot|drop|share|manda|mandame|envia|enviame|pasa|pasame|muestra|muestrame)${FILL}\\s+${THING}${END}`),
  // "give me nudes". "give me that dick" is about sex, not a photo.
  new RegExp(`\\b(?:gimme|give)${FILL}\\s+(?:${NUDE}|${PART}\\s+${PHOTO})${END}`),
  // "can i see ur dick", "lemme see that hole", "wanna see u naked"
  new RegExp(`\\b(?:can i|could i|may i|lemme|let me|let'?s|i wanna|wanna|i want to|want to|love to|like to|quiero|puedo|dejame)\\s+(?:see|ver)${FILL}\\s+${THING}${END}`),
];
// Any of these near the ask kills it.
const NO = new RegExp(`\\b(?:no|not|don'?t|dont|do not|never|stop|without|won'?t|can'?t|cant|hate|quit|unsolicited|isn'?t|aren'?t|if|when|before|after|until|unless|instead|later|sin|nunca|jamas)\\b`);
// His own, or him doing the sending: "wanna see my dick?", "i'll send nudes", "want me to send nudes".
const HIS = new RegExp(`\\b(?:my|mine|mi|mis)\\b|\\b(?:i|ill|i'll|i'm|im|ima|i can|can i|should i|could i|let me|lemme|me to|i could|i'?ve)\\s+(?:gonna\\s+|to\\s+|just\\s+|can\\s+|will\\s+|already\\s+|usually\\s+|only\\s+)*(?:send|sent|show|share|drop|shoot|trade|swap|give|got|have)\\b`);

function clean(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019]/g, "'");
}
function asksOne(text: string): boolean {
  const raw = clean(text);
  if (!raw.trim() || raw.length > 300) return false;
  return raw.split(/[.!?;\n]+/).some(part => {
    const t = part.replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
    return !!t && !NO.test(t) && !HIS.test(t) && ASKS.some(re => re.test(t));
  });
}
// A refusal anywhere in the same burst wins: "send nudes" then "nvm dont".
const TAKE_BACK = new RegExp(`\\b(?:nvm|never ?mind|jk|just kidding|wrong (?:person|chat)|stop)\\b|\\b(?:no|don'?t|dont|do not|without|not)\\b[^.!?\\n]{0,30}\\b(?:${NUDE}|${PHOTO}|${PART}|send|show)\\b`);

// texts: what he sent since Ed last wrote, oldest first. The index of the
// newest message that asks, or -1.
export function askIndex(list: readonly string[]): number {
  if (list.some(t => TAKE_BACK.test(clean(t)))) return -1;
  for (let i = list.length - 1; i >= 0; i--) if (asksOne(list[i] ?? '')) return i;
  return -1;
}

// Same age guard as peach-dollar peach/src/peach-ed-facts-core.js minorTalk: he says he is under 18, or brings one up.
const NOT_AGE = "(?!\\s*(?:min|mi\\b|mile|m\\b|in\\b|inch|ft|cm|k\\b|am\\b|pm\\b|%|\"|'|:|\\/))";
const UNDER = new RegExp(`\\b(?:i'?m|i am|u|you|you'?re|ur|are you|r u)\\s+(?:only |like )?1[0-7]\\b${NOT_AGE}|\\b1[0-7]\\s*(?:yo|y\\/o|(?:yrs?|years?) old)\\b|\\bunder ?age\\b|\\b(?:a minor|minors)\\b|\\bunder (?:18|eighteen)\\b`);
/** messages oldest first. */
export function minorTalk(messages: readonly { mine: boolean; text: string }[]): boolean {
  let eighteen = false;
  for (const { mine, text } of messages) {
    const t = clean(text).replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (!mine) {
      if (UNDER.test(t)) return true;
      if (eighteen && /\byounger\b/.test(t) && !/\bolder\b/.test(t)) return true;
    }
    if (/\b(?:18|eighteen)\b/.test(t)) eighteen = true;
  }
  return false;
}
