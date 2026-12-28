const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const contentSource = fs.readFileSync(`${__dirname}/content.js`, 'utf8');
const backgroundSource = fs.readFileSync(`${__dirname}/background.js`, 'utf8');
const stylesSource = fs.readFileSync(`${__dirname}/styles.css`, 'utf8');
const detachedHtml = fs.readFileSync(`${__dirname}/detached-panel.html`, 'utf8');
const popupHtml = fs.readFileSync(`${__dirname}/popup.html`, 'utf8');

test('background allows POST /solve-capture via apiRequest', () => {
    assert.match(backgroundSource, /'\/solve-capture':\s*\['POST'\]/);
});

test('content script includes stealth mode, panic hide, and region capture controls', () => {
    assert.match(contentSource, /function toggleStealthMode\(/);
    assert.match(contentSource, /function togglePanicHide\(/);
    assert.match(contentSource, /function selectScreenRegion\(/);
    assert.match(contentSource, /function solveScreenCapture\(/);
    assert.match(contentSource, /assistant-stealth-btn/);
    assert.match(contentSource, /assistant-capture-btn/);
    assert.match(contentSource, /assistant-capture-prompt/);
    assert.match(contentSource, /\/solve-capture/);
});

test('styles, detached panel, and popup include stealth and snip UI', () => {
    assert.match(stylesSource, /#assistant-root\.assistant-stealth/);
    assert.match(stylesSource, /#assistant-snip-overlay/);
    assert.match(detachedHtml, /id="detached-stealth"/);
    assert.match(popupHtml, /Snip screen/);
    assert.match(popupHtml, /Stealth mode/);
    assert.match(popupHtml, /Panic hide/);
});

test('writeCodeWithSpeed preserves starter prefix/suffix and never clears editor to empty', () => {
    assert.doesNotMatch(contentSource, /operation:\s*'write',\s*selector,\s*expected:\s*current,\s*value:\s*''/);
    assert.match(contentSource, /oldLines/);
    assert.match(contentSource, /newLines/);
});
