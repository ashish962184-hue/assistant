const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash,webcrypto} = require('node:crypto');
const id = '11111111-2222-4333-8444-555555555555';
const origin = 'https://learning.ccbp.in';
const url = `${origin}/question/${id}`;

test('IDE lookup focuses only the matching workspace for the requesting question', async () => {
    const updates = [];
    let listener;
    const chrome = {runtime:{id:'assistant',onInstalled:{addListener(){}},onMessage:{addListener(fn){listener=fn;}}},
        alarms:{create(){},onAlarm:{addListener(){}}},
        tabs:{query:async query=>{
            assert.equal(query.windowId,5);
            return [{id:1,url:`${origin}/ide/OLD?q_id=other`},
                {id:2,url:`https://example.test/ide/WRONG?q_id=${id}`},
                {id:3,url:`${origin}/ide/WORKSPACE?q_id=${id}`}];
        },update:async (tabId,options)=>updates.push([tabId,options.active])}};
    const ctx = vm.createContext({chrome,URL,importScripts(){},siteGranted:async()=>true,authorizeBrowserMessage:async()=>({allowed:true})});
    vm.runInContext(fs.readFileSync(`${__dirname}/background.js`,'utf8'),ctx);
    const ask = sender => new Promise(resolve=>listener({action:'focusOnlineIde'},sender,resolve));
    const sender = {id:'assistant',url,tab:{id:9,windowId:5,url}};
    assert.equal((await ask(sender)).found,true);
    assert.equal((await ask({...sender,frameId:2})).ok,false);
    assert.deepEqual(updates,[[3,true]]);
});

for (const existing of [true,false]) test(`IDE Start ${existing ? 'reuses the existing tab' : 'opens the portal IDE once'} and prepares app.js`, async () => {
    let clicks=0;
    let finishInitialLookup;
    const initialLookup = new Promise(resolve => { finishInitialLookup = resolve; });
    let firstLookup = true;
    const requests=[],displayed=[];
    const automation={runId:0};
    const question={title:'Cricket Team',text:'Implement API 1 and API 5.',button:{click(){clicks++;}}};
    const ctx=vm.createContext({location:{href:url},document:{},automation,getAutomationContext:()=>({}),window:{BrowserAssistantCoding:{getOnlineIdeQuestion:()=>question}},
        setTimeout:fn=>fn(),updateAutomationUI(){},waitWhilePaused:async()=>true,
        safeSendMessage:async()=>{
            if (firstLookup) { firstLookup = false; await initialLookup; }
            return {ok:true,found:existing || clicks>0};
        },
        apiRequest:async(path,method,body)=>{
            requests.push({path,method,body});
            finishInitialLookup();
            return {ok:true,data:{results:JSON.stringify([{type:'code',language:'javascript',code:'module.exports = app'}])}};
        },stopAutomation(state){automation.state=state;automation.runId++;},displayResults:result=>displayed.push(result)});
    const source=fs.readFileSync(`${__dirname}/content.js`,'utf8');
    vm.runInContext(source.slice(source.indexOf('    async function runOnlineIdeAutomation('),source.indexOf('    async function startPracticeAutomation(')),ctx);
    const run = ctx.runOnlineIdeAutomation(question);
    assert.equal(requests.length,1,'Answer request starts while IDE lookup is pending');
    await run;
    assert.equal(clicks,existing ? 0 : 1);
    assert.equal(requests.length,1);
    assert.equal(requests[0].body.language,'javascript');
    assert.match(requests[0].body.text,/API 5/);
    assert.equal(automation.state,'CODE_READY');
    assert.equal(displayed[0][0].title,'app.js');
});

