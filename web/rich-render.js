(function () {
  'use strict';
  var htmlTags = new Set('p div span section h1 h2 h3 h4 h5 h6 strong b em i s del u mark blockquote ul ol li pre code table thead tbody tfoot tr th td br hr a sub sup details summary figure figcaption'.split(' '));
  var mathTags = new Set('math mrow mi mn mo mtext mspace mfrac msqrt mroot msup msub msubsup munder mover munderover mtable mtr mtd menclose mpadded mphantom mstyle mmultiscripts mprescripts none semantics annotation'.split(' '));
  var mathAttributes = new Set('display mathvariant stretchy fence separator accent accentunder largeop movablelimits bevelled columnalign rowalign columnspacing rowspacing linethickness notation width height depth lspace encoding'.split(' '));
  var previous = new WeakMap();
  function render(container, text, rich) {
    var signature;
    try { signature = JSON.stringify([text, rich || null]); } catch (_) { rich = null; signature = text; }
    var prior=previous.get(container);if(prior?.signature===signature)return;
    var doc = container.ownerDocument, count = 0, chars = 0;
    function budget(value) { chars += value.length; if (chars > 220000) throw new Error('rich size'); return value; }
    function build(node, depth, inMath) {
      if (++count > 6000 || depth > 40 || !node || typeof node !== 'object') throw new Error('rich node');
      if (Object.prototype.hasOwnProperty.call(node, 'text')) { if (typeof node.text !== 'string') throw new Error('rich text'); return doc.createTextNode(budget(node.text)); }
      var tag = node.tag, math = inMath || tag === 'math';
      if (!(htmlTags.has(tag) || mathTags.has(tag)) || inMath && !mathTags.has(tag) || !inMath && tag !== 'math' && mathTags.has(tag) || !Array.isArray(node.children)) throw new Error('rich tag');
      var element = math ? doc.createElementNS('http://www.w3.org/1998/Math/MathML', tag) : doc.createElement(tag);
      var attrs = node.attrs || {};
      if (tag === 'a') {
        try { var url = new URL(attrs.href); if (/^https?:$/.test(url.protocol) && !url.username && !url.password && url.href.length <= 4000) { element.href = budget(url.href); element.target = '_blank'; element.rel = 'noopener noreferrer'; } } catch (_) {}
        if (typeof attrs.title === 'string') element.title = budget(attrs.title.slice(0,1200));
      }
      (tag === 'ol' ? ['start'] : tag === 'li' ? ['value'] : /^(th|td)$/.test(tag) ? ['colspan','rowspan'] : []).forEach(function (key) {
        var number = Number(attrs[key]); if (attrs[key] !== undefined && Number.isInteger(number) && Math.abs(number) <= 100000 && (!/span$/.test(key) || number > 0 && number <= 1000)) element.setAttribute(key, String(number));
      });
      if (/^(th|td)$/.test(tag) && /^(left|center|right)$/.test(attrs.align)) element.setAttribute('align', attrs.align);
      if (tag === 'code' && typeof attrs.language === 'string' && /^[\w.+#-]{1,40}$/.test(attrs.language)) element.setAttribute('data-language', attrs.language);
      if (math) Object.keys(attrs).forEach(function (key) { var value = attrs[key]; if (mathAttributes.has(key) && typeof value === 'string' && value.length <= 120 && /^[A-Za-z0-9 .,+%\-/]*$/.test(value)) element.setAttribute(key, budget(value)); });
      if (tag === 'section' && node.variant === 'writing') element.className = 'rich-writing-block' + (node.children.every(function (child) { return typeof child.text === 'string'; }) ? ' rich-writing-plain' : '');
      if (tag === 'a' && node.variant === 'citation') element.className = 'rich-citation';
      if (tag === 'p' && node.variant === 'unsupported') element.className = 'rich-unsupported';
      node.children.forEach(function (child) { element.appendChild(build(child, depth + 1, math)); });
      if (tag === 'table') { var scroll = doc.createElement('div'); scroll.className = 'rich-table-scroll'; scroll.setAttribute('role','region'); scroll.setAttribute('aria-label','表格，可横向滚动'); scroll.tabIndex = 0; scroll.appendChild(element); return scroll; }
      if (tag === 'pre') { var code = element.querySelector('code[data-language]'); if (code) { var wrap = doc.createElement('div'), label = doc.createElement('div'); wrap.className = 'rich-code-block'; label.className = 'rich-code-label'; label.textContent = code.getAttribute('data-language'); wrap.append(label, element); return wrap; } }
      return element;
    }
    try {
      if (!rich || rich.version !== 1 || !Array.isArray(rich.nodes) || !rich.nodes.length) throw new Error('plain');
      var nodes=rich.nodes;
      while(nodes.length===1&&nodes[0].tag==='div'&&!nodes[0].attrs&&!nodes[0].variant&&nodes[0].children?.length)nodes=nodes[0].children;
      var keys=nodes.map(function(node){return JSON.stringify(node);}),old=prior?.keys||[],start=0,end=0;
      if(prior?.keys&&container.childNodes.length===old.length){while(start<keys.length&&start<old.length&&keys[start]===old[start])start++;while(end<keys.length-start&&end<old.length-start&&keys[keys.length-1-end]===old[old.length-1-end])end++;}
      else {container.textContent='';old=[];}
      // Build changed blocks before touching the live DOM. Preserve unchanged paragraphs.
      var fragment=doc.createDocumentFragment();nodes.slice(start,keys.length-end).forEach(function(node){fragment.appendChild(build(node,0,false));});
      for(var index=old.length-end-1;index>=start;index--)container.childNodes[index].remove();
      container.insertBefore(fragment,container.childNodes[start]||null);container.classList.add('rich-reply');
      previous.set(container,{signature:signature,keys:keys});
    } catch (_) { container.textContent = text; container.classList.remove('rich-reply');previous.set(container,{signature:signature}); }
  }
  window.ManuscriptRichRender = { render: render };
})();
