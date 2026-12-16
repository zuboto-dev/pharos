/**
 * Pick mode inside a report ('pharos:pick-*' messages). Its own block inside the bridge script:
 * the page sends 'pharos:pick-start' / 'pharos:pick-end' (only from the parent window, like
 * 'pharos:outline-field'); while on, the pointer is a crosshair and the thing under it gets an
 * outline and a small label with its heading path. The thing is what the pointer is on when it
 * carries words or is drawn (a heading, a paragraph, a list item, a table cell, column or row, a
 * chart, a stat, a button or tab, a picture, code, a quote, a callout, a term, a file chip, a line
 * of text, a card); words inside a sentence count as the sentence, and a bare wrapper falls back to
 * the callout, card or section around it; a row of labelled buttons is a filter bar, a row of file
 * chips a file list, checkbox rows a checklist. ↑ (or Alt + wheel up, or 'pharos:pick-wider' from
 * the page) widens the outline to the box around it, ↓ ('pharos:pick-narrower') steps back; the
 * label's tooltip says so. A click posts 'pharos:picked' with the heading path, the kind, its words
 * as lines (each block on its own line, "Label: a · b" for a group of buttons, "- item" for list
 * items, "[x] " / "[ ] " for checklist rows, hidden words and icon glyphs left out, about 600
 * characters cut where a line ends), one detail (the chart point, the cell, the term's meaning, the
 * file id, the lists a filter bar controls) and its anchor. Escape posts 'pharos:pick-cancel'.
 * Clicks, hovers, arrow keys and Alt + wheel while picking never reach the report or the rest of the
 * bridge (tabs, term pop-ups, file openers, links).
 */
