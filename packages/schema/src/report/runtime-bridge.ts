import { hasDeclarativeCharts } from '../charts/html.js';
import { hasDeclarativeMotions } from '../motion/html.js';
import { buildReportCspMeta } from './csp.js';
import {
  analyzeHtmlDocumentStructure,
  BRIDGE_SCRIPT_TAG_RE,
  escapeHtmlAttr,
  injectCspMetaAtTopOfHead,
  isCspMetaTag,
  scanHtmlTags,
  scriptBodies,
  stripAuthorCspMetaTags,
} from './html-scan.js';
import {
  PHAROS_MEDIA_RUNTIME_BODY,
  PHAROS_MEDIA_RUNTIME_TAG_RE,
  PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT,
} from './runtime-media.js';
import { PHAROS_PICK_BLOCK } from './runtime-pick.js';

export const PHAROS_BRIDGE_MARKER = 'data-pharos-bridge="1"';

const PHAROS_BRIDGE_SCRIPT = `<script ${PHAROS_BRIDGE_MARKER}>
(function(){
  if (window.__pharosBridgeReady) return;
  window.__pharosBridgeReady = true;
  var lastClickAt = 0;
  var sectionsTimer = null;
  var FIELD_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
  var MAX_FIELDS = 100;
  var MAX_FIELD_LEN = 4000;
  var fieldsTimer = null;
  var pendingFields = {};
  var pendingFieldCount = 0;
  var applyingFields = false;
  var fieldsRequested = false;
  var layoutTimer = null;
  function measureContentHeight(){
    var body = document.body;
    if (!body) return document.documentElement.scrollHeight || 0;
    var bodyScroll = body.scrollHeight || 0;
    var bodyOffset = body.offsetHeight || 0;
    var maxBottom = 0;
    try {
      var bodyRect = body.getBoundingClientRect ? body.getBoundingClientRect() : null;
      var style = window.getComputedStyle ? window.getComputedStyle(body) : null;
      var padBottom = style ? (parseFloat(style.paddingBottom) || 0) : 0;
      var marginBottom = style ? (parseFloat(style.marginBottom) || 0) : 0;
      if (bodyRect && bodyRect.height > 0) {
        maxBottom = Math.ceil(bodyRect.height + marginBottom);
      }
      var kids = body.children || [];
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (!k || !k.getBoundingClientRect) continue;
        var tag = k.tagName ? k.tagName.toUpperCase() : '';
        if (tag === 'SCRIPT' || tag === 'STYLE') continue;
        var r = k.getBoundingClientRect();
        if (r.height > 0 || r.width > 0) {
          var b = Math.ceil(r.bottom + (window.scrollY || 0) + padBottom + marginBottom);
          if (b > maxBottom) maxBottom = b;
        }
      }
    } catch (e) {}
    // Prefer body content bounds over documentElement.scrollHeight so collapsing <details> can shrink cleanly.
    var measured = Math.max(bodyScroll, bodyOffset, maxBottom);
    if (measured > 0) return measured;
    return document.documentElement.scrollHeight || 0;
  }
  function sendHeight(userAction){
    try {
      var h = measureContentHeight();
      if (h > 0) {
        var payload = { type: 'pharos:height', height: h };
        if (userAction === true) payload.userAction = true;
        window.parent.postMessage(payload, '*');
      }
    } catch (e) {}
  }
  function getFieldKind(el){
    if (!el || el.nodeType !== 1 || !el.tagName) return null;
    var tag = el.tagName.toUpperCase();
    if (tag === 'TEXTAREA') return 'text';
    if (tag === 'SELECT') return 'select';
    if (tag === 'INPUT') {
      var t = String(el.getAttribute('type') || el.type || 'text').toLowerCase();
      if (t === 'text' || t === 'date' || t === 'checkbox' || t === 'radio') return t;
    }
    return null;
  }
  function getFieldKey(el){
    if (!el || !el.getAttribute) return null;
    var k = el.getAttribute('data-field');
    if (typeof k !== 'string' || !FIELD_KEY_RE.test(k)) return null;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return null;
    return k;
  }
  function isWithinFieldLimit(key){
    if (!document.querySelectorAll) return false;
    var nodes = document.querySelectorAll('[data-field]');
    var seen = {};
    var count = 0;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!getFieldKind(n)) continue;
      var k = getFieldKey(n);
      if (!k) continue;
      if (!Object.prototype.hasOwnProperty.call(seen, k)) {
        seen[k] = true;
        count++;
      }
      if (k === key) return count <= MAX_FIELDS;
      if (count >= MAX_FIELDS) return false;
    }
    return false;
  }
  function flushFields(){
    if (fieldsTimer) {
      clearTimeout(fieldsTimer);
      fieldsTimer = null;
    }
    if (pendingFieldCount === 0) return;
    var payload = pendingFields;
    pendingFields = {};
    pendingFieldCount = 0;
    try {
      window.parent.postMessage({ type: 'pharos:fields', values: payload }, '*');
    } catch (e) {}
  }
  function requestFields(){
    if (fieldsRequested) return;
    fieldsRequested = true;
    try {
      window.parent.postMessage({ type: 'pharos:fields-request' }, '*');
    } catch (e) {}
  }
  function applyFields(values){
    if (!values || typeof values !== 'object' || !document.querySelectorAll) return;
    applyingFields = true;
    try {
      var nodes = document.querySelectorAll('[data-field]');
      var changedAny = false;
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var kind = getFieldKind(el);
        if (!kind) continue;
        var key = getFieldKey(el);
        if (!key || !Object.prototype.hasOwnProperty.call(values, key)) continue;
        var val = values[key];
        var elChanged = false;
        if (kind === 'checkbox') {
          if (typeof val === 'boolean') touchedKeys[key] = true;
          if (typeof val === 'boolean' && el.checked !== val) {
            el.checked = val;
            elChanged = true;
          }
        } else if (kind === 'radio') {
          if (typeof val === 'string') {
            var shouldCheck = el.value === val;
            if (el.checked !== shouldCheck) {
              el.checked = shouldCheck;
              elChanged = true;
            }
          }
        } else if (typeof val === 'string') {
          var nextVal = val.slice(0, MAX_FIELD_LEN);
          if (el.value !== nextVal) {
            el.value = nextVal;
            elChanged = true;
          }
        }
        if (elChanged) {
          changedAny = true;
          try {
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } catch (e) {}
        }
      }
      if (changedAny) sendHeight();
    } finally {
      applyingFields = false;
    }
    scheduleSections(60);
  }
  function onFieldEvent(ev){
    if (applyingFields || !ev) return;
    var el = ev.target;
    var kind = getFieldKind(el);
    if (!kind) return;
    var key = getFieldKey(el);
    if (!key) return;
    var isImmediate = kind === 'checkbox' || kind === 'radio' || kind === 'select';
    if (ev.type === 'input' && isImmediate) return;
    if (!isWithinFieldLimit(key)) return;
    var val;
    if (kind === 'checkbox') {
      val = Boolean(el.checked);
    } else if (kind === 'radio') {
      if (!el.checked) return;
      val = String(el.value || '').slice(0, MAX_FIELD_LEN);
    } else {
      val = String(el.value || '').slice(0, MAX_FIELD_LEN);
    }
    if (!Object.prototype.hasOwnProperty.call(pendingFields, key)) {
      if (pendingFieldCount >= MAX_FIELDS) return;
      pendingFieldCount++;
    }
    pendingFields[key] = val;
    if (isImmediate) {
      flushFields();
    } else {
      try {
        window.parent.postMessage({ type: 'pharos:fields-dirty', dirty: true }, '*');
      } catch (e) {}
      if (fieldsTimer) clearTimeout(fieldsTimer);
      fieldsTimer = setTimeout(flushFields, 600);
    }
  }
  function isHiddenEl(el){
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return true;
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return true;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return true;
      if (typeof window.getComputedStyle === 'function') {
        try {
          var cs = window.getComputedStyle(cur);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
        } catch (e) {}
      }
      cur = cur.parentElement;
    }
    return false;
  }
  function collectFromNodes(nodes, fromAttr){
    var list = [];
    var scrollY = window.scrollY || window.pageYOffset || 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el) continue;
      if (el.closest && el.closest('nav')) continue;
      if (isHiddenEl(el)) continue;
      var rawTitle;
      if (fromAttr) {
        rawTitle = el.getAttribute('data-section');
      } else if (el.querySelector && el.querySelector('[data-pharos-change-badge]')) {
        var clone = el.cloneNode(true);
        var bs = clone.querySelectorAll('[data-pharos-change-badge]');
        for (var b = 0; b < bs.length; b++) {
          if (bs[b].parentNode) bs[b].parentNode.removeChild(bs[b]);
        }
        rawTitle = clone.textContent;
      } else {
        rawTitle = el.textContent;
      }
      var title = String(rawTitle || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      if (!title) continue;
      var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { top: 0 };
      var top = Math.round((rect.top || 0) + scrollY);
      if (!isFinite(top)) continue;
      list.push({ title: title, top: top, node: el });
      if (list.length >= 50) break;
    }
    return list;
  }
  function collectSectionNodes(){
    if (!document.querySelectorAll) return { list: [], contain: true };
    var sections = collectFromNodes(document.querySelectorAll('[data-section]'), true);
    if (sections.length > 0) return { list: sections, contain: true };
    return { list: collectFromNodes(document.querySelectorAll('h2'), false), contain: false };
  }
  // Fill-in progress: keys with a saved or entered value (a checkbox left unticked on purpose counts once touched)
  var touchedKeys = {};
  function isInClosedDetails(el){
    var cur = el.parentElement;
    var child = el;
    while (cur && cur.nodeType === 1) {
      if (cur.tagName && cur.tagName.toUpperCase() === 'DETAILS' && !cur.open && !cur.hasAttribute('open')) {
        var inSummary = child && child.tagName && child.tagName.toUpperCase() === 'SUMMARY';
        if (!inSummary) return true;
      }
      child = cur;
      cur = cur.parentElement;
    }
    return false;
  }
  function isSkippedField(el){
    if (el.disabled) return true;
    if (el.closest && el.closest('fieldset[disabled]')) return true;
    if (el.closest && el.closest('nav')) return true;
    if (isInClosedDetails(el)) return true;
    return isHiddenEl(el);
  }
  // One entry per data-field name (a radio group counts once), in page order, within the save limit;
  // a field that is hidden or disabled right now is left out, so a skipped follow-up never counts.
  function collectCountedFields(){
    var out = [];
    if (!document.querySelectorAll) return out;
    var nodes = document.querySelectorAll('[data-field]');
    var byKey = {};
    var order = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var kind = getFieldKind(n);
      if (!kind) continue;
      var k = getFieldKey(n);
      if (!k) continue;
      if (!Object.prototype.hasOwnProperty.call(byKey, k)) {
        if (order.length >= MAX_FIELDS) continue;
        byKey[k] = { key: k, kind: kind, els: [] };
        order.push(k);
      }
      byKey[k].els.push(n);
    }
    for (var j = 0; j < order.length; j++) {
      var entry = byKey[order[j]];
      var first = null;
      var answered = false;
      for (var m = 0; m < entry.els.length; m++) {
        var el = entry.els[m];
        if (!first && !isSkippedField(el)) first = el;
        var ek = getFieldKind(el);
        if (ek === 'radio') {
          if (el.checked) answered = true;
        } else if (ek === 'checkbox') {
          if (el.checked || touchedKeys[entry.key] === true) answered = true;
        } else if (String(el.value || '').trim() !== '') {
          answered = true;
        }
      }
      if (!first) continue;
      out.push({ key: entry.key, el: first, answered: answered });
    }
    return out;
  }
  function sectionIndexFor(el, sec){
    var found = -1;
    for (var i = 0; i < sec.list.length; i++) {
      var node = sec.list[i].node;
      if (sec.contain) {
        if (node === el || (node.contains && node.contains(el))) found = i;
      } else if (node.compareDocumentPosition && (node.compareDocumentPosition(el) & 4)) {
        found = i;
      }
    }
    return found;
  }
  function isStaticHiddenEl(el){
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return true;
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return true;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function buildDomSectionKey(title, seen){
    var base = String(title || '').toLowerCase().replace(/\\s+/g, ' ').trim();
    var occ = (seen[base] || 0) + 1;
    seen[base] = occ;
    return occ === 1 ? base : (base + '#' + occ);
  }
  function computeStaticSectionKeys(sec){
    var byKey = {};
    var keyByVisibleIndex = [];
    var visibleIndexByNode = [];
    for (var vi = 0; vi < sec.list.length; vi++) {
      visibleIndexByNode.push({ node: sec.list[vi].node, idx: vi });
      keyByVisibleIndex.push('');
    }
    var staticRawNodes = document.querySelectorAll
      ? (sec.contain ? document.querySelectorAll('[data-section]') : document.querySelectorAll('h2'))
      : [];
    var staticSeenTitles = {};
    var staticCount = 0;
    for (var sn = 0; sn < staticRawNodes.length && staticCount < 50; sn++) {
      var sNode = staticRawNodes[sn];
      if (!sNode || (sNode.closest && sNode.closest('nav')) || isStaticHiddenEl(sNode)) continue;
      var sRawTitle;
      if (sec.contain) {
        sRawTitle = sNode.getAttribute('data-section');
      } else if (sNode.querySelector && sNode.querySelector('[data-pharos-change-badge]')) {
        var sClone = sNode.cloneNode(true);
        var sBadges = sClone.querySelectorAll('[data-pharos-change-badge]');
        for (var sb = 0; sb < sBadges.length; sb++) {
          if (sBadges[sb].parentNode) sBadges[sb].parentNode.removeChild(sBadges[sb]);
        }
        sRawTitle = sClone.textContent;
      } else {
        sRawTitle = sNode.textContent;
      }
      var sTitle = String(sRawTitle || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      if (!sTitle) continue;
      staticCount++;
      var staticKey = buildDomSectionKey(sTitle, staticSeenTitles);
      for (var vk = 0; vk < visibleIndexByNode.length; vk++) {
        if (visibleIndexByNode[vk].node === sNode) {
          var vIdx = visibleIndexByNode[vk].idx;
          byKey[staticKey] = vIdx;
          keyByVisibleIndex[vIdx] = staticKey;
          break;
        }
      }
    }
    return { byKey: byKey, keyByVisibleIndex: keyByVisibleIndex };
  }
  function collectSections(){
    var sec = collectSectionNodes();
    var staticKeys = computeStaticSectionKeys(sec);
    var fields = collectCountedFields();
    var counts = [];
    for (var i = 0; i < sec.list.length; i++) counts.push({ total: 0, answered: 0, open: null });
    var keys = [];
    var answeredAll = 0;
    for (var j = 0; j < fields.length; j++) {
      var f = fields[j];
      keys.push(f.key);
      if (f.answered) answeredAll++;
      var idx = sectionIndexFor(f.el, sec);
      if (idx < 0) continue;
      counts[idx].total++;
      if (f.answered) counts[idx].answered++;
      else if (!counts[idx].open) counts[idx].open = f;
    }
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var sections = [];
    for (var s = 0; s < sec.list.length; s++) {
      var item = { title: sec.list[s].title, top: sec.list[s].top };
      var c = counts[s];
      if (c.total > 0) {
        item.fields = { total: c.total, answered: c.answered };
        if (c.open) {
          var r = c.open.el.getBoundingClientRect ? c.open.el.getBoundingClientRect() : { top: 0 };
          var openTop = Math.round((r.top || 0) + scrollY);
          if (isFinite(openTop)) {
            item.fields.openTop = openTop;
            item.fields.openKey = c.open.key;
          }
        }
      }
      sections.push(item);
    }
    var msg = { type: 'pharos:sections', sections: sections };
    if (sections.length > 0) {
      var visSeen = {};
      var hasStaticDivergence = false;
      for (var sk = 0; sk < sections.length; sk++) {
        var visKey = buildDomSectionKey(sections[sk].title, visSeen);
        if (staticKeys.keyByVisibleIndex[sk] !== visKey) {
          hasStaticDivergence = true;
          break;
        }
      }
      if (hasStaticDivergence) msg.sectionKeys = staticKeys.keyByVisibleIndex;
    }
    if (fields.length > 0) msg.fields = { total: fields.length, answered: answeredAll, keys: keys };
    return msg;
  }
  function sendChangeTargets(){
    if (!changeTargetNodes || changeTargetNodes.length === 0) return;
    var targets = [];
    for (var i = 0; i < changeTargetNodes.length; i++) {
      var item = changeTargetNodes[i];
      if (!item || !item.el) continue;
      targets.push({
        key: item.key,
        label: item.label,
        kind: item.kind,
        sectionIndex: item.sectionIndex,
        top: getElementTop(item.el)
      });
    }
    try {
      window.parent.postMessage({ type: 'pharos:change-targets', targets: targets }, '*');
    } catch (e) {}
  }
  function sendSections(){
    try {
      window.parent.postMessage(collectSections(), '*');
    } catch (e) {}
    sendChangeTargets();
  }
  var outlineTimer = null;
  var outlined = null;
  function clearOutline(){
    if (outlineTimer) {
      clearTimeout(outlineTimer);
      outlineTimer = null;
    }
    if (outlined) {
      outlined.el.style.outline = outlined.outline;
      outlined.el.style.outlineOffset = outlined.offset;
      outlined = null;
    }
  }
  // Briefly outline the first field with this name that is shown now (asked by the page, never by the report)
  function outlineField(key){
    if (typeof key !== 'string' || !FIELD_KEY_RE.test(key) || !document.querySelectorAll) return;
    var nodes = document.querySelectorAll('[data-field]');
    var target = null;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!getFieldKind(n) || getFieldKey(n) !== key || isSkippedField(n)) continue;
      target = n;
      break;
    }
    if (!target) return;
    var kind = getFieldKind(target);
    var box = target;
    if (kind === 'radio' || kind === 'checkbox') {
      var label = target.closest ? target.closest('label') : null;
      box = (label || target).parentElement || target;
    }
    clearOutline();
    outlined = { el: box, outline: box.style.outline, offset: box.style.outlineOffset };
    var dark = document.documentElement.classList.contains('dark');
    box.style.outline = '2px solid ' + (dark ? '#6d98f0' : '#1f4e9e');
    box.style.outlineOffset = '3px';
    outlineTimer = setTimeout(clearOutline, 2200);
  }
  // Visual revision diff highlights (driven strictly by parent via pharos:highlight-changes)
  var changePulseTimer = null;
  var changePulsedEl = null;
  var changeTargetNodes = [];
  var CHANGE_SPACING_TAGS = {
    BR: 1, TD: 1, TH: 1, DIV: 1, P: 1, LI: 1, DT: 1, DD: 1, TR: 1,
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, FIGCAPTION: 1, SUMMARY: 1
  };
  var CHANGE_LEAF_TAGS = { P: 1, H1: 1, H2: 1, H3: 1, H4: 1, DT: 1, DD: 1, SUMMARY: 1 };
  var CHANGE_HEADING_TAGS = { H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1 };
  function hashNormText(str){
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return str.length + '-' + (h >>> 0).toString(36);
  }
  function collectBlockTextParts(node, parts, skipNestedList){
    if (!node) return;
    if (node.nodeType === 3) {
      parts.push(node.nodeValue || '');
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = (node.tagName || '').toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG') return;
    if (node.hasAttribute && node.hasAttribute('data-pharos-change-badge')) return;
    if (skipNestedList && (tag === 'UL' || tag === 'OL')) return;
    if (isHiddenEl(node)) return;
    var isSpacer = !!CHANGE_SPACING_TAGS[tag];
    if (isSpacer) parts.push(' ');
    var children = node.childNodes;
    for (var i = 0; i < children.length; i++) {
      collectBlockTextParts(children[i], parts, skipNestedList);
    }
    if (isSpacer) parts.push(' ');
  }
  function blockNormText(el){
    var parts = [];
    var isLi = ((el.tagName || '').toUpperCase() === 'LI');
    var children = el.childNodes;
    for (var i = 0; i < children.length; i++) {
      collectBlockTextParts(children[i], parts, isLi);
    }
    return parts.join('').replace(/\\s+/g, ' ').trim();
  }
  function clearChangePulse(){
    if (changePulseTimer) {
      clearTimeout(changePulseTimer);
      changePulseTimer = null;
    }
    if (changePulsedEl) {
      changePulsedEl.removeAttribute('data-pharos-change-pulse');
      changePulsedEl = null;
    }
  }
  var changeBadgePairs = [];
  function removeChangeOverlay(){
    changeBadgePairs = [];
    if (!document.querySelectorAll) return;
    var overlays = document.querySelectorAll('[data-pharos-change-overlay]');
    for (var i = 0; i < overlays.length; i++) {
      if (overlays[i].parentNode) overlays[i].parentNode.removeChild(overlays[i]);
    }
  }
  function getOrCreateChangeOverlay(){
    if (!document.body) return null;
    var existing = document.querySelector ? document.querySelector('[data-pharos-change-overlay]') : null;
    if (existing) return existing;
    var overlay = document.createElement('div');
    overlay.setAttribute('data-pharos-change-overlay', '1');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.appendChild(overlay);
    return overlay;
  }
  function repositionChangeBadges(){
    if (!changeBadgePairs.length || !document.body) return;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var scrollX = window.scrollX || window.pageXOffset || 0;
    var bodyRect = document.body.getBoundingClientRect ? document.body.getBoundingClientRect() : { top: 0, left: 0 };
    var docW = (document.documentElement && document.documentElement.clientWidth) || window.innerWidth || 0;
    for (var i = 0; i < changeBadgePairs.length; i++) {
      var pair = changeBadgePairs[i];
      if (!pair || !pair.secNode || !pair.badge || !pair.secNode.getBoundingClientRect) continue;
      var rect = pair.secNode.getBoundingClientRect();
      var padTop = 0;
      try {
        if (!pair.isHeading && window.getComputedStyle) {
          padTop = parseFloat(window.getComputedStyle(pair.secNode).paddingTop || '0') || 0;
        }
      } catch (e) {}
      var secTop = rect.top - bodyRect.top + scrollY;
      var secRight = rect.right - bodyRect.left + scrollX;
      var badgeTop = pair.isHeading || padTop < 20 ? Math.max(2, Math.round(secTop - 18)) : Math.round(secTop + 3);
      var badgeRight = docW > 0 ? Math.max(4, Math.round(docW - secRight)) : 4;
      var topStr = badgeTop + 'px';
      var rightStr = badgeRight + 'px';
      if (pair.badge.style.top !== topStr) pair.badge.style.top = topStr;
      if (pair.badge.style.right !== rightStr) pair.badge.style.right = rightStr;
    }
  }
  function clearChangeHighlights(){
    clearChangePulse();
    changeTargetNodes = [];
    removeChangeOverlay();
    if (!document.querySelectorAll) return;
    var badges = document.querySelectorAll('[data-pharos-change-badge]');
    for (var b = 0; b < badges.length; b++) {
      if (badges[b].parentNode) badges[b].parentNode.removeChild(badges[b]);
    }
    var attrs = [
      'data-pharos-change',
      'data-pharos-change-section-only',
      'data-pharos-block-change',
      'data-pharos-change-inside',
      'data-pharos-change-pulse'
    ];
    for (var a = 0; a < attrs.length; a++) {
      var els = document.querySelectorAll('[' + attrs[a] + ']');
      for (var j = 0; j < els.length; j++) els[j].removeAttribute(attrs[a]);
    }
  }
  function markDetailsAncestors(el){
    var cur = el && el.parentElement;
    while (cur && cur.nodeType === 1) {
      if ((cur.tagName || '').toUpperCase() === 'DETAILS') {
        cur.setAttribute('data-pharos-change-inside', '1');
      }
      cur = cur.parentElement;
    }
  }
  function isKpiBox(el){
    return ((el.tagName || '').toUpperCase() === 'DIV') && el.classList && el.classList.contains('kpi');
  }
  function isInsideAtomicBlock(el, root){
    var cur = el.parentElement;
    while (cur && cur !== root && cur.nodeType === 1) {
      var t = (cur.tagName || '').toUpperCase();
      if (t === 'FIGURE' || t === 'TR' || t === 'PRE' || t === 'BLOCKQUOTE' || isKpiBox(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function isInsideLiOwnText(el, root){
    var cur = el.parentElement;
    while (cur && cur !== root && cur.nodeType === 1) {
      var t = (cur.tagName || '').toUpperCase();
      if (t === 'UL' || t === 'OL') return false;
      if (t === 'LI') return true;
      cur = cur.parentElement;
    }
    return false;
  }
  function collectElementsBetween(startNode, stopNode, includeStart){
    var result = [];
    if (!document.body) return result;
    var all = document.body.querySelectorAll('*');
    var started = !startNode;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (stopNode && el === stopNode) break;
      if (!started) {
        if (el === startNode) {
          started = true;
          if (includeStart) result.push(el);
        }
        continue;
      }
      result.push(el);
    }
    return result;
  }
  function collectContainerOwnElements(secNode){
    var out = [];
    if (!secNode || !secNode.querySelectorAll) return out;
    var all = secNode.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest && el.closest('[data-section]') !== secNode) continue;
      out.push(el);
    }
    return out;
  }
  function collectOutsideSectionElements(sec){
    if (!document.body) return [];
    if (sec.list.length === 0) {
      return Array.prototype.slice.call(document.body.querySelectorAll('*'));
    }
    if (!sec.contain) {
      return collectElementsBetween(null, sec.list[0].node, false);
    }
    // Include ALL elements outside every container/heading section (leading intro, inter-section, and trailing)
    var all = document.body.querySelectorAll('*');
    var headingRanges = [];
    for (var s = 0; s < sec.list.length; s++) {
      var n = sec.list[s].node;
      if (n && CHANGE_HEADING_TAGS[(n.tagName || '').toUpperCase()]) {
        headingRanges.push({ start: n, end: sec.list[s + 1] ? sec.list[s + 1].node : null });
      }
    }
    var out = [];
    var activeHeadingRange = null;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (activeHeadingRange && activeHeadingRange.end && el === activeHeadingRange.end) {
        activeHeadingRange = null;
      }
      if (!activeHeadingRange) {
        for (var h = 0; h < headingRanges.length; h++) {
          if (headingRanges[h].start === el) {
            activeHeadingRange = headingRanges[h];
            break;
          }
        }
      }
      if (activeHeadingRange) continue;
      if (el.hasAttribute && el.hasAttribute('data-section')) continue;
      if (el.closest && el.closest('[data-section]')) continue;
      out.push(el);
    }
    return out;
  }
  function highlightMatchingBlocks(elements, rootBoundary, fpList, figIdxList, svgIdxList){
    var fpSet = {};
    for (var f = 0; f < (fpList || []).length; f++) fpSet[fpList[f]] = true;
    var figSet = {};
    for (var g = 0; g < (figIdxList || []).length; g++) figSet[figIdxList[g]] = true;
    var svgSet = {};
    for (var s = 0; s < (svgIdxList || []).length; s++) svgSet[svgIdxList[s]] = true;
    var hasFps = (fpList || []).length > 0;
    var hasFigs = (figIdxList || []).length > 0;
    var hasSvgs = (svgIdxList || []).length > 0;
    if (!hasFps && !hasFigs && !hasSvgs) return [];
    var matched = [];
    var figIdx = 0;
    var svgIdx = 0;
    var seenFpOcc = {};
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (!el || el.nodeType !== 1) continue;
      if (el.closest && el.closest('nav')) continue;
      if (isStaticHiddenEl(el)) continue;
      var cssHidden = isHiddenEl(el);
      var tag = (el.tagName || '').toUpperCase();
      if (tag === 'FIGURE') {
        if (el.parentElement && el.parentElement.closest && el.parentElement.closest('figure')) continue;
        if (figSet[figIdx] && !cssHidden) {
          el.setAttribute('data-pharos-block-change', '1');
          markDetailsAncestors(el);
          matched.push(el);
        }
        figIdx++;
        continue;
      }
      if (tag === 'SVG') {
        if (el.closest && el.closest('figure')) continue;
        if (el.parentElement && el.parentElement.closest && el.parentElement.closest('svg')) continue;
        if (svgSet[svgIdx] && !cssHidden) {
          el.setAttribute('data-pharos-block-change', '1');
          markDetailsAncestors(el);
          matched.push(el);
        }
        svgIdx++;
        continue;
      }
      if (!hasFps) continue;
      if (isInsideAtomicBlock(el, rootBoundary)) continue;
      var isAtomic = (tag === 'TR' || tag === 'PRE' || tag === 'BLOCKQUOTE' || isKpiBox(el));
      var isLi = (tag === 'LI');
      var isLeaf = !!CHANGE_LEAF_TAGS[tag] && !isInsideLiOwnText(el, rootBoundary);
      if (!isAtomic && !isLi && !isLeaf) continue;
      var norm = blockNormText(el);
      if (!norm) continue;
      var fp = hashNormText(norm);
      var occ = seenFpOcc[fp] || 0;
      seenFpOcc[fp] = occ + 1;
      if (!cssHidden && (fpSet[fp + '#' + occ] || fpSet[fp])) {
        el.setAttribute('data-pharos-block-change', '1');
        markDetailsAncestors(el);
        matched.push(el);
      }
    }
    return matched;
  }
  function appendSectionBadge(secNode, kind, sectionTitle){
    var overlay = getOrCreateChangeOverlay();
    if (!overlay) return;
    var badge = document.createElement('span');
    badge.className = 'pharos-change-badge ' + (kind === 'added' ? 'pharos-change-badge-added' : 'pharos-change-badge-modified');
    badge.setAttribute('data-pharos-change-badge', kind === 'added' ? 'added' : 'modified');
    if (sectionTitle) badge.setAttribute('data-pharos-change-badge-section', sectionTitle);
    badge.textContent = kind === 'added' ? 'New' : 'Updated';
    var tag = (secNode.tagName || '').toUpperCase();
    var isHeading = !!CHANGE_HEADING_TAGS[tag];
    // Render inside the dedicated document.body overlay so report DOM children, :last-child
    // margins, and section positioning contexts remain 100% untouched (0px layout shift).
    overlay.appendChild(badge);
    changeBadgePairs.push({ secNode: secNode, badge: badge, isHeading: isHeading });
  }
  function getElementTop(el){
    var anchor = el;
    if (anchor && isInClosedDetails(anchor)) {
      var cur = anchor.parentElement;
      while (cur && cur.nodeType === 1) {
        if ((cur.tagName || '').toUpperCase() === 'DETAILS' && !cur.open && !cur.hasAttribute('open')) {
          anchor = cur;
        }
        cur = cur.parentElement;
      }
    }
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { top: 0 };
    var top = Math.round((rect.top || 0) + scrollY);
    return isFinite(top) ? top : 0;
  }
  function applyChangeHighlights(payload){
    clearChangeHighlights();
    if (!payload || !payload.enabled || !document.body) {
      try { window.parent.postMessage({ type: 'pharos:change-targets', targets: [] }, '*'); } catch (e) {}
      scheduleLayout(40, false);
      return;
    }
    var sec = collectSectionNodes();
    var staticKeys = computeStaticSectionKeys(sec);
    var domByTitleKey = staticKeys.byKey;
    // 1. Content outside named sections (leading intro/KPIs, inter-section prose, trailing notes, or whole body)
    var outsideMatchedAfterIntro = [];
    if (payload.introChanged) {
      var firstSecNode = sec.list.length > 0 ? sec.list[0].node : null;
      var outsideEls = collectOutsideSectionElements(sec);
      var introMatched = highlightMatchingBlocks(
        outsideEls,
        document.body,
        payload.introChangedBlockFingerprints,
        payload.introChangedFigureIndices,
        payload.introChangedSvgIndices
      );
      var beforeFirst = [];
      for (var m = 0; m < introMatched.length; m++) {
        var node = introMatched[m];
        if (
          !firstSecNode ||
          (firstSecNode.compareDocumentPosition && (node.compareDocumentPosition(firstSecNode) & 4))
        ) {
          beforeFirst.push(node);
        } else {
          outsideMatchedAfterIntro.push(node);
        }
      }
      if (beforeFirst.length > 0) {
        changeTargetNodes.push({
          key: 'intro',
          label: sec.list.length > 0 ? 'Summary & KPIs' : 'Updated content',
          kind: 'modified',
          sectionIndex: -1,
          el: beforeFirst[0]
        });
      }
    }
    // 2. Added and modified sections
    var secDiffs = Array.isArray(payload.sections) ? payload.sections : [];
    for (var i = 0; i < secDiffs.length; i++) {
      var sd = secDiffs[i];
      if (!sd) continue;
      var domIdx = -1;
      if (typeof sd.titleKey === 'string' && sd.titleKey) {
        domIdx = Object.prototype.hasOwnProperty.call(domByTitleKey, sd.titleKey)
          ? domByTitleKey[sd.titleKey]
          : -1;
      } else if (
        typeof sd.sectionIndex === 'number' &&
        sec.list[sd.sectionIndex] &&
        staticKeys.keyByVisibleIndex[sd.sectionIndex]
      ) {
        domIdx = sd.sectionIndex;
      }
      if (domIdx < 0) continue;
      var entry = sec.list[domIdx];
      if (!entry || !entry.node) continue;
      var secNode = entry.node;
      var secTag = (secNode.tagName || '').toUpperCase();
      var isHeadingSec = !sec.contain || !!CHANGE_HEADING_TAGS[secTag];
      var kind = sd.kind === 'added' ? 'added' : 'modified';
      secNode.setAttribute('data-pharos-change', kind);
      appendSectionBadge(secNode, kind, entry.title);
      var jumpAnchor = secNode;
      if (kind === 'modified') {
        var nextEntry = sec.list[domIdx + 1];
        var sliceEls = isHeadingSec
          ? collectElementsBetween(secNode, nextEntry ? nextEntry.node : null, true)
          : collectContainerOwnElements(secNode);
        var matchedBlocks = highlightMatchingBlocks(
          sliceEls,
          isHeadingSec ? document.body : secNode,
          sd.changedBlockFingerprints,
          sd.changedFigureIndices,
          sd.changedSvgIndices
        );
        if (matchedBlocks.length > 0) {
          jumpAnchor = matchedBlocks[0];
        } else {
          secNode.setAttribute('data-pharos-change-section-only', '1');
        }
      }
      var targetKey = 'sec:' + domIdx;
      changeTargetNodes.push({
        key: targetKey,
        label: sd.title || entry.title,
        kind: kind,
        sectionIndex: domIdx,
        el: jumpAnchor
      });
    }
    if (outsideMatchedAfterIntro.length > 0) {
      changeTargetNodes.push({
        key: 'outside:after',
        label: 'Additional notes',
        kind: 'modified',
        sectionIndex: -1,
        el: outsideMatchedAfterIntro[0]
      });
    }
    repositionChangeBadges();
    sendChangeTargets();
    scheduleLayout(40, false);
  }
  function pulseChangeTarget(key){
    clearChangePulse();
    var target = null;
    for (var i = 0; i < changeTargetNodes.length; i++) {
      if (changeTargetNodes[i].key === key) {
        target = changeTargetNodes[i].el;
        break;
      }
    }
    if (!target) return;
    // Open any closed ancestor <details> so the changed block is visible immediately
    var cur = target.parentElement;
    var openedDetails = false;
    while (cur && cur.nodeType === 1) {
      if ((cur.tagName || '').toUpperCase() === 'DETAILS' && !cur.open) {
        cur.open = true;
        openedDetails = true;
      }
      cur = cur.parentElement;
    }
    if (openedDetails) scheduleLayout(30, true);
    changePulsedEl = target;
    target.setAttribute('data-pharos-change-pulse', '1');
    changePulseTimer = setTimeout(clearChangePulse, 1800);
  }
  function scheduleSections(delay){
    if (sectionsTimer) clearTimeout(sectionsTimer);
    sectionsTimer = setTimeout(function(){
      sectionsTimer = null;
      sendSections();
    }, typeof delay === 'number' ? delay : 80);
  }
  var userLayoutTimer = null;
  var layoutQueuedAt = 0;
  function sendLayout(userAction){
    repositionChangeBadges();
    sendHeight(userAction);
    scheduleSections(80);
  }
  function scheduleLayout(delay, userAction){
    var ms = typeof delay === 'number' ? delay : 40;
    if (userAction === true) {
      if (userLayoutTimer) clearTimeout(userLayoutTimer);
      userLayoutTimer = setTimeout(function(){
        userLayoutTimer = null;
        sendLayout(true);
      }, ms);
      return;
    }
    var now = Date.now();
    if (layoutTimer && layoutQueuedAt && (now - layoutQueuedAt) >= 250) {
      return;
    }
    if (layoutTimer) clearTimeout(layoutTimer);
    if (!layoutQueuedAt) layoutQueuedAt = now;
    layoutTimer = setTimeout(function(){
      layoutTimer = null;
      layoutQueuedAt = 0;
      sendLayout(false);
    }, ms);
  }
  function postExplain(term){
    if (typeof term !== 'string') return;
    var clean = term.trim().slice(0, 80);
    if (clean) {
      window.parent.postMessage({ type: 'pharos:explain-term', term: clean, fromClick: true }, '*');
    }
  }
  document.addEventListener('click', function(ev){
    if (!ev || ev.isTrusted !== false) lastClickAt = Date.now();
  }, true);
  document.addEventListener('keydown', function(ev){
    if (!ev || ev.isTrusted !== false) lastClickAt = Date.now();
  }, true);
  window.pharos = Object.assign(window.pharos || {}, {
    openFile: function(fileId){
      if (typeof fileId === 'string' && fileId) {
        window.parent.postMessage({ type: 'pharos:open-file', fileId: fileId }, '*');
      }
    },
    openItem: function(itemId){
      if (typeof itemId === 'string' && itemId) {
        window.parent.postMessage({ type: 'pharos:open-item', itemId: itemId }, '*');
      }
    },
    explainTerm: function(term){
      if (Date.now() - lastClickAt <= 1000) {
        postExplain(term);
      }
    }
  });
  window.addEventListener('message', function(ev){
    if (!ev || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'pharos:theme') {
      // A report written for light only stays light in dark mode, its pop-up notes too.
      var lightOnly = !!document.querySelector('style[data-pharos-light-only]');
      document.documentElement.classList.toggle('dark', ev.data.theme === 'dark' && !lightOnly);
      setTimeout(sendLayout, 30);
    } else if (ev.data.type === 'pharos:fields-values' && ev.data.values) {
      applyFields(ev.data.values);
    } else if (ev.data.type === 'pharos:outline-field' && ev.source === window.parent) {
      outlineField(ev.data.key);
    } else if (ev.data.type === 'pharos:highlight-changes' && ev.source === window.parent) {
      applyChangeHighlights(ev.data);
    } else if (ev.data.type === 'pharos:pulse-change' && ev.source === window.parent) {
      pulseChangeTarget(ev.data.key);
    } else if (ev.data.type === 'pharos:flush-fields' && ev.source === window.parent) {
      flushFields();
      try {
        window.parent.postMessage({ type: 'pharos:fields-flushed', seq: ev.data.seq }, '*');
      } catch (e) {}
    }
  });
  document.addEventListener('input', onFieldEvent, true);
  document.addEventListener('change', onFieldEvent, true);
  // Recount answers after the report's own handlers ran (they may show or hide follow-ups)
  function onCountEvent(ev){
    var el = ev && ev.target;
    if (el && getFieldKind(el) === 'checkbox') {
      var key = getFieldKey(el);
      if (key) touchedKeys[key] = true;
    }
    scheduleSections(120);
  }
  document.addEventListener('input', onCountEvent, true);
  document.addEventListener('change', onCountEvent, true);
  document.addEventListener('toggle', function(){
    var isTrustedRecent = (Date.now() - lastClickAt) <= 500;
    scheduleLayout(30, isTrustedRecent);
  }, true);
  if (typeof MutationObserver !== 'undefined' && document.body) {
    try {
      new MutationObserver(function(){ scheduleLayout(80, false); }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['hidden', 'style', 'class', 'open', 'disabled', 'aria-hidden']
      });
    } catch (e) {}
  }
  var activePop = null;
  var activeAnchor = null;
  function closeTermPop(restoreFocus){
    if (activePop && activePop.parentNode) activePop.parentNode.removeChild(activePop);
    if (activeAnchor) {
      activeAnchor.classList.remove('pharos-term-open');
      activeAnchor.setAttribute('aria-expanded', 'false');
      if (restoreFocus && typeof activeAnchor.focus === 'function') {
        try { activeAnchor.focus(); } catch (e) {}
      }
    }
    activePop = null;
    activeAnchor = null;
    setTimeout(sendHeight, 30);
  }
  function openTermPop(anchor, term, tip, fromKeyboard){
    if (activeAnchor === anchor) {
      closeTermPop(Boolean(fromKeyboard));
      return;
    }
    closeTermPop(false);
    if (!document.body) return;
    var pop = document.createElement('div');
    pop.className = 'pharos-term-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('tabindex', '-1');
    pop.setAttribute('aria-label', term ? ('Explanation of ' + term) : 'Term explanation');
    var head = document.createElement('div');
    head.className = 'pharos-term-head';
    var titleEl = document.createElement('strong');
    titleEl.className = 'pharos-term-title';
    titleEl.textContent = term || 'Plain meaning';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pharos-term-close';
    closeBtn.setAttribute('aria-label', 'Close explanation');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', function(e){
      e.stopPropagation();
      closeTermPop(true);
    });
    head.appendChild(titleEl);
    head.appendChild(closeBtn);
    pop.appendChild(head);

    var bodyEl = document.createElement('p');
    bodyEl.className = 'pharos-term-body';
    bodyEl.textContent = tip;
    pop.appendChild(bodyEl);
    // No "ask" button: Pharos does not ask agents for reports; the explanation is the whole popover.

    var docW = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0, 340);
    var docH = Math.max(document.body.scrollHeight || 0, document.documentElement.scrollHeight || 0);
    pop.style.visibility = 'hidden';
    document.body.appendChild(pop);
    var rect = anchor.getBoundingClientRect();
    var popW = pop.offsetWidth || 300;
    var popH = pop.offsetHeight || 120;
    var scrollX = window.scrollX || window.pageXOffset || 0;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var left = Math.min(Math.max(12, rect.left + scrollX), Math.max(12, docW - popW - 12));
    var top = rect.bottom + scrollY + 8;
    if (top + popH + 12 > docH && rect.top + scrollY - popH - 8 >= 8) {
      top = rect.top + scrollY - popH - 8;
    }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.visibility = 'visible';
    pop.addEventListener('focusout', function(){
      setTimeout(function(){
        if (!activePop) return;
        var ae = document.activeElement;
        if (ae && (activePop.contains(ae) || ae === activeAnchor)) return;
        closeTermPop(false);
      }, 0);
    });
    anchor.classList.add('pharos-term-open');
    anchor.setAttribute('aria-expanded', 'true');
    activePop = pop;
    activeAnchor = anchor;
    if (fromKeyboard && typeof pop.focus === 'function') {
      try { pop.focus({ preventScroll: true }); } catch (e) {}
    }
    setTimeout(sendHeight, 30);
  }
  var ROLE_SKIP_TAGS = { TD: 1, TH: 1, TR: 1, TABLE: 1, LI: 1, DT: 1, DD: 1 };
  function shouldSkipTermActivation(termEl, target){
    if (!termEl) return true;
    var termTag = termEl.tagName ? termEl.tagName.toUpperCase() : '';
    if (
      termTag === 'LABEL' ||
      termTag === 'INPUT' ||
      termTag === 'SELECT' ||
      termTag === 'TEXTAREA' ||
      termTag === 'SUMMARY' ||
      termTag === 'OPTION'
    ) {
      return true;
    }
    if (termTag === 'A' && termEl.hasAttribute('href')) return true;
    if (termTag === 'BUTTON' && !termEl.hasAttribute('data-explain')) return true;
    var hit =
      target && target.closest
        ? target.closest('a[href],button,input,select,textarea,label,summary,option')
        : null;
    if (hit && hit !== termEl) return true;
    return false;
  }
  function handleTermActivate(el, ev, fromKeyboard){
    if (!el || (ev && ev.isTrusted === false)) return;
    lastClickAt = Date.now();
    var tip = (el.getAttribute('data-tip') || '').trim();
    var term = (el.getAttribute('data-explain') || el.textContent || '').trim().slice(0, 80);
    // A term with an explanation opens it in place; nothing is sent to Pharos (it does not ask
    // agents for reports, so a click on a term never becomes a request).
    if (tip) openTermPop(el, term, tip, fromKeyboard);
  }
  function wireTermAccessibility(){
    try {
      var nodes = document.querySelectorAll('[data-tip],[data-explain]');
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (shouldSkipTermActivation(n, n)) continue;
        var tag = n.tagName ? n.tagName.toUpperCase() : '';
        if (tag !== 'BUTTON' && tag !== 'A' && !n.hasAttribute('tabindex')) {
          n.setAttribute('tabindex', '0');
          if (!n.hasAttribute('role') && !ROLE_SKIP_TAGS[tag]) n.setAttribute('role', 'button');
        }
        if (n.getAttribute('data-tip') && !n.hasAttribute('aria-expanded')) {
          n.setAttribute('aria-expanded', 'false');
        }
      }
    } catch (e) {}
  }
  function clearDiagramFocus(svg){
    if (!svg || !svg.hasAttribute('data-dg-focus')) return;
    svg.removeAttribute('data-dg-focus');
    var nodes = svg.querySelectorAll('[data-dg-node]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].removeAttribute('data-dg-selected');
      nodes[i].removeAttribute('data-dg-dim');
      nodes[i].setAttribute('aria-pressed', 'false');
    }
    var edges = svg.querySelectorAll('[data-dg-edge]');
    for (var j = 0; j < edges.length; j++) {
      edges[j].removeAttribute('data-dg-bright');
      edges[j].removeAttribute('data-dg-dim');
    }
    var notes = svg.querySelectorAll('[data-dg-note-edge]');
    for (var k = 0; k < notes.length; k++) {
      notes[k].removeAttribute('data-dg-dim');
    }
  }
  function clearAllDiagramFocus(exceptSvg){
    if (!document.querySelectorAll) return;
    var svgs = document.querySelectorAll('svg[data-pharos-dg][data-dg-focus]');
    for (var i = 0; i < svgs.length; i++) {
      if (svgs[i] !== exceptSvg) clearDiagramFocus(svgs[i]);
    }
  }
  function indexSet(raw){
    var map = {};
    var parts = String(raw || '').split(',');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (p) map[p] = true;
    }
    return map;
  }
  function clearChartFocus(svg){
    if (!svg || !svg.hasAttribute('data-ch-focus')) return;
    svg.removeAttribute('data-ch-focus');
    var focusables = svg.querySelectorAll('[data-ch-focus]');
    for (var f = 0; f < focusables.length; f++) {
      focusables[f].removeAttribute('data-ch-selected');
      focusables[f].setAttribute('aria-pressed', 'false');
    }
    var items = svg.querySelectorAll('[data-ch-item]');
    for (var i = 0; i < items.length; i++) {
      items[i].removeAttribute('data-ch-dim');
      items[i].removeAttribute('data-ch-selected');
    }
    var links = svg.querySelectorAll('[data-ch-link]');
    for (var j = 0; j < links.length; j++) {
      links[j].removeAttribute('data-ch-bright');
      links[j].removeAttribute('data-ch-dim');
    }
  }
  function clearAllChartFocus(exceptSvg){
    if (!document.querySelectorAll) return;
    var svgs = document.querySelectorAll('svg[data-pharos-ch][data-ch-focus]');
    for (var i = 0; i < svgs.length; i++) {
      if (svgs[i] !== exceptSvg) clearChartFocus(svgs[i]);
    }
  }
  function toggleChartFocus(svg, el){
    if (!svg || !el) return;
    var key = el.getAttribute('data-ch-focus');
    if (key === null) return;
    clearAllDiagramFocus(null);
    clearAllChartFocus(svg);
    if (svg.getAttribute('data-ch-focus') === key) {
      clearChartFocus(svg);
      return;
    }
    svg.setAttribute('data-ch-focus', key);
    var reachItems = indexSet(el.getAttribute('data-ch-reach-items'));
    var reachLinks = indexSet(el.getAttribute('data-ch-reach-links'));
    var focusables = svg.querySelectorAll('[data-ch-focus]');
    for (var f = 0; f < focusables.length; f++) {
      var fe = focusables[f];
      var isSel = fe.getAttribute('data-ch-focus') === key;
      fe.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      if (isSel) fe.setAttribute('data-ch-selected', '1'); else fe.removeAttribute('data-ch-selected');
    }
    var items = svg.querySelectorAll('[data-ch-item]');
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var iIdx = it.getAttribute('data-ch-item');
      if (reachItems[iIdx]) it.removeAttribute('data-ch-dim'); else it.setAttribute('data-ch-dim', '1');
    }
    var links = svg.querySelectorAll('[data-ch-link]');
    for (var j = 0; j < links.length; j++) {
      var lk = links[j];
      var lIdx = lk.getAttribute('data-ch-link');
      if (reachLinks[lIdx]) { lk.setAttribute('data-ch-bright', '1'); lk.removeAttribute('data-ch-dim'); }
      else { lk.removeAttribute('data-ch-bright'); lk.setAttribute('data-ch-dim', '1'); }
    }
  }
  function toggleDiagramFocus(svg, node){
    if (!svg || !node) return;
    var idx = node.getAttribute('data-dg-node');
    if (idx === null) return;
    clearAllChartFocus(null);
    clearAllDiagramFocus(svg);
    if (svg.getAttribute('data-dg-focus') === idx) {
      clearDiagramFocus(svg);
      return;
    }
    svg.setAttribute('data-dg-focus', idx);
    var reachNodes = indexSet(node.getAttribute('data-dg-reach-nodes'));
    var reachEdges = indexSet(node.getAttribute('data-dg-reach-edges'));
    var nodes = svg.querySelectorAll('[data-dg-node]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var nIdx = n.getAttribute('data-dg-node');
      var isSel = nIdx === idx;
      n.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      if (isSel) n.setAttribute('data-dg-selected', '1'); else n.removeAttribute('data-dg-selected');
      if (reachNodes[nIdx]) n.removeAttribute('data-dg-dim'); else n.setAttribute('data-dg-dim', '1');
    }
    var edges = svg.querySelectorAll('[data-dg-edge]');
    for (var j = 0; j < edges.length; j++) {
      var e = edges[j];
      var eIdx = e.getAttribute('data-dg-edge');
      if (reachEdges[eIdx]) { e.setAttribute('data-dg-bright', '1'); e.removeAttribute('data-dg-dim'); }
      else { e.removeAttribute('data-dg-bright'); e.setAttribute('data-dg-dim', '1'); }
    }
    var notes = svg.querySelectorAll('[data-dg-note-edge]');
    for (var k = 0; k < notes.length; k++) {
      var ne = notes[k];
      var neIdx = ne.getAttribute('data-dg-note-edge');
      if (reachEdges[neIdx]) ne.removeAttribute('data-dg-dim'); else ne.setAttribute('data-dg-dim', '1');
    }
  }
  document.addEventListener('click', function(ev){
    var target = ev.target;
    if (activePop && target && activePop.contains(target)) return;
    var dgNode = target && target.closest ? target.closest('[data-dg-node]') : null;
    if (dgNode) {
      var dgSvg = dgNode.closest ? dgNode.closest('svg[data-pharos-dg]') : null;
      if (dgSvg) {
        if (activePop) closeTermPop(false);
        toggleDiagramFocus(dgSvg, dgNode);
        return;
      }
    }
    var chEl = target && target.closest ? target.closest('[data-ch-focus]') : null;
    if (chEl) {
      var chSvg = chEl.closest ? chEl.closest('svg[data-pharos-ch]') : null;
      if (chSvg) {
        if (activePop) closeTermPop(false);
        toggleChartFocus(chSvg, chEl);
        return;
      }
    }
    clearAllDiagramFocus(null);
    clearAllChartFocus(null);
    var el = target && target.closest ? target.closest('[data-file-id]') : null;
    if (el) {
      closeTermPop(false);
      var id = el.getAttribute('data-file-id');
      if (id) window.pharos.openFile(id);
      return;
    }
    var itemEl = target && target.closest ? target.closest('[data-item-id]') : null;
    var nestedTerm = target && target.closest ? target.closest('[data-tip],[data-explain]') : null;
    if (
      itemEl &&
      !(
        nestedTerm &&
        nestedTerm !== itemEl &&
        itemEl.contains(nestedTerm) &&
        !shouldSkipTermActivation(nestedTerm, target)
      )
    ) {
      ev.preventDefault();
      closeTermPop(false);
      var itemId = itemEl.getAttribute('data-item-id');
      if (itemId) window.pharos.openItem(itemId);
      return;
    }
    var termEl = target && target.closest ? target.closest('[data-tip],[data-explain]') : null;
    if (termEl && !shouldSkipTermActivation(termEl, target) && (!ev || ev.isTrusted !== false)) {
      ev.preventDefault();
      handleTermActivate(termEl, ev, false);
      return;
    }
    if (activePop) closeTermPop(false);
  });
  document.addEventListener('keydown', function(ev){
    if (!ev) return;
    if (ev.key === 'Escape') {
      if (activePop) {
        closeTermPop(true);
        return;
      }
      clearAllDiagramFocus(null);
      clearAllChartFocus(null);
      return;
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.closest) {
      if (activePop && activePop.contains(ev.target)) return;
      var dgNode = ev.target.closest('[data-dg-node]');
      if (dgNode && ev.target === dgNode) {
        var dgSvg = dgNode.closest('svg[data-pharos-dg]');
        if (dgSvg) {
          ev.preventDefault();
          toggleDiagramFocus(dgSvg, dgNode);
          return;
        }
      }
      var chEl = ev.target.closest('[data-ch-focus]');
      if (chEl && ev.target === chEl) {
        var chSvg = chEl.closest('svg[data-pharos-ch]');
        if (chSvg) {
          ev.preventDefault();
          toggleChartFocus(chSvg, chEl);
          return;
        }
      }
      var termEl = ev.target.closest('[data-tip],[data-explain]');
      if (
        termEl &&
        ev.target === termEl &&
        !shouldSkipTermActivation(termEl, ev.target) &&
        (!ev || ev.isTrusted !== false)
      ) {
        ev.preventDefault();
        handleTermActivate(termEl, ev, true);
      }
    }
  });
  var MAX_IMAGE_SRC = 11500000;
  var MAX_IMAGES = 60;
  var SVG_STYLE_PROPS = ['fill','fill-opacity','stroke','stroke-width','stroke-opacity','stroke-dasharray','opacity','font-family','font-size','font-weight','text-anchor','dominant-baseline','color'];
  var LOCAL_FILE_IMAGE_RE = /^\\/api\\/files\\/[A-Za-z0-9._-]{1,128}\\/content(?:\\?[A-Za-z0-9._~&=%+-]{1,1024})?$/;
  function isPlainImageSrc(src){
    if (typeof src !== 'string' || src.length > MAX_IMAGE_SRC) return false;
    if (src.indexOf('data:image/') === 0) return true;
    return src.indexOf('..') === -1 && LOCAL_FILE_IMAGE_RE.test(src);
  }
  function zoomBlocked(el){
    return !!(el.closest && el.closest('a,button,[data-file-id],[data-item-id],[data-explain],[data-tip],[data-no-zoom],.pharos-term-pop'));
  }
  function svgToImageSrc(svg){
    try {
      var clone = svg.cloneNode(true);
      var from = [svg].concat([].slice.call(svg.querySelectorAll('*')));
      var to = [clone].concat([].slice.call(clone.querySelectorAll('*')));
      for (var i = 0; i < from.length && i < to.length; i++) {
        var cs = window.getComputedStyle(from[i]);
        var parts = [];
        for (var j = 0; j < SVG_STYLE_PROPS.length; j++) {
          var v = cs.getPropertyValue(SVG_STYLE_PROPS[j]);
          if (v) parts.push(SVG_STYLE_PROPS[j] + ':' + v);
        }
        if (parts.length) to[i].setAttribute('style', parts.join(';') + ';' + (to[i].getAttribute('style') || ''));
      }
      var box = svg.getBoundingClientRect();
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!clone.getAttribute('width') || /%/.test(clone.getAttribute('width'))) clone.setAttribute('width', String(Math.round(box.width) || 800));
      if (!clone.getAttribute('height') || /%/.test(clone.getAttribute('height'))) clone.setAttribute('height', String(Math.round(box.height) || 450));
      var text = new XMLSerializer().serializeToString(clone);
      return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(text)));
    } catch (e) {
      return null;
    }
  }
  function zoomableList(){
    var nodes = document.querySelectorAll('img, svg[data-zoom]');
    var list = [];
    for (var i = 0; i < nodes.length && list.length < MAX_IMAGES; i++) {
      var n = nodes[i];
      if (zoomBlocked(n) || isHiddenEl(n)) continue;
      if (n.tagName.toUpperCase() === 'IMG') {
        var src = n.getAttribute('src') || '';
        if (isPlainImageSrc(src)) list.push({ el: n, src: src, alt: n.getAttribute('alt') || '' });
      } else {
        list.push({ el: n, src: null, alt: n.getAttribute('aria-label') || n.getAttribute('data-zoom') || '' });
      }
    }
    return list;
  }
  function openImage(target){
    var list = zoomableList();
    var index = -1;
    var images = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var src = item.src || svgToImageSrc(item.el);
      if (!isPlainImageSrc(src)) continue;
      if (item.el === target) index = images.length;
      images.push({ src: src, alt: String(item.alt).slice(0, 200) });
    }
    if (index < 0) return;
    window.parent.postMessage({ type: 'pharos:open-image', src: images[index].src, alt: images[index].alt, index: index, images: images }, '*');
  }
  (function(){
    try {
      var st = document.createElement('style');
      st.setAttribute('data-pharos-zoom', '1');
      st.textContent = 'img[src^="data:image/"],img[src^="/api/files/"],svg[data-zoom]{cursor:zoom-in}a img,button img,[data-file-id] img,[data-explain] img,[data-tip] img,[data-no-zoom] img,a svg[data-zoom],button svg[data-zoom]{cursor:inherit}:where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary){border-bottom:1px dotted var(--faint,currentColor);cursor:help}:where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary):not(del):not(s):not(ins):not(u){text-decoration:none}[data-tip].pharos-term-open::after,[data-tip].pharos-term-open::before{display:none!important}.pharos-term-pop{position:absolute;z-index:9999;width:min(320px,calc(100vw - 24px));padding:12px 14px;border-radius:10px;border:1px solid #d7dbe3;background:#ffffff;color:#111315;box-shadow:0 10px 28px rgba(15,23,42,0.14);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;text-align:left}.pharos-term-pop:focus{outline:2px solid #1f4e9e;outline-offset:2px}.pharos-term-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:6px}.pharos-term-title{font-weight:700;font-size:14px;line-height:1.3}.pharos-term-close{flex:0 0 auto;width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:#5b6370;font-size:17px;line-height:1;cursor:pointer}.pharos-term-close:hover{background:#f1f3f7;color:#111315}.pharos-term-body{margin:0;font-size:13.5px;line-height:1.5;color:#464e5c}.pharos-term-foot{margin-top:10px;padding-top:8px;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end}.pharos-term-ask{border:1px solid #cfd6e4;border-radius:6px;background:#f5f8ff;color:#1f4e9e;font:600 12.5px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:5px 9px;cursor:pointer}.pharos-term-ask:hover{border-color:#1f4e9e}html.dark .pharos-term-pop{background:#171b24;color:#eef0f4;border-color:#2f3747;box-shadow:0 12px 30px rgba(0,0,0,0.45)}html.dark .pharos-term-pop:focus{outline-color:#7aa7ff}html.dark .pharos-term-close{color:#9aa3b2}html.dark .pharos-term-close:hover{background:#232936;color:#eef0f4}html.dark .pharos-term-body{color:#b4bccb}html.dark .pharos-term-foot{border-top-color:#293040}html.dark .pharos-term-ask{background:#17233b;border-color:#324a78;color:#7aa7ff}html.dark .pharos-term-ask:hover{border-color:#7aa7ff}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  })();
  document.addEventListener('click', function(ev){
    // Pharos itself opens the picture only right after the owner clicked in this frame
    if (!ev || ev.defaultPrevented) return;
    var t = ev.target;
    if (!t || !t.closest) return;
    var target = t.tagName && t.tagName.toUpperCase() === 'IMG' ? t : t.closest('svg[data-zoom]');
    if (!target || zoomBlocked(target)) return;
    lastClickAt = Date.now();
    openImage(target);
  });
  // Wheel hand-off: the frame is as tall as the report, so the page scrolls, not the frame.
  // Some browsers (Safari) do not pass a wheel out of a sandboxed frame; when nothing under the
  // pointer can scroll up or down, an up-and-down wheel goes to Pharos, which scrolls the page.
  // A mostly sideways wheel is never touched: it reaches wide tables, and at the edge the
  // browser's own two-finger swipe back and forward.
  function wheelRoom(el, dy, isRoot){
    if (!el || el.nodeType !== 1) return false;
    if (!isRoot) {
      var st = null;
      try { st = window.getComputedStyle(el); } catch (e) { return false; }
      if (!st || !/(auto|scroll|overlay)/.test(st.overflowY)) return false;
    }
    var top = el.scrollTop || 0;
    if (dy > 0) return top + el.clientHeight < el.scrollHeight - 1;
    return top > 0;
  }
  function wheelStaysInside(ev, dy){
    var root = document.scrollingElement || document.documentElement;
    for (var el = ev.target; el && el.nodeType === 1; el = el.parentElement || (el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null)) {
      if (el === root || el === document.body || el === document.documentElement) continue;
      if (wheelRoom(el, dy, false)) return true;
    }
    return wheelRoom(root, dy, true);
  }
  window.__pharosWheelReady = true;
  window.addEventListener('wheel', function(ev){
    if (!ev || ev.defaultPrevented || ev.ctrlKey || ev.metaKey) return;
    // A wheel that cannot be stopped is already being scrolled by the browser: never scroll twice
    if (ev.cancelable === false) return;
    var dx = Number(ev.deltaX) || 0;
    var dy = Number(ev.deltaY) || 0;
    // Only a wheel that goes mostly up or down is handed on; sideways stays with the browser
    if (Math.abs(dy) <= Math.abs(dx)) return;
    if (wheelStaysInside(ev, dy)) return;
    ev.preventDefault();
    try {
      window.parent.postMessage({ type: 'pharos:wheel', deltaY: dy, deltaMode: Number(ev.deltaMode) || 0 }, '*');
    } catch (e) {}
  }, { passive: false });
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(function(){ scheduleLayout(40, false); });
    if (document.body) ro.observe(document.body);
  }
  window.addEventListener('resize', function(){ scheduleLayout(80, false); });
${PHAROS_MEDIA_RUNTIME_BODY}
  window.addEventListener('load', function(){
    wireTermAccessibility();
    wireVideoAndMotion();
    sendHeight(false);
    scheduleSections(0);
    requestFields();
  });
  document.addEventListener('load', function(ev){
    if (ev && ev.target && (ev.target.tagName === 'IMG' || ev.target.tagName === 'VIDEO')) scheduleLayout(40, false);
  }, true);
  document.addEventListener('loadedmetadata', function(ev){
    if (ev && ev.target && ev.target.tagName === 'VIDEO') scheduleLayout(40, false);
  }, true);
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
    document.fonts.ready.then(function(){ sendLayout(); }, function(){});
  }
  if (document.readyState === 'complete') {
    wireTermAccessibility();
    wireVideoAndMotion();
    requestFields();
  }
${PHAROS_PICK_BLOCK}
  wireTermAccessibility();
  wireVideoAndMotion();
  setTimeout(sendHeight, 60);
  setTimeout(sendHeight, 250);
  scheduleSections(60);
})();
</script>`;

