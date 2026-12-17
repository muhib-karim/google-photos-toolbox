export async function captureObservation(page, options = {}) {
  const {
    hasTouch = false,
    expectedLargeText = false,
    expectedRtl = false,
    expectedReducedMotion = false,
    maxControls = 55,
    takeScreenshot = true,
  } = options;

  let dom = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      dom = await page.evaluate(({ hasTouchArg, expectedLargeTextArg, expectedRtlArg, expectedReducedMotionArg, maxControlsArg }) => {
        // Clear stale qa refs across document and open shadow roots
        const clearRefs = (root) => {
          for (const node of root.querySelectorAll('[data-qa-ref]')) {
            node.removeAttribute('data-qa-ref');
          }
          for (const host of root.querySelectorAll('*')) {
            if (host.shadowRoot) clearRefs(host.shadowRoot);
          }
        };
        clearRefs(document);

        const isVisible = (el) => {
          if (!(el instanceof Element)) return false;
          if (el.closest('[hidden]')) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || Number.parseFloat(st.opacity) === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0.5 && r.height > 0.5;
        };

        const shadowHost = document.getElementById('gptb-host');
        const sr = shadowHost?.shadowRoot || null;
        const backdrop = sr?.querySelector('.gptb-backdrop') || null;
        const drawer = sr?.querySelector('.gptb-drawer') || null;
        const isDrawerOpen = Boolean(
          backdrop &&
          !backdrop.hasAttribute('hidden') &&
          getComputedStyle(backdrop).display !== 'none',
        );

        const rootDocEl = document.documentElement;
        const rootCss = getComputedStyle(rootDocEl);
        const bodyCss = document.body ? getComputedStyle(document.body) : rootCss;
        const rootFontSizePx = Number.parseFloat(rootCss.fontSize) || 16;
        const bodyFontSizePx = Number.parseFloat(bodyCss.fontSize) || rootFontSizePx;

        // Collect interactive elements; prioritize open drawer controls when modal backdrop is open
        const INTERACTIVE_SEL = 'a[href], button, input, select, textarea, [role="button"], [role="tab"]';
        const candidates = [];
        const addFromRoot = (root, inShadow, insideDrawer) => {
          for (const el of root.querySelectorAll(INTERACTIVE_SEL)) {
            if (!isVisible(el)) continue;
            if (inShadow && isDrawerOpen && !insideDrawer(el)) continue;
            candidates.push({ el, inShadow });
          }
        };

        if (sr) {
          addFromRoot(sr, true, (el) => Boolean(el.closest('.gptb-drawer')));
        }
        if (!isDrawerOpen) {
          addFromRoot(document, false, () => false);
        } else {
          // Include visible non-obscured helpers like #mobile-preview-bar when drawer is open
          const mobileBar = document.getElementById('mobile-preview-bar');
          if (mobileBar && isVisible(mobileBar)) {
            addFromRoot(mobileBar, false, () => false);
          }
        }

        const labelForInput = (el) => {
          const aria = el.getAttribute('aria-label');
          if (aria && aria.trim()) return aria.trim();
          const ariaBy = el.getAttribute('aria-labelledby');
          if (ariaBy) {
            const rootNode = el.getRootNode();
            const txt = ariaBy
              .split(/\s+/)
              .map((id) => (rootNode instanceof ShadowRoot || rootNode instanceof Document ? rootNode.getElementById(id)?.textContent : '') || '')
              .join(' ')
              .trim();
            if (txt) return txt;
          }
          if (el.id) {
            const rootNode = el.getRootNode();
            const lbl = (rootNode instanceof ShadowRoot || rootNode instanceof Document)
              ? rootNode.querySelector(`label[for="${CSS.escape(el.id)}"]`)
              : null;
            if (lbl?.textContent?.trim()) return lbl.textContent.trim();
          }
          const parentLabel = el.closest('label');
          if (parentLabel?.textContent?.trim()) return parentLabel.textContent.trim();
          const fieldParent = el.closest('.gptb-field');
          const fieldLbl = fieldParent?.querySelector('.gptb-label, label');
          if (fieldLbl?.textContent?.trim()) return fieldLbl.textContent.trim();
          if (el.getAttribute('title')?.trim()) return el.getAttribute('title').trim();
          if ('placeholder' in el && el.placeholder) return String(el.placeholder).trim();
          const txt = el.textContent?.replace(/\s+/g, ' ').trim() || '';
          return txt;
        };

        const isOffOriginExternalLink = (el) => {
          if (el.tagName.toLowerCase() !== 'a') return false;
          const rawHref = el.getAttribute('href');
          if (!rawHref || rawHref.startsWith('#')) return false;
          try {
            const u = new URL(el.href, location.href);
            if (u.protocol === 'http:' || u.protocol === 'https:') {
              return u.origin !== location.origin && u.origin !== 'https://photos.google.com';
            }
            return false;
          } catch {
            return false;
          }
        };

        const allAuditControls = [];
        const controls = [];
        const seen = new Set();
        let omittedExternalLinks = 0;
        for (const { el, inShadow } of candidates) {
          if (seen.has(el)) continue;
          seen.add(el);
          const r = el.getBoundingClientRect();
          const tag = el.tagName.toLowerCase();
          const accName = labelForInput(el).slice(0, 72);
          const typeAttr = el.getAttribute('type') || undefined;
          const disabledFlag = ('disabled' in el && Boolean(el.disabled)) || undefined;
          const selectedFlag = el.getAttribute('aria-selected') === 'true' || undefined;
          const pressedFlag = el.getAttribute('aria-pressed') === 'true' || undefined;
          const rect = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
          };
          allAuditControls.push({
            tag,
            inShadow,
            type: typeAttr,
            name: accName || `(unlabeled ${tag})`,
            rect,
          });

          if (isOffOriginExternalLink(el)) {
            omittedExternalLinks += 1;
            continue;
          }
          if (disabledFlag) continue;
          if (el.getAttribute('role') === 'tab' && selectedFlag) continue;
          if (el.hasAttribute('data-pro-section') && pressedFlag) continue;
          if (controls.length >= maxControlsArg) continue;

          const ref = `e${controls.length + 1}`;
          el.setAttribute('data-qa-ref', ref);
          const item = {
            ref,
            tag,
            inShadow,
            role: el.getAttribute('role') || undefined,
            type: typeAttr,
            name: accName || `(unlabeled ${tag})`,
            disabled: disabledFlag,
            selected: selectedFlag,
            pressed: pressedFlag,
            dataAction:
              el.getAttribute('data-pro-action') ||
              el.getAttribute('data-pro-section') ||
              el.getAttribute('data-tab') ||
              el.getAttribute('data-dash-action') ||
              el.getAttribute('data-action-ctrl') ||
              el.getAttribute('data-dr-action') ||
              el.getAttribute('data-action') ||
              el.getAttribute('data-role') ||
              el.id ||
              undefined,
            rect,
          };
          if (tag === 'input' || tag === 'textarea' || tag === 'select') {
            if (el.getAttribute('type') === 'checkbox' || el.getAttribute('type') === 'radio') {
              item.checked = Boolean(el.checked);
            } else {
              const v = String(el.value || '').trim();
              if (v) item.value = v.slice(0, 60);
            }
          }
          controls.push(item);
        }

        // Gather visible headings, active tab, status banners, results
        const collectTextNodes = (root, sel, limit = 14) => {
          const out = [];
          for (const el of root.querySelectorAll(sel)) {
            if (!isVisible(el)) continue;
            const t = el.textContent?.replace(/\s+/g, ' ').trim();
            if (t && !out.includes(t)) out.push(t.slice(0, 160));
            if (out.length >= limit) break;
          }
          return out;
        };

        const activeTabEl = sr?.querySelector('.gptb-nav-btn[aria-selected="true"]');
        const activeTab = activeTabEl?.getAttribute('data-tab') || activeTabEl?.textContent?.trim() || null;
        const activeProSection = sr?.querySelector('[data-pro-section][aria-pressed="true"]')?.getAttribute('data-pro-section') || null;
        const drawerRoot = sr?.querySelector('.gptb-root');
        const activeTheme = drawerRoot?.getAttribute('data-theme') || null;

        const banners = [
          ...(sr ? collectTextNodes(sr, '.gptb-banner, [role="alert"], [data-role="status-pill"], [data-role="action-result"], [data-role="takeout-result"], [data-role="merge-result"], [data-role="playbook-result"], [data-role="canary-comparison"], [data-role="dr-result"], [data-role="action-confirm-banner"]', 12) : []),
          ...collectTextNodes(document, '#demo-status-pill, #live-bench-status, #status-text, [role="status"], [role="alert"]', 8),
        ];

        const headings = [
          ...(sr && isDrawerOpen ? collectTextNodes(sr, 'h2, h3, .gptb-card-title', 10) : []),
          ...(!isDrawerOpen ? collectTextNodes(document, 'h1, h2, h3', 10) : []),
        ];

        const keyStats = sr && isDrawerOpen
          ? collectTextNodes(sr, '.gptb-stat, [data-stat], [data-role="forecast-card"], [data-role="health-score"], [data-role="live-filter-desc"]', 12)
          : collectTextNodes(document, '#live-filter-speedup, #live-mih-speedup, #live-log-speedup, #status-text', 6);

        // --- UX & Accessibility Telemetry ---
        const docOverflowPx = Math.max(0, Math.round(rootDocEl.scrollWidth - window.innerWidth));
        const scrollArea = sr?.querySelector('.gptb-scroll-area');
        const drawerOverflowPx = (isDrawerOpen && drawer)
          ? Math.max(0, Math.round(drawer.scrollWidth - drawer.clientWidth), scrollArea ? Math.round(scrollArea.scrollWidth - scrollArea.clientWidth) : 0)
          : 0;

        // Clipped controls / text overflow (ignore intentional overflow-x: auto/scroll containers such as .tabs)
        const hasScrollableXAncestor = (node) => {
          let cur = node.parentElement;
          while (cur && cur !== document.documentElement) {
            const ox = getComputedStyle(cur).overflowX;
            if ((ox === 'auto' || ox === 'scroll') && cur.scrollWidth > cur.clientWidth + 2) return true;
            cur = cur.parentElement;
          }
          return false;
        };
        const clippedSamples = [];
        const checkClipRoot = (isDrawerOpen && drawer) ? drawer : document;
        const containerRight = (isDrawerOpen && drawer) ? drawer.getBoundingClientRect().right : window.innerWidth;
        for (const el of checkClipRoot.querySelectorAll('button, [role="tab"], h1, h2, h3, .gptb-card-title, .gptb-badge, .gptb-banner, .gptb-stat-val')) {
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          const textClips = (st.overflowX === 'hidden' || st.overflowX === 'clip') && (el.scrollWidth > el.clientWidth + 6);
          const spillsOut = !hasScrollableXAncestor(el) && (r.right > containerRight + 4 || r.left < -4);
          if (textClips || spillsOut) {
            clippedSamples.push({
              text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50),
              tag: el.tagName.toLowerCase(),
              scrollW: Math.round(el.scrollWidth),
              clientW: Math.round(el.clientWidth),
              rightPx: Math.round(r.right),
              containerRightPx: Math.round(containerRight),
            });
            if (clippedSamples.length >= 6) break;
          }
        }

        // Touch targets (<40px on mobile/touch) — audit ALL visible interactive elements
        const undersizedTouch = [];
        if (hasTouchArg) {
          for (let i = 0; i < allAuditControls.length; i++) {
            const c = allAuditControls[i];
            if (c.type === 'checkbox' || c.type === 'radio') continue;
            if (c.rect.w < 40 || c.rect.h < 40) {
              undersizedTouch.push({ index: i + 1, name: c.name, w: c.rect.w, h: c.rect.h, inShadow: c.inShadow });
            }
          }
        }

        // Unlabeled interactive controls — audit ALL visible interactive elements
        const unlabeled = allAuditControls
          .map((c, i) => ({ c, index: i + 1 }))
          .filter(({ c }) => c.name.startsWith('(unlabeled'))
          .map(({ c, index }) => ({ index, tag: c.tag, type: c.type, inShadow: c.inShadow }));

        // Font scaling check (when 200% root font size is tested)
        const shadowHostFontSizePx = shadowHost ? (Number.parseFloat(getComputedStyle(shadowHost).fontSize) || 0) : null;
        const shadowRootFontSizePx = drawerRoot ? (Number.parseFloat(getComputedStyle(drawerRoot).fontSize) || 0) : null;
        const drawerTitleEl = sr?.querySelector('.gptb-brand-title');
        const drawerTitleFontPx = drawerTitleEl ? (Number.parseFloat(getComputedStyle(drawerTitleEl).fontSize) || 0) : null;
        const ignoredRootFontScale = Boolean(
          expectedLargeTextArg &&
          isDrawerOpen &&
          rootFontSizePx >= 24 &&
          shadowRootFontSizePx !== null &&
          shadowRootFontSizePx <= 16,
        );

        // RTL check
        const docDir = rootDocEl.getAttribute('dir') || rootCss.direction || 'ltr';
        const shadowDir = drawerRoot ? getComputedStyle(drawerRoot).direction : null;
        const shadowIgnoredRtl = Boolean(
          expectedRtlArg &&
          isDrawerOpen &&
          docDir === 'rtl' &&
          shadowDir !== 'rtl',
        );

        // Reduced motion check
        let maxTransitionSec = 0;
        if (expectedReducedMotionArg) {
          const sampleRoots = [document];
          if (sr) sampleRoots.push(sr);
          for (const rNode of sampleRoots) {
            for (const el of rNode.querySelectorAll('button, .btn, .gptb-nav-btn, .gptb-progress-fill, #gptb-fab')) {
              if (!isVisible(el)) continue;
              const td = getComputedStyle(el).transitionDuration || '0s';
              for (const part of td.split(',')) {
                const val = Number.parseFloat(part);
                if (Number.isFinite(val)) {
                  const sec = part.trim().endsWith('ms') ? val / 1000 : val;
                  if (sec > maxTransitionSec) maxTransitionSec = sec;
                }
              }
            }
          }
        }

        // WCAG contrast check with accurate Shadow-DOM-crossing alpha compositing
        const parseRgba = (str) => {
          const m = String(str || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        };
        const compositeOver = (fg, bg) => {
          const a = fg[3];
          return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a),
            1,
          ];
        };
        const relLum = ([r, g, b]) => {
          const f = (c) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const contrastRatio = (c1, c2) => {
          const l1 = relLum(c1);
          const l2 = relLum(c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const resolveBgColor = (el) => {
          const chain = [];
          let cur = el;
          while (cur) {
            if (cur instanceof Element) {
              const bg = parseRgba(getComputedStyle(cur).backgroundColor);
              if (bg && bg[3] > 0.01) chain.push(bg);
              if (cur.parentElement) {
                cur = cur.parentElement;
              } else {
                const rn = cur.getRootNode();
                cur = rn instanceof ShadowRoot ? rn.host : null;
              }
            } else {
              cur = null;
            }
          }
          let acc = activeTheme === 'light' ? [248, 250, 252, 1] : [10, 11, 13, 1];
          for (let i = chain.length - 1; i >= 0; i--) {
            acc = compositeOver(chain[i], acc);
          }
          return acc;
        };

        const lowContrastSamples = [];
        const contrastRoot = (isDrawerOpen && drawer) ? drawer : document;
        let checkedContrastCount = 0;
        for (const el of contrastRoot.querySelectorAll('h1, h2, h3, button, a, .gptb-sub, .gptb-banner, .gptb-label, .muted-sm, .gptb-badge')) {
          if (checkedContrastCount >= 30) break;
          if (!isVisible(el)) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!txt) continue;
          const st = getComputedStyle(el);
          const fg = parseRgba(st.color);
          if (!fg || fg[3] < 0.2) continue;
          const bg = resolveBgColor(el);
          const effFg = fg[3] < 0.99 ? compositeOver(fg, bg) : fg;
          const ratio = contrastRatio(effFg, bg);
          const fontPx = Number.parseFloat(st.fontSize) || 14;
          const isBold = Number.parseInt(st.fontWeight, 10) >= 700 || st.fontWeight === 'bold';
          const threshold = (fontPx >= 24 || (fontPx >= 18.66 && isBold)) ? 3.0 : 4.5;
          checkedContrastCount++;
          if (ratio < threshold - 0.15) {
            lowContrastSamples.push({
              text: txt.slice(0, 42),
              ratio: Number(ratio.toFixed(2)),
              required: threshold,
              theme: activeTheme || 'dark',
            });
          }
        }

        // Focused element inspection
        let activeEl = document.activeElement;
        while (activeEl?.shadowRoot?.activeElement) {
          activeEl = activeEl.shadowRoot.activeElement;
        }
        const activeFocused = activeEl && activeEl !== document.body && activeEl !== document.documentElement
          ? {
              tag: activeEl.tagName.toLowerCase(),
              ref: activeEl.getAttribute('data-qa-ref') || undefined,
              name: (activeEl.getAttribute('aria-label') || activeEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48),
              inShadow: activeEl.getRootNode() instanceof ShadowRoot,
            }
          : null;

        return {
          url: location.href,
          title: document.title,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          scrollY: Math.round(window.scrollY || 0),
          hasShadowHost: Boolean(shadowHost),
          isDrawerOpen,
          activeTab,
          activeProSection,
          activeTheme,
          headings,
          keyStats,
          banners,
          controls,
          uxTelemetry: {
            docOverflowPx,
            drawerOverflowPx,
            clippedCount: clippedSamples.length,
            clippedSamples,
            undersizedTouchCount: undersizedTouch.length,
            undersizedTouchSamples: undersizedTouch.slice(0, 6),
            unlabeledControlCount: unlabeled.length,
            unlabeledControlSamples: unlabeled.slice(0, 5),
            rootFontSizePx,
            bodyFontSizePx,
            shadowHostFontSizePx,
            shadowRootFontSizePx,
            drawerTitleFontPx,
            ignoredRootFontScale,
            docDir,
            shadowDir,
            shadowIgnoredRtl,
            maxTransitionSec: Number(maxTransitionSec.toFixed(3)),
            reducedMotionViolated: Boolean(expectedReducedMotionArg && maxTransitionSec > 0.05),
            lowContrastCount: lowContrastSamples.length,
            lowContrastSamples: lowContrastSamples.slice(0, 5),
            omittedExternalLinks,
            activeFocused,
          },
        };
      }, {
        hasTouchArg: hasTouch,
        expectedLargeTextArg: expectedLargeText,
        expectedRtlArg: expectedRtl,
        expectedReducedMotionArg: expectedReducedMotion,
        maxControlsArg: maxControls,
      });
      break;
    } catch (err) {
      if (attempt === 1) throw err;
      await page.waitForTimeout(350);
    }
  }

  let screenshotBase64 = null;
  let screenshotBuffer = null;
  if (takeScreenshot) {
    screenshotBuffer = await page.screenshot({ type: 'jpeg', quality: 50, fullPage: false });
    screenshotBase64 = screenshotBuffer.toString('base64');
  }

  return { dom, screenshotBase64, screenshotBuffer };
}