export const PHAROS_PICK_BLOCK = `
  // ---- Pick mode ('pharos:pick-*') ----
  (function pickMode(){
    var picking = false;
    var box = null;
    var tag = null;
    var cursorStyle = null;
    // The block under the pointer, and the steps out from it that the arrow keys walked
    var current = null;
    var lastPoint = null;
    var ladder = [];
    var BLOCK_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'];
    // The report's own hover effects (pop-ups, tooltips drawn by its script) stay quiet while picking
    var HOVER_EVENTS = ['pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave'];
    var HEADINGS = 'h1,h2,h3,h4,h5,h6';
    function flat(s, max){
      var t = String(s || '').replace(/\\s+/g, ' ').trim();
      return t.length > max ? t.slice(0, max) : t;
    }
    function isOwn(el){
      return el === box || el === tag || (box && box.contains && box.contains(el)) || (tag && tag.contains && tag.contains(el));
    }
    var STRUCTURE = 'section,article,[data-section],main';
    var PHRASING = /^(a|span|b|strong|em|i|u|s|small|mark|sup|sub|code|kbd|abbr|cite|q|time|dfn|var|samp|label|data|del|ins|font|bdi|bdo)$/;
    var STAT_CLASS = /(^|\\s)[\\w-]*(kpi|stat|metric)(-?(card|tile|box|item|cell))?(\\s|$)/i;
    var STAT_STRIP = /(^|\\s)[\\w-]*(kpis|stats|metrics|kpi-row|kpi-strip|kpi-grid|stat-strip|stat-row|stat-grid|stats-row|stats-grid)(\\s|$)/i;
    var CALLOUT_CLASS = /(^|\\s)[\\w-]*(callout|sidenote|side-note|admonition|aside|alert|notice|warning|note)(\\s|$)/i;
    var NUMBERISH = /^[^A-Za-z0-9]{0,3}\\d[\\d.,:%\\/\\s\\u00d7x+\\u2013\\u2192-]*[A-Za-z%\\u00d7+]{0,6}$/;
    function cls(el){ return String((el && el.getAttribute && el.getAttribute('class')) || ''); }
    function tagOf(el){ return String(el.tagName || '').toLowerCase(); }
    function ownText(el){
      var kids = el.childNodes || [];
      for (var i = 0; i < kids.length; i++) if (kids[i].nodeType === 3 && flat(kids[i].textContent, 1)) return true;
      return false;
    }
    function displayOf(el){
      try { return String(window.getComputedStyle(el).display || ''); } catch (e) { return ''; }
    }
    // Words inside a sentence (a link, bold words, a footnote mark) belong to the line around them
    function isInline(el){
      if (!PHRASING.test(tagOf(el))) return false;
      var d = displayOf(el);
      return !d || d === 'inline' || d === 'contents';
    }
    // A box the reader sees as one thing: a border, a fill or a shadow of its own
    function isBox(el){
      try {
        var cs = window.getComputedStyle(el);
        var bg = String(cs.backgroundColor || '');
        var filled = bg && bg !== 'transparent' && !/rgba\\([^)]*,\\s*0\\)$/.test(bg);
        var bordered = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && parseFloat(cs.borderBottomWidth) > 0;
        var shadow = cs.boxShadow && cs.boxShadow !== 'none';
        return !!(filled || bordered || shadow);
      } catch (e) { return false; }
    }
    function isCallout(el){
      if (!el || !el.matches) return false;
      if (el.matches('aside,[role=note],[role=alert],[role=status]')) return true;
      return CALLOUT_CLASS.test(cls(el)) && !isInline(el);
    }
    function isStructure(el){ return !!(el && el.matches && el.matches(STRUCTURE)); }
    // A number with its label: .kpi > .v + .l, a cell of a .kpis strip, or a small card of two to four
    // short lines where one is a number
    function looksLikeStat(n){
      var kids = n.children || [];
      if (kids.length < 2 || kids.length > 4 || ownText(n)) return false;
      var total = flat(n.textContent, 400);
      if (!total || total.length > 200) return false;
      var number = false;
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].children && kids[i].children.length > 1) return false;
        var t = flat(kids[i].textContent, 60);
        if (t && t.length <= 16 && NUMBERISH.test(t)) number = true;
      }
      return number && !!n.parentElement && n.parentElement.children.length >= 2;
    }
    function statAround(el){
      var n = el;
      for (var depth = 0; n && depth < 4; depth++, n = n.parentElement) {
        if (n === document.body || isStructure(n) || n.matches('table,ul,ol,li,p,figure,svg,h1,h2,h3,h4,h5,h6')) return null;
        if (STAT_CLASS.test(cls(n))) return n;
        if (n.parentElement && STAT_STRIP.test(cls(n.parentElement))) return n;
        if (looksLikeStat(n)) return n;
        // A big number set apart from the words that follow it: <div><b>0</b> reports use …</div>
        var own = flat(n.textContent, 60);
        var up = n.parentElement;
        if (n !== el || !up || n.children.length || own.length > 16 || !NUMBERISH.test(own)) continue;
        if (up !== document.body && !isStructure(up) && ownText(up) && flat(up.textContent, 400).length <= 200 && displayOf(n) !== 'inline') return up;
      }
      return null;
    }
    function topSvg(el){
      var svg = el.closest('svg');
      if (!svg) return null;
      while (svg.parentElement && svg.parentElement.closest && svg.parentElement.closest('svg')) svg = svg.parentElement.closest('svg');
      return svg;
    }
    // A small drawing with no words of its own (an icon, a dot) is part of what is around it
    function isIcon(svg){
      if (svg.closest('a,button,[role=button],summary,label')) return true;
      var r = svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
      return !!(r && r.width > 0 && r.height > 0 && r.width <= 32 && r.height <= 32 && !svg.querySelector('text'));
    }
    // The drawings in a figure, not counting the small ones inside them
    function chartsIn(fig){
      var all = fig.querySelectorAll('svg,canvas');
      var n = 0;
      for (var i = 0; i < all.length; i++) if (!(all[i].parentElement && all[i].parentElement.closest('svg'))) n++;
      return n;
    }
    // ---- Readable excerpts: one line per block, "Label: a · b" groups, [x] / [ ] checklist rows ----
    var SKIP_TAGS = /^(script|style|template|noscript|svg|canvas|use|title|iframe|object|meta|link|head)$/;
    var LETTER = /[0-9A-Za-zª-ʯͰ-῿Ⰰ-ⷿ぀-퟿]/;
    // Icon-font letters, emoji and lone drawn glyphs (a dot, a box, a tick) say nothing in words
    var ICON_CHARS = /[-️‍]|[\\ud800-\\udbff][\\udc00-\\udfff]/g;
    var ICON_TOKEN = /(^|\\s)[•⌀-⏿■-➿⬀-⯿]+(?=\\s|$)/g;
    var EXCERPT_MAX = 600;
    var VALUE_SEL = 'button,a[href],option,[role=button],[role=tab],[role=option],[role=radio],[role=switch],[role=menuitemradio],[data-file-id]';
    var CHIP_CLASS = /(^|\\s)[\\w-]*(chip|pill|tag|badge|token|toggle)(\\s|$)/i;
    function isHidden(el){
      if (!el || el.nodeType !== 1) return false;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      if (/(^|;)\\s*(display\\s*:\\s*none|visibility\\s*:\\s*hidden)/i.test(String(el.getAttribute('style') || ''))) return true;
      try {
        var cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return true;
      } catch (e) {}
      return false;
    }
    function dropGlyphs(s){
      return String(s || '').replace(ICON_CHARS, '').replace(ICON_TOKEN, '$1').replace(/\\s+/g, ' ').trim();
    }
    // The words a reader sees: hidden parts, drawings and icon glyphs left out; a box boundary is a space
    function textOf(el, skipSel){
      var parts = [];
      (function grab(n){
        if (n.nodeType === 3) { parts.push(n.nodeValue || ''); return; }
        if (n.nodeType !== 1 || isOwn(n) || isHidden(n)) return;
        var t = tagOf(n);
        if (SKIP_TAGS.test(t)) return;
        if (n !== el && skipSel && n.matches && n.matches(skipSel)) return;
        if (t === 'br') { parts.push(' '); return; }
        if (t === 'input' || t === 'textarea') {
          var ty = String(n.getAttribute('type') || '').toLowerCase();
          if (ty === 'checkbox' || ty === 'radio' || ty === 'hidden') return;
          var v = flat(n.value, 160);
          if (v) parts.push(' ' + v + ' ');
          return;
        }
        if (t === 'select') {
          var opt = n.options && n.selectedIndex >= 0 ? n.options[n.selectedIndex] : null;
          if (opt) parts.push(' ' + flat(opt.textContent, 120) + ' ');
          return;
        }
        var inl = isInline(n);
        parts.push(inl ? '\\u0001' : ' ');
        var kids = n.childNodes || [];
        for (var i = 0; i < kids.length; i++) grab(kids[i]);
        parts.push(inl ? '\\u0001' : ' ');
      })(el);
      // A number set against a word in its own span ("01" + "Prepare") gets a space; else the join is tight
      return tidyJoin(parts.join(''));
    }
    function tidyJoin(s){
      return dropGlyphs(String(s).replace(/(\\d)\\u0001+(?=[A-Za-z])|([A-Za-z])\\u0001+(?=\\d)/g, '$1$2 ').replace(/\\u0001/g, ''));
    }
    function labelText(el){
      return textOf(el) || flat(el.getAttribute('aria-label'), 120) || flat(el.getAttribute('title'), 120);
    }
    // A row's parts: what sits in separate boxes (a title and its note) stays apart
    function pieces(el){
      var n = el;
      for (var d = 0; d < 8; d++) {
        var kids = [];
        for (var i = 0; i < n.children.length; i++) {
          var c = n.children[i];
          if (tagOf(c) !== 'input' && textOf(c)) kids.push(c);
        }
        if (ownText(n) || !kids.length) return [textOf(n)];
        if (kids.length === 1) { n = kids[0]; continue; }
        var out = [];
        for (var j = 0; j < kids.length; j++) out.push(textOf(kids[j]));
        return out;
      }
      return [textOf(n)];
    }
    function checkboxOf(el){
      var boxes = el.querySelectorAll('input[type=checkbox],[role=checkbox]');
      return boxes.length === 1 ? boxes[0] : null;
    }
    function isChecked(cb){
      return tagOf(cb) === 'input' ? !!cb.checked : cb.getAttribute('aria-checked') === 'true';
    }
    function isCheckItem(el){
      return !!(el && el.matches && el.matches('li,[role=listitem]') && checkboxOf(el) && !el.querySelector('li,[role=listitem]'));
    }
    function checkItemLine(el){
      var cb = checkboxOf(el);
      var words = pieces(el).filter(function(p){ return !!p; }).join(' — ');
      return (cb && isChecked(cb) ? '[x] ' : '[ ] ') + words;
    }
    function isValue(el){
      if (!el.matches) return false;
      if (el.matches(VALUE_SEL) || CHIP_CLASS.test(cls(el))) return true;
      return tagOf(el) === 'label' && !!el.querySelector('input[type=radio],input[type=checkbox]');
    }
    // A label followed by buttons, options or chips: "View: All · Unchecked"; null when it is not one
    function groupLines(el){
      var kids = el.children || [];
      if (kids.length < 2) return null;
      var lines = [];
      var label = '';
      var vals = [];
      var count = 0;
      var files = 0;
      var links = 0;
      var labelled = false;
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (isHidden(c) || SKIP_TAGS.test(tagOf(c))) continue;
        var t = labelText(c);
        if (isValue(c)) {
          if (t) {
            vals.push(t);
            count++;
            if (c.matches('[data-file-id]')) files++;
            if (c.matches('a[href]')) links++;
          }
          continue;
        }
        if (!t) continue;
        if (t.length > 40 || c.querySelector(VALUE_SEL)) return null;
        if (label && !vals.length) return null;
        if (vals.length) lines.push((label ? label + ': ' : '') + vals.join(' · '));
        label = t;
        labelled = true;
        vals = [];
      }
      if (label && !vals.length) return null;
      if (vals.length) lines.push((label ? label + ': ' : '') + vals.join(' · '));
      if (count < 2) return null;
      return { lines: lines, files: files === count, links: links === count, labelled: labelled };
    }
    // A bar of groups: the element itself, or each of its parts, is a label-and-buttons group
    function controlGroup(el){
      if (!el || el.nodeType !== 1 || el === document.body) return null;
      var g = groupLines(el);
      if (g) return g;
      var kids = el.children || [];
      var all = { lines: [], files: true, links: true, labelled: false };
      var n = 0;
      for (var i = 0; i < kids.length; i++) {
        if (isHidden(kids[i]) || !textOf(kids[i])) continue;
        var sub = groupLines(kids[i]);
        if (!sub) return null;
        n++;
        all.lines = all.lines.concat(sub.lines);
        all.files = all.files && sub.files;
        all.links = all.links && sub.links;
        all.labelled = all.labelled || sub.labelled;
      }
      return n >= 2 ? all : null;
    }
    function isStatEl(el){
      if (!el || !el.matches || el.matches('table,ul,ol,li,p,figure,svg,h1,h2,h3,h4,h5,h6')) return false;
      return STAT_CLASS.test(cls(el)) || (!!el.parentElement && STAT_STRIP.test(cls(el.parentElement))) || looksLikeStat(el);
    }
    function statText(el){
      var parts = [];
      var nodes = el.childNodes || [];
      for (var i = 0; i < nodes.length; i++) {
        var t = nodes[i].nodeType === 3 ? dropGlyphs(nodes[i].nodeValue) : (nodes[i].nodeType === 1 ? textOf(nodes[i]) : '');
        if (t) parts.push(t);
      }
      // Pieces in boxes of their own are set apart; a number followed by its words reads as one line
      return parts.length ? parts.join(ownText(el) ? ' ' : ' · ') : textOf(el);
    }
    function tableLines(table){
      var names = columnNames(table);
      var rows = table.querySelectorAll('tr');
      var out = [];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r.closest('table') !== table || isHidden(r)) continue;
        if (names.length && (r.closest('thead') || isHeaderRow(r))) continue;
        if (names.length) { var p = rowPairs(r, names); if (p) out.push(p); continue; }
        var cells = [];
        for (var j = 0; j < r.children.length; j++) { var v = textOf(r.children[j]); if (v) cells.push(v); }
        if (cells.length) out.push(cells.join(' | '));
      }
      return out;
    }
    var LINE_TAGS = /^(h[1-6]|p|dt|dd|figcaption|caption|blockquote|summary|legend|label)$/;
    // The block as lines: headings, paragraphs and rows each on their own line, lists as "- item"
    function excerptLines(root){
      var out = [];
      var total = 0;
      function add(line){
        var lead = /^ */.exec(String(line))[0];
        var t = dropGlyphs(line);
        if (!t || total > EXCERPT_MAX) return;
        t = lead + t;
        out.push(t);
        total += t.length + 1;
      }
      function addIndented(indent, line){
        var t = dropGlyphs(line);
        if (t) add(indent + t);
      }
      function walk(el, indent, top){
        if (total > EXCERPT_MAX || el.nodeType !== 1 || isOwn(el) || isHidden(el)) return;
        var t = tagOf(el);
        if (SKIP_TAGS.test(t)) {
          if ((t === 'svg' || t === 'canvas') && !isIcon(el)) {
            var cn = flat(el.getAttribute('aria-label'), 160);
            if (cn) addIndented(indent, 'Chart: ' + cn);
          }
          return;
        }
        if (t === 'img') { addIndented(indent, flat(el.getAttribute('alt'), 200)); return; }
        if (t === 'pre') {
          var code = String(el.textContent || '').split('\\n');
          for (var c = 0; c < code.length; c++) if (code[c].trim()) add(indent + code[c].trim());
          return;
        }
        if (t === 'table') { var tl = tableLines(el); for (var r = 0; r < tl.length; r++) addIndented(indent, tl[r]); return; }
        if (isCheckItem(el)) { add(indent + checkItemLine(el)); return; }
        if (t === 'li') {
          addIndented(indent, (top ? '' : '- ') + textOf(el, 'ul,ol'));
          for (var k = 0; k < el.children.length; k++) {
            if (el.children[k].matches('ul,ol')) walk(el.children[k], indent + '  ', false);
          }
          return;
        }
        if (LINE_TAGS.test(t)) { addIndented(indent, textOf(el)); return; }
        if (isStatEl(el)) { addIndented(indent, statText(el)); return; }
        var g = controlGroup(el);
        if (g) { for (var q = 0; q < g.lines.length; q++) addIndented(indent, g.lines[q]); return; }
        if (isInline(el)) { addIndented(indent, textOf(el)); return; }
        // A box: its parts in order; loose words between them make a line of their own
        var buf = [];
        function flush(){
          if (!buf.length) return;
          addIndented(indent, tidyJoin(buf.join('\\u0001')));
          buf = [];
        }
        var kids = el.childNodes || [];
        for (var i = 0; i < kids.length; i++) {
          var ch = kids[i];
          if (ch.nodeType === 3) { buf.push(ch.nodeValue || ''); continue; }
          if (ch.nodeType !== 1) continue;
          if (isInline(ch) && !isCheckItem(ch)) { buf.push(textOf(ch)); continue; }
          flush();
          walk(ch, indent, false);
        }
        flush();
      }
      walk(root, '', true);
      return out;
    }
    // About 600 characters, cut where a line ends
    function trimLines(lines){
      var out = [];
      var total = 0;
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i];
        if (total + l.length > EXCERPT_MAX) {
          if (!out.length) {
            var cut = l.slice(0, EXCERPT_MAX);
            var sp = cut.lastIndexOf(' ');
            out.push((sp > EXCERPT_MAX * 0.6 ? cut.slice(0, sp) : cut).replace(/[\\s,.;:]+$/, '') + '…');
          } else out.push('…');
          return out;
        }
        out.push(l);
        total += l.length + 1;
      }
      return out;
    }
    // A container's kind: what the reader would call it
    function containerKind(el){
      if (isCheckItem(el)) return 'checklist item';
      var t = tagOf(el);
      if (t === 'li') return 'list item';
      if (t === 'table') return 'table';
      if (t === 'tr') return 'table row';
      if (t === 'figure') return el.querySelector('svg,canvas') ? 'chart' : 'figure';
      if (t === 'blockquote') return 'quote';
      var g = controlGroup(el);
      if (g) return g.files ? 'file list' : g.links ? 'list' : 'filter bar';
      if (isFileList(el)) return 'file list';
      var checks = el.querySelectorAll('li input[type=checkbox],li [role=checkbox]').length;
      if (t === 'ul' || t === 'ol') return checks >= 1 ? 'checklist' : 'list';
      if (isStatEl(el)) return 'stat';
      if (isCallout(el)) return 'callout';
      if (isStructure(el)) return checks >= 2 && !ownHeading(el) ? 'checklist' : 'section';
      if (checks >= 2) return 'checklist';
      if (isBox(el)) return 'card';
      return 'block';
    }
    // A section's own heading: an h2 / h3 as its child or in its first box (not the page's h1)
    function ownHeading(el){
      for (var i = 0; i < el.children.length; i++) {
        var c = el.children[i];
        if (/^h[23]$/.test(tagOf(c))) return true;
        for (var j = 0; j < c.children.length; j++) if (/^h[23]$/.test(tagOf(c.children[j]))) return true;
      }
      return false;
    }
    // Rows that each hold a file chip
    function isFileList(el){
      if (el.querySelectorAll('[data-file-id]').length < 2) return false;
      var others = 0;
      for (var i = 0; i < el.children.length; i++) {
        var c = el.children[i];
        if (isHidden(c) || !textOf(c)) continue;
        if (c.matches('[data-file-id]') || c.querySelector('[data-file-id]')) continue;
        if (++others > 1 || textOf(c).length > 40) return false;
      }
      return true;
    }
    // The next wider block: the nearest box around it that shows more than it does
    function widerBlock(block){
      var base = textOf(block.el);
      for (var u = block.el.parentElement; u && u !== document.body && u !== document.documentElement; u = u.parentElement) {
        if (isOwn(u) || isInline(u)) continue;
        if (textOf(u) === base) continue;
        return { el: u, kind: containerKind(u) };
      }
      return null;
    }
    // The list a filter bar works on: aria-controls, else the lists and sections right after it
    function controlledNames(el){
      var names = [];
      function nameOf(n){
        var h = n.matches(HEADINGS) ? n : n.querySelector(HEADINGS);
        return flat(n.getAttribute('aria-label'), 80) || flat(n.getAttribute('data-section'), 80) || (h ? textOf(h).slice(0, 80) : '') || containerKind(n);
      }
      var ids = String(el.getAttribute('aria-controls') || '').split(/\\s+/);
      for (var i = 0; i < ids.length; i++) {
        var target = ids[i] ? document.getElementById(ids[i]) : null;
        if (target && !isOwn(target)) names.push(nameOf(target));
      }
      if (names.length) return names;
      var first = null;
      for (var s = el.nextElementSibling; s && names.length < 6; s = s.nextElementSibling) {
        if (SKIP_TAGS.test(tagOf(s))) continue;
        var listy = s.matches('ul,ol,table,section,article,details,[data-section],[role=list],[role=table],[role=grid]') || s.querySelector('li,tr');
        if (!listy) break;
        if (first && tagOf(s) !== tagOf(first)) break;
        if (!first) first = s;
        names.push(nameOf(s));
      }
      return names;
    }
    function blockAt(target){
      var el = target && target.nodeType === 1 ? target : (target && target.parentElement);
      if (!el || !el.closest || isOwn(el)) return null;
      if (el === document.documentElement || el === document.body) return null;
      var file = el.closest('[data-file-id]');
      if (file) return { el: file, kind: 'file' };
      var term = el.closest('[data-tip],[data-explain]');
      if (term) return { el: term, kind: 'term' };
      var svg = topSvg(el);
      if (svg && !isIcon(svg)) {
        var fig = svg.closest('figure');
        var mark = el === svg ? null : el;
        return { el: fig && chartsIn(fig) === 1 ? fig : svg, kind: 'chart', svg: svg, mark: mark };
      }
      if (svg) el = svg.parentElement || el;
      // A button is its label; a big one that holds a whole card lets its parts be picked
      var btn = el.closest('button,[role=tab],[role=button],summary');
      if (btn && flat(btn.textContent, 200).length <= 120) return { el: btn, kind: 'button' };
      var img = el.closest('img');
      if (img) return { el: img, kind: 'picture' };
      var canvas = el.closest('canvas');
      if (canvas) return { el: canvas.closest('figure') || canvas, kind: 'chart', svg: canvas };
      var pre = el.closest('pre');
      if (pre) return { el: pre, kind: 'code' };
      var cell = el.closest('td,th');
      if (cell) {
        var row = cell.parentElement;
        var head = row && (row.closest('thead') || isHeaderRow(row));
        return { el: cell, kind: head ? 'table column' : 'table cell' };
      }
      var tr = el.closest('tr');
      if (tr) return { el: tr, kind: 'table row' };
      var table = el.closest('table');
      if (table) return { el: table, kind: 'table' };
      var h = el.closest(HEADINGS);
      if (h) return { el: h, kind: 'heading' };
      var cap = el.closest('figcaption,caption');
      if (cap) return { el: cap, kind: 'caption' };
      var li = el.closest('li');
      if (li) return { el: li, kind: isCheckItem(li) ? 'checklist item' : 'list item' };
      var p = el.closest('p,dd,dt');
      if (p) return { el: p, kind: 'paragraph' };
      var q = el.closest('blockquote');
      if (q) return { el: q, kind: 'quote' };
      var stat = statAround(el);
      if (stat) return { el: stat, kind: 'stat' };
      // A drawn shape without words (a dot, a bar) belongs to the nearest thing with words
      var b = el;
      while (b && b !== document.body && !flat(b.textContent, 1)) b = b.parentElement;
      while (b && b !== document.body && b.parentElement && b.parentElement !== document.body && isInline(b)) b = b.parentElement;
      if (!b || b === document.body || b === document.documentElement) return null;
      if (b !== el) {
        var statUp = statAround(b);
        if (statUp) return { el: statUp, kind: 'stat' };
      }
      if (b.matches('figure')) return { el: b, kind: b.querySelector('svg,canvas') ? 'chart' : 'figure', svg: b.querySelector('svg,canvas') };
      if (b.matches('a[href]')) return { el: b, kind: 'link' };
      // The label of a row of buttons or file chips stands for the whole row
      var up = b.parentElement;
      if (up && up !== document.body && !isValue(b) && !isStructure(up) && controlGroup(up)) return { el: up, kind: containerKind(up) };
      if (b.matches('ul,ol') || controlGroup(b) || isFileList(b)) return { el: b, kind: containerKind(b) };
      if (isStructure(b)) return { el: b, kind: containerKind(b) };
      if (isCallout(b)) return { el: b, kind: 'callout' };
      if (ownText(b)) return { el: b, kind: 'text' };
      if (isBox(b)) return { el: b, kind: containerKind(b) };
      // One short line made of a few pieces (a legend entry, a label row)
      if (b.children.length <= 6 && flat(b.textContent, 400).length <= 200) return { el: b, kind: 'text' };
      // A bare wrapper: the callout, card or section around it
      for (var u = b.parentElement; u && u !== document.body; u = u.parentElement) {
        if (isCallout(u)) return { el: u, kind: 'callout' };
        if (isStructure(u) || isBox(u)) return { el: u, kind: containerKind(u) };
      }
      return { el: b, kind: 'block' };
    }
    // A row where every cell is a header cell (a header row outside a thead)
    function isHeaderRow(row){
      var cells = row.children || [];
      if (!cells.length) return false;
      for (var i = 0; i < cells.length; i++) if (tagOf(cells[i]) !== 'th') return false;
      return true;
    }
    function cellIndex(cell){
      var idx = 0;
      var row = cell.parentElement;
      for (var i = 0; row && i < row.children.length; i++) {
        if (row.children[i] === cell) return idx;
        idx += Number(row.children[i].getAttribute('colspan')) || 1;
      }
      return idx;
    }
    // The column names: the last header row in the thead, else the first row when it is all header cells
    function columnNames(table){
      var rows = table.querySelectorAll('tr');
      var headRow = null;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].closest('table') !== table) continue;
        if (rows[i].closest('thead') || isHeaderRow(rows[i])) headRow = rows[i];
        else break;
      }
      var names = [];
      if (!headRow) return names;
      for (var j = 0; j < headRow.children.length; j++) {
        var c = headRow.children[j];
        var span = Number(c.getAttribute('colspan')) || 1;
        for (var s = 0; s < span; s++) names.push(flat(c.textContent, 60));
      }
      return names;
    }
    function rowPairs(row, names){
      var out = [];
      for (var i = 0; i < row.children.length; i++) {
        var c = row.children[i];
        var v = flat(c.textContent, 120);
        if (!v) continue;
        var name = names[cellIndex(c)];
        out.push(name && name !== v ? name + ': ' + v : v);
      }
      return out.join(' \\u00b7 ');
    }
    function columnValues(th){
      var table = th.closest('table');
      var idx = cellIndex(th);
      var vals = [];
      var rows = table ? table.querySelectorAll('tr') : [];
      for (var i = 0; i < rows.length && vals.length < 12; i++) {
        if (rows[i].closest('table') !== table || rows[i].closest('thead') || isHeaderRow(rows[i])) continue;
        for (var j = 0; j < rows[i].children.length; j++) {
          if (cellIndex(rows[i].children[j]) === idx) { var v = flat(rows[i].children[j].textContent, 60); if (v) vals.push(v); break; }
        }
      }
      return vals.join(' \\u00b7 ');
    }
    // A chart mark's own words: its text, its <title> or aria-label; else the words of the small group
    // it sits in (a point and its label) with its data-* values
    function markLabel(mark, svg){
      var words = '';
      var data = [];
      for (var n = mark; n && n !== svg && n.nodeType === 1; n = n.parentElement) {
        var t = tagOf(n);
        if (t === 'text' || t === 'tspan') return flat((t === 'tspan' && n.parentElement ? n.parentElement : n).textContent, 160);
        for (var k = 0; k < n.children.length; k++) {
          if (tagOf(n.children[k]) === 'title') { var tt = flat(n.children[k].textContent, 160); if (tt) return tt; }
        }
        var aria = flat(n.getAttribute('aria-label'), 160);
        if (aria) return aria;
        if (!words && t === 'g') { var gw = flat(n.textContent, 200); if (gw.length <= 120) words = gw; }
        for (var a = 0; a < n.attributes.length && data.length < 4; a++) {
          var at = n.attributes[a];
          if (/^data-/.test(at.name) && !/^data-(pharos|zoom|no-zoom)/.test(at.name) && flat(at.value, 1)) data.push(at.name.slice(5).replace(/-/g, ' ') + ': ' + flat(at.value, 60));
        }
      }
      return flat([words, data.join(', ')].filter(Boolean).join(' · '), 200);
    }
    function chartName(block){
      var fig = block.el.matches && block.el.matches('figure') ? block.el : null;
      var cap = fig ? fig.querySelector('figcaption') : null;
      var svg = block.svg || block.el;
      var title = null;
      for (var k = 0; svg.children && k < svg.children.length; k++) if (tagOf(svg.children[k]) === 'title') title = svg.children[k];
      return flat((cap && cap.textContent) || (svg.getAttribute && svg.getAttribute('aria-label')) || (title && title.textContent) || block.el.textContent, 400);
    }
    function labelOf(el){
      return flat(el.textContent, 200) || flat(el.getAttribute('aria-label'), 200) || flat(el.getAttribute('title'), 200) || flat(el.getAttribute('alt'), 200);
    }
    // What the reference says: the words of the block, and one detail (the point, the cell, the meaning)
    function wordsOf(block){
      var el = block.el;
      var k = block.kind;
      if (k === 'picture') {
        var fc = el.closest('figure') ? el.closest('figure').querySelector('figcaption') : null;
        return { text: [flat(el.getAttribute('alt'), 300), fc ? flat(fc.textContent, 300) : ''].filter(Boolean).join(' \\u2014 ') };
      }
      if (k === 'chart') return { text: chartName(block), detail: block.mark ? markLabel(block.mark, block.svg) : '' };
      if (k === 'stat') {
        var parts = [];
        var nodes = el.childNodes || [];
        for (var i = 0; i < nodes.length; i++) { var t = flat(nodes[i].textContent, 160); if (t) parts.push(t); }
        // Pieces in boxes of their own are set apart; a number followed by its words reads as one line
        return { text: parts.length ? parts.join(ownText(el) ? ' ' : ' \\u00b7 ') : flat(el.textContent, 400) };
      }
      if (k === 'table cell') {
        var tbl = el.closest('table');
        var names = tbl ? columnNames(tbl) : [];
        var name = names[cellIndex(el)];
        var v = flat(el.textContent, 160);
        return { text: rowPairs(el.parentElement, names), detail: name && name !== v ? name + ': ' + v : v };
      }
      if (k === 'table column') return { text: flat(el.textContent, 80) + ': ' + columnValues(el) };
      if (k === 'table row') { var t2 = el.closest('table'); return { text: rowPairs(el, t2 ? columnNames(t2) : []) }; }
      if (k === 'table') return { lines: tableLines(el) };
      if (k === 'button' || k === 'link') return { text: labelOf(el), detail: k === 'link' ? flat(el.getAttribute('href'), 200) : '' };
      if (k === 'term') {
        // The term as the reader sees it, and its meaning (data-tip, else data-explain when it says more)
        var shown = flat(el.textContent, 120) || flat(el.getAttribute('data-explain'), 120);
        var explain = flat(el.getAttribute('data-explain'), 300);
        return { text: shown, detail: flat(el.getAttribute('data-tip'), 300) || (explain.toLowerCase() !== shown.toLowerCase() ? explain : '') };
      }
      if (k === 'file') return { text: labelOf(el), detail: flat(el.getAttribute('data-file-id'), 120) };
      if (k === 'filter bar') {
        var fg = controlGroup(el);
        return { lines: fg ? fg.lines : excerptLines(el), detail: controlledNames(el).join(' \\u00b7 ') };
      }
      if (k === 'checklist item') return { text: checkItemLine(el) };
      var lines = excerptLines(el);
      return lines.length ? { lines: lines } : { text: labelOf(el) };
    }
    // The headings above the block, outermost first (h1 > h2 > h3); a section counts from its own heading
    function headingTrail(block){
      var point = block.el;
      if (block.kind === 'section') point = block.el.querySelector(HEADINGS) || block.el;
      var all = document.querySelectorAll(HEADINGS);
      var stack = [];
      for (var i = 0; i < all.length; i++) {
        var h = all[i];
        if (isOwn(h)) continue;
        // Before the block, or the heading the block sits in (a term inside a heading)
        if (h !== point && !(h.compareDocumentPosition(point) & 4)) continue;
        var level = Number(String(h.tagName).slice(1)) || 6;
        while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
        var text = flat(textOf(h), 120);
        if (text) stack.push({ level: level, text: text, el: h });
      }
      return stack;
    }
    // The section the reader page lists the block under: its [data-section] (the one around it, else
    // the last one before it) when the report marks sections that way, else the last h2 above it
    function readerSection(block, trail){
      var marked = document.querySelectorAll('[data-section]');
      if (marked.length > 0) {
        var sec = block.el.closest('[data-section]');
        if (!sec || isOwn(sec)) {
          sec = null;
          for (var i = 0; i < marked.length; i++) {
            if (marked[i].compareDocumentPosition(block.el) & 4) sec = marked[i];
          }
        }
        return sec ? flat(sec.getAttribute('data-section'), 80) : '';
      }
      for (var k = trail.length - 1; k >= 0; k--) {
        if (trail[k].level === 2) return flat(trail[k].text, 80);
      }
      return '';
    }
    // Only a heading's own id or a single section's own id: never a block's id or a page-wide wrapper
    function anchorFor(block, trail){
      for (var j = trail.length - 1; j >= 0; j--) {
        if (trail[j].level >= 2 && trail[j].el.id) return trail[j].el.id;
      }
      var sec = block.el.closest('section[id],article[id],[data-section][id]');
      if (sec && !isOwn(sec) && sec.querySelectorAll('h1,h2').length <= 1) return sec.id;
      return '';
    }
    function describe(block){
      var trail = headingTrail(block);
      // The h1 is the report's headline: the reference names the report already
      var headings = [];
      for (var i = 0; i < trail.length; i++) if (trail[i].level >= 2) headings.push(trail[i].text);
      var words = wordsOf(block);
      var msg = {
        type: 'pharos:picked',
        headings: headings,
        kind: block.kind,
        text: words.lines ? trimLines(words.lines).join('\\n') : flat(words.text, 400),
        anchor: flat(anchorFor(block, trail), 120),
        section: readerSection(block, trail)
      };
      var detail = flat(words.detail, 300);
      if (detail) msg.detail = detail;
      return msg;
    }
    function accent(){
      return document.documentElement.classList.contains('dark') ? '#6d98f0' : '#1f4e9e';
    }
    function hideMarks(){
      if (box) box.style.display = 'none';
      if (tag) tag.style.display = 'none';
    }
    function showMarks(block){
      if (!document.body) return;
      if (!box) {
        box = document.createElement('div');
        box.setAttribute('data-pharos-pick-outline', '');
        box.setAttribute('aria-hidden', 'true');
        tag = document.createElement('div');
        tag.setAttribute('data-pharos-pick-label', '');
        tag.setAttribute('aria-hidden', 'true');
        document.body.appendChild(box);
        document.body.appendChild(tag);
      }
      var r = block.el.getBoundingClientRect();
      var c = accent();
      var dark = document.documentElement.classList.contains('dark');
      // The outline stays inside the report's width, so a block as wide as the page still shows its sides
      var vw0 = window.innerWidth || document.documentElement.clientWidth || 0;
      var bl = Math.max(1, r.left - 3);
      var bw = r.width + 6 - (bl - (r.left - 3));
      if (vw0 && bl + bw > vw0 - 1) bw = Math.max(0, vw0 - 1 - bl);
      box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid ' + c + ';border-radius:6px;' +
        'top:' + (r.top - 3) + 'px;left:' + bl + 'px;width:' + bw + 'px;height:' + (r.height + 6) + 'px;';
      var d = describe(block);
      // The nearest two headings and the kind; the label stays inside the report's width
      var near = d.headings.slice(-2);
      for (var n = 0; n < near.length; n++) if (near[n].length > 32) near[n] = near[n].slice(0, 31) + '\\u2026';
      var label = (d.headings.length > 2 ? '\\u2026 \\u203a ' : '') + near.concat([d.kind]).join(' \\u203a ');
      tag.textContent = label;
      // The keys that widen and narrow the pick, as a tooltip on the label
      tag.setAttribute('title', '\\u2191 wider \\u00b7 \\u2193 narrower');
      var tagTop = r.top - 26 < 4 ? r.bottom + 6 : r.top - 26;
      var tagLeft = Math.max(4, r.left - 3);
      // A tall block (the report is as tall as its words, the page scrolls it): the label goes by the pointer
      if (lastPoint && r.height > 320) {
        tagTop = Math.max(4, lastPoint.y - 30);
        tagLeft = Math.max(4, lastPoint.x + 12);
      }
      tag.style.cssText = 'position:fixed;pointer-events:auto;z-index:2147483647;max-width:min(520px,calc(100vw - 16px));overflow:hidden;' +
        'white-space:nowrap;text-overflow:ellipsis;padding:2px 8px;border-radius:6px;font:600 12px/18px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;' +
        'background:' + c + ';color:' + (dark ? '#0b0f17' : '#ffffff') + ';top:' + tagTop + 'px;left:' + tagLeft + 'px;';
      var vw = window.innerWidth || document.documentElement.clientWidth || 0;
      var tw = tag.offsetWidth || 0;
      if (vw && tw && tagLeft + tw > vw - 4) tag.style.left = Math.max(4, vw - 4 - tw) + 'px';
    }
    function onBlocked(ev){
      if (!picking) return;
      ev.preventDefault();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      if (ev.type !== 'click') return;
      // The block as widened or narrowed with the arrow keys, while the pointer is still on it
      var block = current && (isOwn(ev.target) || current.el.contains(ev.target)) ? current : blockAt(ev.target);
      if (!block) return;
      var msg = describe(block);
      stop();
      window.parent.postMessage(msg, '*');
    }
    function onMove(ev){
      if (!picking) return;
      if (typeof ev.clientX === 'number') lastPoint = { x: ev.clientX, y: ev.clientY };
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      // On the label: the outline stays where it is, so its tooltip can be read and a click picks it
      if (isOwn(ev.target)) return;
      // Still inside the widened block: it stays widened
      if (current && ladder.indexOf(current) > 0 && current.el.contains(ev.target)) return;
      var block = blockAt(ev.target);
      if (block && current && ladder.length && block.el === ladder[0].el) { showMarks(current); return; }
      ladder = block ? [block] : [];
      current = block;
      if (block) showMarks(block); else hideMarks();
    }
    // \\u2191 (or Alt + wheel up) takes the box around the hovered block; \\u2193 steps back in
    function wider(){
      if (!current) return;
      var i = ladder.indexOf(current);
      var next = ladder[i + 1] || widerBlock(current);
      if (!next) return;
      if (!ladder[i + 1]) ladder.push(next);
      current = next;
      showMarks(current);
    }
    function narrower(){
      var i = ladder.indexOf(current);
      if (i <= 0) return;
      current = ladder[i - 1];
      showMarks(current);
    }
    var lastWheel = -1000;
    function onWheel(ev){
      if (!picking || !ev.altKey || !ev.deltaY) return;
      ev.preventDefault();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      var now = Date.now();
      if (now - lastWheel < 150) return;
      lastWheel = now;
      if (ev.deltaY < 0) wider(); else narrower();
    }
    function onHover(ev){
      if (!picking) return;
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    }
    function onKey(ev){
      if (!picking) return;
      if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        if (ev.key === 'ArrowUp') wider(); else narrower();
        return;
      }
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      stop();
      window.parent.postMessage({ type: 'pharos:pick-cancel' }, '*');
    }
    function start(){
      if (picking) return;
      picking = true;
      for (var i = 0; i < BLOCK_EVENTS.length; i++) window.addEventListener(BLOCK_EVENTS[i], onBlocked, true);
      for (var j = 0; j < HOVER_EVENTS.length; j++) window.addEventListener(HOVER_EVENTS[j], onHover, true);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('wheel', onWheel, { capture: true, passive: false });
      document.documentElement.setAttribute('data-pharos-picking', '');
      try {
        cursorStyle = document.createElement('style');
        cursorStyle.textContent = 'html[data-pharos-picking],html[data-pharos-picking] *{cursor:crosshair!important}';
        (document.head || document.documentElement).appendChild(cursorStyle);
      } catch (e) {}
    }
    function stop(){
      if (!picking) return;
      picking = false;
      for (var i = 0; i < BLOCK_EVENTS.length; i++) window.removeEventListener(BLOCK_EVENTS[i], onBlocked, true);
      for (var j = 0; j < HOVER_EVENTS.length; j++) window.removeEventListener(HOVER_EVENTS[j], onHover, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('wheel', onWheel, { capture: true, passive: false });
      current = null;
      ladder = [];
      document.documentElement.removeAttribute('data-pharos-picking');
      if (cursorStyle && cursorStyle.parentNode) cursorStyle.parentNode.removeChild(cursorStyle);
      cursorStyle = null;
      if (box && box.parentNode) box.parentNode.removeChild(box);
      if (tag && tag.parentNode) tag.parentNode.removeChild(tag);
      box = null;
      tag = null;
    }
    window.addEventListener('message', function(ev){
      if (!ev || ev.source !== window.parent || !ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'pharos:pick-start') start();
      else if (ev.data.type === 'pharos:pick-end') stop();
      else if (ev.data.type === 'pharos:pick-wider' && picking) wider();
      else if (ev.data.type === 'pharos:pick-narrower' && picking) narrower();
    });
  })();
  // ---- End of pick mode ----
`;