function ideFixture({existingCode='',idle=true,allowPaste=true,allowSelectAll=true,virtualBottomNbsp=false,saved=true,editorFolder='coding-practice-5a',firstVisibleLine='1',hasAppJs=true,otherJs=false,otherFileName='server.js',promptPath='~/nodejs/coding-practices/coding-practice-5a'}={}) {
    const workspace = 'EXAMPLE5A1';
    const token = '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4';
    const marker = `BA_RESULT_${token}`;
    const report = `${origin}/ide-coding-submission/${id}/bcc0709e-fea6-421e-a46b-fcb119910fe2`;
    const prompt = `nxtwave@${workspace}:${promptPath}$`;
    const output = {children:[{textContent:idle ? prompt : 'Running Tests ...'}]};
    let command, enter=0, editorCode=existingCode, now=0;
    const events=[];
    const input = {getClientRects:()=>[{}],closest:()=>({querySelector:()=>output}),focus(){document.activeElement=input;},
        dispatchEvent(event){
            if(event.type==='paste') {
                events.push('terminal paste');
                command=event.clipboardData.value;
                output.children=[{textContent:prompt+command}];
            } else if(event.key==='Enter') {
                enter++;
                events.push('terminal enter');
                if (typeof command === 'string' && command.startsWith(': > ')) {
                    editorCode='';
                    output.children=[{textContent:prompt}];
                } else {
                    output.children=(saved
                        ? ['All test cases passed',`Open Submission URL : ${report}`,`${marker}:0`,prompt]
                        : [`BA_APP_JS_NOT_SAVED_${token}`,`${marker}:1`,prompt]).map(textContent=>({textContent}));
                }
            }
        }};
    let opened='';
    const file = {getClientRects:()=>[{}],getAttribute:attr=>attr==='title'?'app.js':'',click(){opened='app.js';events.push('open app.js');}};
    const otherFile = {getClientRects:()=>[{}],getAttribute:attr=>attr==='title'?otherFileName:'',click(){opened=otherFileName;events.push(`open ${otherFileName}`);}};
    const editorInput = {
        focus(){document.activeElement=editorInput;},
        dispatchEvent(event){
            if(event.type==='keyup') return;
            if(event.type==='keydown' && (event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase()==='a') {
                if (allowSelectAll) {
                    events.push('editor select-all');
                    editorCode='';
                }
                return;
            }
            if(event.type==='keydown' && event.key==='Backspace') {
                events.push('editor backspace');
                return;
            }
            assert.equal(event.type,'paste');
            assert.equal(event.composed,true,'editor paste reaches the IDE clipboard guard across shadow DOM');
            events.push('editor paste');
            if (allowPaste) editorCode += event.clipboardData.value;
        },
    };
    const rendered = {get textContent(){
        if (!virtualBottomNbsp || !editorCode) return editorCode;
        return editorCode.split('\n').slice(-4).join('\n').replace(/ /g, '\u00a0');
    },querySelector:()=>({}),querySelectorAll:()=>[{}]};
    const editor = {getClientRects:()=>[{}],getAttribute:()=> `file:///home/work/code/${editorFolder}/${opened || 'app.js'}`,
        querySelector:selector=>selector==='textarea.inputarea' ? editorInput : rendered,
        querySelectorAll:()=>[{textContent:firstVisibleLine}]};
    const document = {visibilityState:'visible',querySelectorAll(selector){
        if(selector.startsWith('.xterm')) return [input];
        if(selector.includes('title="app.js"')) return hasAppJs ? [file] : [];
        if(selector.startsWith('div[title$=".js"]')) return otherJs ? [otherFile] : (hasAppJs ? [file] : []);
        if(selector.startsWith('.monaco-editor')) return opened ? [editor] : [];
        return [];
    }};
    const ctx=vm.createContext({window:{},document,location:{origin:'https://ide.ccbp.in',pathname:`/playground/${workspace}`},
        TextEncoder,crypto:webcrypto,Date:{now:()=>now},setTimeout:(fn,ms)=>{now+=ms;fn();},
        DataTransfer:class{setData(type,value){this.value=value;}},
        ClipboardEvent:class{constructor(type,options){Object.assign(this,{type},options);}},
        KeyboardEvent:class{constructor(type,options){Object.assign(this,{type},options);}}});
    vm.runInContext(fs.readFileSync(`${__dirname}/editor-bridge.js`,'utf8'),ctx);
    return {run:(action,code)=>ctx.browserAssistantOnlineIde(action,workspace,id,token,code),
        runWithReplace:(action,code)=>ctx.browserAssistantOnlineIde(action,workspace,id,token,code,true),
        report,output,events,command:()=>command,entered:()=>enter,editorCode:()=>editorCode};
}

test('IDE automation pastes source into app.js and only sends a saved-file check and grading command to the terminal', async () => {
    const ide = ideFixture();
    const source = 'const value = "$(echo test)";\nmodule.exports = value;';
    const result = await ide.run('runOnlineIde',source.replace('\n','\r\n'));
    assert.equal(result.started,true);
    assert.deepEqual(ide.events,['open app.js','editor paste','terminal paste','terminal enter']);
    assert.equal(ide.editorCode(),source);
    assert.equal(ide.entered(),1);
    assert.doesNotMatch(ide.command(),/echo test|module\.exports|node -e|writeFile/);
    assert.ok(!ide.command().includes(Buffer.from(source).toString('base64')));
    assert.ok(ide.command().includes(createHash('sha256').update(source).digest('hex')));
    assert.match(ide.command(),/if .*sha256sum --check --status; then node --check app\.js && ccbp submit EXAMPLE5A1;/);
    assert.equal((await ide.run('onlineIdeStatus')).url,ide.report);
    assert.equal((await ide.run('onlineIdeStatus')).passed,true);
    ide.output.children.shift();
    assert.equal((await ide.run('onlineIdeStatus')).passed,false);
    assert.equal((await ide.run('runOnlineIde',source)).ok,false);
    assert.equal(ide.entered(),1);
});

test('IDE automation leaves existing or unconfirmed editor content and a busy terminal alone', async () => {
    for(const settings of [{existingCode:'const userCode = true'},{idle:false},{editorFolder:'other'},{firstVisibleLine:'12'}]) {
        const ide=ideFixture(settings);
        assert.equal((await ide.run('runOnlineIde','module.exports = 1')).ok,false);
        assert.equal(ide.editorCode(),settings.existingCode ?? '');
        assert.ok(!ide.events.includes('editor paste'));
        assert.equal(ide.command(),undefined);
        assert.equal(ide.entered(),0);
    }
});

test('a blocked editor paste never falls back to the terminal', async () => {
    const ide=ideFixture({allowPaste:false});
    const result=await ide.run('runOnlineIde','module.exports = 1');
    assert.match(result.error,/did not confirm the paste into app\.js/);
    assert.deepEqual(ide.events,['open app.js','editor paste']);
    assert.equal(ide.editorCode(),'');
});

test('an unconfirmed autosave produces a save error instead of a grading result', async () => {
    const ide=ideFixture({saved:false});
    await ide.run('runOnlineIde','module.exports = 1');
    const result=await ide.run('onlineIdeStatus');
    assert.equal(result.saveUnconfirmed,true);
    assert.equal(result.passed,false);
    assert.equal(result.submitted,false);
});

test('a reviewed IDE solution is submitted once and only confirmed grading counts as completed', async () => {
    const automation={runId:0};
    const actions=[];
    const ctx=vm.createContext({location:{href:url},automation,crypto:webcrypto,
        getAutomationContext:()=>({}),automationPolicy:{canExecute:()=>true},
        setTimeout:fn=>fn(),updateAutomationUI(){},waitWhilePaused:async()=>true,
        safeSendMessage:async message=>{
            actions.push(message.action);
            if(message.action==='focusOnlineIde') return {ok:true,found:true};
            if(message.action==='runOnlineIde') return {ok:true,started:true};
            return {ok:true,done:true,passed:true,submitted:true};
        },
        apiRequest:async()=>({ok:true,data:{code_reviewed:true,results:JSON.stringify([{type:'code',code:'module.exports = app'}])}}),
        stopAutomation(state){automation.state=state;automation.runId++;}});
    const source=fs.readFileSync(`${__dirname}/content.js`,'utf8');
    vm.runInContext(source.slice(source.indexOf('    async function runOnlineIdeAutomation('),source.indexOf('    async function startPracticeAutomation(')),ctx);
    await ctx.runOnlineIdeAutomation({title:'Movies',text:'Write all seven API routes.',workspace:'EXAMPLE5A1'});
    assert.deepEqual(actions,['focusOnlineIde','runOnlineIde','onlineIdeStatus']);
    assert.equal(automation.state,'COMPLETED');
    assert.equal(automation.completed,1);
});

test('IDE automation supports server.js/index.js/main.js and fails cleanly when only non-entry .js files exist', async () => {
    const ide = ideFixture({
        promptPath:'~/mongodb/user-management/coding-practice-5a',
        existingCode:''
    });
    const okResult = await ide.run('runOnlineIde','module.exports = 1');
    assert.equal(okResult.ok,true);
    assert.equal(okResult.started,true);

    const serverIde = ideFixture({
        promptPath:'~/mongodb/user-management',
        editorFolder:'user-management',
        hasAppJs:false,
        otherJs:true,
        otherFileName:'server.js',
    });
    const serverResult = await serverIde.run('runOnlineIde','module.exports = 1');
    assert.equal(serverResult.ok,true);
    assert.equal(serverResult.started,true);
    assert.match(serverIde.command(),/node --check server\.js && ccbp submit EXAMPLE5A1/);

    const unknownIde = ideFixture({
        promptPath:'~/mongodb/user-management',
        editorFolder:'user-management',
        hasAppJs:false,
        otherJs:true,
        otherFileName:'helpers.js',
    });
    const unknownResult = await unknownIde.run('runOnlineIde','module.exports = 1');
    assert.equal(unknownResult.ok,false);
    assert.equal(unknownResult.retry,undefined);
    assert.match(unknownResult.error,/This workspace uses another entry file instead of app\.js/);
});

test('runOnlineIde activates an inactive matching IDE tab and retries instead of aborting automation', async () => {
    const updates = [];
    const executed = [];
    let ideActive = false;
    let listener;
    const chrome = {
        runtime: {id: 'assistant', onInstalled: {addListener(){}}, onMessage: {addListener(fn){listener = fn;}}},
        alarms: {create(){}, onAlarm: {addListener(){}}},
        tabs: {
            query: async () => [
                {id: 3, active: ideActive, url: `${origin}/ide/EXAMPLE5A1?q_id=${id}`}
            ],
            update: async (tabId, options) => {
                updates.push([tabId, options.active]);
                if (options.active) ideActive = true;
            },
        },
        scripting: {
            executeScript: async call => {
                executed.push(call.args);
                return [{result: {ok: true, started: true}}];
            },
        },
    };
    const ctx = vm.createContext({chrome, URL, TextEncoder, browserAssistantOnlineIde(){}, importScripts(){},siteGranted:async()=>true,authorizeBrowserMessage:async()=>({allowed:true})});
    vm.runInContext(fs.readFileSync(`${__dirname}/background.js`, 'utf8'), ctx);
    const sender = {id: 'assistant', url: `${origin}/coding-practice/practice/node-mongoose/${id}`, tab: {id: 9, windowId: 5, url: `${origin}/coding-practice/practice/node-mongoose/${id}`}};
    const send = msg => new Promise(resolve => listener(msg, sender, resolve));

    const first = await send({action: 'runOnlineIde', workspace: 'EXAMPLE5A1', token: '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4', code: 'module.exports = 1'});
    assert.equal(first.ok, false);
    assert.equal(first.retry, true);
    assert.deepEqual(updates, [[3, true]]);
    assert.equal(executed.length, 0);

    const second = await send({action: 'runOnlineIde', workspace: 'EXAMPLE5A1', token: '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4', code: 'module.exports = 1'});
    assert.equal(second.ok, true);
    assert.equal(second.started, true);
    assert.equal(executed.length, 1);

    const tooLarge = await send({action: 'runOnlineIde', workspace: 'EXAMPLE5A1', token: '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4', code: 'x'.repeat(12001)});
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.retry, undefined);

    const ide = ideFixture();
    const hiddenDocResult = await (async () => {
        const hiddenCtx = vm.createContext({
            window: {},
            document: {visibilityState: 'hidden', querySelectorAll: () => [{getClientRects: () => [{}], closest: () => null}]},
            location: {origin: 'https://ide.ccbp.in', pathname: '/playground/EXAMPLE5A1'},
        });
        vm.runInContext(fs.readFileSync(`${__dirname}/editor-bridge.js`, 'utf8'), hiddenCtx);
        return hiddenCtx.browserAssistantOnlineIde('runOnlineIde', 'EXAMPLE5A1', id, '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4', 'module.exports = 1');
    })();
    assert.equal(hiddenDocResult.ok, false);
    assert.equal(hiddenDocResult.retry, true);
    assert.equal(ide.entered(), 0);
});

