// Text that goes to an AI app or comes from one. Characters nobody can see are taken out both
// ways: they can carry instructions the user never reads (tag characters, zero width, text that
// runs backwards), and a lone half of a surrogate pair cannot be saved.
const { utf8Length } = require("../model/photos");

const UNSEEN = new RegExp(
  "[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5" +
  "\\u180b-\\u180f\\u200b\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0d\\ufeff\\uffa0\\ufff0-\\ufffb]", "g");
const UNSEEN_PAIR = /^(?:[\udb40-\udb43]|\ud82f[\udca0-\udca3]|\ud834[\udd73-\udd7a])/;
// Emoji variation marks and joiners belong to some scripts and emoji: after a character one mark
// and, before the next one, one joiner may stay; anything more carries nothing a reader sees.
const MARKS = /[\u200c\u200d\ufe0e\ufe0f]+/g;
const space = (c) => c === undefined || /\s/.test(c);
function marks(run, at, whole) {
  if (space(whole[at - 1])) return "";
  const joiner = space(whole[at + run.length]) ? "" : /[\u200c\u200d]/.exec(run)?.[0] ?? "";
  return (/^[\ufe0e\ufe0f]/.exec(run)?.[0] ?? "") + joiner;
}

function clean(value) {
  return String(value ?? "")
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    // Pairs stay, except the ones never drawn: the tags and variation marks of U+E0000 to U+E0FFF,
    // shorthand and music marks (U+1BCA0 to U+1BCA3, U+1D173 to U+1D17A). Halves go.
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (c) => (c.length === 2 && !UNSEEN_PAIR.test(c) ? c : ""))
    .replace(UNSEEN, "")
    .replace(MARKS, marks);
}
// A title or a name: one line, single spaces.
const oneLine = (value) => clean(value).replace(/\s+/g, " ").trim();
// A memo keeps its lines; one of only spaces is empty, as the app saves it.
const lines = (value) => { const text = clean(value); return text.trim() ? text : ""; };
// At most `max` characters, never half an emoji.
function cut(text, max) {
  if (text.length <= max) return text;
  const end = /[\ud800-\udbff]/.test(text[max - 2]) ? max - 2 : max - 1;
  return text.slice(0, end) + "…";
}
// For comparing: upper and lower case, and Korean typed on a Mac (split jamo), are the same.
const fold = (value) => clean(value).normalize("NFC").toLowerCase();

module.exports = { oneLine, lines, cut, fold, utf8Length };
