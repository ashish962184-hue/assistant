const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {parseHTML}=require('linkedom');
const content=fs.readFileSync(`${__dirname}/content.js`,'utf8');

function background(activeId=7){
    let listener,captures=0,fetches=0;
    const chrome={alarms:{create(){},onAlarm:{addListener(){}}},runtime:{id:'ours',onInstalled:{addListener(){}},
        onMessage:{addListener(fn){listener=fn;}},getManifest:()=>({version:'test'})},
        tabs:{query:async()=>[{id:activeId}],captureVisibleTab(windowId,options,done){captures++;assert.equal(windowId,3);done('data:image/png;base64,fixture');}}};
    const ctx=vm.createContext({chrome,URL,importScripts(){}, siteGranted: async()=>true, authorizeBrowserMessage:async()=>({allowed:true}),AbortSignal:{timeout:()=>({})},console,
        fetch:async()=>{fetches++;return {ok:true,status:200,text:async()=>'{"status":"ok"}'};}});
    vm.runInContext(fs.readFileSync(`${__dirname}/background.js`,'utf8'),ctx);
    const sender={id:'ours',url:'https://example.test',tab:{id:7,windowId:3,url:'https://example.test'}};
    const send=(request,from=sender)=>new Promise(resolve=>listener(request,from,resolve));
    return {send,sender,captures:()=>captures,fetches:()=>fetches};
}
test('screenshots are bound to the requesting active tab and window',async()=>{
    const h=background();assert.match((await h.send({action:'captureVisibleTab'})).dataUrl,/image\/png/);
    assert.equal(h.captures(),1);
    const other=background(99);assert.match((await other.send({action:'captureVisibleTab'})).error,/no longer active/);
    assert.equal(other.captures(),0);
});
test('untrusted messages and unexpected API methods cannot reach local APIs or screenshots',async()=>{
    const h=background();
    for(const request of [{action:'apiRequest',path:'/health',method:'DELETE'},
        {action:'apiRequest',path:'/missing',method:'POST'},null]){
        assert.ok((await h.send(request)).error);
    }
    assert.ok((await h.send({action:'captureVisibleTab'},{...h.sender,id:'other'})).error);
    assert.ok((await h.send({action:'apiRequest',path:'/health',method:'GET'},{...h.sender,id:'other'})).error);
    assert.equal(h.fetches(),0);assert.equal(h.captures(),0);
    assert.equal((await h.send({action:'apiRequest',path:'/health',method:'GET'},{id:'ours'})).ok,true);
});
test('a stationary collapsed-badge pointer press opens the panel despite root pointer capture',()=>{
    const {document,window}=parseHTML('<html><body><div id="root"><button class="assistant-tab collapsed"></button></div></body></html>');
    const root=document.querySelector('#root');const badge=root.querySelector('button');
    root.getBoundingClientRect=()=>({left:20,top:20});root.setPointerCapture=()=>{};
    let opens=0;
    const ctx=vm.createContext({root,window,dragState:{dragging:false},suppressNextClick:false,
        lifecycle:{signal:undefined},localStorage:{setItem(){}},setTimeout(){},setPanelPosition(){},openPanel(){opens++;},
        scheduleSurfaceTones(){}});
    const start=content.indexOf('    function initDrag()');
    vm.runInContext(content.slice(start,content.indexOf('    initDrag();',start)),ctx);ctx.initDrag();
    const event=(type,target,x)=>{const e=new window.Event(type,{bubbles:true,cancelable:true});e.clientX=x;e.clientY=20;e.pointerId=1;target.dispatchEvent(e);};
    event('pointerdown',badge,20);event('pointerup',root,20);
    assert.equal(opens,1);
    event('pointerdown',badge,20);event('pointermove',root,35);event('pointerup',root,35);
    assert.equal(opens,1);assert.equal(ctx.suppressNextClick,true);
    event('pointerdown',badge,20);event('pointercancel',root,20);
    assert.equal(opens,1);
});
test('answer rendering escapes untrusted markup and code copy preserves the exact source',async()=>{
    const {document}=parseHTML('<html><body><div id="results"></div></body></html>');
    let copied='';
    const ctx=vm.createContext({document,navigator:{clipboard:{writeText:async value=>{copied=value;}}},setTimeout(){},console});
    let start=content.indexOf('    function renderFullResults(');
    vm.runInContext(content.slice(start,content.indexOf('    async function resumeAuthorizedQaAfterNavigation(',start)),ctx);
    const source='<script>alert("code")</script>';
    ctx.renderFullResults(document.querySelector('#results'),[
        {type:'mcq',question:'<img src=x onerror=alert(1)>',answer:'Option A: <b>safe</b>',reasoning:'<script>bad()</script>'},
        {type:'code',language:'javascript',code:source,title:'<b>Title</b>'}],'<img src=x>');
    assert.equal(document.querySelectorAll('img,script').length,0);
    assert.ok(document.querySelector('#results').textContent.includes(source));
    await document.querySelector('#copy-btn-1').onclick();assert.equal(copied,source);
});
test('Text Scan keeps long coding statements and excludes hidden executable data from its fallback',()=>{
    const {document,window}=parseHTML(`<html><head><title>Coding</title></head><body><main>CODING PRACTICE ${'x'.repeat(13000)} FINAL_INPUT_SENTINEL</main><script>PRIVATE_SCRIPT_SENTINEL</script><style>PRIVATE_STYLE_SENTINEL</style><div id="assistant-root">PRIVATE_ASSISTANT_SENTINEL</div></body></html>`);
    const ctx=vm.createContext({document,window,selectedMode:'code',console});
    let start=content.indexOf('    function extractSmartText(');
    vm.runInContext(content.slice(start,content.indexOf('    function openPanel(',start)),ctx);
    start=content.indexOf('    function detectPracticeType(');
    vm.runInContext(content.slice(start,content.indexOf('    function selectTab(',start)),ctx);
    assert.match(ctx.extractSmartText(),/FINAL_INPUT_SENTINEL/);
    assert.doesNotMatch(ctx.cleanBodyText(60000),/PRIVATE_/);
});
test('Text Scan recovers on the same tab after the backend starts',async()=>{
    const {document}=parseHTML('<div id="assistant-root"><span class="status-dot offline"></span></div>');
    const results=[],errors=[];
    let online=false;
    const ctx=vm.createContext({
        chrome:{runtime:{sendMessage:async()=>({ok:true})}},
        root:document.getElementById('assistant-root'),document,serverOnline:false,isScanning:false,isCollapsed:false,
        window:{},console:{log(){},error(){}},render(){},setLoading(){},updateScanControls(){},
        detectPracticeType:()=> 'auto',extractSmartText:()=> 'What is six plus seven?',
        prepareVisionQuestionContext:async()=>({url:'http://127.0.0.1:8000/practice'}),
        assertVisionQuestionCurrent:async()=>{},assertVerifiedScanAnswers(){},
        safeSendMessage:async()=>{
            if(!online)return {error:'Local server is offline.'};
            return {ok:true,status:200,data:{results:'[{"type":"mcq","answer":"13"}]'}};
        },
        displayResults:value=>results.push(value),showError:error=>errors.push(error),
    });
    const api=content.indexOf('    async function apiRequest(');
    vm.runInContext(content.slice(api,content.indexOf('    async function saveScanHistory(',api)),ctx);
    const status=content.indexOf('    // ── Server health check');
    vm.runInContext(content.slice(status,content.indexOf('    // Check once on load',status)),ctx);
    const scan=content.indexOf('    async function scanPage(');
    vm.runInContext(content.slice(scan,content.indexOf('    // ── Helpers',scan)),ctx);
    await ctx.scanPage();
    assert.match(errors[0],/offline/i);
    online=true;
    await ctx.scanPage();
    assert.equal(results[0]?.[0].answer,'13');
    assert.equal(ctx.serverOnline,true);
    assert.equal(ctx.root.querySelector('.status-dot').getAttribute('title'),'Server online');
});
test('Stop cancels automation even when site session storage is unavailable',()=>{
    const automation={runId:1,running:true,paused:true,batch:{},pendingNavigation:true};
    const ctx=vm.createContext({window:{},automation,sessionStorage:{removeItem(){throw Error('Storage blocked');}},updateAutomationUI(){}});
    const start=content.indexOf('    function stopAutomation(');
    vm.runInContext(content.slice(start,content.indexOf('    async function waitWhilePaused(',start)),ctx);
    ctx.stopAutomation();assert.equal(automation.running,false);assert.equal(automation.runId,2);
    assert.equal(automation.state,'STOPPED');assert.equal(automation.batch,null);
});
for(const fails of [false,true])test(`bounded API keepalive is cleaned up after ${fails?'failure':'success'}`,async()=>{
    let listener,pulse,finish,pings=0,cleared=0;
    const ctx=vm.createContext({URL,console,importScripts(){}, siteGranted: async()=>true, authorizeBrowserMessage:async()=>({allowed:true}),AbortSignal:{timeout:()=>({})},
        setInterval(fn,ms){assert.equal(ms,25000);pulse=fn;return 42;},clearInterval(id){assert.equal(id,42);cleared++;},
        fetch:()=>new Promise((resolve,reject)=>{finish=()=>fails?reject(Error('offline')):resolve({ok:true,status:200,text:async()=>'{"results":"[]"}'});}),
        chrome:{alarms:{create(){},onAlarm:{addListener(){}}},runtime:{id:'ours',getPlatformInfo(done){pings++;done();},
            storage:{local:{get:async()=>({}),onChanged:{addListener(){}}}},
            onInstalled:{addListener(){}},onMessage:{addListener(fn){listener=fn;}}}}});
    vm.runInContext(fs.readFileSync(`${__dirname}/background.js`,'utf8'),ctx);
    const response=new Promise(resolve=>listener({action:'apiRequest',path:'/solve',method:'POST',body:{}},{id:'ours'},resolve));
    pulse();assert.equal(pings,1);
    for(let i=0;i<10&&!finish;i++)await Promise.resolve();
    finish();await response;
    for(let i=0;i<5;i++)await Promise.resolve();
    assert.equal(cleared,1);
});
test('extractSmartText deduplicates nested containers and detectPracticeType prioritizes code',()=>{
    const {document,window}=parseHTML('<html><head><title>Practice</title></head><body><main class="content-area"><div class="question-box">Compute the average of array elements.<span class="katex"><span class="katex-mathml"><math>A</math></span><span class="katex-html">DUP_HTML</span></span></div></main></body></html>');
    const ctx=vm.createContext({document,window:{...window,BrowserAssistantCoding:{getQuestion:()=>({type:'code',language:'python',text:'Compute the average'})}},selectedMode:'auto',console});
    let start=content.indexOf('    function extractSmartText(');
    vm.runInContext(content.slice(start,content.indexOf('    function openPanel(',start)),ctx);
    start=content.indexOf('    function detectPracticeType(');
    vm.runInContext(content.slice(start,content.indexOf('    function selectTab(',start)),ctx);
    assert.equal(ctx.detectPracticeType(),'code');
    const extracted=ctx.extractSmartText();
    assert.equal(extracted.split('Compute the average').length-1,1);
    assert.doesNotMatch(extracted,/DUP_HTML/);
});
test('scanPage always enables verification or code review with starter code across every mode',async()=>{
    const requests=[];
    let currentMode='aptitude';
    const ctx=vm.createContext({
        chrome:{runtime:{sendMessage:async()=>({ok:true})}},
        window:{BrowserAssistantCoding:{getQuestion:()=>currentMode==='code'?{type:'code',language:'python',text:'Write solve()',editorSelector:'.monaco-editor'}:null}},
        document:{},location:{href:'http://localhost/q'},console:{log(){},error(){}},
        isScanning:false,isCollapsed:false,render(){},setLoading(){},updateScanControls(){},
        detectPracticeType:()=>currentMode,extractSmartText:()=>'Solve 2 + 2\nA. 4\nB. 5',
        prepareVisionQuestionContext:async()=>({url:'http://localhost/q',text:'',question:null}),
        assertVisionQuestionCurrent:async()=>{},assertVerifiedScanAnswers(){},
        safeSendMessage:async req=>req.action==='codingEditor'?{ok:true,value:'def solve(nums): pass'}:{},
        apiRequest:async(_path,_method,body)=>{requests.push(body);return {ok:true,status:200,data:{answer_verified:true,code_reviewed:true,results:body.practice_type==='code'?'[{"type":"code","code":"def solve(nums): return 0"}]':'[{"type":"mcq","answer":"Option A: 4"}]'}};},
        displayResults(){},showError(err){throw Error(err);},clearTimeout(){},
    });
    vm.runInContext(content.slice(content.indexOf('    async function scanPage('),content.indexOf('    // ── Helpers')),ctx);
    await ctx.scanPage();
    assert.equal(requests[0].practice_type,'aptitude');
    assert.equal(requests[0].verify_answer,true);
    assert.equal(requests[0].review_before_submit,false);
    currentMode='code';
    await ctx.scanPage();
    assert.equal(requests[1].practice_type,'code');
    assert.equal(requests[1].review_before_submit,true);
    assert.equal(requests[1].starter_code,'def solve(nums): pass');
});
test('short-answer and cleanedNodeText strip Ace font-metric nnn/XXX junk',()=>{
    const {document,window}=parseHTML('<html><body><div id="wrap"><p>Find level order after deleting node 12.</p><div class="ace_editor"><div class="ace_gutter">1</div><div class="ace_line">deletionBST(root, target)</div><div>nnnnnnnnnnnnnnnnnnnn</div><div>XXXXXXXXXXXXXXXXXXXX</div></div><textarea placeholder="Enter your answer"></textarea><button>Submit</button></div></body></html>');
    window.HTMLElement.prototype.getClientRects=()=>[{}];
    const policyCtx=vm.createContext({window,URL});
    vm.runInContext(fs.readFileSync(`${__dirname}/automation-policy.js`,'utf8'),policyCtx);
    const question=window.BrowserAssistantAutomationPolicy.getAdapter('semantic-mcq').getQuestion(document);
    assert.equal(question.type,'short-answer');
    assert.doesNotMatch(question.text,/nnnnnnnnnn|XXXXXXXXXX/);
    assert.match(question.text,/deletionBST/);
    assert.doesNotMatch(question.identityText,/deletionBST/);
    const textCtx=vm.createContext({document,window,browserAssistantCachedMcqSnippet:undefined});
    const start=content.indexOf('    function cleanedNodeText(');
    vm.runInContext(content.slice(start,content.indexOf('    function cleanBodyText(',start)),textCtx);
    const cleaned=textCtx.cleanedNodeText(document.getElementById('wrap'));
    assert.doesNotMatch(cleaned,/nnnnnnnnnn|XXXXXXXXXX/);
    assert.match(cleaned,/deletionBST/);
});