test('transient Chrome tab-drag errors retry activation instead of aborting Online IDE automation', async () => {
    let listener: any;
    let ideActive = false;
    let updateCalls = 0;
    const chrome = {
        runtime: {id: 'assistant', onInstalled: {addListener(){}}, onMessage: {addListener(fn: any){listener = fn;}}},
        alarms: {create(){}, onAlarm: {addListener(){}}},
        tabs: {
            query: async () => [
                {id: 3, active: ideActive, url: `${origin}/ide/EXAMPLE5A1?q_id=${id}`},
                {id: 4, active: false, url: `${origin}/ide/EXAMPLE5A1?q_id=${id}`},
            ],
            update: async () => {
                updateCalls++;
                if (updateCalls === 1) throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
                ideActive = true;
            },
        },
        scripting: {
            executeScript: async () => [{result: {ok: true, started: true}}],
        },
    };
    const ctx = vm.createContext({chrome, URL, TextEncoder, browserAssistantOnlineIde(){}, importScripts(){},siteGranted:async()=>true,authorizeBrowserMessage:async()=>({allowed:true})});
    vm.runInContext(fs.readFileSync(`${__dirname}/background.js`, 'utf8'), ctx);
    const sender = {id: 'assistant', url: `${origin}/question/${id}`, tab: {id: 9, windowId: 5, url: `${origin}/question/${id}`}};
    const send = (msg: any) => new Promise<any>(resolve => listener(msg, sender, resolve));

    const focus = await send({action: 'focusOnlineIde'});
    assert.equal(focus.ok, true);
    assert.equal(focus.found, true);

    const retry = await send({action: 'runOnlineIde', workspace: 'EXAMPLE5A1', token: '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4', code: 'module.exports = 1'});
    assert.equal(retry.ok, false);
    assert.equal(retry.retry, true);

    const started = await send({action: 'runOnlineIde', workspace: 'EXAMPLE5A1', token: '83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4', code: 'module.exports = 1'});
    assert.equal(started.ok, true);
    assert.equal(started.started, true);
});

