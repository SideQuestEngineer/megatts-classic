// text.js — cleaning, title/chapter detection, chunking (shared, testable, no DOM)
// Cleaning goal: nothing reaches the voice that it would spell out or stumble on —
// no brackets, backslashes, Markdown/HTML/LaTeX markup, URLs, citations, or symbol clutter.
const TAG_WORDS = /^(note|editor|editors|music|applause|laughter|laughs|cheering|silence|pause|inaudible|crosstalk|sound|audio|video|image|figure|fig|table|source|warning|caution|tip|info|important|update|breaking|advertisement|sponsored)\b/i;
export function cleanText(raw, opts = {}) {
  const dropTags = opts.dropBracketTags !== false;
  let t = String(raw || "").replace(/\r\n?/g, "\n");
  // Invisible / control characters (keep \n and \t-turned-space)
  t = t.replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, " ").replace(/\t/g, " ");
  // HTML: drop script/style/comments, then all tags (inner text stays)
  t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>\n]{1,200}>/g, " ");
  // Common HTML entities
  t = t.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, " and ").replace(/&lt;/gi, " ").replace(/&gt;/gi, " ").replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'").replace(/&#(\d+);/g, (m, n) => { const c = +n; return c >= 32 && c < 127 ? String.fromCharCode(c) : " "; }).replace(/&[a-z]+;/gi, " ");
  // URLs and email addresses are never worth hearing read aloud
  t = t.replace(/\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi, " ").replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, " ");
  // LaTeX: \text{...} / \mathrm{...} -> inner text; common commands -> words; drop other commands' backslash
  t = t.replace(/\$\$([\s\S]*?)\$\$/g, "$1").replace(/\\\[([\s\S]*?)\\\]/g, "$1").replace(/\\\(([\s\S]*?)\\\)/g, "$1");
  t = t.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|textit|emph)\{([^{}]*)\}/g, "$1");
  t = t.replace(/\\longrightarrow/g, " leads to ").replace(/\\rightarrow/g, " leads to ").replace(/\\times/g, " by ").replace(/\\%/g, "%").replace(/\\&/g, " and ");
  t = t.replace(/\\[a-zA-Z]+/g, " ");
  t = t.replace(/\$([^$]+)\$/g, "$1");
  t = t.replace(/\\[()[\]]/g, " ");
  // Markdown code fences: drop the fence lines, keep the code as plain lines
  t = t.replace(/^[ \t]*```[^\n]*$/gm, "").replace(/^[ \t]*~~~[^\n]*$/gm, "");
  // Markdown images -> their alt text; links -> their text; reference links -> their text
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
  // Footnote references and citation brackets like [1], [3-5], [p. 12]
  t = t.replace(/\[\^[^\]]*\]/g, "").replace(/\[\d+(?:\s*[-,;]\s*\d+)*\]/g, "").replace(/\[p{1,2}\.\s*[\d-]+\]/gi, "");
  // Markdown tables: separator rows out, cell pipes become commas
  t = t.replace(/^[ \t]*\|?[\s:|-]+\|[\s:|-]*$/gm, "").replace(/\|/g, ", ");
  // Heading markers, blockquote markers, horizontal rules, list bullets
  t = t.replace(/^#{1,6}[ \t]+/gm, "").replace(/^>[ \t]?/gm, "").replace(/^[ \t]*([-*_=~])\1{2,}[ \t]*$/gm, "");
  t = t.replace(/^([ \t]*)[-*+•][ \t]+/gm, "$1");
  // Emphasis / strikethrough / inline code markers
  t = t.replace(/(\*\*|__)(.*?)\1/g, "$2").replace(/(\*|_)(.*?)\1/g, "$2").replace(/~~(.*?)~~/g, "$1").replace(/`([^`]+)`/g, "$1");
  // Bracketed tags and asides: [NOTE], [Music], [sic], short editorial brackets — drop tag + content
  if (dropTags) {
    t = t.replace(/\[([^\]\n]{1,50})\]/g, (m, inner) => {
      const s = inner.trim();
      if (/^[A-Z0-9][A-Z0-9 /&.,:'-]*$/.test(s)) return " ";            // ALL-CAPS tags: [NOTE], [BREAKING NEWS]
      if (TAG_WORDS.test(s)) return " ";                                  // [Music playing], [Editor's note]…
      if (!/\s/.test(s)) return " ";                                      // single-token brackets: [sic], [1], [x]
      if (s.length <= 24 && !/[.!?]$/.test(s)) return " ";                // short asides
      return inner;                                                       // real sentence in brackets: keep words, brackets go below
    });
    // Parenthetical stage directions: (applause), (laughter), (music) — drop; other parentheses keep their words
    t = t.replace(/\(([^()\n]{1,30})\)/g, (m, inner) => TAG_WORDS.test(inner.trim()) || /^(applause|laughter|cheers|music|silence|pause|inaudible)$/i.test(inner.trim()) ? " " : inner);
  }
  // Every remaining bracket / brace / angle character goes; the words inside stay
  t = t.replace(/[\[\]{}<>]/g, " ");
  t = t.replace(/[()]/g, " ");
  // Symbol clutter the voice would spell out or trip on
  t = t.replace(/&/g, " and ").replace(/%/g, " percent").replace(/\s\+\s/g, " and ");
  t = t.replace(/^[ \t]*,[ \t]*/gm, "").replace(/,[ \t]*,/g, ",");
  t = t.replace(/[•▪◦·∙→←↑↓⇒⇐★☆●○◆◇■□†‡§¶©®™^~`#*_\\\/|=+]/g, " ");
  t = t.replace(/…|\.\.\.+/g, ". ");
  t = t.replace(/["“”]/g, '"').replace(/['‘’]/g, "'").replace(/[–—]/g, ", ").replace(/[""]/g, '"');
  // Emoji and pictographs
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, " ");
  // PDF / copy artifacts: standalone page numbers and "Page N of M" lines
  t = t.replace(/^[ \t]*page \d+( of \d+)?[ \t]*$/gim, "").replace(/^[ \t]*\d{1,4}[ \t]*$/gm, "");
  // Punctuation pile-ups and spacing
  t = t.replace(/!{2,}/g, "!").replace(/\?{2,}/g, "?").replace(/,{2,}/g, ",").replace(/[ \t]+([.,!?;:'"])/g, "$1");
  t = t.replace(/[ \t]+/g, " ");
  t = t.replace(/\n{3,}/g, "\n\n");
  return t.trim();
}
export function detectTitle(text) {
  const lines = String(text).split("\n").map(s => s.trim()).filter(Boolean);
  for (const l of lines.slice(0, 6)) {
    const h = l.replace(/^#+\s*/, "");
    if (h.length >= 8 && h.length <= 140) return h;
  }
  return "Untitled reading";
}
const HEADING_RE = /^(?:#+\s+)?((?:\d{1,2}[.)]\s+)?[A-Z][^\n.!?]{7,90})$/;
export function isHeading(line, prevBlank) {
  const l = line.trim();
  if (/^#{1,6}\s+/.test(l)) return true;
  if (/^\d{1,2}[.)]\s+[A-Z]/.test(l) && l.length <= 110) return true; // numbered chapter headings, incl. "...Premise: What is…?"
  if (!prevBlank) return false;
  if (l.length > 95 || /[.!?,;:]$/.test(l)) return false;
  return HEADING_RE.test(l);
}
// Split into chapters [{title, chunks:[string]}]; chunks <= maxChars (280 en, 110 ko/ja)
export function chunkDocument(raw, lang = "en", opts = {}) {
  const max = (lang === "ko" || lang === "ja") ? 110 : 280;
  const cleaned = cleanText(raw, opts);
  const chapters = [];
  let cur = { title: detectTitle(cleaned), chunks: [] };
  chapters.push(cur);
  let buf = "";
  const flush = () => { if (buf.trim()) { cur.chunks.push(buf.trim()); buf = ""; } };
  const pushLong = (s) => {
    // split a long sentence block on sentence, then clause, then word boundaries
    let rest = s.trim();
    while (rest.length > max) {
      let cut = -1;
      const slice = rest.slice(0, max + 1);
      for (const pat of [/[.!?]\s/g, /[;:]\s/g, /,\s/g, /\s/g]) {
        let m, last = -1; const re = new RegExp(pat.source, "g");
        while ((m = re.exec(slice))) last = m.index + 1;
        if (last > max * 0.4) { cut = last; break; }
      }
      if (cut < 0) cut = max;
      cur.chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) { if ((buf + " " + rest).length <= max) buf = buf ? buf + " " + rest : rest; else { flush(); buf = rest; } }
  };
  const lines = cleaned.split("\n");
  let prevBlank = true;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { prevBlank = true; flush(); continue; }
    if (isHeading(line, prevBlank) && chapters.length + cur.chunks.length > 0) {
      flush();
      cur = { title: line.replace(/^#+\s*/, ""), chunks: [] };
      chapters.push(cur);
      cur.chunks.push(cur.title); // headings are spoken
      prevBlank = false; continue;
    }
    // sentence-split the paragraph line
    const sentences = line.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [line];
    for (const s of sentences) { if (s.trim()) pushLong(s); }
    prevBlank = false;
  }
  flush();
  return chapters.filter(c => c.chunks.length);
}
export function estimateMinutes(chars, speed = 1.1) { return chars / (880 * speed); }
