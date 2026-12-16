export const PHAROS_MEDIA_RUNTIME_MARKER = 'data-pharos-media-runtime="1"';
export const PHAROS_MEDIA_RUNTIME_TAG_RE =
  /<script\b[^>]*\bdata-pharos-media-runtime\s*=\s*["']?1["']?[^>]*>/i;

export const PHAROS_MEDIA_RUNTIME_BODY = `
  function fmtMoClock(sec){
    var s = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function wireVideoAndMotion(){
    var reducedMotion = false;
    try {
      reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {}

    // 1. Swiss Base Kit .video-brief chapter seeking ([data-seek="<seconds>"])
    var briefs = document.querySelectorAll('.video-brief');
    for (var bi = 0; bi < briefs.length; bi++) {
      (function(brief){
        if (brief.__pharosVideoWired) return;
        brief.__pharosVideoWired = true;
        var media = brief.querySelector('video, audio');
        var btns = [].slice.call(brief.querySelectorAll('[data-seek]'));
        var chapWrap = brief.querySelector('.video-chapters');
        if (chapWrap && btns.length >= 6) chapWrap.setAttribute('data-vb-cols', '2');
        if (!media || !btns.length) return;
        var marks = btns.map(function(b){
          return { el: b, sec: Math.max(0, parseFloat(b.getAttribute('data-seek') || '0') || 0) };
        });
        function syncPressed(curSec){
          var activeIdx = 0;
          for (var i = 0; i < marks.length; i++) {
            if (curSec + 0.15 >= marks[i].sec) activeIdx = i;
          }
          for (var j = 0; j < marks.length; j++) {
            marks[j].el.setAttribute('aria-pressed', j === activeIdx ? 'true' : 'false');
          }
        }
        for (var i = 0; i < marks.length; i++) {
          (function(mark){
            mark.el.addEventListener('click', function(){
              try { media.currentTime = mark.sec; } catch (e) {}
              syncPressed(mark.sec);
              try {
                var p = media.play();
                if (p && typeof p.catch === 'function') p.catch(function(){});
              } catch (e) {}
            });
          })(marks[i]);
        }
        media.addEventListener('timeupdate', function(){ syncPressed(media.currentTime || 0); });
        syncPressed(0);
      })(briefs[bi]);
    }

    // 2. Unified Swiss player skin for Impulse interactive video players (v1.3 / v1.4 / future semantic slots)
    (function enhanceImpulsePlayers(){
      if (!document.querySelectorAll) return;
      function hasClassSuffix(el, suffix){
        if (!el || !el.getAttribute) return false;
        var cls = String(el.getAttribute('class') || '').trim();
        if (!cls) return false;
        var parts = cls.split(/\\s+/);
        for (var i = 0; i < parts.length; i++) {
          var tok = parts[i];
          if (tok.length > suffix.length && tok.slice(tok.length - suffix.length) === suffix) return true;
        }
        return false;
      }
      function findFirstBySuffix(root, suffix){
        if (!root || !root.querySelectorAll) return null;
        var list = root.querySelectorAll('[class*="' + suffix + '"]');
        for (var i = 0; i < list.length; i++) {
          if (hasClassSuffix(list[i], suffix)) return list[i];
        }
        return null;
      }
      function domDepth(el){
        var d = 0;
        for (var cur = el; cur && cur.parentElement; cur = cur.parentElement) d++;
        return d;
      }
      var candidates = [];
      function addWrap(el){
        if (!el || el.nodeType !== 1) return;
        if (el.closest && el.closest('pre,code')) return;
        if (candidates.indexOf(el) === -1) candidates.push(el);
      }
      var explicit = document.querySelectorAll('[data-pharos-player="impulse"]');
      for (var ei = 0; ei < explicit.length; ei++) addWrap(explicit[ei]);
      var impulseHosts = document.querySelectorAll('[data-pharos-impulse]');
      for (var hi = 0; hi < impulseHosts.length; hi++) {
        var foundId = impulseHosts[hi].querySelectorAll('[id$="_wrap"]');
        for (var fi = 0; fi < foundId.length; fi++) addWrap(foundId[fi]);
        var foundCls = impulseHosts[hi].querySelectorAll('[class*="-wrap"]');
        for (var fci = 0; fci < foundCls.length; fci++) {
          if (hasClassSuffix(foundCls[fci], '-wrap')) addWrap(foundCls[fci]);
        }
      }
      var standaloneWraps = document.querySelectorAll('[id$="_wrap"]');
      for (var wi = 0; wi < standaloneWraps.length; wi++) {
        var sw = standaloneWraps[wi];
        if (sw.querySelector('[id$="_stage"]') && (findFirstBySuffix(sw, '-ctrl') || sw.querySelector('[id$="_scenes"]') || findFirstBySuffix(sw, '-scenes'))) {
          addWrap(sw);
        }
      }
      // Process innermost candidate wrappers first so outer .video-wrap containers never steal or double-bind controls
      candidates.sort(function(a, b){ return domDepth(b) - domDepth(a); });

      for (var ci = 0; ci < candidates.length; ci++) {
        (function(wrap){
          var frame = wrap.querySelector('[data-pharos-player-slot="stage"]') || wrap.querySelector('[id$="_frame"]') || findFirstBySuffix(wrap, '-frame');
          var ctrl = wrap.querySelector('[data-pharos-player-slot="controls"]') || findFirstBySuffix(wrap, '-ctrl');
          if (!frame || !ctrl) return;
          if (!wrap.__pharosImpulseSkinned && (ctrl.__pharosImpulseCtrlSkinned || frame.__pharosImpulseFrameSkinned)) return;
          var tb = wrap.querySelector('[data-pharos-player-slot="toolbar"]') || findFirstBySuffix(wrap, '-tb');
          var scenes = wrap.querySelector('[data-pharos-player-slot="chapters"]') || wrap.querySelector('[id$="_scenes"]') || findFirstBySuffix(wrap, '-scenes');
          var meta = wrap.querySelector('[data-pharos-player-slot="meta"]') || findFirstBySuffix(wrap, '-meta');
          var hud = frame.querySelector('[data-pharos-player-slot="hud"]') || frame.querySelector('[id$="_hud"]') || findFirstBySuffix(frame, '-hud');
          var playBtn = ctrl.querySelector('[data-pharos-player-slot="play"]') || ctrl.querySelector('[id$="_play"]') || ctrl.querySelector('button');
          var rateBtn = ctrl.querySelector('[data-pharos-player-slot="rate"]') || ctrl.querySelector('[id$="_rate"]');
          var scrubEl = ctrl.querySelector('[data-pharos-player-slot="scrub"]') || ctrl.querySelector('input[type="range"]');
          var timeEl = ctrl.querySelector('[data-pharos-player-slot="time"]') || ctrl.querySelector('[id$="_time"]') || findFirstBySuffix(ctrl, '-time');
          var sfxBtn = wrap.querySelector('[id$="_sfxBtn"]');
          var xrayBtn = wrap.querySelector('[id$="_xrayBtn"]');
          var xrayEl = frame.querySelector('[id$="_xray"]') || findFirstBySuffix(frame, '-xray');

          function makeSvgEl(tag, attrs){
            var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (var k in attrs) {
              if (Object.prototype.hasOwnProperty.call(attrs, k)) el.setAttribute(k, String(attrs[k]));
            }
            return el;
          }
          function makePlayerIcon(kind){
            var svg = makeSvgEl('svg', {
              viewBox: '0 0 16 16',
              width: '14',
              height: '14',
              fill: 'none',
              stroke: 'currentColor',
              'stroke-width': '1.4',
              'stroke-linecap': 'square',
              'aria-hidden': 'true'
            });
            svg.setAttribute('class', 'pharos-pl-ic');
            if (kind === 'sliders') {
              svg.appendChild(makeSvgEl('line', { x1: 2, y1: 4, x2: 14, y2: 4 }));
              svg.appendChild(makeSvgEl('rect', { x: 9, y: 2.5, width: 3, height: 3, fill: 'var(--ph-pl-surface)' }));
              svg.appendChild(makeSvgEl('line', { x1: 2, y1: 8, x2: 14, y2: 8 }));
              svg.appendChild(makeSvgEl('rect', { x: 4, y: 6.5, width: 3, height: 3, fill: 'var(--ph-pl-surface)' }));
              svg.appendChild(makeSvgEl('line', { x1: 2, y1: 12, x2: 14, y2: 12 }));
              svg.appendChild(makeSvgEl('rect', { x: 8, y: 10.5, width: 3, height: 3, fill: 'var(--ph-pl-surface)' }));
            } else if (kind === 'speed') {
              svg.appendChild(makeSvgEl('path', { d: 'M2.5 11.5a5.5 5.5 0 1 1 11 0' }));
              svg.appendChild(makeSvgEl('line', { x1: 8, y1: 10.5, x2: 11.2, y2: 6.8 }));
              svg.appendChild(makeSvgEl('circle', { cx: 8, cy: 10.5, r: 1, fill: 'currentColor', stroke: 'none' }));
            } else if (kind === 'auto') {
              svg.appendChild(makeSvgEl('path', { d: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10' }));
            } else if (kind === 'desktop') {
              svg.appendChild(makeSvgEl('rect', { x: 2, y: 3.5, width: 12, height: 7.5 }));
              svg.appendChild(makeSvgEl('line', { x1: 5.5, y1: 13, x2: 10.5, y2: 13 }));
            } else if (kind === 'tablet') {
              svg.appendChild(makeSvgEl('rect', { x: 3, y: 2.5, width: 10, height: 11 }));
              svg.appendChild(makeSvgEl('line', { x1: 7.2, y1: 11.2, x2: 8.8, y2: 11.2 }));
            } else if (kind === 'mobile') {
              svg.appendChild(makeSvgEl('rect', { x: 4.5, y: 2, width: 7, height: 12 }));
              svg.appendChild(makeSvgEl('line', { x1: 7.2, y1: 11.8, x2: 8.8, y2: 11.8 }));
            } else if (kind === 'sfx-on') {
              svg.appendChild(makeSvgEl('polygon', { points: '2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10', fill: 'currentColor', stroke: 'none' }));
              svg.appendChild(makeSvgEl('path', { d: 'M11.2 5.6a3.2 3.2 0 0 1 0 4.8' }));
              svg.appendChild(makeSvgEl('path', { d: 'M13.1 3.8a5.8 5.8 0 0 1 0 8.4' }));
            } else if (kind === 'sfx-off') {
              svg.appendChild(makeSvgEl('polygon', { points: '2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10', fill: 'currentColor', stroke: 'none' }));
              svg.appendChild(makeSvgEl('line', { x1: 11, y1: 5.5, x2: 14.5, y2: 10.5 }));
              svg.appendChild(makeSvgEl('line', { x1: 14.5, y1: 5.5, x2: 11, y2: 10.5 }));
            } else if (kind === 'xray') {
              svg.appendChild(makeSvgEl('rect', { x: 2.5, y: 2.5, width: 11, height: 11 }));
              svg.appendChild(makeSvgEl('line', { x1: 2.5, y1: 8, x2: 13.5, y2: 8 }));
              svg.appendChild(makeSvgEl('line', { x1: 8, y1: 2.5, x2: 8, y2: 13.5 }));
            }
            return svg;
          }

          var formattingChapters = false;
          function formatChapters(){
            if (!scenes || formattingChapters) return;
            formattingChapters = true;
            try {
              var btns = scenes.querySelectorAll('button');
              if (btns.length >= 6) scenes.setAttribute('data-pharos-pl-cols', '2');
              else scenes.removeAttribute('data-pharos-pl-cols');
              var usesActiveClass = false;
              for (var ai = 0; ai < btns.length; ai++) {
                if (btns[ai].classList && btns[ai].classList.contains('active')) {
                  usesActiveClass = true;
                  break;
                }
              }
              for (var i = 0; i < btns.length; i++) {
                var btn = btns[i];
                var numStr = String(i + 1);
                var paddedNum = numStr.length < 2 ? '0' + numStr : numStr;
                btn.setAttribute('data-pharos-player-slot', 'chapter');
                if (usesActiveClass) {
                  if (btn.classList && btn.classList.contains('active')) btn.setAttribute('aria-current', 'step');
                  else btn.removeAttribute('aria-current');
                }
                var existingIdx = btn.querySelector('.pharos-pl-ch-idx');
                var existingLab = btn.querySelector('.pharos-pl-ch-lab');
                if (btn.getAttribute('data-pharos-ch-formatted') === '1' && existingIdx && existingLab) {
                  if (existingIdx.textContent !== paddedNum) existingIdx.textContent = paddedNum;
                  continue;
                }
                var raw = String(btn.textContent || '').replace(/\\s+/g, ' ').trim();
                var layoutMatch = /\\s*\\[([a-z][a-z0-9]*(?:-[a-z0-9]+)+|chambers)\\]\\s*$/.exec(raw);
                var title = raw;
                if (layoutMatch) {
                  btn.setAttribute('data-pharos-layout', layoutMatch[1]);
                  title = raw.slice(0, layoutMatch.index).trim();
                }
                var leadNumMatch = /^(0?\\d{1,2})\\s*(?:[.)\\u00b7:\\u2013\\u2014-])\\s+/.exec(title);
                if (leadNumMatch && Number(leadNumMatch[1]) === i + 1) {
                  title = title.slice(leadNumMatch[0].length).trim();
                }
                if (!title) title = 'Scene ' + (i + 1);
                btn.setAttribute('title', title);
                while (btn.firstChild) btn.removeChild(btn.firstChild);
                var idxSpan = document.createElement('span');
                idxSpan.className = 'pharos-pl-ch-idx';
                idxSpan.textContent = paddedNum;
                var labSpan = document.createElement('span');
                labSpan.className = 'pharos-pl-ch-lab';
                labSpan.textContent = title;
                btn.appendChild(idxSpan);
                btn.appendChild(labSpan);
                btn.setAttribute('data-pharos-ch-formatted', '1');
              }
            } finally {
              formattingChapters = false;
            }
          }

          if (wrap.__pharosImpulseSkinned) {
            formatChapters();
            return;
          }
          wrap.__pharosImpulseSkinned = true;
          ctrl.__pharosImpulseCtrlSkinned = true;
          frame.__pharosImpulseFrameSkinned = true;
          wrap.setAttribute('data-pharos-player-skinned', '1');
          frame.setAttribute('data-pharos-player-slot', 'stage');
          ctrl.setAttribute('data-pharos-player-slot', 'controls');
          if (playBtn) playBtn.setAttribute('data-pharos-player-slot', 'play');
          if (rateBtn) rateBtn.setAttribute('data-pharos-player-slot', 'rate');
          if (scrubEl) scrubEl.setAttribute('data-pharos-player-slot', 'scrub');
          if (timeEl) timeEl.setAttribute('data-pharos-player-slot', 'time');
          if (scenes) scenes.setAttribute('data-pharos-player-slot', 'chapters');
          if (tb) {
            tb.setAttribute('data-pharos-player-slot', 'toolbar');
            var tbBtns = tb.querySelectorAll('button');
            for (var ti = 0; ti < tbBtns.length; ti++) tbBtns[ti].setAttribute('data-pharos-player-btn', '1');
            var vbadgeNodes = tb.querySelectorAll('[class*="-vbadge"]');
            for (var vi = 0; vi < vbadgeNodes.length; vi++) {
              if (hasClassSuffix(vbadgeNodes[vi], '-vbadge')) vbadgeNodes[vi].setAttribute('data-pharos-player-vibe', '1');
            }
          }
          if (meta) meta.setAttribute('data-pharos-player-slot', 'meta');
          if (hud) hud.setAttribute('data-pharos-player-slot', 'hud');

          var dismissCover = function(){};

          function isSafeCoverUrl(raw){
            if (typeof raw !== 'string') return false;
            var s = raw.trim();
            if (!s || /[\\r\\n\\t\\x00-\\x1f]/.test(s)) return false;
            if (/^\\/api\\/files\\/[A-Za-z0-9_%-]+\\/content(?:[?#].*)?$/.test(s)) return true;
            if (/^https?:\\/\\/\\S+$/i.test(s)) return true;
            if (/^data:image\\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+\\/=]+$/i.test(s)) return true;
            return false;
          }
          function readFirstPoster(el, names){
            if (!el || !el.getAttribute) return '';
            for (var i = 0; i < names.length; i++) {
              var v = el.getAttribute(names[i]);
              if (isSafeCoverUrl(v)) return String(v).trim();
            }
            return '';
          }
          function isAmbiguousMultiPlayerContainer(el){
            if (!el || el === wrap || !el.querySelectorAll) return false;
            var controls = el.querySelectorAll('[id$="_ctrl"], [class*="-ctrl"]');
            var playerCount = 0;
            for (var ci2 = 0; ci2 < controls.length; ci2++) {
              var c2 = controls[ci2];
              if (c2 && c2.querySelector && c2.querySelector('input[type="range"]')) {
                playerCount++;
                if (playerCount > 1) return true;
              }
            }
            return false;
          }
          function resolveOwnedPosters(startEl){
            var DESKTOP_ATTRS = ['data-pharos-poster', 'data-impulse-poster', 'data-poster-src'];
            var MOBILE_ATTRS = ['data-pharos-poster-mobile', 'data-impulse-poster-mobile'];
            var cur = startEl;
            var hops = 0;
            while (cur && cur.nodeType === 1 && hops < 6) {
              var tag = cur.tagName ? cur.tagName.toUpperCase() : '';
              if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') break;
              if (cur !== startEl) {
                if (
                  cur.getAttribute('data-pharos-player-skinned') === '1' ||
                  cur.getAttribute('data-pharos-player') === 'impulse'
                ) {
                  break;
                }
                if (isAmbiguousMultiPlayerContainer(cur)) break;
              }
              var d = readFirstPoster(cur, DESKTOP_ATTRS);
              var m = readFirstPoster(cur, MOBILE_ATTRS);
              if (d || m) return { desktop: d, mobile: m };
              if ((cur.hasAttribute && cur.hasAttribute('data-pharos-impulse')) || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'FIGURE') break;
              cur = cur.parentElement;
              hops++;
            }
            return { desktop: '', mobile: '' };
          }
          var ownedPosters = resolveOwnedPosters(wrap);
          var posterDesktop = ownedPosters.desktop;
          var posterMobile = ownedPosters.mobile;

          if ((posterDesktop || posterMobile) && !frame.querySelector('[data-pharos-player-slot="cover"]')) {
            var coverBtn = document.createElement('button');
            coverBtn.type = 'button';
            coverBtn.className = 'pharos-pl-cover';
            coverBtn.setAttribute('data-pharos-player-slot', 'cover');
            coverBtn.setAttribute('aria-label', 'Play video');
            coverBtn.setAttribute('title', 'Play video');
            var coverImg = document.createElement('img');
            coverImg.className = 'pharos-pl-cover-img';
            coverImg.alt = '';
            coverImg.setAttribute('decoding', 'async');
            var coverPlay = document.createElement('span');
            coverPlay.className = 'pharos-pl-cover-play';
            coverPlay.setAttribute('aria-hidden', 'true');
            coverBtn.appendChild(coverImg);
            coverBtn.appendChild(coverPlay);

            var coverDismissed = false;
            var failedPosterUrls = Object.create(null);
            var activePosterUrl = '';

            dismissCover = function(){
              if (coverDismissed) return;
              var hadFocus = Boolean(
                document.activeElement &&
                (document.activeElement === coverBtn || coverBtn.contains(document.activeElement)),
              );
              coverDismissed = true;
              coverBtn.hidden = true;
              coverBtn.setAttribute('data-pharos-cover-hidden', '1');
              if (hadFocus) {
                var focusTarget = playBtn || scrubEl || wrap;
                if (focusTarget && typeof focusTarget.focus === 'function') {
                  try { focusTarget.focus(); } catch (e) {}
                }
              }
            };

            function isMobileStage(){
              return Boolean(
                (frame.classList && frame.classList.contains('mobile')) ||
                String(frame.getAttribute('data-vp') || '').toLowerCase() === 'mobile',
              );
            }
            function chooseCoverUrl(){
              var primary = isMobileStage() ? (posterMobile || posterDesktop) : (posterDesktop || posterMobile);
              var fallback = primary === posterMobile ? posterDesktop : posterMobile;
              if (primary && !failedPosterUrls[primary]) return primary;
              if (fallback && !failedPosterUrls[fallback]) return fallback;
              return '';
            }
            function syncCoverUrl(){
              if (coverDismissed) return;
              var nextUrl = chooseCoverUrl();
              if (!nextUrl) {
                dismissCover();
                return;
              }
              if (activePosterUrl !== nextUrl) {
                activePosterUrl = nextUrl;
                coverImg.setAttribute('src', nextUrl);
                coverBtn.setAttribute('data-pharos-cover-variant', nextUrl === posterMobile && posterMobile !== posterDesktop ? 'mobile' : 'desktop');
              }
            }

            coverImg.addEventListener('error', function(){
              if (activePosterUrl) failedPosterUrls[activePosterUrl] = true;
              activePosterUrl = '';
              syncCoverUrl();
            });
            coverBtn.addEventListener('keydown', function(ev){
              if (!ev) return;
              if (ev.key === ' ' || ev.code === 'Space') {
                ev.preventDefault();
                ev.stopPropagation();
                coverBtn.click();
              }
            });
            coverBtn.addEventListener('click', function(){
              dismissCover();
              if (playBtn) {
                var alreadyPlaying = /pause/i.test(String(playBtn.textContent || ''));
                if (!alreadyPlaying) playBtn.click();
                if (typeof playBtn.focus === 'function') {
                  try { playBtn.focus(); } catch (e) {}
                }
              }
            });

            syncCoverUrl();
            if (!coverDismissed) {
              frame.appendChild(coverBtn);
              if (typeof MutationObserver !== 'undefined') {
                try {
                  var coverMo = new MutationObserver(syncCoverUrl);
                  coverMo.observe(frame, { attributes: true, attributeFilter: ['class', 'data-vp'] });
                } catch (e) {}
              }
            }
          }

          function syncPlayState(){
            if (!playBtn) return;
            var isOn = /pause/i.test(String(playBtn.textContent || ''));
            playBtn.setAttribute('data-pharos-playing', isOn ? '1' : '0');
            playBtn.setAttribute('aria-label', isOn ? 'Pause' : 'Play');
            playBtn.setAttribute('title', isOn ? 'Pause (Space)' : 'Play (Space)');
            if (isOn) dismissCover();
          }
          if (playBtn) {
            syncPlayState();
            playBtn.addEventListener('click', function(){
              dismissCover();
              setTimeout(syncPlayState, 0);
            });
            if (typeof MutationObserver !== 'undefined') {
              try {
                var playMo = new MutationObserver(syncPlayState);
                playMo.observe(playBtn, { childList: true, characterData: true, subtree: true });
              } catch (e) {}
            }
          }
          if (scenes) {
            scenes.addEventListener('click', function(){ dismissCover(); });
          }

          // Impulse boots with clock.seek(0.45) for thumbnail capture, leaving the scrubber thumb
          // visibly off 0:00 and clipping the opening spoken word on first Play. Reset cleanly to
          // 0:00 when the slider declared value="0" and the user has not interacted yet.
          var userTouchedTimeline = false;
          var resettingCursor = false;
          function markTimelineTouched(){
            if (!resettingCursor) {
              userTouchedTimeline = true;
              dismissCover();
            }
          }
          wrap.addEventListener('keydown', function(ev){
            if (!ev) return;
            var tgt = ev.target;
            if (tgt && tgt.closest && tgt.closest('[data-pharos-player-slot="drawer"], [data-pharos-player-slot="options"]')) {
              return;
            }
            if (ev.code === 'Space' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || /^[1-9]$/.test(ev.key || '')) {
              userTouchedTimeline = true;
              dismissCover();
            }
          }, true);
          if (scrubEl) {
            var initValAttr = scrubEl.getAttribute('value');
            var defaultStartZero =
              initValAttr === null ||
              initValAttr === '' ||
              Math.abs(parseFloat(initValAttr) || 0) < 0.01;
            scrubEl.addEventListener('pointerdown', markTimelineTouched);
            scrubEl.addEventListener('mousedown', markTimelineTouched);
            scrubEl.addEventListener('keydown', function(ev){
              if (!ev) return;
              var k = ev.key || '';
              if (
                k === 'ArrowLeft' ||
                k === 'ArrowRight' ||
                k === 'ArrowUp' ||
                k === 'ArrowDown' ||
                k === 'Home' ||
                k === 'End' ||
                k === 'PageUp' ||
                k === 'PageDown'
              ) {
                markTimelineTouched();
              }
            });
            scrubEl.addEventListener('input', markTimelineTouched);
            if (playBtn) playBtn.addEventListener('click', markTimelineTouched);
            if (scenes) scenes.addEventListener('click', markTimelineTouched);
            function resetInitialCursor(){
              if (userTouchedTimeline || !defaultStartZero) return;
              var isOn = Boolean(playBtn && /pause/i.test(String(playBtn.textContent || '')));
              if (isOn) return;
              var minVal = parseFloat(scrubEl.getAttribute('min') || '0') || 0;
              var curVal = parseFloat(scrubEl.value || '0');
              if (isFinite(curVal) && curVal > minVal && curVal <= minVal + 1.0) {
                resettingCursor = true;
                try {
                  scrubEl.value = String(minVal);
                  scrubEl.dispatchEvent(new Event('input', { bubbles: true }));
                } catch (e) {} finally {
                  resettingCursor = false;
                }
              }
            }
            resetInitialCursor();
            setTimeout(resetInitialCursor, 0);
          }

          var optBtnRef = null;
          var activeRateVal = 1;
          var activeXrayOn = false;
          function syncCustomIndicator(){
            if (!optBtnRef) return;
            var hasCustom = activeXrayOn || Math.abs(activeRateVal - 1) > 0.01;
            if (hasCustom) optBtnRef.setAttribute('data-pharos-has-custom', '1');
            else optBtnRef.removeAttribute('data-pharos-has-custom');
          }

          function syncXrayState(){
            var on = Boolean((xrayBtn && xrayBtn.classList && xrayBtn.classList.contains('active')) || (xrayEl && xrayEl.classList && xrayEl.classList.contains('on')));
            activeXrayOn = on;
            if (on) wrap.setAttribute('data-pharos-player-xray', '1');
            else wrap.removeAttribute('data-pharos-player-xray');
            if (xrayBtn) xrayBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
            syncCustomIndicator();
          }
          syncXrayState();
          if (xrayBtn) {
            xrayBtn.addEventListener('click', function(){ setTimeout(syncXrayState, 0); });
            if (typeof MutationObserver !== 'undefined') {
              try {
                var xrayMo = new MutationObserver(syncXrayState);
                xrayMo.observe(xrayBtn, { attributes: true, attributeFilter: ['class'] });
              } catch (e) {}
            }
          }
          if (xrayEl && typeof MutationObserver !== 'undefined') {
            try {
              var xrayElMo = new MutationObserver(syncXrayState);
              xrayElMo.observe(xrayEl, { attributes: true, attributeFilter: ['class'] });
            } catch (e) {}
          }

          function setButtonIconLabel(btn, iconKind, labelText, titleText){
            while (btn.firstChild) btn.removeChild(btn.firstChild);
            btn.appendChild(makePlayerIcon(iconKind));
            if (labelText) {
              var sp = document.createElement('span');
              sp.textContent = labelText;
              btn.appendChild(sp);
            }
            if (titleText) {
              btn.setAttribute('title', titleText);
              btn.setAttribute('aria-label', titleText);
            }
          }

          var formattingSfx = false;
          function syncSfxBtn(){
            if (!sfxBtn || formattingSfx) return;
            var isOn = Boolean(sfxBtn.classList && sfxBtn.classList.contains('active'));
            var nextState = isOn ? '1' : '0';
            if (sfxBtn.getAttribute('data-pharos-sfx-state') === nextState && sfxBtn.querySelector('.pharos-pl-ic')) {
              return;
            }
            formattingSfx = true;
            try {
              sfxBtn.setAttribute('data-pharos-sfx-state', nextState);
              sfxBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
              setButtonIconLabel(sfxBtn, isOn ? 'sfx-on' : 'sfx-off', 'SFX', isOn ? 'Sound effects: On' : 'Sound effects: Off');
            } finally {
              formattingSfx = false;
            }
          }
          if (sfxBtn) {
            syncSfxBtn();
            sfxBtn.addEventListener('click', function(){ setTimeout(syncSfxBtn, 0); });
            if (typeof MutationObserver !== 'undefined') {
              try {
                var sfxMo = new MutationObserver(syncSfxBtn);
                sfxMo.observe(sfxBtn, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true });
              } catch (e) {}
            }
          }
          if (xrayBtn && !xrayBtn.querySelector('.pharos-pl-ic')) {
            setButtonIconLabel(xrayBtn, 'xray', 'X-Ray', 'Toggle Live DOM X-Ray');
          }

          if (tb) {
            var vpBtns = [];
            var toolBtns = [];
            var allTbBtns = [].slice.call(tb.querySelectorAll('button'));
            for (var bi3 = 0; bi3 < allTbBtns.length; bi3++) {
              var tbBtn = allTbBtns[bi3];
              var vpMode = null;
              for (var ai2 = 0; ai2 < tbBtn.attributes.length; ai2++) {
                var an = tbBtn.attributes[ai2].name;
                if (/^data-[a-z0-9_-]+-vp$/i.test(an)) {
                  vpMode = String(tbBtn.attributes[ai2].value || '').toLowerCase();
                  break;
                }
              }
              if (vpMode === 'auto' || vpMode === 'desktop' || vpMode === 'tablet' || vpMode === 'mobile') {
                var vpMeta = vpMode === 'auto'
                  ? { label: 'Auto', title: 'Auto viewport' }
                  : vpMode === 'desktop'
                    ? { label: '16:9', title: 'Desktop 16:9' }
                    : vpMode === 'tablet'
                      ? { label: '4:3', title: 'Tablet 4:3' }
                      : { label: '9:16', title: 'Mobile 9:16' };
                setButtonIconLabel(tbBtn, vpMode, vpMeta.label, vpMeta.title);
                vpBtns.push(tbBtn);
              } else {
                toolBtns.push(tbBtn);
              }
            }
            if (vpBtns.length > 0) {
              var vpRow = document.createElement('div');
              vpRow.className = 'pharos-pl-sec';
              vpRow.setAttribute('data-pharos-player-slot', 'view-row');
              var vpHead = document.createElement('div');
              vpHead.className = 'pharos-pl-sec-head';
              vpHead.appendChild(makePlayerIcon('desktop'));
              var vpHeadLab = document.createElement('span');
              vpHeadLab.textContent = 'View';
              vpHead.appendChild(vpHeadLab);
              var vpGrid = document.createElement('div');
              vpGrid.className = 'pharos-pl-vp-grid';
              for (var vpi = 0; vpi < vpBtns.length; vpi++) vpGrid.appendChild(vpBtns[vpi]);
              function syncVpPressed(){
                for (var vi2 = 0; vi2 < vpBtns.length; vi2++) {
                  var vb = vpBtns[vi2];
                  vb.setAttribute('aria-pressed', (vb.classList && vb.classList.contains('active')) ? 'true' : 'false');
                }
              }
              syncVpPressed();
              vpGrid.addEventListener('click', function(){ setTimeout(syncVpPressed, 0); });
              if (typeof MutationObserver !== 'undefined') {
                try {
                  var vpMo = new MutationObserver(syncVpPressed);
                  vpMo.observe(vpGrid, { attributes: true, subtree: true, attributeFilter: ['class'] });
                } catch (e) {}
              }
              vpRow.appendChild(vpHead);
              vpRow.appendChild(vpGrid);
              tb.insertBefore(vpRow, tb.firstChild);
            }
            if (toolBtns.length > 0) {
              var toolRow = document.createElement('div');
              toolRow.className = 'pharos-pl-tools';
              for (var tli = 0; tli < toolBtns.length; tli++) toolRow.appendChild(toolBtns[tli]);
              tb.appendChild(toolRow);
            }
          }

          if (tb || meta || rateBtn) {
            var drawer = wrap.querySelector('[data-pharos-player-slot="drawer"]');
            if (!drawer) {
              drawer = document.createElement('div');
              drawer.className = 'pharos-pl-drawer';
              drawer.setAttribute('data-pharos-player-slot', 'drawer');
              drawer.setAttribute('role', 'group');
              drawer.setAttribute('aria-label', 'Player settings');
              drawer.hidden = true;
            }
            if (!drawer.id) {
              var did = ci + 1;
              while (document.getElementById('pharos-pl-drawer-' + did)) did++;
              drawer.id = 'pharos-pl-drawer-' + did;
            }

            // Speed controls live inside the floating dropdown so changing 1x -> 1.25x never shifts the transport rail
            if (rateBtn && !drawer.querySelector('[data-pharos-player-slot="speed-row"]')) {
              var SPEED_OPTS = [0.75, 1, 1.25, 1.5];
              var speedRow = document.createElement('div');
              speedRow.className = 'pharos-pl-sec';
              speedRow.setAttribute('data-pharos-player-slot', 'speed-row');
              var speedHead = document.createElement('div');
              speedHead.className = 'pharos-pl-sec-head';
              speedHead.appendChild(makePlayerIcon('speed'));
              var speedLab = document.createElement('span');
              speedLab.textContent = 'Speed';
              speedHead.appendChild(speedLab);
              var speedGrid = document.createElement('div');
              speedGrid.className = 'pharos-pl-rate-grid';
              var speedBtns = [];
              var rateFallback = false;
              function parseRateText(){
                var m = /(\\d+(?:\\.\\d+)?)/.exec(String(rateBtn.textContent || ''));
                return m ? parseFloat(m[1]) : 1;
              }
              function syncRateUi(){
                var cur = parseRateText();
                activeRateVal = cur;
                var matched = false;
                for (var si2 = 0; si2 < speedBtns.length; si2++) {
                  var sb = speedBtns[si2];
                  var val = parseFloat(sb.getAttribute('data-pharos-rate-opt') || '1');
                  var isCur = Math.abs(val - cur) < 0.01;
                  if (isCur) matched = true;
                  sb.setAttribute('aria-pressed', isCur ? 'true' : 'false');
                  sb.classList.toggle('active', isCur);
                }
                rateBtn.hidden = !rateFallback && matched;
                syncCustomIndicator();
              }
              for (var sbi = 0; sbi < SPEED_OPTS.length; sbi++) {
                (function(targetRate){
                  var b = document.createElement('button');
                  b.type = 'button';
                  b.setAttribute('data-pharos-player-btn', '1');
                  b.setAttribute('data-pharos-rate-opt', String(targetRate));
                  b.setAttribute('aria-pressed', targetRate === 1 ? 'true' : 'false');
                  b.textContent = targetRate + '\\u00d7';
                  b.addEventListener('click', function(){
                    var start = parseRateText();
                    if (Math.abs(start - targetRate) < 0.01) { syncRateUi(); return; }
                    var hit = false;
                    for (var step = 0; step < 8; step++) {
                      rateBtn.click();
                      var next = parseRateText();
                      if (Math.abs(next - targetRate) < 0.01) { hit = true; break; }
                      if (Math.abs(next - start) < 0.01) break;
                    }
                    if (!hit) {
                      rateFallback = true;
                      b.disabled = true;
                      b.setAttribute('title', targetRate + '\\u00d7 not supported by this player');
                    }
                    syncRateUi();
                  });
                  speedBtns.push(b);
                  speedGrid.appendChild(b);
                })(SPEED_OPTS[sbi]);
              }
              rateBtn.setAttribute('data-pharos-rate-native', '1');
              rateBtn.setAttribute('data-pharos-player-btn', '1');
              speedRow.appendChild(speedHead);
              speedRow.appendChild(speedGrid);
              speedRow.appendChild(rateBtn);
              drawer.insertBefore(speedRow, drawer.firstChild);
              syncRateUi();
              if (typeof MutationObserver !== 'undefined') {
                try {
                  var rateMo = new MutationObserver(syncRateUi);
                  rateMo.observe(rateBtn, { childList: true, characterData: true, subtree: true });
                } catch (e) {}
              }
            }

            if (tb && tb.parentNode !== drawer) drawer.appendChild(tb);
            if (meta && meta.parentNode !== drawer) drawer.appendChild(meta);

            var optBtn = ctrl.querySelector('[data-pharos-player-slot="options"]');
            if (!optBtn) {
              optBtn = document.createElement('button');
              optBtn.type = 'button';
              optBtn.setAttribute('data-pharos-player-slot', 'options');
              optBtn.setAttribute('aria-expanded', drawer.hidden ? 'false' : 'true');
              optBtn.setAttribute('aria-controls', drawer.id);
              optBtn.setAttribute('aria-label', 'Player settings');
              optBtn.setAttribute('title', 'Speed & display settings');
              optBtn.appendChild(makePlayerIcon('sliders'));
              ctrl.appendChild(optBtn);
            } else {
              optBtn.setAttribute('aria-controls', drawer.id);
            }
            if (drawer.parentNode !== ctrl || optBtn.nextSibling !== drawer) {
              ctrl.insertBefore(drawer, optBtn.nextSibling);
            }
            optBtnRef = optBtn;
            syncCustomIndicator();

            function closeDrawer(restoreFocus){
              if (drawer.hidden) return;
              drawer.hidden = true;
              optBtn.setAttribute('aria-expanded', 'false');
              if (restoreFocus && typeof optBtn.focus === 'function') {
                try { optBtn.focus(); } catch (e) {}
              }
            }
            function onMenuKeydown(ev){
              if (!ev) return;
              var k = ev.key || '';
              if (ev.code === 'Space' || k === ' ' || k === 'ArrowLeft' || k === 'ArrowRight' || /^[1-9]$/.test(k)) {
                ev.stopPropagation();
              } else if (k === 'Escape' && !drawer.hidden) {
                ev.preventDefault();
                ev.stopPropagation();
                closeDrawer(true);
              }
            }
            if (!optBtn.__pharosOptionsBound) {
              optBtn.__pharosOptionsBound = true;
              drawer.addEventListener('keydown', onMenuKeydown);
              optBtn.addEventListener('keydown', onMenuKeydown);
              optBtn.addEventListener('click', function(){
                drawer.hidden = !drawer.hidden;
                optBtn.setAttribute('aria-expanded', drawer.hidden ? 'false' : 'true');
              });
              document.addEventListener('click', function(ev){
                if (drawer.hidden || !ev || !ev.target) return;
                var path = ev.composedPath ? ev.composedPath() : null;
                if (drawer.contains(ev.target) || optBtn.contains(ev.target) || (path && (path.indexOf(drawer) !== -1 || path.indexOf(optBtn) !== -1))) return;
                closeDrawer(false);
              });
            }
          }

          formatChapters();
          if (scenes && typeof MutationObserver !== 'undefined') {
            try {
              var chMo = new MutationObserver(formatChapters);
              chMo.observe(scenes, { childList: true, attributes: true, subtree: true, attributeFilter: ['class'] });
            } catch (e) {}
          }
        })(candidates[ci]);
      }
    })();

    // 3. Compact, single-line-aligned reference & citation strips (auto-retrofits button-only rows without altering prose or hidden containers)
    (function enhanceCitationRows(){
      if (!document.querySelectorAll) return;
      var INTERACTIVE_DESC_SEL = 'button,a,input,select,textarea,summary,label,[role],[tabindex],[contenteditable],[data-file-id],[data-item-id],[data-tip],[data-explain]';
      var explicitRefs = document.querySelectorAll('.refs > button[data-file-id], .refs > button[data-item-id]');
      for (var ri = 0; ri < explicitRefs.length; ri++) {
        var rb = explicitRefs[ri];
        if (!rb.getAttribute('title')) {
          var rt = String(rb.textContent || '').replace(/\\s+/g, ' ').trim();
          if (rt) rb.setAttribute('title', rt);
        }
      }
      var blocks = document.querySelectorAll('p, div');
      for (var pi = 0; pi < blocks.length; pi++) {
        var el = blocks[pi];
        if (!el || el.getAttribute('data-pharos-ref-row') === '1') continue;
        if (el.hidden || (el.style && el.style.display === 'none')) continue;
        if (el.classList && el.classList.contains('refs')) continue;
        if (el.closest && el.closest('[data-pharos-player-skinned],.pharos-mo,.video-brief,table,pre,code')) continue;
        var directBtns = [];
        var seenBtn = false;
        var labelNode = null;
        var labelCount = 0;
        var ok = true;
        var nodes = el.childNodes || [];
        for (var ni = 0; ni < nodes.length; ni++) {
          var n = nodes[ni];
          if (n.nodeType === 1) {
            var tag = n.tagName ? n.tagName.toUpperCase() : '';
            if (tag === 'BUTTON' && (n.hasAttribute('data-file-id') || n.hasAttribute('data-item-id'))) {
              seenBtn = true;
              directBtns.push(n);
            } else if (
              !seenBtn &&
              labelCount === 0 &&
              (tag === 'SPAN' || tag === 'STRONG' || tag === 'B' || tag === 'EM') &&
              !n.hasAttribute('role') &&
              !n.hasAttribute('tabindex') &&
              !n.hasAttribute('contenteditable') &&
              !n.hasAttribute('data-tip') &&
              !n.hasAttribute('data-explain') &&
              !n.querySelector(INTERACTIVE_DESC_SEL)
            ) {
              var lt = String(n.textContent || '').replace(/\\s+/g, ' ').trim();
              if (lt && lt.length <= 20 && !/[.!?]$/.test(lt)) {
                labelCount++;
                labelNode = n;
              } else {
                ok = false;
                break;
              }
            } else {
              ok = false;
              break;
            }
          } else if (n.nodeType === 3) {
            var txt = String(n.nodeValue || '').trim();
            if (!txt) continue;
            if (/^[\\u00b7\\u2022,|/;:-]+$/.test(txt)) continue;
            if (!seenBtn && labelCount === 0 && txt.length <= 20 && /:$/.test(txt)) {
              labelCount++;
              continue;
            }
            ok = false;
            break;
          }
        }
        if (ok && directBtns.length >= 2) {
          el.setAttribute('data-pharos-ref-row', '1');
          if (labelNode) labelNode.setAttribute('data-pharos-ref-label', '1');
          for (var bi2 = 0; bi2 < directBtns.length; bi2++) {
            var cb = directBtns[bi2];
            if (!cb.getAttribute('title')) {
              var ct = String(cb.textContent || '').replace(/\\s+/g, ' ').trim();
              if (ct) cb.setAttribute('title', ct);
            }
          }
        }
      }
    })();

    // 4. Declarative <figure data-pharos-motion> kinetic players
    var shells = document.querySelectorAll('[data-pharos-mo="1"]');
    for (var si = 0; si < shells.length; si++) {
      (function(shell){
        if (shell.__pharosMoWired) return;
        shell.__pharosMoWired = true;
        var scenes = [].slice.call(shell.querySelectorAll('[data-mo-scene]'));
        if (!scenes.length) return;
        var stage = shell.querySelector('[data-mo-stage="1"]');
        var chapters = [].slice.call(shell.querySelectorAll('[data-mo-jump]'));
        var counter = shell.querySelector('[data-mo-counter="1"]');
        var timeEl = shell.querySelector('[data-mo-time="1"]');
        var progressEl = shell.querySelector('[data-mo-progress="1"]');
        var toggleBtn = shell.querySelector('[data-mo-toggle="1"]');
        var prevBtn = shell.querySelector('[data-mo-prev="1"]');
        var nextBtn = shell.querySelector('[data-mo-next="1"]');
        var restartBtn = shell.querySelector('[data-mo-restart="1"]');
        var menuBtn = shell.querySelector('[data-mo-menu-btn="1"]');
        var menuEl = shell.querySelector('[data-mo-menu="1"]');
        var rateBtns = [].slice.call(shell.querySelectorAll('[data-mo-rate]'));
        var audioEl = shell.querySelector('[data-mo-audio="1"]');
        var loop = shell.getAttribute('data-mo-loop') === '1';
        var autoplay = shell.getAttribute('data-mo-autoplay') === '1' && !reducedMotion;
        var playbackRate = 1;

        var starts = [];
        var durs = [];
        var total = 0;
        for (var i = 0; i < scenes.length; i++) {
          var st = Math.max(0, parseFloat(scenes[i].getAttribute('data-mo-start') || String(total)) || 0);
          var du = Math.max(1, parseFloat(scenes[i].getAttribute('data-mo-duration') || '5') || 5);
          starts.push(st);
          durs.push(du);
          total = Math.max(total, st + du);
        }
        if (total <= 0) total = scenes.length * 5;

        var curIdx = 0;
        var elapsed = 0;
        var playing = false;
        var timer = null;
        var lastTick = 0;
        var audioFinished = false;
        var playSeq = 0;

        function indexForTime(t){
          var idx = 0;
          for (var i = 0; i < starts.length; i++) {
            if (t + 0.05 >= starts[i]) idx = i;
          }
          return idx;
        }
        function renderState(t, forceIdx){
          var clamped = Math.max(0, Math.min(total, t));
          elapsed = clamped;
          var idx = typeof forceIdx === 'number' ? forceIdx : indexForTime(clamped);
          var changed = idx !== curIdx;
          curIdx = idx;
          for (var i = 0; i < scenes.length; i++) {
            if (i === idx) scenes[i].setAttribute('data-mo-active', '1');
            else scenes[i].removeAttribute('data-mo-active');
          }
          for (var j = 0; j < chapters.length; j++) {
            if (j === idx) chapters[j].setAttribute('aria-current', 'step');
            else chapters[j].removeAttribute('aria-current');
          }
          if (counter) {
            var n = String(idx + 1);
            var tot = String(scenes.length);
            counter.textContent = (n.length < 2 ? '0' + n : n) + ' / ' + (tot.length < 2 ? '0' + tot : tot);
          }
          if (timeEl) timeEl.textContent = fmtMoClock(clamped) + ' / ' + fmtMoClock(total);
          if (progressEl) {
            var pct = total > 0 ? Math.min(100, Math.max(0, (clamped / total) * 100)) : 0;
            progressEl.style.width = pct.toFixed(1) + '%';
          }
          if (changed && typeof scheduleLayout === 'function') scheduleLayout(40, true);
        }
        function setPlayUi(isOn){
          playing = isOn;
          if (toggleBtn) {
            if (!toggleBtn.querySelector('svg')) toggleBtn.textContent = isOn ? 'Pause' : 'Play';
            toggleBtn.setAttribute('data-mo-playing', isOn ? '1' : '0');
            toggleBtn.setAttribute('aria-label', isOn ? 'Pause motion brief' : 'Play motion brief');
            toggleBtn.setAttribute('title', isOn ? 'Pause (Space)' : 'Play (Space)');
          }
        }
        function setPlaybackRate(nextRate){
          var r = Number(nextRate);
          if (!isFinite(r) || r <= 0) r = 1;
          playbackRate = r;
          if (audioEl) {
            try { audioEl.playbackRate = r; } catch (e) {}
          }
          for (var ri = 0; ri < rateBtns.length; ri++) {
            var rv = parseFloat(rateBtns[ri].getAttribute('data-mo-rate') || '1');
            rateBtns[ri].setAttribute('aria-pressed', Math.abs(rv - r) < 0.01 ? 'true' : 'false');
          }
          if (menuBtn) {
            if (Math.abs(r - 1) > 0.01) menuBtn.setAttribute('data-mo-has-custom', '1');
            else menuBtn.removeAttribute('data-mo-has-custom');
          }
        }
        function isPastAudio(sec){
          return Boolean(
            audioEl &&
            typeof audioEl.duration === 'number' &&
            isFinite(audioEl.duration) &&
            audioEl.duration > 0 &&
            sec >= audioEl.duration - 0.05
          );
        }
        function stopTimer(){
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
          }
        }
        function pause(syncAudio){
          playSeq += 1;
          stopTimer();
          setPlayUi(false);
          if (syncAudio && audioEl) {
            try { audioEl.pause(); } catch (e) {}
          }
        }
        function startTimer(){
          stopTimer();
          lastTick = Date.now();
          timer = setInterval(function(){
            if (!playing) { stopTimer(); return; }
            var nextT;
            if (audioEl && !audioFinished) {
              if (audioEl.ended) {
                audioFinished = true;
                lastTick = Date.now();
                nextT = elapsed;
              } else {
                // Keep visual clock strictly locked to narration until narration ends; never advance while audio is paused.
                if (audioEl.paused) return;
                nextT = typeof audioEl.currentTime === 'number' && !isNaN(audioEl.currentTime) ? audioEl.currentTime : elapsed;
              }
            } else {
              var now = Date.now();
              var dt = Math.min(0.5, Math.max(0, (now - lastTick) / 1000)) * playbackRate;
              lastTick = now;
              nextT = elapsed + dt;
            }
            if (nextT >= total) {
              if (loop) {
                jumpTo(0, true);
              } else {
                renderState(total, scenes.length - 1);
                pause(true);
              }
              return;
            }
            renderState(nextT);
          }, 100);
        }
        function play(){
          if (elapsed >= total - 0.05) {
            audioFinished = false;
            renderState(0, 0);
            if (audioEl) { try { audioEl.currentTime = 0; } catch (e) {} }
          } else if (isPastAudio(elapsed)) {
            audioFinished = true;
            try { audioEl.pause(); } catch (e) {}
          }
          var mySeq = ++playSeq;
          setPlayUi(true);
          if (audioEl && !audioFinished) {
            try {
              var pr = audioEl.play();
              if (pr && typeof pr.then === 'function') {
                pr.then(function(){
                  if (mySeq !== playSeq || !playing) return;
                  startTimer();
                }, function(){
                  // Never advance the visual clock silently out of sync when narration playback is rejected.
                  if (mySeq !== playSeq) return;
                  pause(false);
                });
                return;
              }
            } catch (e) {
              pause(false);
              return;
            }
          }
          startTimer();
        }
        function jumpTo(idx, keepPlaying){
          var target = Math.max(0, Math.min(scenes.length - 1, idx));
          var sec = starts[target] || 0;
          var shouldPlay = Boolean(keepPlaying || playing);
          var pastAudio = isPastAudio(sec);
          audioFinished = pastAudio;
          renderState(sec, target);
          if (audioEl) {
            if (pastAudio) {
              try { audioEl.pause(); } catch (e) {}
              try { audioEl.currentTime = audioEl.duration; } catch (e) {}
            } else {
              try { audioEl.currentTime = sec; } catch (e) {}
            }
          }
          if (shouldPlay) {
            play();
          }
        }

        if (toggleBtn) toggleBtn.addEventListener('click', function(){ if (playing) pause(true); else play(); });
        if (prevBtn) prevBtn.addEventListener('click', function(){ jumpTo(curIdx - 1, false); });
        if (nextBtn) nextBtn.addEventListener('click', function(){ jumpTo(curIdx + 1, false); });
        if (restartBtn) restartBtn.addEventListener('click', function(){ jumpTo(0, true); });
        if (menuBtn && menuEl) {
          if (!menuEl.id) {
            var mid = 1;
            while (document.getElementById('pharos-mo-menu-' + mid)) mid++;
            menuEl.id = 'pharos-mo-menu-' + mid;
          }
          menuBtn.setAttribute('aria-controls', menuEl.id);
          function closeMoMenu(restoreFocus){
            if (menuEl.hidden) return;
            menuEl.hidden = true;
            menuBtn.setAttribute('aria-expanded', 'false');
            if (restoreFocus && typeof menuBtn.focus === 'function') {
              try { menuBtn.focus(); } catch (e) {}
            }
          }
          menuBtn.addEventListener('click', function(){
            menuEl.hidden = !menuEl.hidden;
            menuBtn.setAttribute('aria-expanded', menuEl.hidden ? 'false' : 'true');
          });
          var onMoMenuKey = function(ev){
            if (ev && ev.key === 'Escape' && !menuEl.hidden) {
              ev.preventDefault();
              ev.stopPropagation();
              closeMoMenu(true);
            }
          };
          menuBtn.addEventListener('keydown', onMoMenuKey);
          menuEl.addEventListener('keydown', onMoMenuKey);
          document.addEventListener('click', function(ev){
            if (menuEl.hidden || !ev || !ev.target) return;
            var path = ev.composedPath ? ev.composedPath() : null;
            if (menuEl.contains(ev.target) || menuBtn.contains(ev.target) || (path && (path.indexOf(menuEl) !== -1 || path.indexOf(menuBtn) !== -1))) return;
            closeMoMenu(false);
          });
          for (var rbi = 0; rbi < rateBtns.length; rbi++) {
            (function(btn){
              btn.addEventListener('click', function(){
                setPlaybackRate(parseFloat(btn.getAttribute('data-mo-rate') || '1'));
                closeMoMenu(true);
              });
            })(rateBtns[rbi]);
          }
        }
        for (var ci = 0; ci < chapters.length; ci++) {
          (function(idx){
            chapters[idx].addEventListener('click', function(){ jumpTo(idx, false); });
          })(ci);
        }
        if (stage) {
          stage.addEventListener('keydown', function(ev){
            // Never intercept Enter/Space/arrows from nested interactive controls (e.g. [data-file-id] buttons).
            if (!ev || ev.target !== stage) return;
            if (ev.key === ' ' || ev.key === 'Enter') {
              ev.preventDefault();
              if (playing) pause(true); else play();
            } else if (ev.key === 'ArrowRight') {
              ev.preventDefault();
              jumpTo(curIdx + 1, false);
            } else if (ev.key === 'ArrowLeft') {
              ev.preventDefault();
              jumpTo(curIdx - 1, false);
            }
          });
        }
        if (audioEl) {
          audioEl.addEventListener('loadedmetadata', function(){
            if (isPastAudio(elapsed)) {
              audioFinished = true;
              lastTick = Date.now();
              // Invalidate any pending audioEl.play() promise before pausing so AbortError does not halt visuals.
              playSeq += 1;
              try { audioEl.pause(); } catch (e) {}
              if (playing && timer === null) startTimer();
            }
          });
          audioEl.addEventListener('ended', function(){
            audioFinished = true;
            lastTick = Date.now();
            if (typeof audioEl.currentTime === 'number' && isFinite(audioEl.currentTime) && audioEl.currentTime > elapsed) {
              renderState(audioEl.currentTime);
            }
            if (!playing) return;
            // If narration ended before the final visual scene, let the visual timer finish remaining scenes smoothly.
            if (elapsed >= total - 0.05) {
              if (loop) { jumpTo(0, true); } else { renderState(total, scenes.length - 1); pause(false); }
            }
          });
        }
        document.addEventListener('visibilitychange', function(){
          if (document.hidden && playing) pause(true);
        });
        renderState(0, 0);
        if (autoplay) play();
      })(shells[si]);
    }
    wireChartSwitchers();
  }
  function wireChartSwitchers(){
    var figs = document.querySelectorAll('figure.pharos-ch[data-pharos-chart]');
    for (var fi = 0; fi < figs.length; fi++) {
      (function(fig){
        if (fig.getAttribute('data-pharos-chart-compiled') !== '1') return;
        if (fig.getAttribute('data-ch-sw-ready') === '1') return;
        var tabs = fig.querySelectorAll('[data-ch-tab]');
        var panels = fig.querySelectorAll('[data-ch-panel]');
        if (!tabs.length || !panels.length) return;
        fig.setAttribute('data-ch-sw-ready', '1');
        function notifyResize(){
          try {
            if (typeof scheduleLayout === 'function') {
              scheduleLayout(20, true);
            } else {
              window.dispatchEvent(new Event('resize'));
              if (window.parent && window.parent !== window) {
                var h = Math.max(
                  document.documentElement ? document.documentElement.scrollHeight : 0,
                  document.body ? document.body.scrollHeight : 0
                );
                if (h > 0) window.parent.postMessage({ type: 'pharos:height', height: h }, '*');
              }
            }
          } catch (e) {}
        }
        function selectTab(name, focusTab){
          for (var ti = 0; ti < tabs.length; ti++) {
            var tab = tabs[ti];
            var active = tab.getAttribute('data-ch-tab') === name;
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
            tab.setAttribute('tabindex', active ? '0' : '-1');
            if (active && focusTab && typeof tab.focus === 'function') tab.focus();
          }
          for (var pi = 0; pi < panels.length; pi++) {
            var panel = panels[pi];
            if (panel.getAttribute('data-ch-panel') === name) panel.removeAttribute('hidden');
            else panel.setAttribute('hidden', '');
          }
          notifyResize();
        }
        for (var i = 0; i < tabs.length; i++) {
          (function(idx){
            var btn = tabs[idx];
            btn.addEventListener('click', function(){
              var target = btn.getAttribute('data-ch-tab');
              if (target) selectTab(target, false);
            });
            btn.addEventListener('keydown', function(ev){
              if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End') return;
              ev.preventDefault();
              var nextIdx = idx;
              if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
              else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
              else if (ev.key === 'Home') nextIdx = 0;
              else if (ev.key === 'End') nextIdx = tabs.length - 1;
              var nextName = tabs[nextIdx] && tabs[nextIdx].getAttribute('data-ch-tab');
              if (nextName) selectTab(nextName, true);
            });
          })(i);
        }
      })(figs[fi]);
    }
  }`;

export const PHAROS_STANDALONE_MEDIA_RUNTIME_SCRIPT = `<script ${PHAROS_MEDIA_RUNTIME_MARKER}>
(function(){
${PHAROS_MEDIA_RUNTIME_BODY}
  window.addEventListener('load', wireVideoAndMotion);
  if (document.readyState === 'complete') wireVideoAndMotion();
  wireVideoAndMotion();
})();
</script>`;