test('IDE automation replaces non-empty starter code when replace=true and repairs failed test runs', async () => {
    const prefilledIde = ideFixture({
        hasAppJs: false,
        otherJs: true,
        otherFileName: 'server.js',
        existingCode: '// starter template',
        editorFolder: 'coding-practice-5a',
    });
    const replaced = await (prefilledIde as any).runWithReplace('runOnlineIde', 'const ok = 1;\nmodule.exports = ok;');
    assert.equal(replaced.ok, true);
    assert.equal(replaced.started, true);
    assert.equal(prefilledIde.events.includes('editor select-all'), true);
    assert.equal(prefilledIde.editorCode(), 'const ok = 1;\nmodule.exports = ok;');

    const failOutput = ['Test Case 1 Failed: Expected 201 got 400', 'BA_RESULT_83e3d6bd-27c2-4a73-b74c-29c4b53f1ae4:1', 'nxtwave@EXAMPLE5A1:~/nodejs/coding-practices/coding-practice-5a$'];
    prefilledIde.output.children = failOutput.map(textContent => ({textContent}));
    const failedStatus = await prefilledIde.run('onlineIdeStatus');
    assert.equal(failedStatus.done, true);
    assert.equal(failedStatus.passed, false);
    assert.match(failedStatus.feedback, /Test Case 1 Failed/);

    // Scrolled Monaco virtual viewport with non-breaking spaces still confirms multi-screen replacement
    const scrolledIde = ideFixture({
        hasAppJs: false,
        otherJs: true,
        otherFileName: 'server.js',
        existingCode: '// old code line 1\n// old code line 2',
        allowSelectAll: false,
        virtualBottomNbsp: true,
        editorFolder: 'user-management',
        promptPath: '~/mongodb/user-management',
    });
    const longSource = Array.from({length: 25}, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') + '\nconst PORT = 3000;\nmodule.exports = app;';
    const scrolledResult = await (scrolledIde as any).runWithReplace('runOnlineIde', longSource);
    assert.equal(scrolledResult.ok, true);
    assert.equal(scrolledResult.started, true);
    assert.equal(scrolledIde.editorCode(), longSource);
    assert.match(scrolledIde.command(), /node --check server\.js && ccbp submit EXAMPLE5A1/);
    assert.ok(!scrolledIde.command().includes('line1'), 'Solution source must never be placed in grading command');
});

test('runOnlineIdeAutomation repairs failing IDE test cases using terminal feedback and advances afterward', async () => {
    const automation: any = {runId: 0, completed: 0};
    const requests: any[] = [];
    const actions: any[] = [];
    const batchCalls: any[] = [];
    const nextBtn = {getClientRects: () => [{}]};
    const ctx = vm.createContext({
        location: {href: url, origin: 'https://learning.ccbp.in'},
        document: {},
        automation,
        crypto: webcrypto,
        codingQuestionPath: () => '/question/path',
        startCodingBatch: async (cfg: any) => batchCalls.push(cfg),
        getAutomationContext: () => ({}),
        automationPolicy: {canExecute: () => true},
        window: {
            BrowserAssistantCoding: {getNext: () => nextBtn},
            BrowserAssistantCodingBatch: {},
        },
        setTimeout: (fn: any) => fn(),
        updateAutomationUI(){},
        waitWhilePaused: async () => true,
        safeSendMessage: async (message: any) => {
            actions.push(message.action);
            if (message.action === 'focusOnlineIde') return {ok: true, found: true};
            if (message.action === 'runOnlineIde') return {ok: true, started: true, entryFile: 'server.js'};
            if (message.action === 'focusQuestionTab') return {ok: true};
            if (message.action === 'onlineIdeStatus') {
                return requests.length === 1
                    ? {ok: true, done: true, passed: false, submitted: true, feedback: 'Test Case 6: Timeout 5000ms\nTest Case 7: TypeError: Cannot read properties of undefined (reading \'findOne\')'}
                    : {ok: true, done: true, passed: true, submitted: true};
            }
            return {ok: true};
        },
        apiRequest: async (_path: string, _method: string, body: any) => {
            requests.push(body);
            const code = body.repair_attempt === 0
                ? 'if (require.main === module) mongoose.connect(url); module.exports = app;'
                : 'mongoose.connect(url); module.exports = { app, User };';
            return {ok: true, data: {code_reviewed: true, provider: 'groq', results: JSON.stringify([{type: 'code', code}])}};
        },
        stopAutomation(state: string){automation.state = state; automation.runId++;},
        displayResults(){},
    });
    const source = fs.readFileSync(`${__dirname}/content.js`, 'utf8');
    vm.runInContext(source.slice(source.indexOf('    async function runOnlineIdeAutomation('), source.indexOf('    async function startPracticeAutomation(')), ctx);
    await ctx.runOnlineIdeAutomation({title: 'User Management', text: 'Build User Management API', workspace: 'EXAMPLE5A1'});
    assert.equal(requests.length, 2);
    assert.equal(requests[0].repair_attempt, 0);
    assert.equal(requests[1].repair_attempt, 1);
    assert.equal(requests[1].starter_code, undefined);
    assert.match(requests[1].text, /Timeout 5000ms/);
    assert.ok(actions.includes('focusQuestionTab'));
    assert.equal(batchCalls.length, 1);
    assert.equal(batchCalls[0].phase, 'return');
});