test('semantic adapter supports arbitrary quiz card badges, short prompts, Check inputs, and multiline code formatting',()=>{
    const {document,window}=parseHTML(`<html><body><main>
        <h2>Find x.</h2>
        <div id="cards">
            <div><span>(A)</span><span>2</span></div>
            <div><span>(B)</span><span>4</span></div>
        </div>
    </main></body></html>`);
    window.HTMLElement.prototype.getClientRects=()=>[{}];
    const policyCtx=vm.createContext({window,URL});
    vm.runInContext(fs.readFileSync(`${__dirname}/automation-policy.js`,'utf8'),policyCtx);
    const adapter=window.BrowserAssistantAutomationPolicy.getAdapter('semantic-mcq');
    const cardQ=adapter.getQuestion(document);
    assert.equal(cardQ.text,'Find x.');
    assert.deepEqual([...cardQ.options.map(o=>o.text)],['2','4']);

    const shortDoc=parseHTML('<html><body><div><p>Evaluate 6 * 7.</p><label for="resp">Your answer</label><input id="resp" type="text"><button>Check</button></div></body></html>');
    shortDoc.window.HTMLElement.prototype.getClientRects=()=>[{}];
    const shortQ=adapter.getQuestion(shortDoc.document);
    assert.equal(shortQ.type,'short-answer');
    assert.ok(adapter.getSubmit(shortDoc.document,shortQ));

    const codeDom=parseHTML('<html><body><div id="codeWrap"><pre>def f():\n    return 1</pre><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></div></body></html>');
    const textCtx=vm.createContext({document:codeDom.document,window:codeDom.window,browserAssistantCachedMcqSnippet:undefined});
    const start=content.indexOf('    function cleanedNodeText(');
    vm.runInContext(content.slice(start,content.indexOf('    function cleanBodyText(',start)),textCtx);
    const formatted=textCtx.cleanedNodeText(codeDom.document.getElementById('codeWrap'));
    assert.match(formatted,/def f\(\):\n\s+return 1/);
    assert.match(formatted,/A \| B \|\n1 \| 2 \|/);
});

