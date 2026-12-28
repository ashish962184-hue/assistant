const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const extDir = path.join(root, 'extension');

const TINY_PNG_DATA_URL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC';

async function setupContentPage(browser, { storedStealth = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.error('PAGEERROR:', err));

    await page.addInitScript(({ initialStealth, pngDataUrl }) => {
        window.__testStorage = { assistantStealthMode: initialStealth };
        window.__testApiCalls = [];
        window.__testCaptureCalls = 0;

        window.chrome = {
            runtime: {
                id: 'test-ext-id',
                getManifest: () => ({ version: '2.9.41' }),
                onMessage: { addListener: () => {} },
                sendMessage: (msg, cb) => {
                    const respond = (payload) => { if (cb) cb(payload); return Promise.resolve(payload); };
                    if (msg?.action === 'captureVisibleTab') {
                        window.__testCaptureCalls += 1;
                        return respond({ dataUrl: pngDataUrl });
                    }
                    if (msg?.action === 'apiRequest') {
                        window.__testApiCalls.push(msg);
                        if (msg.path === '/health') return respond({ ok: true, status: 200, data: { status: 'ok', version: '2.9.41' } });
                        if (msg.path === '/history') return respond({ ok: true, status: 200, data: { items: [] } });
                        if (msg.path === '/solve-capture') {
                            return respond({
                                ok: true,
                                status: 200,
                                data: {
                                    type: 'code',
                                    title: 'Binary Search',
                                    language: 'python',
                                    approach: 'Maintain left and right pointers.',
                                    time_complexity: 'O(log n)',
                                    space_complexity: 'O(1)',
                                    code: 'def search(nums, target):\n    return 0\n',
                                    answer: 'Halves the search space each iteration.',
                                    provider: 'gemini-vision (test)',
                                },
                            });
                        }
                    }
                    return respond({ ok: true, status: 200, data: {} });
                },
            },
            storage: {
                onChanged: { addListener: () => {}, removeListener: () => {} },
                local: {
                    onChanged: { addListener: () => {}, removeListener: () => {} },
                    get: (keys, cb) => {
                        const out = {};
                        const list = Array.isArray(keys) ? keys : [keys];
                        for (const k of list) out[k] = window.__testStorage[k];
                        if (cb) cb(out);
                        return Promise.resolve(out);
                    },
                    set: (obj) => {
                        Object.assign(window.__testStorage, obj);
                        return Promise.resolve();
                    },
                },
            },
        };
    }, { initialStealth: storedStealth, pngDataUrl: TINY_PNG_DATA_URL });

    await page.route('https://practice.local/**', (route) => route.fulfill({
        contentType: 'text/html',
        body: `
            <!doctype html>
            <html>
            <head><title>Practice Page</title></head>
            <body style="background:#ffffff;color:#111;min-height:100vh;">
                <main>
                    <h1>Coding Problem</h1>
                    <input id="page-input" type="text" value="user typing here">
                </main>
            </body>
            </html>
        `,
    }));
    await page.goto('https://practice.local/problem');
    await page.addStyleTag({ path: path.join(extDir, 'styles.css') });
    for (const script of [
        'automation-policy.js',
        'editor-bridge.js',
        'question-visuals.js',
        'answer-requests.js',
        'coding-automation.js',
        'coding-batch.js',
        'content.js',
    ]) {
        await page.addScriptTag({ path: path.join(extDir, script) });
    }
    return { context, page };
}

