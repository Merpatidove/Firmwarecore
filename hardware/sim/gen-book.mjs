// gen-book.mjs - build MULTILANG.RSVP: German + Russian + Chinese + Arabic
// sections. One WORD per line (companion MAX_WORDS=1 convention): RSVP shows
// one word per frame; CJK/Arabic words are short phrases (no spaces in those
// scripts, so phrases of 2-4 glyphs act as "words").
import fs from 'node:fs';

const de = 'Die Geschichte von Emil Sinclairs Jugend. Alles darf erzählt werden, wenn es etwas ist. müsste Über Rückkehr gehören.';
const ru = 'Всё течёт. Всё приходит и уходит. Мы встретились в тени старого сада. Прошлое ещё не умерло. Оно живёт в нас.';
const zh = '岁月流逝。一切都过去了，一切继续存在。我们在旧花园的树荫下相遇。过去没有死去，它活在我们心中。';
const ar = 'كل شيء جارٍ. كل شيء يمضي ويعود. التقينا في ظلال الحديقة القديمة. الماضي لم يمت بعد. إنه يعيش فينا.';

// split into "words": de/ru by spaces; zh/ar into small phrases (4 chars)
function words(text, script) {
  if (script === 'zh') {
    const out = [];
    for (const sent of text.split('。').filter(Boolean)) {
      for (let i = 0; i < sent.length; i += 4) out.push(sent.slice(i, i + 4));
    }
    return out;
  }
  if (script === 'ar') {
    const out = [];
    for (const w of text.split(' ').filter(Boolean)) out.push(w);
    return out;
  }
  return text.split(' ').filter(Boolean);
}

const sections = [
  ['Deutsch', words(de, 'de')],
  ['Русский', words(ru, 'ru')],
  ['中文', words(zh, 'zh')],
  ['العربية', words(ar, 'ar')],
];

const hdr = ['\x01T 0'];
let body = '';
let off = 0;
for (const [title, ws] of sections) {
  hdr.push(`\x01S ${off}\t${title}`);
  body += ws.join('\n') + '\n';
  off += Buffer.byteLength(ws.join('\n') + '\n', 'utf8');
}
hdr.push('\x01E');
fs.writeFileSync('C:/Users/ThinkPad/Downloads/multilang.rsvp',
  hdr.join('\n') + '\n' + body, 'utf8');
console.log('sections:', sections.map(s => `${s[0]}=${s[1].length}w`).join(', '));
console.log('bytes:', fs.statSync('C:/Users/ThinkPad/Downloads/multilang.rsvp').size);