test('panel:open-inline injects content scripts when a tab predates extension load and opens panel',async()=>{
    let listener,sentCount=0;
    const insertedCss=[],injectedJs=[];
    const chrome={
        runtime:{id:'ours',getManifest:()=>({version:'2.9.29',content_scripts:[{css:['styles.css'],js:['content.js']}]}),onInstalled:{addListener(){}},onMessage:{addListener(fn){listener=fn;}}},
        alarms:{create(){},onAlarm:{addListener(){}}},
        tabs:{
            get:async id=>({id,url:'https://example.com/quiz'}),
            sendMessage:async (_id,msg)=>{
                sentCount++;
                if(sentCount===1) throw Error('Receiving end does not exist');
                assert.equal(msg.action,'panel:open');
                return {ok:true};
            },
        },
        scripting:{
            insertCSS:async opts=>insertedCss.push(opts.files),
            executeScript:async opts=>injectedJs.push(opts.files),
        },
    };
    const ctx=vm.createContext({chrome,URL,importScripts(){}, siteGranted: async()=>true, authorizeBrowserMessage:async()=>({allowed:true}),browserAssistantDetachedMessage:()=>false});
    vm.runInContext(fs.readFileSync(`${__dirname}/background.js`,'utf8'),ctx);
    const result=await new Promise(resolve=>listener({action:'panel:open-inline',targetTabId:7},{id:'ours'},resolve));
    assert.equal(result.ok,true);
    assert.deepEqual([...insertedCss[0]],['styles.css']);
    assert.ok(injectedJs.flat().includes('content.js'));
    assert.equal(sentCount,2);
});