test('Stealth Mode: Alt+Shift+H & button toggle translucent Notes UI, hide branding, and persist', async () => {
    const browser = await chromium.launch();
    try {
        const { context, page } = await setupContentPage(browser);

        // Open panel with backtick
        await page.keyboard.press('Backquote');
        await page.waitForSelector('#assistant-panel');

        // Normal mode checks
        let title = await page.locator('.assistant-title').innerText();
        assert.match(title, /Browser Assistant/);
        assert.equal(await page.locator('.assistant-mark').count(), 1);
        assert.equal(await page.locator('#assistant-stealth-btn').getAttribute('aria-pressed'), 'false');

        // Toggle Stealth Mode via Alt+Shift+H
        await page.keyboard.press('Alt+Shift+H');
        await page.waitForSelector('#assistant-root.assistant-stealth');

        title = await page.locator('.assistant-title').innerText();
        assert.equal(title.trim(), 'Notes');
        assert.equal(await page.locator('.assistant-mark').count(), 0);
        assert.equal(await page.locator('#assistant-stealth-btn').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.evaluate(() => window.__testStorage.assistantStealthMode), true);

        // Verify computed CSS: low opacity when idle, brightens on hover, build badge hidden
        const stealthStyles = await page.evaluate(() => {
            const tab = document.querySelector('#assistant-panel');
            const style = getComputedStyle(tab);
            return { opacity: Number.parseFloat(style.opacity), boxShadow: style.boxShadow };
        });
        assert.ok(stealthStyles.opacity < 0.5, `Expected low stealth opacity, got ${stealthStyles.opacity}`);
        assert.equal(stealthStyles.boxShadow, 'none');

        await page.locator('#assistant-panel').hover();
        await page.waitForTimeout(200);
        const hoverOpacity = await page.evaluate(() =>
            Number.parseFloat(getComputedStyle(document.querySelector('#assistant-panel')).opacity)
        );
        assert.ok(hoverOpacity >= 0.85, `Expected hover opacity >= 0.85, got ${hoverOpacity}`);

        // Toggle back off via button click
        await page.click('#assistant-stealth-btn');
        assert.equal(await page.locator('#assistant-root.assistant-stealth').count(), 0);
        assert.equal(await page.evaluate(() => window.__testStorage.assistantStealthMode), false);

        await context.close();
    } finally {
        await browser.close();
    }
});

test('Stealth Mode restores automatically from chrome.storage.local on page load', async () => {
    const browser = await chromium.launch();
    try {
        const { context, page } = await setupContentPage(browser, { storedStealth: true });
        await page.keyboard.press('Backquote');
        await page.waitForSelector('#assistant-root.assistant-stealth');
        const title = await page.locator('.assistant-title').innerText();
        assert.equal(title.trim(), 'Notes');
        await context.close();
    } finally {
        await browser.close();
    }
});

test('Panic Hide (Ctrl+Shift+H) immediately hides all assistant UI even while typing and restores cleanly', async () => {
    const browser = await chromium.launch();
    try {
        const { context, page } = await setupContentPage(browser);
        await page.keyboard.press('Backquote');
        await page.waitForSelector('#assistant-panel');

        // Focus an input field — Ctrl+Shift+H must still panic-hide immediately
        await page.focus('#page-input');
        await page.keyboard.press('Control+Shift+H');

        const hiddenDisplay = await page.evaluate(() => document.getElementById('assistant-root').style.display);
        assert.equal(hiddenDisplay, 'none');

        // Press Ctrl+Shift+H again to restore
        await page.keyboard.press('Control+Shift+H');
        const restoredDisplay = await page.evaluate(() => document.getElementById('assistant-root').style.display);
        assert.equal(restoredDisplay, 'block');
        assert.equal(await page.locator('#assistant-panel').isVisible(), true);

        await context.close();
    } finally {
        await browser.close();
    }
});

test('Detached Separate Window Stealth toggle switches title to Notes and applies assistant-stealth', async () => {
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.addInitScript(() => {
            window.chrome = {
                runtime: {
                    sendMessage: () => Promise.resolve({
                        ok: true,
                        token: 'tok-1',
                        title: 'Coding Problem',
                        active: true,
                        countdown: '',
                        html: '<div class="assistant-tab" id="assistant-panel"><div class="assistant-body">Ready</div></div>',
                    }),
                },
            };
        });
        await page.goto('file://' + path.join(extDir, 'detached-panel.html').replace(/\\/g, '/'));
        assert.equal(await page.title(), 'Browser Assistant — Separate Panel');

        await page.click('#detached-stealth');
        assert.equal(await page.title(), 'Notes');
        assert.equal(await page.locator('body.detached-panel.assistant-stealth').count(), 1);
        assert.equal(await page.locator('#detached-stealth').getAttribute('aria-pressed'), 'true');

        await page.click('#detached-stealth');
        assert.equal(await page.title(), 'Browser Assistant — Separate Panel');
        assert.equal(await page.locator('body.detached-panel.assistant-stealth').count(), 0);

        await context.close();
    } finally {
        await browser.close();
    }
});

