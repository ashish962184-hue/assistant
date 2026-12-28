const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createServer}=require('node:http');
const {mkdtemp,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');

const extension=path.resolve(__dirname,'../extension');

test('trusted website panel runs only after explicit host grant', {timeout:60000}, async()=>{
    const server=createServer((_,response)=>{
        response.writeHead(200,{'Content-Type':'text/html'});
        response.end('<!doctype html><title>Controlled fixture</title><main>Fixture question</main>');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin=`http://127.0.0.1:${server.address().port}`;
    const profile=await mkdtemp(path.join(tmpdir(),'ba-trusted-panel-'));
    let browser;
    try {
        browser=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
            args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
        const worker=browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
        const base=worker.url().replace(/\/[^/]+$/,'');
        const fixture=await browser.newPage();
        await fixture.goto(origin);
        const popup=await browser.newPage();
        await popup.goto(`${base}/popup.html`);
        const tabId=await popup.evaluate(async origin=>{
            const [tab]=await chrome.tabs.query({url:`${origin}/*`});return tab.id;
        },origin);
        const before=await popup.evaluate(async tabId=>chrome.runtime.sendMessage({action:'panel:open-inline',targetTabId:tabId}),tabId);
        assert.equal(before.ok,false);
        assert.equal(await fixture.locator('#assistant-root').count(),0);

        await popup.evaluate(origin=>{
            const button=document.createElement('button');button.id='fixture-grant';
            button.onclick=async()=>{
                const permitted=await chrome.permissions.request({origins:[`${origin}/*`]});
                if(permitted)await chrome.storage.local.set({assistantSiteGrants:{[origin]:['read','screenshot','cloud']}});
                button.dataset.permitted=String(permitted);
            };
            document.body.append(button);
        },origin);
        await popup.locator('#fixture-grant').click();
        await popup.locator('#fixture-grant[data-permitted="true"]').waitFor();
        const opened=await popup.evaluate(async tabId=>chrome.runtime.sendMessage({action:'panel:open-inline',targetTabId:tabId}),tabId);
        assert.equal(opened.ok,true,JSON.stringify(opened));
        await fixture.locator('#assistant-root').waitFor();
        assert.equal(await fixture.locator('#assistant-root').count(),1);

        await popup.evaluate(async origin=>{
            await chrome.storage.local.set({assistantSiteGrants:{}});
            await chrome.permissions.remove({origins:[`${origin}/*`]});
        },origin);
        await fixture.reload();
        assert.equal(await fixture.locator('#assistant-root').count(),0);
    } finally {
        if(browser)await browser.close();
        await new Promise(resolve=>server.close(resolve));
        await rm(profile,{recursive:true,force:true});
    }
});