test('semantic MCQ skips short metadata labels like Question 1 when finding the real prompt',()=>{
    const {document,window}=parseHTML(`<html><body><main>
        <div role="radiogroup">
            <span>Question 1</span>
            <span>Marks: 2</span>
            <p>Which traversal visits root before children?</p>
            <label><input type="radio" name="q" value="a">Preorder</label>
            <label><input type="radio" name="q" value="b">Postorder</label>
        </div>
    </main></body></html>`);
    window.HTMLElement.prototype.getClientRects=()=>[{}];
    const policyCtx=vm.createContext({window,URL});
    vm.runInContext(fs.readFileSync(`${__dirname}/automation-policy.js`,'utf8'),policyCtx);
    const q=window.BrowserAssistantAutomationPolicy.getAdapter('semantic-mcq').getQuestion(document);
    assert.equal(q.text,'Which traversal visits root before children?');
});

test('short-answer preserves 2D ASCII tree indentation and line breaks for BST questions',()=>{
    const tree=`        20\n       /  \\\n     10    30\n    /  \\  /  \\\n   5  15 25  35\n      / \\\n    12  18`;
    const {document,window}=parseHTML(`<html><body><div id="wrap"><p>In the given pseudo-code, what will be the level order output if node 12 is deleted?</p><pre>${tree}</pre><textarea placeholder="Enter your answer"></textarea><button>Submit</button></div></body></html>`);
    window.HTMLElement.prototype.getClientRects=()=>[{}];
    const policyCtx=vm.createContext({window,URL});
    vm.runInContext(fs.readFileSync(`${__dirname}/automation-policy.js`,'utf8'),policyCtx);
    const q=window.BrowserAssistantAutomationPolicy.getAdapter('semantic-mcq').getQuestion(document);
    assert.equal(q.type,'short-answer');
    assert.ok(q.text.includes('        20\n       /  \\'));
    assert.ok(q.text.includes('      / \\\n    12  18'));
    assert.ok(q.visualRegion);
});

