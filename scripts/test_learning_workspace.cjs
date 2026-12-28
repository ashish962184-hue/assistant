const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {mkdtemp,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

test('actual extension popup opens visible Ask and Code workspace, safely routes question and previews local snippet', {timeout:90_000}, async()=>{
    const requests=[];
    const server=createServer((req,res)=>{
        let raw='';
        req.on('data',chunk=>raw+=chunk);
        req.on('end',()=>{
            res.setHeader('Content-Type','application/json');
            if (req.url==='/ask') {
                requests.push(JSON.parse(raw));
                res.end(JSON.stringify({answer:'Fixture <img src=x onerror=alert(1)> answer.',provider:'Local fixture'}));
            } else res.end(JSON.stringify({status:'ok'}));
        });
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const profile=await mkdtemp(path.join(tmpdir(),'ba-learning-test-'));
    const extension=path.join(__dirname,'..','extension');
    let context;
    try {
        context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
            args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
        const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        const id=new URL(worker.url()).hostname;
        await worker.evaluate(async (port)=>chrome.storage.local.set({assistantServerUrl:'http://127.0.0.1:'+port}),server.address().port);
        const page=await context.newPage();
        await page.goto('chrome-extension://'+id+'/popup.html');
        // Primary path: use everything in the existing popup without creating a tab.
        assert.equal(await page.locator('#workspace-question').isVisible(),true);
        assert.equal(await page.locator('#workspace-source').isVisible(),false);
        assert.equal(await page.locator('body').evaluate(el=>Math.round(el.getBoundingClientRect().width)),380);
        const openTabs=context.pages().length;
        await page.locator('#workspace-question').fill('Explain a queue.');
        await page.click('#workspace-ask');
        await page.waitForFunction(()=>document.getElementById('workspace-answer').textContent.includes('Fixture'));
        assert.deepEqual(requests.shift(),{question:'Explain a queue.',allow_cloud:false});
        await page.locator('#workspace-question').fill('What is 17 * 13?');
        await page.click('#workspace-ask');
        await page.waitForFunction(()=>document.getElementById('workspace-answer').textContent.includes('Fixture'));
        assert.deepEqual(requests.shift(),{question:'What is 17 * 13?',allow_cloud:false});
        await page.locator('#workspace-question').fill('Explain why binary search is O(log n).');
        await page.click('#workspace-ask');
        await page.waitForFunction(()=>document.getElementById('workspace-answer').textContent.includes('Fixture'));
        assert.deepEqual(requests.shift(),{question:'Explain why binary search is O(log n).',allow_cloud:false});
        assert.equal(context.pages().length,openTabs);
        await page.click('#workspace-theme');
        assert.match(await page.locator('#workspace-mode').textContent(),/Glass appearance.*Assistant visible/);
        await page.keyboard.press('Alt+Shift+G');
        assert.match(await page.locator('#workspace-mode').textContent(),/Normal appearance.*Assistant visible/);
        await page.click('#workspace-view-code');
        assert.equal(await page.locator('#workspace-source').isVisible(),true);
        assert.equal(await page.inputValue('#workspace-speed'),'36');
        assert.equal(await page.locator('#workspace-rate').textContent(),'36 WPM');
        // Verify default 36 WPM paces a 12-char snippet at average human typing speed (~36 WPM / ~4.0s).
        const humanSample='let x = 36;\n';
        await page.locator('#workspace-source').fill(humanSample);
        const startedAt=Date.now();
        await page.click('#workspace-start');
        await page.waitForFunction(()=>document.getElementById('workspace-preview-status').textContent.includes('Preview complete'),{},{timeout:15_000});
        const elapsedMs=Date.now()-startedAt;
        const measuredWpm=(humanSample.length/5)/(elapsedMs/60_000);
        assert.equal(await page.inputValue('#workspace-output'),humanSample);
        assert.ok(measuredWpm>=28 && measuredWpm<=42,`Expected ~36 WPM average typing speed, got ${measuredWpm.toFixed(2)} WPM (${elapsedMs}ms)`);
        await page.locator('#workspace-speed').evaluate(el=>{el.value='60';el.dispatchEvent(new Event('input',{bubbles:true}));});
        assert.equal(await page.locator('#workspace-rate').textContent(),'60 WPM');
        await page.locator('#workspace-source').fill('0123456789');
        await page.click('#workspace-start');
        await page.waitForFunction(()=>document.getElementById('workspace-output').value.length>=1);
        await page.click('#workspace-view-ask');
        const stable=await page.inputValue('#workspace-output');
        await page.waitForTimeout(500);
        assert.equal(await page.inputValue('#workspace-output'),stable);
        await page.click('#workspace-view-code');
        assert.match(await page.locator('#workspace-preview-status').textContent(),/Preview paused/);
        assert.equal(await page.locator('#workspace-pause').textContent(),'Resume');
        await page.click('#workspace-pause');
        await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
        assert.match(await page.locator('#workspace-preview-status').textContent(),/Preview paused/);
        await page.click('#workspace-stop');
        assert.match(await page.locator('#workspace-preview-status').textContent(),/Preview stopped/);
        assert.equal(context.pages().length,openTabs);
        // Optional full-screen workspace remains operational.
        const [workspace]=await Promise.all([context.waitForEvent('page'),page.click('#open-learning-workspace')]);
        await workspace.waitForURL('**/workspace.html');
        await workspace.locator('#workspace-question').fill('Explain a stack.');
        await workspace.click('#workspace-ask');
        await workspace.waitForFunction(()=>document.getElementById('workspace-answer').textContent.includes('Fixture'));
        assert.deepEqual(requests.shift(),{question:'Explain a stack.',allow_cloud:false});
        assert.equal(await workspace.locator('#workspace-answer img').count(),0);
        assert.match(await workspace.locator('#workspace-answer-status').textContent(),/Not independently verified/);
        // Remote backend check on /ask.
        await worker.evaluate(()=>chrome.storage.local.set({assistantServerUrl:'https://example.invalid'}));
        await workspace.click('#workspace-ask');
        await workspace.waitForFunction(()=>document.getElementById('workspace-answer-status').textContent.includes('uses only a local backend'));
        assert.equal(requests.length,0);
        await workspace.close();
        // Reload / restart Chromium with the actual unpacked extension on the same profile.
        const closedPort=server.address().port;
        await worker.evaluate(async (port)=>chrome.storage.local.set({assistantServerUrl:'http://127.0.0.1:'+port}),closedPort);
        await context.close();
        context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
            args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
        const reloadedWorker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        const reloadedId=new URL(reloadedWorker.url()).hostname;
        assert.equal(reloadedId,id);
        const reloadedPage=await context.newPage();
        await reloadedPage.goto('chrome-extension://'+reloadedId+'/popup.html');
        await reloadedPage.waitForSelector('#workspace-question');
        assert.equal(await reloadedPage.locator('#workspace-question').isVisible(),true);
        const manifestVersion=await reloadedPage.evaluate(()=>chrome.runtime.getManifest().version);
        assert.equal(manifestVersion,'2.9.41');
        // Stop backend and confirm honest offline error reporting.
        await new Promise(resolve=>server.close(resolve));
        await reloadedPage.locator('#workspace-question').fill('Offline check');
        await reloadedPage.click('#workspace-ask');
        await reloadedPage.waitForFunction((port)=>document.getElementById('workspace-answer-status').textContent.includes('Cannot reach http://127.0.0.1:'+port),closedPort);
        assert.equal(await reloadedPage.locator('#workspace-answer').textContent(),'');
    } finally {
        if(context) await context.close();
        if(server.listening) await new Promise(resolve=>server.close(resolve));
        // The temporary Playwright profile is created by this test only.
        await rm(profile,{recursive:true,force:true});
    }
});