export function formatObservationForPrompt(obs, stepNum, maxSteps, recentHistory = [], { compact = false, sessionProgress = null } = {}) {
  const { dom } = obs;
  const lines = [
    `STEP ${stepNum}/${maxSteps} | URL: ${dom.url} | Viewport: ${dom.viewport.width}x${dom.viewport.height}`,
    `DrawerOpen=${dom.isDrawerOpen}${dom.isDrawerOpen ? ' (modal backdrop covers Showcase page behind it; click Close or press Escape to return to Showcase)' : ''} | ActiveTab=${dom.activeTab ?? 'none'} | ProSection=${dom.activeProSection ?? 'none'} | Theme=${dom.activeTheme ?? 'none'}`,
  ];

  if (sessionProgress) {
    const stepsLeft = Math.max(0, maxSteps - stepNum);
    lines.push(
      `Progress: DrawerOpened=${Boolean(sessionProgress.everOpenedDrawer)} | VisitedTabs=[${(sessionProgress.visitedTabs || []).join(',') || 'none'}] | ActionsDone=${sessionProgress.successfulActions || 0} | StepsLeft=${stepsLeft}${stepsLeft <= 2 ? ' (FINAL STEPS: call finish_journey(completed:true) if core checks passed, or give_up_confused if blocked by a real bug)' : ''}`,
    );
  }

  if (dom.headings.length) {
    lines.push(`Headings: ${dom.headings.slice(0, compact ? 5 : 10).join(' | ')}`);
  }
  if (dom.banners.length) {
    lines.push(`Banners/Status: ${dom.banners.slice(0, compact ? 6 : 12).join(' || ')}`);
  }
  if (dom.keyStats.length) {
    lines.push(`Stats: ${dom.keyStats.slice(0, compact ? 5 : 8).join(' | ')}`);
  }

  const t = dom.uxTelemetry;
  const uxFlags = [];
  if (t.docOverflowPx > 2) uxFlags.push(`DOC_HORIZONTAL_OVERFLOW=${t.docOverflowPx}px`);
  if (t.drawerOverflowPx > 2) uxFlags.push(`DRAWER_HORIZONTAL_OVERFLOW=${t.drawerOverflowPx}px`);
  if (t.clippedCount > 0) uxFlags.push(`CLIPPED=${JSON.stringify(t.clippedSamples.slice(0, 2))}`);
  if (t.undersizedTouchCount > 0) uxFlags.push(`SMALL_TOUCH(<40px)=${t.undersizedTouchCount}`);
  if (t.unlabeledControlCount > 0) uxFlags.push(`UNLABELED=${t.unlabeledControlCount}`);
  if (t.ignoredRootFontScale) uxFlags.push(`LARGE_TEXT_NOT_SCALED(root=${t.rootFontSizePx}px,shadow=${t.shadowRootFontSizePx}px)`);
  if (t.shadowIgnoredRtl) uxFlags.push(`RTL_NOT_INHERITED(doc=${t.docDir},shadow=${t.shadowDir})`);
  if (t.reducedMotionViolated) uxFlags.push(`REDUCED_MOTION_VIOLATED(${t.maxTransitionSec}s)`);
  if (t.lowContrastCount > 0) uxFlags.push(`LOW_CONTRAST=${JSON.stringify(t.lowContrastSamples.slice(0, 2))}`);
  if (t.activeFocused) uxFlags.push(`Focused=${t.activeFocused.ref || t.activeFocused.name}`);

  lines.push(`UX: ${uxFlags.length ? uxFlags.join(' ; ') : 'Clean'}`);

  if (recentHistory.length) {
    lines.push('History:');
    for (const h of recentHistory.slice(compact ? -3 : -4)) {
      lines.push(`  [${h.step}] ${h.actionSummary} -> ${h.outcome}`);
    }
  }

  lines.push('Controls:');
  for (const c of dom.controls) {
    const flags = [
      c.inShadow ? 'sh' : 'pg',
      c.type || c.role || c.tag,
      c.selected ? 'SELECTED' : '',
      c.pressed ? 'PRESSED' : '',
      c.checked !== undefined ? `checked=${c.checked}` : '',
      c.disabled ? 'DISABLED' : '',
      c.value ? `val=${JSON.stringify(c.value)}` : '',
    ].filter(Boolean).join(',');
    const rectInfo = compact ? '' : ` [${c.rect.w}x${c.rect.h}@${c.rect.x},${c.rect.y}]`;
    lines.push(`  ${c.ref}: "${c.name}" (${flags})${rectInfo}`);
  }

  return lines.join('\n');
}