test('semantic MCQ skips Select an option Clear Response boilerplate and preserves inline code with Ace snippets',()=>{
    const {document,window}=parseHTML(`<html><body><main>
        <div id="question-stem"><p>Which property guarantees O(1) lookup?</p></div>
        <div role="radiogroup">
            <div>Select an option Clear Response</div>
            <label><input type="radio" name="q" value="a">Hash Table</label>
            <label><input type="radio" name="q" value="b">Linked List</label>
        </div>
    </main></body></html>`);
    window.HTMLElement.prototype.getClientRects=()=>[{}];
    const policyCtx=vm.createContext({window,URL});
    vm.runInContext(fs.readFileSync(`${__dirname}/automation-policy.js`,'utf8'),policyCtx);
    const q=window.BrowserAssistantAutomationPolicy.getAdapter('semantic-mcq').getQuestion(document);
    assert.equal(q.text,'Which property guarantees O(1) lookup?');

    const ccbpDom=parseHTML(`<html><body><main>
        <div id="generic-question-container">
            <div id="generic-question-wrapper-id">
                <p>What will be level order output if node <code>15</code> is deleted?</p>
                <pre>root = 10 5 15 3 7 13 17</pre>
            </div>
            <label><input type="radio" name="m" value="a">10 5 13 3 7 17</label>
            <label><input type="radio" name="m" value="b">10 5 17 3 7 13</label>
        </div>
        <div class="ace_editor"><div class="ace_line">deletionBST(root, target)</div></div>
    </main></body></html>`);
    ccbpDom.window.HTMLElement.prototype.getClientRects=()=>[{}];
    ccbpDom.window.HTMLInputElement.prototype.getClientRects=()=>[{}];
    const editor=ccbpDom.document.querySelector('.ace_editor') as any;
    editor.env={editor:{getValue:()=>'deletionBST(root, target) { return root; }'}};
    const ccbpPolicy=vm.createContext({window:ccbpDom.window,URL});
    vm.runInContext(fs.readFileSync(`${__dirname}/automation-policy.js`,'utf8'),ccbpPolicy);
    const ccbpQ=ccbpDom.window.BrowserAssistantAutomationPolicy.getAdapter('semantic-mcq').getQuestion(ccbpDom.document);
    assert.match(ccbpQ.text,/node 15 is deleted/);
    assert.match(ccbpQ.text,/root = 10 5 15 3 7 13 17/);
});

