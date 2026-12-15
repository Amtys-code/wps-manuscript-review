const htmlTags = new Set('p div span section h1 h2 h3 h4 h5 h6 strong b em i s del u mark blockquote ul ol li pre code table thead tbody tfoot tr th td br hr a sub sup details summary figure figcaption'.split(' '));
const mathTags = new Set('math mrow mi mn mo mtext mspace mfrac msqrt mroot msup msub msubsup munder mover munderover mtable mtr mtd menclose mpadded mphantom mstyle mmultiscripts mprescripts none semantics annotation'.split(' '));
const mathAttributes = new Set('display mathvariant stretchy fence separator accent accentunder largeop movablelimits bevelled columnalign rowalign columnspacing rowspacing linethickness notation width height depth lspace encoding'.split(' '));

export function safeLink(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}

// Only semantic nodes cross the boundary. Raw HTML, styles, scripts, frames and
// executable attributes are never returned to the sidebar.
export function checkedRichContent(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.nodes)) return null;
  let count = 0, chars = 0;
  function budget(text) { chars += text.length; if (chars > 220_000) throw new Error('rich size'); return text; }
  function node(input, depth, inMath = false) {
    if (++count > 6000 || depth > 40 || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error('rich node');
    if (Object.hasOwn(input, 'text')) { if (typeof input.text !== 'string') throw new Error('rich text'); return { text: budget(input.text) }; }
    const tag = input.tag;
    if (typeof tag !== 'string' || !(htmlTags.has(tag) || mathTags.has(tag)) || inMath && !mathTags.has(tag) || !inMath && tag !== 'math' && mathTags.has(tag) || !Array.isArray(input.children)) throw new Error('rich tag');
    const output = { tag, children: input.children.map(child => node(child, depth + 1, inMath || tag === 'math')) };
    const attrs = {}, source = input.attrs && typeof input.attrs === 'object' ? input.attrs : {};
    if (tag === 'a') {
      const href = typeof source.href === 'string' && source.href.length <= 4000 ? safeLink(source.href) : null;
      if (href) attrs.href = budget(href);
      if (typeof source.title === 'string') attrs.title = budget(source.title.slice(0, 1200));
    }
    for (const key of tag === 'ol' ? ['start'] : tag === 'li' ? ['value'] : ['th','td'].includes(tag) ? ['colspan','rowspan'] : []) {
      const number = Number(source[key]); if (source[key] !== undefined && Number.isInteger(number) && Math.abs(number) <= 100_000 && (!/span$/.test(key) || number > 0 && number <= 1000)) attrs[key] = number;
    }
    if (['th','td'].includes(tag) && ['left','center','right'].includes(source.align)) attrs.align = source.align;
    if (tag === 'code' && typeof source.language === 'string' && /^[\w.+#-]{1,40}$/.test(source.language)) attrs.language = source.language;
    if (mathTags.has(tag)) for (const [key, text] of Object.entries(source)) {
      if (mathAttributes.has(key) && typeof text === 'string' && text.length <= 120 && /^[A-Za-z0-9 .,+%\-/]*$/.test(text)) attrs[key] = budget(text);
    }
    if (Object.keys(attrs).length) output.attrs = attrs;
    if (tag === 'section' && input.variant === 'writing' || tag === 'a' && input.variant === 'citation' || tag === 'p' && input.variant === 'unsupported') output.variant = input.variant;
    return output;
  }
  try { const nodes = value.nodes.map(child => node(child, 0)); return nodes.length ? { version: 1, nodes } : null; }
  catch { return null; } // A damaged format must not discard the plain-text answer.
}