const INJECTED_SCRIPT_ATTR_RE =
  /\bdata-pharos-(?:bridge|media-runtime)\s*=\s*["']?1["']?/i;
const INJECTED_STYLE_ATTR_RE =
  /\bdata-pharos-(?:editorial|frame)\s*=\s*["']?1["']?/i;

/**
 * Strips any Pharos-injected CSP meta tags, bridge/media runtime scripts, and Pharos editorial/frame
 * stylesheets using the HTML-aware tag scanner so identical tokens inside script strings, comments,
 * or `<textarea>` examples are never altered.
 */
export function stripPharosInjectedRuntime(html: string): string {
  const tags = scanHtmlTags(html);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const tag of tags) {
    if (tag.isClosing) continue;
    let removeEnd: number | null = null;
    if (tag.name === 'meta' && isCspMetaTag(tag.raw)) {
      removeEnd = tag.end;
    } else if (tag.name === 'script' && INJECTED_SCRIPT_ATTR_RE.test(tag.raw)) {
      removeEnd = tag.bodyEnd;
    } else if (tag.name === 'style' && INJECTED_STYLE_ATTR_RE.test(tag.raw)) {
      removeEnd = tag.bodyEnd;
    }
    if (removeEnd !== null) {
      let start = tag.start;
      let end = removeEnd;
      // Eat horizontal whitespace and at most one trailing newline (or one leading newline if none trailing)
      while (end < html.length && (html[end] === ' ' || html[end] === '\t')) end += 1;
      if (html[end] === '\r' && html[end + 1] === '\n') {
        end += 2;
      } else if (html[end] === '\n') {
        end += 1;
      } else if (start > 0 && html[start - 1] === '\n') {
        start -= 1;
        if (start > 0 && html[start - 1] === '\r') start -= 1;
      }
      ranges.push({ start, end });
    }
  }
  if (ranges.length === 0) return html.trim();
  let out = '';
  let cursor = 0;
  for (const r of ranges) {
    const start = Math.max(cursor, r.start);
    if (start > cursor) out += html.slice(cursor, start);
    cursor = Math.max(cursor, r.end);
  }
  out += html.slice(cursor);
  return out.trim();
}

/**
 * Canonicalizes stripped report HTML for revision-equality comparisons using the HTML-aware
 * structure scanner so republishing an identical document over a legacy stored copy (which may
 * have had a synthesized empty `<head>` or extra whitespace after `<head>`) never creates a false
 * revision bump, without altering literal HTML inside `<textarea>` or `<script>` strings.
 */
export function canonicalizeReportHtmlForCompare(html: string): string {
  let out = stripPharosInjectedRuntime(html).replace(/\r\n/g, '\n');
  const { firstHtml, headOpen, headClose } = analyzeHtmlDocumentStructure(out);
  if (headOpen && headClose && out.slice(headOpen.end, headClose.start).trim() === '') {
    let start = headOpen.start;
    let end = headClose.end;
    if (firstHtml && out.slice(firstHtml.end, start).trim() === '') {
      start = firstHtml.end;
    }
    while (end < out.length && (out[end] === ' ' || out[end] === '\t')) end += 1;
    if (out[end] === '\n') end += 1;
    out = `${out.slice(0, start)}\n${out.slice(end)}`;
  } else if (headOpen) {
    let afterHead = headOpen.end;
    while (
      afterHead < out.length &&
      (out[afterHead] === ' ' || out[afterHead] === '\t' || out[afterHead] === '\n')
    ) {
      afterHead += 1;
    }
    if (afterHead > headOpen.end) {
      out = `${out.slice(0, headOpen.end)}\n${out.slice(afterHead)}`;
    }
  }
  return out.trim();
}

/**
 * Prepares validated report HTML for persistence in SQLite/revisions without embedding the
 * ~165 KB Pharos bridge or display frame styles (both are injected deterministically on read).
 */
export function prepareStoredReportHtml(html: string, title: string): string {
  const clean = stripPharosInjectedRuntime(html.trim());
  const hasHtmlRoot = scanHtmlTags(clean).some((t) => !t.isClosing && t.name === 'html');
  if (hasHtmlRoot) return clean;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlAttr(title)}</title>
</head>
<body>
${clean}
</body>
</html>`;
}

export interface NormalizeVisualReportOptions {
  /** Exact validated http(s)://host[:port] server origin allowed in `img-src` / `media-src` for opaque sandboxed iframes. */
  mediaOrigin?: string;
}

export function normalizeVisualReportHtml(
  html: string,
  title: string,
  options?: NormalizeVisualReportOptions,
): string {
  let doc = stripAuthorCspMetaTags(html.trim());
  const hasHtmlRoot = scanHtmlTags(doc).some((t) => !t.isClosing && t.name === 'html');
  const cspMetaContent = buildReportCspMeta(options?.mediaOrigin);
  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${cspMetaContent}" />`;

  if (!hasHtmlRoot) {
    doc = `<!doctype html>
<html lang="en">
<head>
${cspTag}
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlAttr(title)}</title>
</head>
<body>
${doc}
</body>
</html>`;
  } else {
    doc = injectCspMetaAtTopOfHead(doc, cspTag);
  }

  // Only a real <script data-pharos-bridge="1"> tag counts: a report's own script may name the
  // marker in a selector (`script[data-pharos-bridge="1"]`), and treating that text as the bridge
  // left the report with no bridge at all (no height, no theme).
  const hasBridgeMarker = BRIDGE_SCRIPT_TAG_RE.test(doc);
  // A report that carries its own copy of the bridge sends height and file clicks itself; the words
  // must sit inside a script, not in the report's text or a code sample.
  const scriptText = scriptBodies(doc);
  const hasCustomBridge = scriptText.includes('pharos:open-file') && scriptText.includes('pharos:height');

  if (hasBridgeMarker) {
    doc = doc.replace(
      /<script\b[^>]*data-pharos-bridge="1"[^>]*>[\s\S]*?<\/script>/i,
      () => PHAROS_BRIDGE_SCRIPT,
    );
  } else if (!hasCustomBridge) {
    const { lastBodyClose } = analyzeHtmlDocumentStructure(doc);
    if (lastBodyClose) {
      doc = `${doc.slice(0, lastBodyClose.start)}${PHAROS_BRIDGE_SCRIPT}\n${doc.slice(lastBodyClose.start)}`;
    } else {
      doc = `${doc}\n${PHAROS_BRIDGE_SCRIPT}`;
    }
  } else if (
    PHAROS_MEDIA_RUNTIME_TAG_RE.test(doc) ||
    hasDeclarativeMotions(doc) ||
    hasDeclarativeCharts(doc) ||
    /\bdata-pharos-chart-compiled\b/i.test(doc) ||
    /\bclass\s*=\s*["'][^"']*\bvideo-brief\b/i.test(doc) ||
    /\bdata-pharos-(?:impulse|player)\b/i.test(doc) ||
    /\bdata-(?:file|item)-id\s*=/i.test(doc) ||
    (/\bid\s*=\s*["'][^"']*_wrap["']/i.test(doc) && /\bid\s*=\s*["'][^"']*_stage["']/i.test(doc))
  ) {
    // Reports carrying a custom bridge still need the lightweight media/motion/player/citation runtime
    // (refreshed cleanly if an older standalone runtime was previously saved with the report).
    if (PHAROS_MEDIA_RUNTIME_TAG_RE.test(doc)) {
      doc = doc.replace(
        /<script\b[^>]*\bdata-pharos-media-runtime\s*=\s*["']?1["']?[^>]*>[\s\S]*?<\/script>/i,
        () => PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT,
      );
    } else {
      const { lastBodyClose } = analyzeHtmlDocumentStructure(doc);
      if (lastBodyClose) {
        doc = `${doc.slice(0, lastBodyClose.start)}${PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT}\n${doc.slice(lastBodyClose.start)}`;
      } else {
        doc = `${doc}\n${PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT}`;
      }
    }
  }

  return doc;
}