test('scanPage on Aurora Assessments list refuses table scraping and guides to quiz or QA Control',async()=>{
    const errors:string[]=[],apiCalls:string[]=[];
    const {document,window}=parseHTML('<html><body><main><table><tr><td>Reflective Journal 8</td><td>MA113</td><td>Ongoing</td></tr></table></main></body></html>');
    const ctx=vm.createContext({
        chrome:{runtime:{sendMessage:async()=>({ok:true})}},
        document,window,location:{href:'https://www.sidus.net/modules/assessments/assessments',origin:'https://www.sidus.net',pathname:'/modules/assessments/assessments'},
        isScanning:false,isCollapsed:true,selectedMode:'auto',console:{...console,log(){},info(){},error(){}},
        render(){},setLoading(){},detectPracticeType:()=>'auto',updateScanControls(){},extractSmartText:()=>'Assessments',
        prepareVisionQuestionContext:async()=>({question:null,url:'https://www.sidus.net/modules/assessments/assessments'}),
        visionScan:async()=>{apiCalls.push('vision');},
        apiRequest:async(path:string)=>{apiCalls.push(path);return {ok:true,data:{}};},
        showError:(msg:string)=>{errors.push(msg);},
        BrowserAssistantJournal:{matches:()=>true},
        BrowserAssistantCoding:{getQuestion:()=>null,getOnlineIdeQuestion:()=>null},
    });
    ctx.window.BrowserAssistantJournal=ctx.BrowserAssistantJournal;
    ctx.window.BrowserAssistantCoding=ctx.BrowserAssistantCoding;
    vm.runInContext(content.slice(content.indexOf('    async function scanPage('),content.indexOf('    // ── Helpers')),ctx);
    await ctx.scanPage();
    assert.equal(apiCalls.length,0);
    assert.equal(errors.length,1);
    assert.match(errors[0],/Assessments list.*QA CONTROL/i);
});

test('primary QA Start button yields to disabled styles while automation is running',()=>{
    const css=fs.readFileSync(`${__dirname}/styles.css`,'utf8');
    assert.match(css,/\.assistant-auto-btn\.start\):not\(:disabled\)/);
    assert.match(css,/#assistant-root :is\(button, \.assistant-btn, \.assistant-auto-btn\):disabled/);
});