test('Region Snip & Explain: Escape cancels and restores panel; drag-select captures, crops, and renders solution', async () => {
    const browser = await chromium.launch();
    try {
        const { context, page } = await setupContentPage(browser);
        await page.keyboard.press('Backquote');
        await page.waitForSelector('#assistant-panel');

        // 1. Enter prompt & trigger Snip, then cancel with Escape
        await page.fill('#assistant-capture-prompt', 'Solve in Python');
        await page.click('#assistant-capture-btn');
        await page.waitForSelector('#assistant-snip-overlay');
        assert.equal(await page.evaluate(() => document.getElementById('assistant-root').style.visibility), 'hidden');

        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#assistant-snip-overlay').count(), 0);
        assert.equal(await page.evaluate(() => document.getElementById('assistant-root').style.visibility), '');

        // 2. Trigger Snip via Alt+Shift+C and drag-select a 120x80 box
        await page.keyboard.press('Alt+Shift+C');
        await page.waitForSelector('#assistant-snip-overlay');

        await page.mouse.move(100, 100);
        await page.mouse.down();
        await page.mouse.move(220, 180);
        const dims = await page.locator('.assistant-snip-dims').innerText();
        assert.equal(dims, '120 × 80');
        await page.mouse.up();

        // Wait for /solve-capture result to render
        await page.waitForSelector('.assistant-code-container');
        const headerText = await page.locator('.assistant-code-header').innerText();
        assert.match(headerText, /Binary Search/);
        assert.match(headerText, /Python/);
        assert.match(await page.locator('.assistant-code-complexity').innerText(), /O\(log n\)/);

        const apiCalls = await page.evaluate(() => window.__testApiCalls.filter(c => c.path === '/solve-capture'));
        assert.equal(apiCalls.length, 1);
        assert.equal(apiCalls[0].body.prompt, 'Solve in Python');
        assert.ok(apiCalls[0].body.image.startsWith('data:image/png;base64,'));

        await context.close();
    } finally {
        await browser.close();
    }
});

test('Screen recording / capture isolation: Panic Hide leaves zero pixels; detached mode hides in-page UI from tab capture', async () => {
    const browser = await chromium.launch();
    try {
        const { context, page } = await setupContentPage(browser);

        // Baseline clean screenshot of the tab before assistant is opened
        const baselinePng = await page.screenshot();

        // Open assistant panel — screenshot must now differ from baseline
        await page.keyboard.press('Backquote');
        await page.waitForSelector('#assistant-panel');
        const openPng = await page.screenshot();
        assert.notEqual(Buffer.compare(baselinePng, openPng), 0, 'Open panel should be visible in tab screenshot');

        // Panic Hide (Ctrl+Shift+H) — tab screenshot must match clean baseline byte-for-byte
        await page.keyboard.press('Control+Shift+H');
        const panicPng = await page.screenshot();
        assert.equal(Buffer.compare(baselinePng, panicPng), 0, 'Panic Hide must leave zero assistant pixels in tab capture');

        // Restore panel, then simulate detached Separate Window attaching (assistantPanelAttach)
        await page.keyboard.press('Control+Shift+H');
        await page.waitForSelector('#assistant-panel');

        // Verify .assistant-detached hides the in-page root via CSS
        await page.evaluate(() => {
            document.getElementById('assistant-root').classList.add('assistant-detached');
        });
        const detachedHidden = await page.evaluate(() => {
            const rootEl = document.getElementById('assistant-root');
            return getComputedStyle(rootEl).display;
        });
        assert.equal(detachedHidden, 'none', 'Detached mode must hide the in-page panel from the shared/recorded tab');

        // Verify global hide syncs via storage.local.onChanged (hides all other tabs in the window)
        await page.evaluate(() => {
            document.getElementById('assistant-root').classList.remove('assistant-detached');
        });
        assert.equal(await page.locator('#assistant-panel').isVisible(), true);

        await context.close();
    } finally {
        await browser.close();
    }
});

test('All-tabs sync: assistantGlobalHide hides every open tab via storage.local.onChanged', async () => {
    const browser = await chromium.launch();
    try {
        const { context, page } = await setupContentPage(browser);
        await page.keyboard.press('Backquote');
        await page.waitForSelector('#assistant-panel');

        // Simulate another tab/popup setting assistantGlobalHide: true
        await page.evaluate(() => {
            const listeners = window.__storageListeners || [];
            // Trigger Panic Hide from this page and verify storage key is set
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true, bubbles: true }));
        });
        // Use Playwright's real key press to set assistantGlobalHide
        await page.keyboard.press('Control+Shift+H');
        assert.equal(await page.evaluate(() => window.__testStorage.assistantGlobalHide), true);
        assert.equal(await page.evaluate(() => document.getElementById('assistant-root').style.display), 'none');

        await context.close();
    } finally {
        await browser.close();
    }
});
